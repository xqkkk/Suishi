package com.mycalendar.sync;

import android.app.AppOpsManager;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.os.Build;
import android.os.Process;
import android.os.SystemClock;
import android.os.UserManager;
import android.util.AtomicFile;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import java.util.UUID;

/** A bounded, serial, daily usage store shared by Capacitor and background work. */
public final class AndroidUsageStore {
    private static AndroidUsageStore singleton;
    public static synchronized AndroidUsageStore get(Context context) throws Exception {
        if(singleton==null)singleton=new AndroidUsageStore(context.getApplicationContext());return singleton;
    }
    private static final long MAX_BACKFILL=7*24*3600000L;
    private static final int MAX_BYTES=24*1024*1024;
    private final Context context; private final File folder;
    private JSONObject index,capture;
    private final LinkedHashMap<String,JSONObject> cache=new LinkedHashMap<>(8,.75f,true);
    private final LinkedHashMap<String,String> labels=new LinkedHashMap<>(64,.75f,true);
    private AndroidUsageStore(Context context) throws Exception {
        this.context=context;folder=new File(context.getFilesDir(),"chronicle-usage-v1");if(!folder.isDirectory()&&!folder.mkdirs())throw new Exception("无法建立使用时间存储");
        index=read("index.json");if(index==null)index=new JSONObject().put("version",1).put("days",new JSONObject()).put("sync",new JSONObject());
        if(index.optInt("version")!=1||index.optJSONObject("days")==null||index.optJSONObject("sync")==null)throw new Exception("使用时间索引无效，原文件已保留");
        capture=read("capture.json");if(capture==null){capture=new JSONObject().put("version",1).put("deviceId","android-"+UUID.randomUUID()).put("settings",defaultSettings());write("capture.json",capture);}
        if(!safeId(capture.optString("deviceId"))||capture.optJSONObject("settings")==null)throw new Exception("使用时间采集配置无效，原文件已保留");
        // Reconstruct metadata after a day was committed but the index write was interrupted.
        File[] files=folder.listFiles();if(files!=null)for(File file:files)if(file.getName().matches("day-[A-Za-z0-9_-]+-\\d{4}-\\d{2}-\\d{2}\\.json")){
            JSONObject prior=index.getJSONObject("days").optJSONObject(file.getName());
            if(prior==null||prior.optLong("fileSize",-1)!=file.length()||prior.optLong("mtimeMs",-1)!=file.lastModified()){
                JSONObject shard=normalizeShard(read(file.getName()));setMetadata(file.getName(),shard,sha256(shard.toString()),prior);
            }
        }write("index.json",index);
    }
    private static JSONObject defaultSettings() throws Exception{return new JSONObject().put("enabled",true).put("recordApplications",true).put("recordScreenState",true).put("syncEnabled",true).put("recordTitles",false);}
    public synchronized String deviceId(){return capture.optString("deviceId");}
    public synchronized String deviceName(){return DeviceNames.display(context);}
    public synchronized String timeZone(){return TimeZone.getDefault().getID();}
    public synchronized boolean hasPermission(){
        AppOpsManager ops=(AppOpsManager)context.getSystemService(Context.APP_OPS_SERVICE);if(ops==null)return false;
        try{return ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS,Process.myUid(),context.getPackageName())==AppOpsManager.MODE_ALLOWED;}catch(RuntimeException ignored){return false;}
    }
    public synchronized JSONObject getSettings() throws Exception{return clone(capture.getJSONObject("settings"));}
    public synchronized JSONObject setSettings(JSONObject value) throws Exception {
        collect();JSONObject settings=capture.getJSONObject("settings");boolean oldEnabled=settings.optBoolean("enabled",true);
        boolean oldApps=settings.optBoolean("recordApplications",true),oldScreen=settings.optBoolean("recordScreenState",true);
        for(String key:new String[]{"enabled","recordApplications","recordScreenState","syncEnabled"})if(value.has(key))settings.put(key,value.getBoolean(key));settings.put("recordTitles",false);
        if(oldEnabled!=settings.getBoolean("enabled")||oldApps!=settings.getBoolean("recordApplications")||oldScreen!=settings.getBoolean("recordScreenState")){
            long now=System.currentTimeMillis();capture.put("cursor",now).put("checkpoint",settings.optBoolean("enabled",true)&&hasPermission()?initialAt(now,settings):AndroidUsageTimeline.initial(now,timeZone(),"settings-change"));
        }
        write("capture.json",capture);return getSettings();
    }
    public synchronized JSONObject status() throws Exception {
        boolean permission=hasPermission(),enabled=capture.getJSONObject("settings").optBoolean("enabled",true);
        String state=!enabled?"paused":!permission?"permission-required":capture.optString("captureState","ready");
        JSONObject out=new JSONObject().put("platform","android").put("captureSupported",true).put("enabled",enabled).put("permission",permission?"granted":"denied")
            .put("captureState",state).put("deviceId",deviceId()).put("deviceName",deviceName()).put("timeZone",timeZone()).put("settings",getSettings())
            .put("startedAt",capture.optLong("startedAt",0)).put("lastCollectedAt",capture.optLong("lastCollectedAt",0)).put("collectedThrough",capture.optLong("cursor",0))
            .put("titleSupported",false).put("idleSupported",false).put("screenStateSupported",Build.VERSION.SDK_INT>=28)
            .put("sync",clone(index.getJSONObject("sync").optJSONObject("status") == null ? new JSONObject().put("status","idle") : index.getJSONObject("sync").getJSONObject("status")));
        if(capture.has("error"))out.put("error",capture.getString("error"));return out;
    }
    public synchronized JSONObject collect() throws Exception {
        long now=System.currentTimeMillis();JSONObject settings=capture.getJSONObject("settings");long cursor=capture.optLong("cursor",0);
        boolean permission=hasPermission(),enabled=settings.optBoolean("enabled",true);
        if(!permission||!enabled){
            if(capture.has("startedAt")&&cursor>0&&now>cursor)addGap(cursor,now,enabled?"unknown":"paused",enabled?"permission-unavailable":"recording-paused",capture.optString("timeZone",timeZone()));
            capture.put("cursor",now).put("permissionGranted",permission).put("captureState",!enabled?"paused":"permission-required");capture.remove("checkpoint");capture.remove("error");commitCapture(now);return status();
        }
        UserManager user=(UserManager)context.getSystemService(Context.USER_SERVICE);
        if(Build.VERSION.SDK_INT>=24&&user!=null&&!user.isUserUnlocked()){capture.put("captureState","waiting-for-unlock");commitCapture(now);return status();}
        if(cursor==0||!capture.optBoolean("permissionGranted")||capture.optJSONObject("checkpoint")==null){
            if(!capture.has("startedAt"))capture.put("startedAt",now);
            capture.put("cursor",now).put("permissionGranted",true).put("checkpoint",initialAt(now,settings)).put("timeZone",timeZone());
            capture.put("captureState","recording");commitCapture(now);return status();
        }
        // queryEvents end is exclusive; lag slightly to let the OS event database settle.
        long end=now-2000;if(end<=cursor){if(now<cursor){capture.put("cursor",now).put("checkpoint",AndroidUsageTimeline.initial(now,timeZone(),"clock-change"));commitCapture(now);}return status();}
        if(end-cursor>MAX_BACKFILL){long start=end-MAX_BACKFILL;addGap(cursor,start,"unknown","history-unavailable",capture.optString("timeZone",timeZone()));cursor=start;capture.put("checkpoint",AndroidUsageTimeline.initial(start,timeZone(),"history-unavailable"));}
        UsageStatsManager manager=(UsageStatsManager)context.getSystemService(Context.USAGE_STATS_SERVICE);if(manager==null)throw new Exception("系统不支持使用情况记录");
        JSONObject checkpoint=capture.getJSONObject("checkpoint");
        long bootTime=now-SystemClock.elapsedRealtime(),previousBoot=capture.optLong("bootTime",bootTime);
        AndroidUsageTimeline.Result result=null;
        // Bound each OS response and reconstruction batch, even after days without opening Chronicle.
        while(cursor<end){
            long batchEnd=Math.min(end,cursor+6*3600000L);UsageEvents source;
            try{source=manager.queryEvents(cursor,batchEnd);}catch(SecurityException denied){capture.put("permissionGranted",false).put("captureState","permission-required");capture.remove("checkpoint");commitCapture(now);return status();}
            if(source==null){capture.put("captureState","waiting-for-unlock");commitCapture(now);return status();}
            List<AndroidUsageTimeline.Event> events=new ArrayList<>();UsageEvents.Event event=new UsageEvents.Event();
            while(source.hasNextEvent()){
                source.getNextEvent(event);int type=event.getEventType();if(!AndroidUsageTimeline.relevant(type))continue;
                if(!settings.optBoolean("recordApplications",true)&&(type==1||type==2||type==7||type==23))continue;
                if(events.size()>=200000)throw new Exception("系统事件过多，已保留上次进度");String packageName=event.getPackageName();
                events.add(new AndroidUsageTimeline.Event(event.getTimeStamp(),type,packageName,event.getClassName(),type==1?appLabel(packageName):packageName));
            }
            boolean hasStartup=false;for(AndroidUsageTimeline.Event e:events)if(e.type==AndroidUsageTimeline.STARTUP)hasStartup=true;
            // A missing startup event cannot justify continuing a pre-reboot foreground app.
            if(Math.abs(previousBoot-bootTime)>30000&&!hasStartup)checkpoint=AndroidUsageTimeline.initial(cursor,checkpoint.optString("timeZone",timeZone()),"restart-gap");
            previousBoot=bootTime;
            result=AndroidUsageTimeline.reconstruct(checkpoint,events,batchEnd,deviceId(),settings.optBoolean("recordApplications",true),settings.optBoolean("recordScreenState",true));
            addSegments(result.segments);checkpoint=result.checkpoint;cursor=batchEnd;
            capture.put("checkpoint",checkpoint).put("cursor",cursor).put("bootTime",bootTime);commitCapture(now);
        }
        if(!timeZone().equals(result.checkpoint.optString("timeZone")))result.checkpoint.put("timeZone",timeZone()).put("segmentStart",end);
        capture.put("checkpoint",result.checkpoint).put("cursor",end).put("bootTime",bootTime).put("timeZone",timeZone()).put("captureState","recording").put("permissionGranted",true);capture.remove("error");commitCapture(now);return status();
    }
    private JSONObject initialAt(long at,JSONObject settings)throws Exception{
        JSONObject seed=AndroidUsageTimeline.initial(at,timeZone(),"recording-started");
        // A bounded look-behind only seeds current state; none of this historical data is saved.
        try{UsageStatsManager manager=(UsageStatsManager)context.getSystemService(Context.USAGE_STATS_SERVICE);UsageEvents source=manager==null?null:manager.queryEvents(at-60000,at);if(source!=null){List<AndroidUsageTimeline.Event> events=new ArrayList<>();UsageEvents.Event event=new UsageEvents.Event();while(source.hasNextEvent()){source.getNextEvent(event);int type=event.getEventType();if(!AndroidUsageTimeline.relevant(type))continue;if(!settings.optBoolean("recordApplications",true)&&(type==1||type==2||type==7||type==23))continue;events.add(new AndroidUsageTimeline.Event(event.getTimeStamp(),type,event.getPackageName(),event.getClassName(),type==1?appLabel(event.getPackageName()):event.getPackageName()));}seed=AndroidUsageTimeline.reconstruct(AndroidUsageTimeline.initial(at-60000,timeZone(),"recording-started"),events,at,deviceId(),settings.optBoolean("recordApplications",true),settings.optBoolean("recordScreenState",true)).checkpoint;}}
        catch(SecurityException ignored){}
        seed.put("at",at).put("segmentStart",at).put("lastEvidence",at);
        android.os.PowerManager power=(android.os.PowerManager)context.getSystemService(Context.POWER_SERVICE);android.app.KeyguardManager keyguard=(android.app.KeyguardManager)context.getSystemService(Context.KEYGUARD_SERVICE);
        if(power!=null)seed.put("displayState",power.isInteractive()?"on":"off");if(keyguard!=null)seed.put("locked",keyguard.isKeyguardLocked());
        if(seed.optBoolean("locked")||seed.optString("displayState").equals("off"))seed.put("apps",new JSONObject());return seed;
    }
    private void commitCapture(long at)throws Exception{capture.put("lastCollectedAt",at);write("capture.json",capture);write("index.json",index);}
    private String appLabel(String name){if(name==null)return "";if(labels.containsKey(name))return labels.get(name);String label=name;try{ApplicationInfo app=context.getPackageManager().getApplicationInfo(name,0);label=String.valueOf(context.getPackageManager().getApplicationLabel(app));}catch(Exception ignored){}labels.put(name,label);while(labels.size()>256)labels.remove(labels.keySet().iterator().next());return label;}
    private void addGap(long start,long end,String state,String reason,String zone)throws Exception{
        if(end<=start)return;JSONObject value=new JSONObject().put("id",deviceId()+"-gap-"+start+"-"+reason).put("deviceId",deviceId()).put("start",start).put("end",end).put("state",state).put("reason",reason).put("timeZone",zone);List<JSONObject> list=new ArrayList<>();list.add(value);addSegments(list);
    }
    private void addSegments(List<JSONObject> segments)throws Exception{
        Map<String,List<JSONObject>> days=new LinkedHashMap<>();for(JSONObject value:segments)for(JSONObject part:AndroidUsageTimeline.splitDays(value)){String date=AndroidUsageTimeline.day(part.getLong("start"),part.getString("timeZone"));if(!days.containsKey(date))days.put(date,new ArrayList<>());days.get(date).add(part);}
        for(Map.Entry<String,List<JSONObject>> entry:days.entrySet()){
            JSONObject incoming=new JSONObject().put("version",1).put("deviceId",deviceId()).put("deviceName",deviceName()).put("platform","android").put("date",entry.getKey()).put("timeZone",entry.getValue().get(0).getString("timeZone")).put("segments",new JSONArray(entry.getValue()));
            importShard(incoming);
        }
    }
    public synchronized JSONArray listDays()throws Exception{JSONArray out=new JSONArray();for(String key:AndroidUsageTimeline.keys(index.getJSONObject("days")))out.put(clone(index.getJSONObject("days").getJSONObject(key)).put("filename",key));return out;}
    public synchronized JSONObject getShard(String id,String date)throws Exception{
        String filename=filename(id,date);JSONObject stored=cache.get(filename);if(stored==null){stored=read(filename);if(stored==null)stored=new JSONObject().put("version",1).put("deviceId",id).put("deviceName",id.equals(deviceId())?deviceName():id).put("date",date).put("timeZone",timeZone()).put("segments",new JSONArray());stored=normalizeShard(stored);cache.put(filename,stored);trimCache();}return clone(stored);
    }
    public synchronized JSONObject importShard(JSONObject incoming)throws Exception{
        JSONObject remote=normalizeShard(incoming),local=getShard(remote.getString("deviceId"),remote.getString("date")),merged=mergeShards(local,remote);String filename=filename(merged.getString("deviceId"),merged.getString("date"));
        if(!local.toString().equals(merged.toString())||!index.getJSONObject("days").has(filename)){
            write(filename,merged);setMetadata(filename,merged,sha256(merged.toString()),index.getJSONObject("days").optJSONObject(filename));cache.put(filename,merged);trimCache();write("index.json",index);
        }return clone(merged);
    }
    private void trimCache(){while(cache.size()>4)cache.remove(cache.keySet().iterator().next());}
    private void setMetadata(String filename,JSONObject shard,String hash,JSONObject prior)throws Exception{
        File file=new File(folder,filename);index.getJSONObject("days").put(filename,new JSONObject().put("date",shard.getString("date")).put("deviceId",shard.getString("deviceId")).put("deviceName",shard.optString("deviceName")).put("platform",shard.optString("platform",shard.getString("deviceId").startsWith("android-")?"android":"darwin"))
            .put("timeZone",shard.optString("timeZone","UTC")).put("count",shard.getJSONArray("segments").length()).put("hash",hash).put("updatedAt",prior!=null&&prior.optString("hash").equals(hash)?prior.optLong("updatedAt"):System.currentTimeMillis()).put("uploadedHash",prior==null?"":prior.optString("uploadedHash")).put("fileSize",file.length()).put("mtimeMs",file.lastModified()));
    }
    public synchronized void markUploaded(String filename,String hash)throws Exception{if(!filename.matches("day-[A-Za-z0-9_-]+-\\d{4}-\\d{2}-\\d{2}\\.json")||!hash.matches("[a-f0-9]{64}"))throw new Exception("无效的使用时间上传确认");JSONObject meta=index.getJSONObject("days").optJSONObject(filename);if(meta!=null){meta.put("uploadedHash",hash);write("index.json",index);}}
    public synchronized String readSyncBlob(String key)throws Exception{if(!key.matches("[a-f0-9]{64}"))throw new Exception("无效缓存编号");JSONObject value=read("cloud-"+key+".json");return value==null?null:value.optString("body",null);}
    public synchronized void writeSyncBlob(String key,String body)throws Exception{if(!key.matches("[a-f0-9]{64}"))throw new Exception("无效缓存编号");if(body.getBytes(StandardCharsets.UTF_8).length>8*1024*1024)return;write("cloud-"+key+".json",new JSONObject().put("body",body));
        File[] cached=folder.listFiles((dir,name)->name.matches("cloud-[a-f0-9]{64}\\.json"));if(cached==null)return;long bytes=0;for(File file:cached)bytes+=file.length();if(bytes<=64*1024*1024&&cached.length<=1024)return;
        java.util.Arrays.sort(cached,java.util.Comparator.comparingLong(File::lastModified));int count=cached.length;for(File file:cached){if(bytes<=64*1024*1024&&count<=1024)break;long size=file.length();if(!file.getName().equals("cloud-"+key+".json")&&file.delete()){bytes-=size;count--;}}
    }
    public synchronized JSONObject getSyncState()throws Exception{return clone(index.getJSONObject("sync"));}
    public synchronized void setSyncState(JSONObject state)throws Exception{index.put("sync",clone(state));write("index.json",index);}
    public synchronized JSONArray devices()throws Exception{
        Map<String,JSONObject> values=new LinkedHashMap<>();values.put(deviceId(),new JSONObject().put("id",deviceId()).put("name",deviceName()).put("platform","android").put("timeZone",timeZone()));
        for(String key:AndroidUsageTimeline.keys(index.getJSONObject("days"))){JSONObject meta=index.getJSONObject("days").getJSONObject(key);values.put(meta.getString("deviceId"),device(meta));}
        JSONObject manifests=index.getJSONObject("sync").optJSONObject("manifests");if(manifests!=null)for(String key:AndroidUsageTimeline.keys(manifests)){JSONObject meta=manifests.getJSONObject(key).optJSONObject("value");if(meta!=null&&safeId(meta.optString("deviceId")))values.put(meta.getString("deviceId"),device(meta));}return new JSONArray(values.values());
    }
    private JSONObject device(JSONObject meta)throws Exception{return new JSONObject().put("id",meta.getString("deviceId")).put("name",meta.optString("deviceName",meta.getString("deviceId"))).put("timeZone",meta.optString("timeZone","UTC")).put("platform",meta.optString("platform",meta.getString("deviceId").startsWith("android-")?"android":"darwin"));}
    public synchronized JSONObject query(String date,String id)throws Exception{
        if(date==null||date.isEmpty())date=AndroidUsageTimeline.day(System.currentTimeMillis(),timeZone());if(!validDate(date)||(id!=null&&!id.isEmpty()&&!safeId(id)))throw new Exception("无效的日期或设备");List<JSONObject> segments=new ArrayList<>();
        String zone=timeZone();for(String key:AndroidUsageTimeline.keys(index.getJSONObject("days"))){JSONObject meta=index.getJSONObject("days").getJSONObject(key);if(meta.getString("date").equals(date)&&(id==null||id.isEmpty()||id.equals(meta.getString("deviceId")))){JSONObject shard=getShard(meta.getString("deviceId"),date);zone=shard.optString("timeZone",zone);JSONArray rows=shard.getJSONArray("segments");for(int i=0;i<rows.length();i++)segments.add(rows.getJSONObject(i));}}
        java.util.Collections.sort(segments,(a,b)->Long.compare(a.optLong("start"),b.optLong("start")));return new JSONObject().put("date",date).put("timeZone",zone).put("segments",new JSONArray(segments)).put("devices",devices());
    }
    public static String filename(String id,String date)throws Exception{if(!safeId(id)||!validDate(date))throw new Exception("无效的使用时间路径");return "day-"+id+"-"+date+".json";}
    public static boolean safeId(String value){return value!=null&&value.matches("[A-Za-z0-9_-]{1,100}");}
    public static boolean validDate(String value){if(value==null||!value.matches("\\d{4}-\\d{2}-\\d{2}"))return false;try{java.text.SimpleDateFormat format=new java.text.SimpleDateFormat("yyyy-MM-dd",java.util.Locale.ROOT);format.setLenient(false);return format.format(format.parse(value)).equals(value);}catch(Exception ignored){return false;}}
    public static String sha256(String value)throws Exception{byte[] digest=MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8));StringBuilder out=new StringBuilder();for(byte b:digest)out.append(String.format(java.util.Locale.ROOT,"%02x",b&255));return out.toString();}
    public static JSONObject normalizeShard(JSONObject value)throws Exception{
        if(value==null||value.optInt("version")!=1||!safeId(value.optString("deviceId"))||!validDate(value.optString("date"))||value.optJSONArray("segments")==null||value.getJSONArray("segments").length()>100000)throw new Exception("无效的使用时间分片");
        String id=value.getString("deviceId"),date=value.getString("date");JSONArray normalized=new JSONArray();JSONArray raw=value.getJSONArray("segments");
        for(int i=0;i<raw.length();i++){
            JSONObject s=raw.getJSONObject(i);long start=s.getLong("start"),end=s.getLong("end");String state=s.getString("state"),zone=s.optString("timeZone","UTC");
            if(!id.equals(s.getString("deviceId"))||s.optString("id").isEmpty()||s.getString("id").length()>200||start<0||end<start||end>253402300799999L||!java.util.Arrays.asList("active","idle","locked","display-off","sleep","paused","unknown").contains(state))throw new Exception("无效的使用时间区间");if(start==end)continue;
            if(!date.equals(AndroidUsageTimeline.day(start,zone))||!date.equals(AndroidUsageTimeline.day(end-1,zone)))throw new Exception("使用时间日期不匹配");
            JSONObject n=new JSONObject().put("id",s.getString("id")).put("deviceId",id).put("start",start).put("end",end).put("state",state).put("timeZone",zone);
            if(java.util.Arrays.asList("android","darwin","win32").contains(s.optString("platform")))n.put("platform",s.getString("platform"));
            for(String key:new String[]{"appName","bundleId","title","reason"})if(s.has(key)&&!s.optString(key).isEmpty())n.put(key,s.getString(key).substring(0,Math.min(s.getString(key).length(),key.equals("title")?1000:key.equals("reason")?100:300)));
            if(s.has("locked"))n.put("locked",s.getBoolean("locked"));if(java.util.Arrays.asList("on","off","unknown").contains(s.optString("displayState")))n.put("displayState",s.getString("displayState"));if(java.util.Arrays.asList("awake","sleeping").contains(s.optString("systemState")))n.put("systemState",s.getString("systemState"));normalized.put(n);
        }
        JSONObject out=new JSONObject().put("version",1).put("deviceId",id).put("deviceName",value.optString("deviceName",id)).put("date",date).put("timeZone",value.optString("timeZone","UTC")).put("segments",mergeArrays(normalized,new JSONArray()));if(java.util.Arrays.asList("android","darwin","win32").contains(value.optString("platform")))out.put("platform",value.getString("platform"));return out;
    }
    public static JSONObject mergeShards(JSONObject local,JSONObject remote)throws Exception{JSONObject left=normalizeShard(local),right=normalizeShard(remote);if(!left.getString("deviceId").equals(right.getString("deviceId"))||!left.getString("date").equals(right.getString("date")))throw new Exception("使用时间分片身份不匹配");right.put("segments",mergeArrays(left.getJSONArray("segments"),right.getJSONArray("segments")));return right;}
    private static JSONArray mergeArrays(JSONArray left,JSONArray right)throws Exception{
        Map<String,JSONObject> values=new LinkedHashMap<>();for(JSONArray source:new JSONArray[]{left,right})for(int i=0;i<source.length();i++){JSONObject s=clone(source.getJSONObject(i));String id=s.getString("id");JSONObject old=values.get(id);if(old==null)values.put(id,s);else{JSONObject a=clone(old),b=clone(s);a.remove("end");b.remove("end");if(a.toString().equals(b.toString()))old.put("end",Math.max(old.getLong("end"),s.getLong("end")));else{String conflict=id+"~"+sha256(b.toString()).substring(0,8);s.put("id",conflict);JSONObject prior=values.get(conflict);if(prior==null||s.getLong("end")>prior.getLong("end"))values.put(conflict,s);}}}
        List<JSONObject> rows=new ArrayList<>(values.values());java.util.Collections.sort(rows,(a,b)->{int start=Long.compare(a.optLong("start"),b.optLong("start"));if(start!=0)return start;int end=Long.compare(a.optLong("end"),b.optLong("end"));return end!=0?end:a.optString("id").compareTo(b.optString("id"));});return new JSONArray(rows);
    }
    private JSONObject read(String name)throws Exception{
        File file=new File(folder,name),legacy=new File(folder,name+".backup");
        if(!file.exists()&&!new File(folder,name+".bak").exists())return legacy.exists()?readFile(legacy):null;
        try{return readFile(file);}catch(Exception original){
            if(!legacy.exists())throw original;
            JSONObject recovered=readFile(legacy);
            // Preserve a damaged primary before a later successful atomic write replaces it.
            File damaged=new File(folder,name+".invalid-"+file.lastModified());
            if(file.exists()&&!damaged.exists())try(FileInputStream in=new FileInputStream(file);FileOutputStream out=new FileOutputStream(damaged)){byte[] bytes=new byte[8192];int count;while((count=in.read(bytes))!=-1)out.write(bytes,0,count);out.getFD().sync();}
            return recovered;
        }
    }
    private JSONObject readFile(File file)throws Exception{
        AtomicFile atomic=new AtomicFile(file);try(FileInputStream input=atomic.openRead()){ByteArrayOutputStream bytes=new ByteArrayOutputStream();byte[] buffer=new byte[8192];int count;while((count=input.read(buffer))!=-1){if(bytes.size()+count>MAX_BYTES)throw new Exception("使用时间文件过大，原文件已保留");bytes.write(buffer,0,count);}return new JSONObject(bytes.toString("UTF-8"));}
    }
    private void write(String name,JSONObject value)throws Exception{byte[] bytes=value.toString().getBytes(StandardCharsets.UTF_8);if(bytes.length>MAX_BYTES)throw new Exception("使用时间文件过大，原文件已保留");AtomicFile file=new AtomicFile(new File(folder,name));FileOutputStream output=null;try{output=file.startWrite();output.write(bytes);file.finishWrite(output);}catch(Exception error){if(output!=null)file.failWrite(output);throw error;}}
    private static JSONObject clone(JSONObject value)throws Exception{return new JSONObject(value.toString());}
}
