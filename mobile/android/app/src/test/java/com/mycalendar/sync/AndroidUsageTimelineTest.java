package com.mycalendar.sync;
import org.junit.Test;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import static org.junit.Assert.*;

public class AndroidUsageTimelineTest {
    private static final String DEVICE="android-fixture";
    private static final long T=1780000000000L;
    private AndroidUsageTimeline.Event event(long offset,int type,String name,String activity){return new AndroidUsageTimeline.Event(T+offset,type,name,activity,name);}
    private AndroidUsageTimeline.Result run(List<AndroidUsageTimeline.Event> events,long end)throws Exception{return AndroidUsageTimeline.reconstruct(AndroidUsageTimeline.initial(T,"Asia/Shanghai","test"),events,T+end,DEVICE,true,true);}
    private JSONObject last(AndroidUsageTimeline.Result result){return result.segments.get(result.segments.size()-1);}
    @Test public void foregroundAndStateTransitionsHaveExactBoundaries()throws Exception{
        AndroidUsageTimeline.Result result=run(Arrays.asList(event(1000,15,"",""),event(2000,1,"com.a","A"),event(12000,2,"com.a","A"),event(13000,1,"com.b","B"),event(18000,17,"",""),event(19000,16,"","")),20000);
        JSONObject app=result.segments.stream().filter(s->s.optString("bundleId").equals("com.a")).findFirst().get();assertEquals(T+2000,app.getLong("start"));assertEquals(T+12000,app.getLong("end"));assertEquals("locked",last(result).getString("state"));assertEquals("off",last(result).getString("displayState"));assertTrue(last(result).getBoolean("locked"));
    }
    @Test public void otherActivityPauseDoesNotCloseForegroundAndSplitFocusUsesInteraction()throws Exception{
        AndroidUsageTimeline.Result result=run(Arrays.asList(event(1000,1,"com.a","A"),event(2000,1,"com.b","B"),event(3000,7,"com.a",""),event(4000,2,"com.b","B")),5000);
        assertEquals("com.a",last(result).getString("bundleId"));assertEquals(T+3000,last(result).getLong("start"));
    }
    @Test public void differentEventsAtSameTimestampKeepSourceOrder()throws Exception{
        AndroidUsageTimeline.Result result=run(Arrays.asList(event(1000,15,"",""),event(1000,1,"com.z","Z"),event(1000,1,"com.a","A"),event(1000,2,"com.z","Z")),4000);assertEquals("com.a",last(result).getString("bundleId"));assertEquals(T+1000,last(result).getLong("start"));
    }
    @Test public void twoActivitiesInOnePackageRemainTracked()throws Exception{
        AndroidUsageTimeline.Result result=run(Arrays.asList(event(1000,1,"com.a","A"),event(2000,1,"com.a","B"),event(3000,2,"com.a","A")),4000);assertEquals("active",last(result).getString("state"));assertEquals("com.a",last(result).getString("bundleId"));
    }
    @Test public void screenOnAloneNeverClaimsHumanAttention()throws Exception{
        AndroidUsageTimeline.Result result=run(Collections.singletonList(event(1000,15,"","")),20000);assertEquals("unknown",last(result).getString("state"));assertEquals("on",last(result).getString("displayState"));assertFalse(last(result).has("bundleId"));
    }
    @Test public void nonInteractiveClearsStaleAppUntilNewResume()throws Exception{
        AndroidUsageTimeline.Result result=run(Arrays.asList(event(1000,1,"a","A"),event(2000,16,"",""),event(3000,15,"","")),4000);assertEquals("unknown",last(result).getString("state"));assertFalse(last(result).has("bundleId"));
    }
    @Test public void shutdownStartupIsUnknownNotSleepAndClearsApp()throws Exception{
        AndroidUsageTimeline.Result result=run(Arrays.asList(event(1000,1,"a","A"),event(2000,26,"",""),event(3000,27,"","")),4000);assertEquals("unknown",last(result).getString("state"));assertTrue(result.segments.stream().noneMatch(s->s.optString("state").equals("sleep")));assertFalse(last(result).has("systemState"));
    }
    @Test public void emptyHistoryHasNoInventedUsage()throws Exception{
        AndroidUsageTimeline.Result result=run(Collections.emptyList(),20000);assertEquals("unknown",last(result).getString("state"));assertFalse(last(result).has("bundleId"));
    }
    @Test public void unchangedForegroundSurvivesSuccessfulQueryWithNoTransitions()throws Exception{
        AndroidUsageTimeline.Result result=run(Collections.singletonList(event(1000,1,"a","A")),24*3600000L);assertEquals("active",last(result).getString("state"));assertEquals(T+24*3600000L,last(result).getLong("end"));
    }
    @Test public void queryExclusiveBoundaryAndDeterministicIdsDeduplicateRetries()throws Exception{
        AndroidUsageTimeline.Result first=run(Arrays.asList(event(1000,1,"a","A"),event(10000,1,"b","B")),10000);
        AndroidUsageTimeline.Result continuation=AndroidUsageTimeline.reconstruct(first.checkpoint,Collections.singletonList(event(1000,1,"a","A")),T+15000,DEVICE,true,true);
        AndroidUsageTimeline.Result second=AndroidUsageTimeline.reconstruct(continuation.checkpoint,Collections.singletonList(event(15000,1,"b","B")),T+20000,DEVICE,true,true);
        JSONObject prior=last(first),extended=last(continuation);assertEquals(prior.getString("id"),extended.getString("id"));assertEquals(prior.getLong("start"),extended.getLong("start"));assertEquals("b",last(second).getString("bundleId"));
    }
    @Test public void applicationOptOutRemovesAllPackageDataIncludingCheckpoint()throws Exception{
        AndroidUsageTimeline.Result first=run(Collections.singletonList(event(1000,1,"private.package","SecretActivity")),2000);
        AndroidUsageTimeline.Result opted=AndroidUsageTimeline.reconstruct(first.checkpoint,Arrays.asList(event(3000,1,"private.other","Other"),event(4000,15,"","")),T+5000,DEVICE,false,true);
        assertFalse(opted.checkpoint.toString().contains("private"));for(JSONObject s:opted.segments){assertFalse(s.has("appName"));assertFalse(s.has("bundleId"));}
    }
    @Test public void screenOptOutStillStopsAppWhenScreenNotInteractive()throws Exception{
        AndroidUsageTimeline.Result result=AndroidUsageTimeline.reconstruct(AndroidUsageTimeline.initial(T,"UTC","test"),Arrays.asList(event(1000,1,"a","A"),event(2000,16,"","")),T+5000,DEVICE,true,false);
        assertEquals(1,result.segments.size());JSONObject only=last(result);assertEquals("active",only.getString("state"));assertEquals(T+2000,only.getLong("end"));assertFalse(only.has("displayState"));assertFalse(only.has("locked"));
    }
    @Test public void midnightAndDstSplitRemainWithinLocalDay()throws Exception{
        long start=java.time.Instant.parse("2026-03-08T04:30:00Z").toEpochMilli(),end=java.time.Instant.parse("2026-03-09T05:00:00Z").toEpochMilli();JSONObject value=new JSONObject().put("id","one").put("deviceId",DEVICE).put("start",start).put("end",end).put("state","unknown").put("timeZone","America/New_York");List<JSONObject> parts=AndroidUsageTimeline.splitDays(value);assertEquals(3,parts.size());long sum=0;for(JSONObject part:parts){sum+=part.getLong("end")-part.getLong("start");assertEquals(AndroidUsageTimeline.day(part.getLong("start"),"America/New_York"),AndroidUsageTimeline.day(part.getLong("end")-1,"America/New_York"));}assertEquals(end-start,sum);
    }
    @Test public void shardMergeIsIdempotentAndPreservesConcurrentExtension()throws Exception{
        AndroidUsageTimeline.Result result=run(Collections.singletonList(event(1000,1,"a","A")),10000);JSONObject part=AndroidUsageTimeline.splitDays(last(result)).get(0);String date=AndroidUsageTimeline.day(part.getLong("start"),part.getString("timeZone"));JSONObject shard=new JSONObject().put("version",1).put("deviceId",DEVICE).put("deviceName","Synthetic Android").put("platform","android").put("date",date).put("timeZone","Asia/Shanghai").put("segments",new JSONArray().put(part));
        JSONObject extended=new JSONObject(shard.toString());extended.getJSONArray("segments").getJSONObject(0).put("end",T+20000);JSONObject merged=AndroidUsageStore.mergeShards(extended,shard);assertEquals(1,merged.getJSONArray("segments").length());assertEquals(T+20000,merged.getJSONArray("segments").getJSONObject(0).getLong("end"));assertEquals(merged.toString(),AndroidUsageStore.mergeShards(merged,merged).toString());
    }
}
