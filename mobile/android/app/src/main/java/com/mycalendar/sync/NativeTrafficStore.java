package com.mycalendar.sync;

import android.content.Context;
import android.util.AtomicFile;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;
import java.util.TimeZone;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import okhttp3.HttpUrl;

/** Local confirmed PUT payloads, not the provider's account-wide bill. */
final class NativeTrafficStore {
    private static final Object LOCK=new Object();
    private static final java.util.Map<String,String> ERRORS=new java.util.HashMap<>();
    private static final Pattern QUOTA=Pattern.compile("The upstream traffic rate is exhausted\\. The free rate is (\\d+) while you want to consume (\\d+)\\.?",Pattern.CASE_INSENSITIVE);
    private static final long MAX_SAFE=9007199254740991L;
    private static final String[] ACCOUNT_AMOUNTS={"uploadUsed","downloadUsed","uploadLimit","downloadLimit"};
    private NativeTrafficStore(){}
    static String scope(String endpoint,String username)throws Exception{
        if(username==null||username.trim().isEmpty()||username.contains("\r")||username.contains("\n"))throw new IllegalArgumentException("Missing traffic account");
        HttpUrl url=HttpUrl.parse(endpoint==null?"":endpoint.trim());if(url==null)throw new IllegalArgumentException("Invalid traffic endpoint");
        String host=url.host().contains(":")?"["+url.host()+"]":url.host();
        String port=url.port()==HttpUrl.defaultPort(url.scheme())?"":":"+url.port();
        String normalized=url.scheme()+"://"+host+port+url.encodedPath().replaceAll("/+$","");
        byte[] hash=MessageDigest.getInstance("SHA-256").digest((normalized+"\n"+(username==null?"":username.trim())).getBytes(StandardCharsets.UTF_8));
        StringBuilder out=new StringBuilder();for(byte value:hash)out.append(String.format(Locale.ROOT,"%02x",value&255));return out.toString();
    }
    private static AtomicFile file(Context context,String scope){File directory=new File(context.getFilesDir(),"sync-traffic-v1");if(!directory.exists()&&!directory.mkdirs())throw new IllegalStateException("Cannot create traffic directory");return new AtomicFile(new File(directory,scope+".json"));}
    private static JSONObject tally()throws Exception{JSONObject sources=new JSONObject();for(String source:new String[]{"calendar","memo","usage","media","widget","other"})sources.put(source,new JSONObject().put("bytes",0L).put("requests",0L));return new JSONObject().put("bytes",0L).put("requests",0L).put("sources",sources);}
    private static JSONObject emptyAccount()throws Exception{
        JSONObject value=new JSONObject().put("plan","unknown").put("planTentative",true).put("serverTimeKnown",false);
        for(String key:new String[]{"planSource","planObservedAt","nextResetDate","resetSource","resetObservedAt","remainingResetDate","limitBytes","remainingBytes","requiredBytes","capturedAt","observedAt","source","uploadUsedResetDate","downloadUsedResetDate","displaySnapshot","displaySnapshotObservedAt"})value.put(key,JSONObject.NULL);
        for(String prefix:ACCOUNT_AMOUNTS)value.put(prefix+"Bytes",JSONObject.NULL).put(prefix+"Source",JSONObject.NULL).put(prefix+"ObservedAt",JSONObject.NULL);return value;
    }
    private static JSONObject empty(String scope,long now)throws Exception{return new JSONObject().put("version",1).put("scope",scope).put("startedAt",now).put("updatedAt",now).put("days",new JSONObject()).put("totals",tally()).put("account",emptyAccount()).put("trackingError",JSONObject.NULL);}
    private static JSONObject load(Context context,String scope,long now)throws Exception{
        AtomicFile input=file(context,scope);if(!input.getBaseFile().exists())return empty(scope,now);
        if(input.getBaseFile().length()>256*1024)throw new IllegalStateException("Traffic archive exceeds safe limit");
        JSONObject value=new JSONObject(WidgetSyncSupport.readText(input.openRead(),input.getBaseFile().length()));
        if(value.optInt("version")!=1||!scope.equals(value.optString("scope"))||!validNumber(value.opt("startedAt"))||!validNumber(value.opt("updatedAt"))||value.optJSONObject("days")==null||value.optJSONObject("account")==null||!validTally(value.optJSONObject("totals")))throw new IllegalStateException("Invalid traffic archive");
        JSONObject days=value.getJSONObject("days");if(days.length()>400)throw new IllegalStateException("Too many traffic days");java.util.Iterator<String> names=days.keys();while(names.hasNext()){String date=names.next();if(!date.matches("\\d{4}-\\d{2}-\\d{2}")||!validTally(days.optJSONObject(date)))throw new IllegalStateException("Invalid traffic day");}
        JSONObject account=value.getJSONObject("account");for(String field:new String[]{"limitBytes","remainingBytes","requiredBytes","capturedAt","observedAt","planObservedAt","resetObservedAt","displaySnapshotObservedAt"})checkAmount(account,field);
        if(account.has("displaySnapshot")&&!account.isNull("displaySnapshot"))validateDisplaySnapshot(account.get("displaySnapshot"));
        for(String prefix:ACCOUNT_AMOUNTS){checkAmount(account,prefix+"Bytes");checkAmount(account,prefix+"ObservedAt");}
        for(String field:new String[]{"nextResetDate","remainingResetDate","uploadUsedResetDate","downloadUsedResetDate"})if(account.has(field)&&!account.isNull(field)&&!validResetDate(account.opt(field)))throw new IllegalStateException("Invalid quota reset date");return value;
    }
    private static void save(Context context,String scope,JSONObject value)throws Exception{
        AtomicFile target=file(context,scope);FileOutputStream stream=null;try{stream=target.startWrite();stream.write(value.toString().getBytes(StandardCharsets.UTF_8));target.finishWrite(stream);}catch(Exception error){if(stream!=null)target.failWrite(stream);throw error;}
    }
    static JSONObject read(Context context,String endpoint,String username)throws Exception{
        String key=scope(endpoint,username);synchronized(LOCK){try{JSONObject value=load(context,key,System.currentTimeMillis());if(!file(context,key).getBaseFile().exists())save(context,key,value);if(ERRORS.containsKey(key))value.put("trackingError",ERRORS.get(key));return value;}catch(Exception error){return empty(key,System.currentTimeMillis()).put("totals",JSONObject.NULL).put("startedAt",JSONObject.NULL).put("trackingError","已有流量统计暂不可读取；历史用量未知");}}
    }
    private static boolean validNumber(Object value){return value instanceof Number&&Double.isFinite(((Number)value).doubleValue())&&((Number)value).doubleValue()>=0&&((Number)value).doubleValue()<=MAX_SAFE&&((Number)value).doubleValue()==((Number)value).longValue();}
    private static void checkAmount(JSONObject value,String key)throws Exception{if(value.has(key)&&!value.isNull(key)&&!validNumber(value.opt(key)))throw new IllegalArgumentException("Invalid account amount");}
    private static boolean validResetDate(Object value){if(!(value instanceof String)||!((String)value).matches("\\d{4}-\\d{2}-\\d{2}"))return false;try{String[] parts=((String)value).split("-");int year=Integer.parseInt(parts[0]),month=Integer.parseInt(parts[1]),day=Integer.parseInt(parts[2]);if(month<1||month>12)return false;int[] days={31,28,31,30,31,30,31,31,30,31,30,31};if(year%4==0&&(year%100!=0||year%400==0))days[1]=29;return day>=1&&day<=days[month-1];}catch(Exception error){return false;}}
    private static JSONObject validateDisplaySnapshot(Object raw)throws Exception{
        if(!(raw instanceof JSONObject))throw new IllegalArgumentException("Invalid screenshot observation");JSONObject value=(JSONObject)raw;
        String[] fields={"source","observedAt","observedDate","uploadUsed","uploadLimit","uploadRemaining","downloadUsed","downloadLimit","downloadRemaining","resetInDays","estimatedResetDate"};
        if(value.length()!=fields.length)throw new IllegalArgumentException("Unexpected screenshot fields");for(String key:fields)if(!value.has(key))throw new IllegalArgumentException("Missing screenshot field");
        if(!"account-screenshot".equals(value.opt("source"))||!validNumber(value.opt("observedAt"))||!validResetDate(value.opt("observedDate"))||!validResetDate(value.opt("estimatedResetDate"))||!validNumber(value.opt("resetInDays"))||value.getLong("resetInDays")>366)throw new IllegalArgumentException("Invalid screenshot metadata");
        for(String key:new String[]{"uploadUsed","uploadLimit","uploadRemaining","downloadUsed","downloadLimit","downloadRemaining"}){Object text=value.get(key);if(!(text instanceof String)||((String)text).length()>40||!((String)text).matches("(?i)\\d{1,12}(?:\\.\\d{1,12})? *(?:B|KB|MB|GB|TB)"))throw new IllegalArgumentException("Invalid screenshot reading");}
        String[] date=value.getString("observedDate").split("-");int y=Integer.parseInt(date[0]),m=Integer.parseInt(date[1]),d=Integer.parseInt(date[2]);
        for(int count=value.getInt("resetInDays");count>0;count--){int[] lengths={31,28,31,30,31,30,31,31,30,31,30,31};if(y%4==0&&(y%100!=0||y%400==0))lengths[1]=29;if(++d>lengths[m-1]){d=1;if(++m>12){m=1;y++;}}}
        if(!String.format(Locale.ROOT,"%04d-%02d-%02d",y,m,d).equals(value.getString("estimatedResetDate")))throw new IllegalArgumentException("Screenshot estimate mismatch");
        return new JSONObject(value.toString());
    }
    private static boolean validTally(JSONObject value){if(value==null||!validNumber(value.opt("bytes"))||!validNumber(value.opt("requests"))||value.optJSONObject("sources")==null)return false;JSONObject sources=value.optJSONObject("sources");for(String key:new String[]{"calendar","memo","usage","media","widget","other"}){JSONObject source=sources.optJSONObject(key);if(source==null||!validNumber(source.opt("bytes"))||!validNumber(source.opt("requests")))return false;}return true;}
    static JSONObject calibrate(Context context,String endpoint,String username,JSONObject input)throws Exception{
        String key=scope(endpoint,username);synchronized(LOCK){JSONObject result=load(context,key,System.currentTimeMillis()),account=result.getJSONObject("account");
            long now=System.currentTimeMillis();
            if(input.has("plan")||input.has("planTentative")){
                String plan=input.has("plan")?input.getString("plan"):account.optString("plan","unknown");if(!java.util.Arrays.asList("unknown","free","unlimited").contains(plan))throw new IllegalArgumentException("Invalid plan");
                if(input.has("planTentative")&&!(input.opt("planTentative") instanceof Boolean))throw new IllegalArgumentException("Invalid plan source");boolean tentative=input.optBoolean("planTentative",true);
                account.put("plan",plan).put("planTentative",tentative).put("planSource",tentative?"user-tentative":"manual-account").put("planObservedAt",now);
            }
            if(input.has("nextResetDate")){Object date=input.get("nextResetDate");if(date!=JSONObject.NULL&&!validResetDate(date))throw new IllegalArgumentException("Invalid quota reset date");account.put("nextResetDate",date).put("resetSource","manual-account").put("resetObservedAt",now);}
            for(String prefix:ACCOUNT_AMOUNTS){String field=prefix+"Bytes";if(!input.has(field))continue;checkAmount(input,field);account.put(field,input.get(field)).put(prefix+"Source","manual-account").put(prefix+"ObservedAt",now);if(prefix.endsWith("Used"))account.put(prefix+"ResetDate",account.has("nextResetDate")?account.get("nextResetDate"):JSONObject.NULL);}
            if(input.has("limitBytes")){checkAmount(input,"limitBytes");account.put("limitBytes",input.get("limitBytes"));}
            if(input.has("remainingBytes")){
                checkAmount(input,"remainingBytes");account.put("remainingBytes",input.get("remainingBytes")).put("requiredBytes",JSONObject.NULL).put("capturedAt",now).put("observedAt",now).put("source","manual").put("serverTimeKnown",false).put("remainingResetDate",account.has("nextResetDate")?account.get("nextResetDate"):JSONObject.NULL);
            }
            if(input.has("displaySnapshot")){Object snapshot=input.get("displaySnapshot");if(snapshot==JSONObject.NULL)account.put("displaySnapshot",JSONObject.NULL).put("displaySnapshotObservedAt",now);else{JSONObject checked=validateDisplaySnapshot(snapshot);account.put("displaySnapshot",checked).put("displaySnapshotObservedAt",checked.getLong("observedAt"));}}
            result.put("updatedAt",now);if(ERRORS.containsKey(key))result.put("trackingError",ERRORS.get(key));save(context,key,result);return result;
        }
    }
    static String safeQuota(String body){
        if(body==null)return "";Matcher matcher=QUOTA.matcher(body.length()>16384?body.substring(0,16384):body);if(!matcher.find())return "";
        try{long remaining=Long.parseLong(matcher.group(1)),required=Long.parseLong(matcher.group(2));if(remaining<0||required<=remaining||required>MAX_SAFE)return "";return "The upstream traffic rate is exhausted. The free rate is "+remaining+" while you want to consume "+required;}catch(NumberFormatException error){return "";}
    }
    static String category(String url,String preferred){
        if(java.util.Arrays.asList("calendar","memo","usage","media","widget","other").contains(preferred))return preferred;
        String path="";try{HttpUrl parsed=HttpUrl.parse(url);if(parsed!=null)path=parsed.encodedPath().toLowerCase(Locale.ROOT);}catch(Exception ignored){}
        if(path.contains("/usage-v1/"))return "usage";if(path.contains("/memos-v1/"))return "memo";
        if(path.contains("/images/")||path.contains("/media/")||path.contains("/attachments/"))return "media";
        return path.endsWith(".json")?"calendar":"other";
    }
    static void record(Context context,String endpoint,String username,String source,long bytes,int status,String errorBody,String dateHeader){
        record(context,endpoint,username,source,bytes,status,errorBody,dateHeader,System.currentTimeMillis());
    }
    static void record(Context context,String endpoint,String username,String source,long bytes,int status,String errorBody,String dateHeader,long requestStartedAt){
        if(context==null)return;String key=null;
        try{key=scope(endpoint,username);String quota=status==403?safeQuota(errorBody):"";if(!(status>=200&&status<300)&&quota.isEmpty())return;
            synchronized(LOCK){long now=System.currentTimeMillis();JSONObject report=load(context,key,now);
                if(status>=200&&status<300){
                    if(bytes<0||bytes>MAX_SAFE)return;SimpleDateFormat format=new SimpleDateFormat("yyyy-MM-dd",Locale.ROOT);format.setTimeZone(TimeZone.getTimeZone("UTC"));String date=format.format(new Date(now));
                    JSONObject days=report.getJSONObject("days"),day=days.optJSONObject(date);if(day==null){day=tally();days.put(date,day);}
                    JSONObject sources=day.getJSONObject("sources"),part=sources.optJSONObject(source);if(part==null){part=new JSONObject().put("bytes",0L).put("requests",0L);sources.put(source,part);}
                    long total=day.getLong("bytes")+bytes,subtotal=part.getLong("bytes")+bytes;if(total>MAX_SAFE||subtotal>MAX_SAFE)throw new IllegalStateException("Traffic counter overflow");
                    day.put("bytes",total).put("requests",day.getLong("requests")+1);part.put("bytes",subtotal).put("requests",part.getLong("requests")+1);
                    JSONObject lifetime=report.getJSONObject("totals"),bySource=lifetime.getJSONObject("sources"),sourceTotal=bySource.optJSONObject(source);if(sourceTotal==null){sourceTotal=new JSONObject().put("bytes",0L).put("requests",0L);bySource.put(source,sourceTotal);}
                    if(lifetime.getLong("bytes")>MAX_SAFE-bytes||sourceTotal.getLong("bytes")>MAX_SAFE-bytes)throw new IllegalStateException("Traffic counter overflow");
                    lifetime.put("bytes",lifetime.getLong("bytes")+bytes).put("requests",lifetime.getLong("requests")+1);sourceTotal.put("bytes",sourceTotal.getLong("bytes")+bytes).put("requests",sourceTotal.getLong("requests")+1);
                    java.util.List<String> dates=new java.util.ArrayList<>();java.util.Iterator<String> keys=days.keys();while(keys.hasNext())dates.add(keys.next());java.util.Collections.sort(dates);for(int i=0;i<dates.size()-400;i++)days.remove(dates.get(i));
                }else{
                    Matcher match=QUOTA.matcher(quota);if(!match.find())return;long captured=now;boolean known=false;
                    if(dateHeader!=null)try{SimpleDateFormat format=new SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz",Locale.US);format.setLenient(false);Date parsed=format.parse(dateHeader);if(parsed!=null){captured=parsed.getTime();known=true;}}catch(Exception ignored){}
                    JSONObject account=report.getJSONObject("account");
                    if("manual".equals(account.optString("source"))&&requestStartedAt<account.optLong("observedAt",0))return;
                    if("server-403".equals(account.optString("source"))&&known&&account.optBoolean("serverTimeKnown")&&captured<account.optLong("capturedAt",0))return;
                    account.put("remainingBytes",Long.parseLong(match.group(1))).put("requiredBytes",Long.parseLong(match.group(2))).put("capturedAt",captured).put("observedAt",now).put("source","server-403").put("serverTimeKnown",known).put("remainingResetDate",account.has("nextResetDate")?account.get("nextResetDate"):JSONObject.NULL);
                }
                report.put("updatedAt",now);if(ERRORS.containsKey(key))report.put("trackingError",ERRORS.get(key));save(context,key,report);
            }
        }catch(Exception|OutOfMemoryError error){if(key!=null)synchronized(LOCK){try{if(ERRORS.size()>32)ERRORS.clear();ERRORS.put(key,"流量统计保存失败，请刷新统计");}catch(OutOfMemoryError ignored){/* Accounting never changes an acknowledged upload result. */}}}
    }
}
