package com.mycalendar.sync;

import static org.junit.Assert.*;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.*;
import org.junit.runner.RunWith;
import org.json.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.TimeUnit;
import okhttp3.mockwebserver.*;

/** Runs only in the explicitly opted-in disposable emulator; never accesses real preferences. */
@RunWith(AndroidJUnit4.class)
public class UsageCloudNativeInstrumentedTest {
    private MockWebServer server;
    @Before public void start()throws Exception{
        assertEquals("true",InstrumentationRegistry.getArguments().getString("chronicleIsolatedEmulator"));
        assertTrue(android.os.Build.FINGERPRINT.contains("generic")||android.os.Build.MODEL.toLowerCase(java.util.Locale.ROOT).contains("sdk")||android.os.Build.HARDWARE.contains("ranchu"));
        server=new MockWebServer();server.start();
    }
    @After public void stop()throws Exception{if(server!=null)server.shutdown();}
    static final class Memory implements UsageCloudProtocol.Store{
        JSONObject state=new JSONObject(),shard;int imports;Map<String,String> blobs=new HashMap<>();
        Memory()throws Exception{shard=new JSONObject().put("version",1).put("deviceId","android-synthetic").put("deviceName","Synthetic Android").put("platform","android").put("date","2026-10-05").put("timeZone","UTC").put("segments",new JSONArray().put(new JSONObject().put("id","synthetic-segment").put("deviceId","android-synthetic").put("start",1791158400000L).put("end",1791158460000L).put("state","active").put("timeZone","UTC").put("appName","Synthetic Notes")));shard=AndroidUsageStore.normalizeShard(shard);}
        public String deviceId(){return "android-synthetic";}public String deviceName(){return "Synthetic Android";}public String timeZone(){return "UTC";}
        public JSONArray listDays()throws Exception{return new JSONArray().put(new JSONObject().put("date","2026-10-05").put("deviceId",deviceId()).put("hash",UsageCloudProtocol.hash(shard.toString())));}
        public JSONObject getShard(String id,String date)throws Exception{return new JSONObject(shard.toString());}public void importShard(JSONObject value)throws Exception{shard=AndroidUsageStore.mergeShards(shard,value);imports++;}
        public JSONObject getSyncState()throws Exception{return new JSONObject(state.toString());}public void setSyncState(JSONObject s)throws Exception{state=new JSONObject(s.toString());}public void markUploaded(String name,String hash){}
        public String readSyncBlob(String key){return blobs.get(key);}public void writeSyncBlob(String key,String body){blobs.put(key,body);}
    }
    @Test public void nativeXmlAndConditionalProtocolRoundTrip()throws Exception{
        Memory store=new Memory();
        Map<String,String> files=new LinkedHashMap<>(),tags=new HashMap<>();
        server.setDispatcher(new Dispatcher(){@Override public synchronized MockResponse dispatch(RecordedRequest request){try{
            String path=request.getPath(),method=request.getMethod();
            if(method.equals("MKCOL"))return new MockResponse().setResponseCode(405);
            if(method.equals("PROPFIND")){StringBuilder xml=new StringBuilder("<d:multistatus xmlns:d=\"DAV:\">");for(String name:files.keySet())if(name.contains("/manifest-"))xml.append("<d:response><d:href>").append(name).append("</d:href><d:getetag>").append(tags.get(name)).append("</d:getetag></d:response>");return new MockResponse().setResponseCode(207).setBody(xml.append("</d:multistatus>").toString());}
            if(method.equals("GET")){if(!files.containsKey(path))return new MockResponse().setResponseCode(404);if(tags.get(path).equals(request.getHeader("If-None-Match")))return new MockResponse().setResponseCode(304).setHeader("ETag",tags.get(path));return new MockResponse().setBody(files.get(path)).setHeader("ETag",tags.get(path));}
            if(method.equals("PUT")){String prior=tags.get(path);if(prior!=null&&!prior.equals(request.getHeader("If-Match"))||prior==null&&!"*".equals(request.getHeader("If-None-Match")))return new MockResponse().setResponseCode(412);String body=request.getBody().readUtf8();files.put(path,body);tags.put(path,UsageCloudProtocol.hash(body));return new MockResponse().setResponseCode(201).setHeader("ETag",tags.get(path));}
            return new MockResponse().setResponseCode(400);
        }catch(Exception error){return new MockResponse().setResponseCode(500);}}});
        UsageCloudProtocol.Transport transport=(method,url,headers,body)->UsageCloudSync.executeBounded(WebDavHttp.newCall(method,url,headers,body==null?null:body.getBytes(StandardCharsets.UTF_8),2000,2000,4000));
        UsageCloudProtocol protocol=new UsageCloudProtocol(store,transport,server.url("/dav").toString(),"Synthetic","test",true,()->1791158400000L);
        JSONObject result=protocol.run("2026-10-05",null);assertEquals("ok",result.getString("status"));assertEquals(1,result.getInt("uploaded"));assertEquals(0,result.getInt("pending"));
        int puts=0,count=server.getRequestCount();for(int i=0;i<count;i++){RecordedRequest r=server.takeRequest(2,TimeUnit.SECONDS);assertNotNull(r);if("PUT".equals(r.getMethod())){puts++;assertEquals("*",r.getHeader("If-None-Match"));assertTrue(r.getPath().contains("android-synthetic"));}}
        assertEquals(3,puts);assertEquals(0,store.state.getJSONObject("pendingManifest").length());
        protocol.read("2026-10-05","android-synthetic");assertEquals(count,server.getRequestCount());
        JSONObject fixture=new JSONObject().put("synthetic",true).put("files",new JSONObject(files));
        java.io.File output=new java.io.File(InstrumentationRegistry.getInstrumentation().getTargetContext().getCacheDir(),"usage-chunk-native-wire.json");
        try(java.io.FileOutputStream file=new java.io.FileOutputStream(output)){file.write(fixture.toString().getBytes(StandardCharsets.UTF_8));}
    }
    @Test public void dtdIsRejectedBeforeAndroidParserCanResolveEntities()throws Exception{
        Memory store=new Memory();final int[] requests={0};
        UsageCloudProtocol.Transport transport=(m,u,h,b)->{requests[0]++;return new UsageCloudProtocol.Response(207,"<!DOCTYPE d:multistatus [<!ENTITY x SYSTEM 'file:///not-readable'>]><d:multistatus xmlns:d=\"DAV:\">&x;</d:multistatus>","");};
        try{new UsageCloudProtocol(store,transport,"https://example.invalid/dav","Test","test",false).run("2026-10-05",null);fail("Expected DTD rejection");}catch(Exception expected){assertTrue(expected.getMessage().contains("不允许"));}
        assertEquals(1,requests[0]);assertEquals(0,store.imports);
    }
    @Test public void oversizedResponseRejectedBeforeAllocation()throws Exception{
        server.enqueue(new MockResponse().setHeader("Content-Length",UsageCloudProtocol.MAX_BYTES+1L));
        try{UsageCloudSync.executeBounded(WebDavHttp.newCall("GET",server.url("/synthetic").toString(),Collections.emptyMap(),null,2000,2000,4000));fail("Expected response cap");}catch(Exception expected){assertTrue(expected.getMessage().contains("过大"));}
    }
    @Test public void throttledNativeUsageReturnsResumableDetailsWithoutLosingLocalData()throws Exception{
        Memory store=new Memory();store.state.put("destination",UsageCloudProtocol.hash("https://example.invalid/dav"+'\0'+"Synthetic"+'\0'+"fixture")).put("status",new JSONObject().put("status","ok").put("lastSyncedAt",123));String before=store.shard.toString();final int[] count={0};
        UsageCloudProtocol.Transport transport=(method,url,headers,body)->{count[0]++;return new UsageCloudProtocol.Response(429,"","","120",null);};
        JSONObject result=new UsageCloudProtocol(store,transport,"https://example.invalid/dav","Synthetic","fixture",false).run("2026-10-05",null);
        assertEquals("deferred",result.getString("status"));assertEquals("rate-limit",result.getString("reason"));assertEquals(429,result.getInt("httpStatus"));assertEquals(123,result.getLong("lastSyncedAt"));assertEquals(before,store.shard.toString());assertEquals(1,count[0]);assertTrue(result.getLong("retryAt")>System.currentTimeMillis()+110000);
    }

}
