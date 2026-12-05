package com.mycalendar.sync;

import android.Manifest;
import android.app.Activity;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.Address;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.JSArray;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.ConcurrentHashMap;

/** Foreground, user-authorized context only. No background location service. */
@CapacitorPlugin(name = "JournalContext", permissions = {
    @Permission(alias = "location", strings = {Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION}),
    @Permission(alias = "notifications", strings = {Manifest.permission.POST_NOTIFICATIONS}),
    @Permission(alias = "microphone", strings = {Manifest.permission.RECORD_AUDIO})
})
public class JournalContextPlugin extends Plugin {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService geocoderExecutor = Executors.newSingleThreadExecutor();
    private static class PendingLocation {
        final AtomicBoolean finished; final PluginCall call; final LocationManager manager;
        PendingLocation(AtomicBoolean value, PluginCall request, LocationManager service) { finished=value; call=request; manager=service; }
    }
    private final ConcurrentHashMap<LocationListener, PendingLocation> locations = new ConcurrentHashMap<>();
    private SharedPreferences preferences() { return getContext().getSharedPreferences("chronicle_native", Context.MODE_PRIVATE); }
    private JSObject status(String value) { JSObject result = new JSObject(); result.put("status", value); return result; }

    @PluginMethod public void getDevice(PluginCall call) {
        JSObject value = new JSObject();
        // 市场名（如 vivo X Fold5），而不是内部型号 V2436A。
        value.put("name", DeviceNames.display(getContext()));
        value.put("platform", "Android"); value.put("osVersion", Build.VERSION.RELEASE);
        value.put("appVersion", BuildConfig.VERSION_NAME); value.put("recordedAt", System.currentTimeMillis());
        value.put("timeZone", TimeZone.getDefault().getID());
        call.resolve(value);
    }

    private boolean locationAllowed() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
            || ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }
    @PluginMethod public void locate(PluginCall call) {
        if (!locationAllowed()) { requestPermissionForAlias("location", call, "locationPermission"); return; }
        locateOnce(call);
    }
    @PermissionCallback private void locationPermission(PluginCall call) {
        if (!locationAllowed()) { call.resolve(status("denied")); return; }
        locateOnce(call);
    }
    @SuppressWarnings("MissingPermission") private void locateOnce(PluginCall call) {
        handler.post(() -> {
            LocationManager manager = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
            boolean fine = ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
            String provider = manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER) ? LocationManager.NETWORK_PROVIDER
                : fine && manager.isProviderEnabled(LocationManager.GPS_PROVIDER) ? LocationManager.GPS_PROVIDER : null;
            if (provider == null) { call.resolve(status("unavailable")); return; }
            AtomicBoolean finished = new AtomicBoolean(false);
            LocationListener listener = new LocationListener() {
                @Override public void onLocationChanged(Location location) {
                    if (!finished.compareAndSet(false, true)) return;
                    manager.removeUpdates(this);
                    locations.remove(this);
                    JSObject result = status("ok");
                    result.put("latitude", location.getLatitude()); result.put("longitude", location.getLongitude());
                    result.put("accuracy", location.getAccuracy()); result.put("capturedAt", location.getTime());
                    if (Boolean.TRUE.equals(call.getBoolean("includeAddress", false))) resolveAddress(call, result, location);
                    else call.resolve(result);
                }
                @Override public void onProviderDisabled(String provider) { }
                @Override public void onProviderEnabled(String provider) { }
                @Override public void onStatusChanged(String provider, int value, Bundle extras) { }
            };
            locations.put(listener, new PendingLocation(finished, call, manager));
            try {
                manager.requestSingleUpdate(provider, listener, Looper.getMainLooper());
                handler.postDelayed(() -> {
                    if (finished.compareAndSet(false, true)) { manager.removeUpdates(listener); locations.remove(listener); call.resolve(status("timeout")); }
                }, 12000);
            } catch (Exception error) { finished.set(true); manager.removeUpdates(listener); locations.remove(listener); call.resolve(status("unavailable")); }
        });
    }
    @SuppressWarnings("deprecation") private void resolveAddress(PluginCall call, JSObject result, Location location) {
        AtomicBoolean finished = new AtomicBoolean(false);
        handler.postDelayed(() -> { if (finished.compareAndSet(false, true)) call.resolve(result); }, 4000);
        geocoderExecutor.execute(() -> {
            String address = "";
            try {
                if (Geocoder.isPresent()) {
                    List<Address> values = new Geocoder(getContext(), Locale.getDefault()).getFromLocation(location.getLatitude(), location.getLongitude(), 1);
                    if (values != null && !values.isEmpty()) address = values.get(0).getAddressLine(0);
                }
            } catch (Exception ignored) { }
            final String value = address;
            handler.post(() -> { if (finished.compareAndSet(false, true)) { if (value != null && !value.isEmpty()) result.put("address", value); call.resolve(result); } });
        });
    }
    @PluginMethod public void openMap(PluginCall call) {
        Double latitude = call.getDouble("latitude"), longitude = call.getDouble("longitude");
        if (latitude == null || longitude == null || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) { call.resolve(status("invalid")); return; }
        try {
            String point = latitude + "," + longitude;
            Intent intent = new Intent(Intent.ACTION_VIEW, android.net.Uri.parse("geo:" + point + "?q=" + point));
            getActivity().startActivity(intent); call.resolve(status("ok"));
        } catch (Exception ignored) { call.resolve(status("unavailable")); }
    }
    @SuppressWarnings("deprecation") @PluginMethod public void searchLocations(PluginCall call) {
        String query = call.getString("query", "").trim();
        if (query.isEmpty() || query.length() > 200) { call.resolve(status("invalid")); return; }
        AtomicBoolean finished = new AtomicBoolean(false);
        handler.postDelayed(() -> { if(finished.compareAndSet(false,true))call.resolve(status("timeout")); }, 8000);
        geocoderExecutor.execute(() -> {
            JSObject result=status("ok");JSArray rows=new JSArray();
            try {
                Geocoder geocoder=new Geocoder(getContext(),Locale.getDefault());
                Double latitude=call.getDouble("latitude"),longitude=call.getDouble("longitude");List<Address> found;
                if(latitude!=null&&longitude!=null&&Math.abs(latitude)<=90&&Math.abs(longitude)<=180)found=geocoder.getFromLocationName(query,8,Math.max(-90,latitude-.2),Math.max(-180,longitude-.2),Math.min(90,latitude+.2),Math.min(180,longitude+.2));
                else found=geocoder.getFromLocationName(query,8);
                if(found!=null)for(Address address:found){JSObject row=new JSObject();row.put("address",address.getAddressLine(0));row.put("name",address.getFeatureName());if(address.hasLatitude())row.put("latitude",address.getLatitude());if(address.hasLongitude())row.put("longitude",address.getLongitude());rows.put(row);}
                result.put("results",rows);
            }catch(Exception ignored){result=status("unavailable");}
            final JSObject value=result;handler.post(()->{if(finished.compareAndSet(false,true))call.resolve(value);});
        });
    }

    @PluginMethod public void requestMicrophone(PluginCall call) {
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) call.resolve(status("ok"));
        else requestPermissionForAlias("microphone", call, "microphonePermission");
    }
    @PermissionCallback private void microphonePermission(PluginCall call) {
        call.resolve(status(ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED ? "ok" : "denied"));
    }

    @PluginMethod public void consumeOpenJournal(PluginCall call) {
        android.content.Intent intent=getActivity().getIntent();boolean requested=intent!=null && intent.getBooleanExtra("openJournal",false);if(requested)intent.removeExtra("openJournal");JSObject result=new JSObject();result.put("requested",requested);call.resolve(result);
    }

    @PluginMethod public void getPreferences(PluginCall call) {
        SharedPreferences prefs = preferences(); JSObject result = new JSObject();
        result.put("privacyLock", prefs.getBoolean("privacy_lock", false));
        result.put("reminderEnabled", prefs.getBoolean("reminder_enabled", false));
        result.put("reminderCustom", prefs.getBoolean("reminder_custom", false));
        result.put("reminderMessage", prefs.getString("reminder_message", ""));
        result.put("reminderHour", prefs.getInt("reminder_hour", 21)); result.put("reminderMinute", prefs.getInt("reminder_minute", 0));
        result.put("appVersion", BuildConfig.VERSION_NAME);
        call.resolve(result);
    }
    @PluginMethod public void authenticate(PluginCall call) {
        KeyguardManager manager = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        if (Build.VERSION.SDK_INT >= 30 && manager.isDeviceSecure()) {
            handler.post(() -> {
                android.hardware.biometrics.BiometricPrompt prompt = new android.hardware.biometrics.BiometricPrompt.Builder(getActivity())
                    .setTitle(UiText.t(getContext(), "解锁岁时")).setSubtitle(UiText.t(getContext(), "使用系统生物识别或设备锁屏密码"))
                    .setAllowedAuthenticators(android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG | android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL).build();
                prompt.authenticate(new android.os.CancellationSignal(), getContext().getMainExecutor(), new android.hardware.biometrics.BiometricPrompt.AuthenticationCallback() {
                    @Override public void onAuthenticationSucceeded(android.hardware.biometrics.BiometricPrompt.AuthenticationResult result) { call.resolve(status("ok")); }
                    @Override public void onAuthenticationError(int code, CharSequence text) { call.resolve(status("cancelled")); }
                });
            });
            return;
        }
        Intent intent = manager.createConfirmDeviceCredentialIntent(UiText.t(getContext(), "解锁岁时"), UiText.t(getContext(), "使用设备锁屏密码验证身份"));
        if (intent == null) { call.resolve(status("not_configured")); return; }
        startActivityForResult(call, intent, "credentialResult");
    }
    @ActivityCallback private void credentialResult(PluginCall call, ActivityResult result) {
        if (call != null) call.resolve(status(result.getResultCode() == Activity.RESULT_OK ? "ok" : "cancelled"));
    }
    @PluginMethod public void setPrivacyLock(PluginCall call) {
        boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        KeyguardManager manager = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        if (enabled && !Boolean.TRUE.equals(call.getBoolean("appOnly", false)) && !manager.isKeyguardSecure()) { call.resolve(status("not_configured")); return; }
        preferences().edit().putBoolean("privacy_lock", enabled).apply();
        getActivity().runOnUiThread(() -> {
            if (enabled) getActivity().getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            else getActivity().getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
        });
        call.resolve(status("ok"));
    }
    @PluginMethod public void setReminder(PluginCall call) {
        if (Boolean.TRUE.equals(call.getBoolean("enabled", false)) && Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationPermission"); return;
        }
        saveReminder(call);
    }
    @PermissionCallback private void notificationPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) { call.resolve(status("denied")); return; }
        saveReminder(call);
    }
    private void saveReminder(PluginCall call) {
        int hour = call.getInt("hour", 21), minute = call.getInt("minute", 0);
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) { call.resolve(status("invalid")); return; }
        preferences().edit().putBoolean("reminder_enabled", Boolean.TRUE.equals(call.getBoolean("enabled", false)))
            .putInt("reminder_hour", hour).putInt("reminder_minute", minute)
            .putBoolean("reminder_custom", Boolean.TRUE.equals(call.getBoolean("custom", preferences().getBoolean("reminder_custom", false))))
            .putString("reminder_message", JournalReminderMessage.normalize(call.getString("message", preferences().getString("reminder_message", "")))).apply();
        JournalReminderReceiver.schedule(getContext()); call.resolve(status("ok"));
    }

    @PluginMethod public void saveDocument(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(call.getString("mime", "application/octet-stream"));
        intent.putExtra(Intent.EXTRA_TITLE, call.getString("name", "Suishi-backup.json"));
        startActivityForResult(call, intent, "documentDestination");
    }
    @ActivityCallback private void documentDestination(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) { call.resolve(status("cancelled")); return; }
        try (java.io.OutputStream stream = getContext().getContentResolver().openOutputStream(result.getData().getData(), "w")) {
            if (stream == null) { call.resolve(status("unavailable")); return; }
            stream.write(android.util.Base64.decode(call.getString("base64", ""), android.util.Base64.DEFAULT));
            call.resolve(status("ok"));
        } catch (Exception ignored) { call.resolve(status("error")); }
    }
    @PluginMethod public void printDocument(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            android.webkit.WebView printView = new android.webkit.WebView(getContext());
            printView.getSettings().setJavaScriptEnabled(false); printView.getSettings().setBlockNetworkLoads(true);
            printView.setWebViewClient(new android.webkit.WebViewClient() {
                @Override public void onPageFinished(android.webkit.WebView view, String url) {
                    android.print.PrintManager manager = (android.print.PrintManager) getContext().getSystemService(Context.PRINT_SERVICE);
                    manager.print(call.getString("name", UiText.t(getContext(), "岁时日记")), view.createPrintDocumentAdapter(UiText.t(getContext(), "岁时")), new android.print.PrintAttributes.Builder().build());
                    call.resolve(status("ok"));
                }
            });
            printView.loadDataWithBaseURL(null, call.getString("html", ""), "text/html", "UTF-8", null);
        });
    }
    @Override protected void handleOnDestroy() {
        geocoderExecutor.shutdownNow(); super.handleOnDestroy();
    }
    @Override protected void handleOnPause() {
        for (java.util.Map.Entry<LocationListener,PendingLocation> entry : locations.entrySet()) {
            PendingLocation value=entry.getValue();
            if(value.finished.compareAndSet(false,true)){value.manager.removeUpdates(entry.getKey());value.call.resolve(status("background"));}
            locations.remove(entry.getKey());
        }
        super.handleOnPause();
    }
}
