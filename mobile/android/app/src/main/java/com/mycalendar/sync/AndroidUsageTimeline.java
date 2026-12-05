package com.mycalendar.sync;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Calendar;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.text.SimpleDateFormat;

/** Pure state reconstruction. UsageEvents report activity lifecycle, not human attention. */
public final class AndroidUsageTimeline {
    public static final int RESUMED = 1, PAUSED = 2, USER_INTERACTION = 7, INTERACTIVE = 15, NON_INTERACTIVE = 16,
        KEYGUARD_SHOWN = 17, KEYGUARD_HIDDEN = 18, STOPPED = 23, SHUTDOWN = 26, STARTUP = 27;
    public static final class Event {
        public final long at; public final int type; public final String packageName, activity, appName;
        public Event(long at, int type, String packageName, String activity, String appName) {
            this.at=at; this.type=type; this.packageName=packageName == null ? "" : packageName;
            this.activity=activity == null ? "" : activity; this.appName=appName == null ? this.packageName : appName;
        }
    }
    public static boolean relevant(int type) { return type == RESUMED || type == USER_INTERACTION || type == PAUSED || type == STOPPED || type == INTERACTIVE || type == NON_INTERACTIVE || type == KEYGUARD_SHOWN || type == KEYGUARD_HIDDEN || type == SHUTDOWN || type == STARTUP; }
    public static JSONObject initial(long at, String zone, String reason) throws Exception {
        return new JSONObject().put("at",at).put("segmentStart",at).put("timeZone",zone).put("apps",new JSONObject()).put("displayState","unknown").put("reason",reason).put("lastEvidence",at);
    }
    public static final class Result { public final JSONObject checkpoint; public final List<JSONObject> segments; Result(JSONObject checkpoint,List<JSONObject> segments){this.checkpoint=checkpoint;this.segments=segments;} }
    public static Result reconstruct(JSONObject checkpoint,List<Event> source,long until,String deviceId,boolean apps,boolean screen) throws Exception {
        JSONObject state=new JSONObject(checkpoint.toString()); if(!apps)state.put("apps",new JSONObject()); List<JSONObject> segments=new ArrayList<>();
        List<Event> events=new ArrayList<>(source); java.util.Collections.sort(events,(a,b)->Long.compare(a.at,b.at));
        long cursor=state.getLong("at");
        for(Event event:events) {
            if(event.at < cursor || event.at >= until || !relevant(event.type)) continue;
            if(!apps && (event.type==RESUMED || event.type==PAUSED || event.type==STOPPED || event.type==USER_INTERACTION))continue;
            append(segments,state,cursor,event.at,deviceId,apps,screen);
            String before=descriptor(state,apps,screen).toString();
            apply(state,event);
            if(!before.equals(descriptor(state,apps,screen).toString())) state.put("segmentStart",event.at);
            cursor=event.at; state.put("at",cursor);
        }
        append(segments,state,cursor,until,deviceId,apps,screen); state.put("at",until);
        return new Result(state,segments);
    }
    private static void apply(JSONObject state,Event event) throws Exception {
        JSONObject apps=state.getJSONObject("apps"); String key=event.packageName+"/"+event.activity;
        if(event.type==RESUMED && !event.packageName.isEmpty()) {
            long sequence=state.optLong("activitySequence",0)+1;state.put("activitySequence",sequence);
            apps.put(key,new JSONObject().put("packageName",event.packageName).put("appName",event.appName).put("at",event.at).put("order",sequence));
            state.remove("shutdown"); state.put("reason","android-foreground-event");
        } else if(event.type==USER_INTERACTION && !event.packageName.isEmpty()) {
            long sequence=state.optLong("activitySequence",0)+1;state.put("activitySequence",sequence);
            for(String name:keys(apps))if(apps.getJSONObject(name).optString("packageName").equals(event.packageName))apps.getJSONObject(name).put("at",event.at).put("order",sequence);
        } else if(event.type==PAUSED || event.type==STOPPED) {
            if(event.activity.isEmpty()) { for(String name:keys(apps)) if(apps.getJSONObject(name).optString("packageName").equals(event.packageName)) apps.remove(name); }
            else apps.remove(key);
        } else if(event.type==INTERACTIVE) { state.put("displayState","on"); state.remove("shutdown"); }
        else if(event.type==NON_INTERACTIVE) { state.put("displayState","off"); state.put("apps",new JSONObject()); }
        else if(event.type==KEYGUARD_SHOWN) { state.put("locked",true); state.put("apps",new JSONObject()); }
        else if(event.type==KEYGUARD_HIDDEN) { state.put("locked",false); }
        else if(event.type==SHUTDOWN || event.type==STARTUP) {
            state.put("apps",new JSONObject()).put("displayState","unknown").put("shutdown",event.type==SHUTDOWN);
            state.remove("locked"); state.put("reason",event.type==SHUTDOWN?"device-shutdown":"device-startup");
        }
        state.put("lastEvidence",event.at);
    }
    private static JSONObject descriptor(JSONObject state,boolean recordApps,boolean recordScreen) throws Exception {
        JSONObject value=new JSONObject(); String display=state.optString("displayState","unknown");
        boolean locked=state.optBoolean("locked",false); JSONObject top=null;
        JSONObject apps=state.getJSONObject("apps");
        for(String key:keys(apps)) { JSONObject app=apps.getJSONObject(key); if(top==null || app.optLong("order",app.getLong("at"))>=top.optLong("order",top.getLong("at"))) top=app; }
        String kind,reason="";
        if(state.optBoolean("shutdown")) { kind="unknown";reason="device-shutdown"; }
        else if(locked) kind="locked";
        else if(display.equals("off")) kind="display-off";
        else if(top!=null && recordApps) { kind="active"; reason="android-foreground-event"; }
        else { kind="unknown";reason=recordApps?"foreground-unknown":"applications-disabled"; }
        value.put("state",kind);
        if(kind.equals("active")) value.put("appName",top.optString("appName")).put("bundleId",top.optString("packageName"));
        if(!reason.isEmpty()) value.put("reason",reason);
        if(recordScreen) { value.put("displayState",display); if(state.has("locked"))value.put("locked",locked); }
        return value;
    }
    private static void append(List<JSONObject> output,JSONObject state,long start,long end,String deviceId,boolean apps,boolean screen) throws Exception {
        if(end<=start || (!apps&&!screen))return;
        JSONObject description=descriptor(state,apps,screen);
        if(!screen&&!description.getString("state").equals("active"))return;
        emit(output,state,description,state.getLong("segmentStart"),end,deviceId);
    }
    private static void emit(List<JSONObject> output,JSONObject state,JSONObject descriptor,long start,long end,String deviceId) throws Exception {
        JSONObject segment=new JSONObject().put("id",deviceId+"-"+state.getLong("segmentStart")+"-"+Integer.toHexString(descriptor.toString().hashCode()))
            .put("deviceId",deviceId).put("platform","android").put("start",start).put("end",end).put("state",descriptor.getString("state")).put("timeZone",state.getString("timeZone"));
        for(String key:keys(descriptor))if(!key.equals("state"))segment.put(key,descriptor.get(key));
        output.add(segment);
    }
    public static List<JSONObject> splitDays(JSONObject segment) throws Exception {
        List<JSONObject> parts=new ArrayList<>(); long at=segment.getLong("start"),end=segment.getLong("end");TimeZone zone=TimeZone.getTimeZone(segment.getString("timeZone"));
        while(at<end){String date=day(at,zone.getID()); Calendar calendar=Calendar.getInstance(zone);calendar.setTimeInMillis(at);calendar.add(Calendar.DAY_OF_MONTH,1);calendar.set(Calendar.HOUR_OF_DAY,0);calendar.set(Calendar.MINUTE,0);calendar.set(Calendar.SECOND,0);calendar.set(Calendar.MILLISECOND,0);long next=Math.min(end,calendar.getTimeInMillis());if(next<=at)throw new IllegalArgumentException("无效的使用时间日期");JSONObject part=new JSONObject(segment.toString());part.put("id",segment.getString("id").replaceFirst("@\\d{4}-\\d{2}-\\d{2}$","")+"@"+date).put("start",at).put("end",next);parts.add(part);at=next;}
        return parts;
    }
    public static String day(long at,String zone){SimpleDateFormat format=new SimpleDateFormat("yyyy-MM-dd",Locale.ROOT);format.setTimeZone(TimeZone.getTimeZone(zone));return format.format(new java.util.Date(at));}
    public static List<String> keys(JSONObject object){List<String> result=new ArrayList<>();java.util.Iterator<String> iterator=object.keys();while(iterator.hasNext())result.add(iterator.next());return result;}
}
