package com.mycalendar.sync;

import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import okhttp3.Call;

/** Explicit WebDAV bridge: no platform-method reflection and no WebView CORS fallback. */
@CapacitorPlugin(name = "ChronicleWebDav")
public class ChronicleWebDavPlugin extends Plugin {
    private static final String MEMORY_RETRY="同步数据较大，系统内存暂不足；本机数据已保留，请稍后重试";
    private final ExecutorService executor = Executors.newFixedThreadPool(3);
    private final Set<Call> active = Collections.newSetFromMap(new ConcurrentHashMap<Call, Boolean>());

    @PluginMethod public void request(PluginCall call) {
        final Call networkCall;
        final String trafficEndpoint=call.getString("trafficEndpoint"),trafficUsername=call.getString("trafficUsername"),trafficSource=call.getString("trafficSource");
        final boolean binary = Boolean.TRUE.equals(call.getBoolean("wantBinary", false));
        try {
            Map<String, String> headers = new LinkedHashMap<>();
            JSObject input = call.getObject("headers", new JSObject());
            for (Iterator<String> names = input.keys(); names.hasNext();) {
                String name = names.next(); headers.put(name, input.getString(name));
            }
            String base64 = call.getString("binaryBase64");
            String body = call.getString("body");
            byte[] bytes = base64 != null ? Base64.decode(base64, Base64.DEFAULT)
                : body == null ? null : body.getBytes(StandardCharsets.UTF_8);
            networkCall = WebDavHttp.newCall(call.getString("method", "GET"), call.getString("url"), headers, bytes,
                call.getInt("connectTimeout", 20000), call.getInt("readTimeout", 60000), call.getInt("callTimeout", 90000));
            // OkHttp owns the validated bytes. The saved Capacitor callback
            // does not need another whole body/base64 string until completion.
            call.getData().remove("body");call.getData().remove("binaryBase64");
        } catch (OutOfMemoryError pressure) {
            call.getData().remove("body");call.getData().remove("binaryBase64");call.reject(UiText.t(getContext(),MEMORY_RETRY));return;
        } catch (Exception error) { call.reject(UiText.t(getContext(),WebDavHttp.safeError(error))); return; }
        WebDavRequestGate.foreground();
        active.add(networkCall);
        executor.execute(() -> {
            try {
                WebDavHttp.Result response = WebDavHttp.execute(networkCall,getContext(),trafficEndpoint,trafficUsername,trafficSource);
                JSObject result = new JSObject(), headers = new JSObject();
                for (Map.Entry<String, String> value : response.headers.entrySet()) headers.put(value.getKey(), value.getValue());
                result.put("status", response.status); result.put("headers", headers);
                result.put("trafficRecorded",true);
                result.put("body", binary ? "" : response.text());
                if (binary) result.put("base64", Base64.encodeToString(response.bytes, Base64.NO_WRAP));
                // JSON/base64 now owns the response; do not retain the raw
                // network byte array during Capacitor's callback serialization.
                response=null;
                call.resolve(result);
            } catch (WebDavHttp.DeferredIo waiting) {
                SyncRequestBudget.Pause pause=waiting.pause;call.resolve(new JSObject().put("status",0).put("requestDeferred",true).put("retryAt",pause.retryAt).put("reason",pause.reason).put("httpStatus",pause.httpStatus).put("message",UiText.t(getContext(),pause.getMessage())));
            } catch (OutOfMemoryError pressure) {
                active.remove(networkCall);call.reject(UiText.t(getContext(),MEMORY_RETRY));
            } catch (Exception error) {
                // Passing the original exception would leak URLs/headers through the Capacitor log.
                call.reject(UiText.t(getContext(),WebDavHttp.safeError(error)));
            } finally { active.remove(networkCall); }
        });
    }

    @Override protected void handleOnDestroy() {
        for (Call call : active) call.cancel();
        active.clear(); executor.shutdownNow(); super.handleOnDestroy();
    }
}
