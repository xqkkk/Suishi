package com.mycalendar.sync;

import android.content.Context;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.locks.ReentrantLock;
import okhttp3.Call;
import okhttp3.Response;
import okhttp3.ResponseBody;

/** Bounded native usage sync, shared by foreground bridge and OS background work. */
final class UsageCloudSync {
    private static final ReentrantLock LOCK=new ReentrantLock();
    private UsageCloudSync(){}

    static JSONObject sync(Context context,String date,String deviceId)throws Exception{
        return run(context,date,deviceId,false);
    }
    static JSONObject ensureDay(Context context,String date,String deviceId)throws Exception{
        return run(context,date,deviceId,true);
    }
    private static JSONObject run(Context context,String date,String deviceId,boolean readOnly)throws Exception{
        AndroidUsageStore store=AndroidUsageStore.get(context);
        // One flight: Android workers and a foreground request never race an owner upload.
        if(readOnly)LOCK.lockInterruptibly();
        else if(!LOCK.tryLock())return new JSONObject().put("status","syncing").put("message","使用时间正在同步");
        try{
            if(!readOnly)store.collect();JSONObject settings=store.getSettings();
            SyncStore.SyncConfig config=new SyncStore(context).readConfig();
            if(!settings.optBoolean("syncEnabled",true)||!config.isUsable()){
                JSONObject result=new JSONObject().put("status","disabled").put("message",settings.optBoolean("syncEnabled",true)?"请先在菜单中启用坚果云同步":"使用时间云同步已关闭");
                JSONObject state=store.getSyncState();state.put("status",result);store.setSyncState(state);return result;
            }
            String requested=date==null||date.isEmpty()?AndroidUsageTimeline.day(System.currentTimeMillis(),store.timeZone()):date;
            UsageCloudProtocol.Store bridge=new UsageCloudProtocol.Store(){
                public String deviceId(){return store.deviceId();}public String deviceName(){return store.deviceName();}public String timeZone(){return store.timeZone();}
                public JSONArray listDays()throws Exception{return store.listDays();}public JSONObject getShard(String id,String day)throws Exception{return store.getShard(id,day);}
                public void importShard(JSONObject value)throws Exception{store.importShard(value);}public JSONObject getSyncState()throws Exception{return store.getSyncState();}
                public void setSyncState(JSONObject value)throws Exception{store.setSyncState(value);}public void markUploaded(String name,String hash)throws Exception{store.markUploaded(name,hash);}
                public String readSyncBlob(String key)throws Exception{return store.readSyncBlob(key);}public void writeSyncBlob(String key,String body)throws Exception{store.writeSyncBlob(key,body);}
            };
            final String auth="Basic "+Base64.encodeToString((config.username+":"+config.password).getBytes(StandardCharsets.UTF_8),Base64.NO_WRAP);
            UsageCloudProtocol.Transport transport=(method,url,headers,body)->{
                // Recheck opt-out before every request. Already sent requests may finish.
                if(!store.getSettings().optBoolean("syncEnabled",true))throw new Exception("使用时间云同步已关闭");
                SyncStore.SyncConfig live=new SyncStore(context).readConfig();
                if(!live.isUsable()||!live.baseUrl.equals(config.baseUrl)||!live.folder.equals(config.folder)||!live.username.equals(config.username)||!live.password.equals(config.password))throw new Exception("同步设置已改变，请重新同步");
                Map<String,String> h=new LinkedHashMap<>(headers);h.put("Authorization",auth);h.put("User-Agent","ChronicleUsage/1.0");
                Call call=WebDavHttp.newCall(method,url,h,body==null?null:body.getBytes(StandardCharsets.UTF_8),15000,20000,45000);
                try{return executeBounded(call,context,config.baseUrl,config.username);}catch(SyncRequestBudget.Pause pause){throw pause;}catch(java.io.IOException error){throw new SyncRequestBudget.Failure(WebDavHttp.safeError(error),0,!(error instanceof javax.net.ssl.SSLException));}
            };
            UsageCloudProtocol protocol=new UsageCloudProtocol(bridge,transport,config.baseUrl,config.folder,config.username,false);
            JSONObject result=readOnly?protocol.read(requested,deviceId):protocol.run(requested,deviceId);if(!readOnly&&result.optBoolean("pending",false)||result.optInt("pending")>0||result.optString("status").equals("deferred"))UsageSyncWorker.scheduleRetry(context,result.optLong("retryAt",System.currentTimeMillis()+30000));return result;
        }catch(Exception error){
            if(error instanceof InterruptedException){Thread.currentThread().interrupt();error=new SyncRequestBudget.Pause(System.currentTimeMillis()+30000,"batch-limit",0);}
            JSONObject old=store.getSyncState(),result=SyncRequestBudget.outcome(error,old.optJSONObject("status"));old.put("status",result);store.setSyncState(old);if(result.optString("status").equals("deferred")||result.optBoolean("automaticRetry"))UsageSyncWorker.scheduleRetry(context,result.optLong("retryAt"));return result;
        }finally{LOCK.unlock();}
    }

    /** Shared socket pool, strict response cap and no redirects or credential diagnostics. */
    static UsageCloudProtocol.Response executeBounded(Call call)throws Exception{
        return executeBounded(call,null,null,null);
    }
    static UsageCloudProtocol.Response executeBounded(Call call,Context context,String endpoint,String username)throws Exception{
        try(WebDavRequestGate gate=WebDavRequestGate.enter(context,call,username);Response response=call.execute()){
            gate.response(response.code(),response.header("Retry-After"),response.header("Date"));
            String body="";ResponseBody payload=response.body();
            if(payload!=null&&response.code()<300){
                if(payload.contentLength()>UsageCloudProtocol.MAX_BYTES)throw new Exception("使用时间云端响应过大");
                try(InputStream stream=payload.byteStream();ByteArrayOutputStream out=new ByteArrayOutputStream()){
                    byte[] buffer=new byte[8192];int count,total=0;
                    while((count=stream.read(buffer))!=-1){total+=count;if(total>UsageCloudProtocol.MAX_BYTES)throw new Exception("使用时间云端响应过大");out.write(buffer,0,count);}
                    body=new String(out.toByteArray(),StandardCharsets.UTF_8);
                }
            }
            if(payload!=null&&response.code()>=300)body=new String(WebDavHttp.safeErrorBody(payload,response.code()),StandardCharsets.UTF_8);
            WebDavHttp.recordTraffic(context,call,endpoint,username,"usage",response.code(),body,response.header("Date"));
            return new UsageCloudProtocol.Response(response.code(),body,response.header("ETag"),response.header("Retry-After"),response.header("Date"));
        }
    }
}
