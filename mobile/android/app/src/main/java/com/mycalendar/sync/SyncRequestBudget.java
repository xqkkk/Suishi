package com.mycalendar.sync;

import org.json.*;
import java.text.SimpleDateFormat;
import java.util.*;

/** Pure admission rules, shared by every native cloud entry point. */
final class SyncRequestBudget {
    static final long WINDOW=1800000,SPACING=600;
    static final int LIMIT=180;
    /** 定时检查（PROPFIND）最多占用的名额；其余留给真正的上传和下载。与 shared/sync-request-budget.js 一致。 */
    static final int POLL_LIMIT=130;
    static final class Pause extends Exception {
        final long retryAt;final String reason;final int httpStatus;
        Pause(long retryAt,String reason,int status){super(message(retryAt,reason));this.retryAt=retryAt;this.reason=reason;httpStatus=status;}
    }
    static final class Failure extends Exception{final int httpStatus;final boolean retryable;Failure(String message,int status,boolean retryable){super(message);httpStatus=status;this.retryable=retryable;}}
    static String message(long retryAt,String reason){if(reason.equals("network-offline"))return "当前离线，使用记录已保存在本机，联网后自动继续";long minutes=Math.max(1,(retryAt-System.currentTimeMillis()+59999)/60000);if(reason.equals("rate-limit"))return "同步请求较多，约 "+minutes+" 分钟后自动继续";if(reason.equals("service-busy"))return "同步服务暂忙，约 "+minutes+" 分钟后自动继续";if(reason.equals("request-budget"))return "本机内容已保留，约 "+minutes+" 分钟后继续下一批同步";return "正在分批同步，稍后自动继续";}
    static JSONObject normalize(JSONObject input,long now)throws Exception{
        JSONObject source=input==null?new JSONObject():input,result=new JSONObject();JSONArray times=new JSONArray(),raw=source.optJSONArray("requests");
        if(raw!=null)for(int i=Math.max(0,raw.length()-LIMIT);i<raw.length();i++){long at=raw.optLong(i);if(at>now-WINDOW&&at<=now+WINDOW)times.put(at);}
        return result.put("requests",times).put("nextAt",Math.min(source.optLong("nextAt"),now+SPACING)).put("blockedUntil",Math.min(source.optLong("blockedUntil"),now+86400000)).put("strikes",Math.min(8,Math.max(0,source.optInt("strikes")))).put("reason",source.optString("reason")).put("httpStatus",source.optInt("httpStatus"));
    }
    static long admit(JSONObject state,long now,boolean limited)throws Exception{return admit(state,now,limited,false);}
    static long admit(JSONObject state,long now,boolean limited,boolean poll)throws Exception{
        if(state.optLong("blockedUntil")>now)throw new Pause(state.getLong("blockedUntil"),state.optString("reason"),state.optInt("httpStatus"));
        JSONArray times=state.getJSONArray("requests");if(limited&&times.length()>=LIMIT)throw new Pause(times.getLong(0)+WINDOW+1000,"request-budget",0);
        if(limited&&poll&&times.length()>=POLL_LIMIT)throw new Pause(times.getLong(times.length()-POLL_LIMIT)+WINDOW+1000,"request-budget",0);
        return limited?Math.max(0,state.optLong("nextAt")-now):0;
    }
    static void reserve(JSONObject state,long now,boolean limited)throws Exception{if(limited)state.getJSONArray("requests").put(now);state.put("nextAt",now+(limited?SPACING:0));}
    static long retryAfter(String value,String serverDate,long now){
        if(value==null||value.trim().isEmpty())return 0;try{if(value.trim().matches("[0-9]+"))return now+Math.max(1000,Math.min(86400000,Math.min(86400,Long.parseLong(value.trim()))*1000));SimpleDateFormat parser=new SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz",Locale.US);parser.setLenient(false);long target=parser.parse(value.trim()).getTime(),base=serverDate==null?now:parser.parse(serverDate).getTime();return now+Math.max(1000,Math.min(86400000,target-base));}catch(Exception ignored){return 0;}
    }
    static Pause observe(JSONObject state,int status,String retry,String serverDate,long now)throws Exception{
        if(status==429||status==503){int strikes=state.optInt("strikes")+1;String reason=status==429?"rate-limit":"service-busy";long delay=Math.min(WINDOW,(status==429?300000:60000)*(1L<<Math.min(5,strikes-1)));long instructed=retryAfter(retry,serverDate,now),until=instructed>0?instructed:now+delay;state.put("strikes",strikes).put("reason",reason).put("httpStatus",status).put("blockedUntil",until);return new Pause(until,reason,status);}
        if(status>=200&&status<300)state.put("strikes",0).put("blockedUntil",0).put("reason","").put("httpStatus",0);return null;
    }
    static String safeMessage(Exception error){if(error instanceof JSONException)return "使用时间同步文件格式无效，记录已保留在本机";String text=error.getMessage();return text!=null&&text.matches("[\\p{IsHan}，。：、；（）A-Za-z0-9 _-]{1,200}")?text:"使用时间同步未完成，记录已保留在本机";}
    static JSONObject outcome(Exception error,JSONObject previous)throws Exception{
        long now=System.currentTimeMillis();JSONObject result=new JSONObject().put("status",error instanceof Pause?"deferred":"error").put("pending",true).put("at",now).put("message",safeMessage(error)).put("lastSyncedAt",previous==null?0:previous.optLong("lastSyncedAt"));
        if(error instanceof Pause){Pause p=(Pause)error;result.put("retryAt",p.retryAt).put("reason",p.reason).put("httpStatus",p.httpStatus);}else{boolean retryable=error instanceof Failure&&((Failure)error).retryable;result.put("retryAt",retryable?now+60000:0).put("automaticRetry",retryable);if(error instanceof Failure)result.put("httpStatus",((Failure)error).httpStatus);}return result;
    }
}
