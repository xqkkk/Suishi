package com.mycalendar.sync;

import android.content.Intent;
import android.net.Uri;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Explicit Usage Access opt-in. No accessibility service or permanent foreground service. */
@CapacitorPlugin(name="ChronicleUsage")
public final class AndroidUsagePlugin extends Plugin {
    private final ExecutorService executor=Executors.newSingleThreadExecutor();
    private final ExecutorService network=Executors.newSingleThreadExecutor();
    private final ExecutorService iconExecutor=new java.util.concurrent.ThreadPoolExecutor(1,1,0L,java.util.concurrent.TimeUnit.MILLISECONDS,new java.util.concurrent.ArrayBlockingQueue<>(4));
    private AndroidUsageIcons appIcons;
    private interface Operation { JSONObject run()throws Exception; }
    // 交给界面的说明按界面语言显示（UiText）；存下的同步状态保持原样，只改发出去的这份副本。
    private void run(PluginCall call,Operation operation){run(call,operation,false);}
    private void run(PluginCall call,Operation operation,boolean status){executor.execute(()->{try{JSObject result=new JSObject(operation.run().toString());if(status)UiText.localizeStatus(getContext(),result);call.resolve(result);}catch(Exception error){call.reject(UiText.t(getContext(),"使用时间操作未完成："+safeMessage(error)));}});}
    private void runNetwork(PluginCall call,Operation operation){network.execute(()->{try{call.resolve(localized(operation.run()));}catch(Exception error){try{call.resolve(localized(SyncRequestBudget.outcome(error,store().getSyncState().optJSONObject("status"))));}catch(Exception ignored){call.reject(UiText.t(getContext(),"使用时间同步未完成："+safeMessage(error)));}}});}
    private JSObject localized(JSONObject value)throws Exception{JSObject result=new JSObject(value.toString());UiText.localizeStatus(getContext(),result);return result;}
    private static String safeMessage(Exception error){return SyncRequestBudget.safeMessage(error);}
    private AndroidUsageStore store()throws Exception{return AndroidUsageStore.get(getContext());}
    @Override public void load(){appIcons=new AndroidUsageIcons(getContext());executor.execute(()->{try{store().collect();UsageSyncWorker.scheduleIfNeeded(getContext());UsageSyncWorker.resumeIfDue(getContext());}catch(Exception ignored){}});}
    @Override protected void handleOnResume(){executor.execute(()->{try{store().collect();UsageSyncWorker.scheduleIfNeeded(getContext());UsageSyncWorker.resumeIfDue(getContext());}catch(Exception ignored){}});}
    @PluginMethod public void status(PluginCall call){run(call,()->store().status(),true);}
    @PluginMethod public void getSettings(PluginCall call){run(call,()->store().getSettings());}
    @PluginMethod public void setSettings(PluginCall call){run(call,()->{JSONObject result=store().setSettings(call.getData());UsageSyncWorker.scheduleIfNeeded(getContext());return result;});}
    @PluginMethod public void collect(PluginCall call){run(call,()->store().collect(),true);}
    @PluginMethod public void query(PluginCall call){run(call,()->{if(System.currentTimeMillis()-store().status().optLong("lastCollectedAt")>30000)store().collect();JSONObject value=store().query(call.getString("date"),call.getString("deviceId"));if(appIcons!=null)appIcons.remember(value);return value;});}
    @PluginMethod public void icons(PluginCall call){
        try{iconExecutor.execute(()->{try{call.resolve(new JSObject(appIcons==null?"{\"icons\":{}}":appIcons.icons(call.getData()).toString()));}catch(Exception ignored){call.resolve(new JSObject().put("icons",new JSObject()));}});}
        catch(java.util.concurrent.RejectedExecutionException stopped){call.resolve(new JSObject().put("icons",new JSObject()));}
    }
    @PluginMethod public void devices(PluginCall call){run(call,()->new JSONObject().put("devices",store().devices()));}
    @PluginMethod public void listDays(PluginCall call){run(call,()->new JSONObject().put("days",store().listDays()));}
    @PluginMethod public void getShard(PluginCall call){run(call,()->store().getShard(call.getString("deviceId"),call.getString("date")));}
    @PluginMethod public void importShard(PluginCall call){run(call,()->store().importShard(call.getObject("shard")));}
    @PluginMethod public void markUploaded(PluginCall call){run(call,()->{store().markUploaded(call.getString("filename"),call.getString("hash"));return new JSONObject().put("ok",true);});}
    @PluginMethod public void getSyncState(PluginCall call){run(call,()->store().getSyncState());}
    @PluginMethod public void setSyncState(PluginCall call){run(call,()->{store().setSyncState(call.getObject("state"));return new JSONObject().put("ok",true);});}
    @PluginMethod public void ensureDay(PluginCall call){runNetwork(call,()->UsageCloudSync.ensureDay(getContext(),call.getString("date"),call.getString("deviceId")));}
    @PluginMethod public void syncNow(PluginCall call){runNetwork(call,()->UsageCloudSync.sync(getContext(),call.getString("date"),call.getString("deviceId")));}
    @PluginMethod public void openUsageAccessSettings(PluginCall call){getActivity().runOnUiThread(()->{try{Intent intent=new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).setData(Uri.parse("package:"+getContext().getPackageName()));if(intent.resolveActivity(getContext().getPackageManager())==null)intent=new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS);getActivity().startActivity(intent);call.resolve(new JSObject().put("opened",true));}catch(Exception error){call.reject(UiText.t(getContext(),"请在系统设置中搜索使用情况访问权限，并开启岁时"));}});}
    @Override protected void handleOnDestroy(){executor.shutdown();network.shutdownNow();iconExecutor.shutdown();if(appIcons!=null)appIcons.close();super.handleOnDestroy();}
}
