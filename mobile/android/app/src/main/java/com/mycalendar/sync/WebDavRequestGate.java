package com.mycalendar.sync;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.locks.ReentrantLock;
import okhttp3.Call;

/** Foreground JS, usage worker and widgets share one durable local allowance. */
final class WebDavRequestGate implements AutoCloseable {
    private static final ReentrantLock LOCK=new ReentrantLock(true);
    private static volatile long foregroundAt;
    private final SharedPreferences prefs;private final String key;private final JSONObject state;private final boolean held;
    private WebDavRequestGate(SharedPreferences p,String k,JSONObject s,boolean held){prefs=p;key=k;state=s;this.held=held;}
    static void foreground(){foregroundAt=System.currentTimeMillis();}
    static boolean foregroundRecentlyActive(){return System.currentTimeMillis()-foregroundAt<180000&&foregroundAt>0;}
    static WebDavRequestGate enter(Context context,Call call,String username)throws Exception{
        String host=call.request().url().host();if(context==null||username==null||username.isEmpty()||host.equals("localhost")||host.equals("127.0.0.1")||host.equals("::1"))return new WebDavRequestGate(null,null,null,false);
        boolean limited=host.equals("jianguoyun.com")||host.endsWith(".jianguoyun.com");LOCK.lockInterruptibly();
        try{
            byte[] digest=MessageDigest.getInstance("SHA-256").digest((call.request().url().scheme()+"://"+host+":"+call.request().url().port()+'\0'+username).getBytes(StandardCharsets.UTF_8));StringBuilder id=new StringBuilder();for(byte b:digest)id.append(String.format(Locale.ROOT,"%02x",b&255));String key=id.toString();
            SharedPreferences prefs=context.getApplicationContext().getSharedPreferences("chronicle_request_budget",Context.MODE_PRIVATE);JSONObject prior=null;try{prior=new JSONObject(prefs.getString(key,"{}"));}catch(Exception ignored){}
            long now=System.currentTimeMillis();JSONObject state=SyncRequestBudget.normalize(prior,now);long wait=SyncRequestBudget.admit(state,now,limited,"PROPFIND".equalsIgnoreCase(call.request().method()));if(wait>0)Thread.sleep(wait);SyncRequestBudget.reserve(state,System.currentTimeMillis(),limited);
            if(!prefs.edit().putString(key,state.toString()).commit())throw new Exception("同步请求计划未能保存，本机内容已保留");return new WebDavRequestGate(prefs,key,state,true);
        }catch(Exception error){LOCK.unlock();throw error;}
    }
    void response(int status,String retryAfter,String date)throws Exception{if(!held)return;SyncRequestBudget.Pause pause=SyncRequestBudget.observe(state,status,retryAfter,date,System.currentTimeMillis());if(!prefs.edit().putString(key,state.toString()).commit())throw new Exception("同步请求计划未能保存，本机内容已保留");if(pause!=null)throw pause;}
    @Override public void close(){if(held)LOCK.unlock();}
}
