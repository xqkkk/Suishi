package com.mycalendar.sync;

import static org.junit.Assert.*;
import org.junit.*;
import org.json.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import okhttp3.mockwebserver.*;

/** Loopback only; all app names, device IDs and payloads are synthetic. */
public class UsageCloudProtocolTest {
    private MockWebServer server; private Memory store; private Remote remote;
    static final String DAY="2026-10-05", OWN="android-test", MAC="mac-test";
    static String dayPath(String id){return "/dav/Test/usage-v1/days/day-"+id+"-"+DAY+".json";}
    static String manifestPath(String id){return "/dav/Test/usage-v1/manifest-"+id+".json";}
    static JSONObject shard(String id,String segment,long start,long end)throws Exception{
        return AndroidUsageStore.normalizeShard(new JSONObject().put("version",1).put("deviceId",id).put("deviceName",id).put("platform",id.startsWith("android")?"android":"darwin").put("date",DAY).put("timeZone","UTC").put("segments",new JSONArray().put(new JSONObject().put("id",segment).put("deviceId",id).put("start",start).put("end",end).put("state","active").put("timeZone","UTC").put("appName","Synthetic Notes").put("bundleId","test.notes"))));
    }
    static long at(int minute){return java.time.Instant.parse(DAY+"T01:00:00Z").toEpochMilli()+minute*60000;}
    static JSONObject manifest(String id,JSONObject shard)throws Exception{return new JSONObject().put("version",1).put("deviceId",id).put("deviceName",id).put("timeZone","UTC").put("platform",id.startsWith("android")?"android":"darwin").put("days",new JSONObject().put(DAY,new JSONObject().put("hash",UsageCloudProtocol.hash(shard.toString())).put("count",shard.getJSONArray("segments").length()).put("timeZone","UTC").put("updatedAt",1)));}
    static final class Memory implements UsageCloudProtocol.Store{
        Map<String,JSONObject> data=new LinkedHashMap<>();JSONObject state=new JSONObject();int imports;Map<String,String> blobs=new HashMap<>();
        public String deviceId(){return OWN;}public String deviceName(){return "Synthetic Android";}public String timeZone(){return "UTC";}
        public JSONArray listDays()throws Exception{JSONArray result=new JSONArray();for(JSONObject s:data.values())result.put(new JSONObject().put("deviceId",s.getString("deviceId")).put("date",DAY).put("hash",UsageCloudProtocol.hash(s.toString())));return result;}
        public JSONObject getShard(String id,String date)throws Exception{return new JSONObject(data.get(id).toString());}
        public void importShard(JSONObject s)throws Exception{String id=s.getString("deviceId");data.put(id,data.containsKey(id)?AndroidUsageStore.mergeShards(data.get(id),s):AndroidUsageStore.normalizeShard(s));imports++;}
        public JSONObject getSyncState()throws Exception{return new JSONObject(state.toString());}public void setSyncState(JSONObject value)throws Exception{state=new JSONObject(value.toString());}public void markUploaded(String n,String h){}
        public String readSyncBlob(String key){return blobs.get(key);}public void writeSyncBlob(String key,String body){blobs.put(key,body);}
    }
    static final class Remote extends Dispatcher{
        Map<String,String> files=new LinkedHashMap<>(),tags=new HashMap<>();List<String> puts=new ArrayList<>(),gets=new ArrayList<>();List<String> conditions=new ArrayList<>();int revisions=0;long uploadedBytes,downloadedBytes;boolean conflictDay,failManifest,noEtag;JSONObject conflictValue;
        void save(String path,String body){files.put(path,body);tags.put(path,"bare-"+(++revisions));}
        @Override public synchronized MockResponse dispatch(RecordedRequest request){try{
            String path=request.getPath(),method=request.getMethod();
            if(method.equals("MKCOL"))return new MockResponse().setResponseCode(405);
            if(method.equals("PROPFIND")){
                StringBuilder xml=new StringBuilder("<d:multistatus xmlns:d=\"DAV:\">");
                for(String name:files.keySet())if(name.contains("/manifest-"))xml.append("<d:response><d:href>").append(name).append("</d:href><d:propstat><d:prop><d:getetag>").append(tags.get(name).replace("\"","&quot;")).append("</d:getetag></d:prop></d:propstat></d:response>");
                return new MockResponse().setResponseCode(207).setBody(xml.append("</d:multistatus>").toString());
            }
            if(method.equals("GET")){
                gets.add(path);if(!files.containsKey(path))return new MockResponse().setResponseCode(404);
                if(tags.get(path).equals(request.getHeader("If-None-Match")))return new MockResponse().setResponseCode(304).setHeader("ETag",tags.get(path));
                downloadedBytes+=files.get(path).getBytes(StandardCharsets.UTF_8).length;MockResponse r=new MockResponse().setBody(files.get(path));if(!noEtag)r.setHeader("ETag",tags.get(path));return r;
            }
            if(method.equals("PUT")){
                uploadedBytes+=request.getBodySize();puts.add(path);conditions.add(request.getHeader("If-Match"));
                if(path.equals(dayPath(OWN))&&conflictDay){conflictDay=false;save(path,conflictValue.toString());return new MockResponse().setResponseCode(412);}
                if(path.equals(manifestPath(OWN))&&failManifest)return new MockResponse().setResponseCode(503);
                String expected=files.containsKey(path)?tags.get(path):null;
                if(expected==null&&!"*".equals(request.getHeader("If-None-Match")))return new MockResponse().setResponseCode(412);
                if(expected!=null&&!expected.equals(request.getHeader("If-Match")))return new MockResponse().setResponseCode(412);
                save(path,request.getBody().readUtf8());return new MockResponse().setResponseCode(201).setHeader("ETag",tags.get(path));
            }return new MockResponse().setResponseCode(400);
        }catch(Exception error){return new MockResponse().setResponseCode(500);}}
    }
    @Before public void setup()throws Exception{server=new MockWebServer();remote=new Remote();server.setDispatcher(remote);server.start();store=new Memory();store.data.put(OWN,shard(OWN,"a",at(0),at(1)));}
    @After public void stop()throws Exception{server.shutdown();}
    private JSONObject run()throws Exception{return run(null);}
    private JSONObject run(String requestedDevice)throws Exception{
        UsageCloudProtocol.Transport transport=(method,url,headers,body)->UsageCloudSync.executeBounded(WebDavHttp.newCall(method,url,headers,body==null?null:body.getBytes(StandardCharsets.UTF_8),2000,2000,4000));
        for(int batch=0;batch<30;batch++){JSONObject result=new UsageCloudProtocol(store,transport,server.url("/dav").toString(),"Test","synthetic",true,()->at(0)).run(DAY,requestedDevice);if(!result.optString("reason").equals("batch-limit"))return result;}throw new Exception("Synthetic batches did not finish");
    }
    private JSONObject decoded(String id)throws Exception{
        JSONObject header=new JSONObject(remote.files.get(dayPath(id)));if(header.optInt("version")==1)return header;
        JSONArray segments=new JSONArray(),parts=header.getJSONArray("parts");for(int i=0;i<parts.length();i++){JSONObject part=new JSONObject(remote.files.get("/dav/Test/usage-v1/parts/"+id+"/"+DAY+"/"+parts.getString(i)+".json"));JSONArray rows=part.getJSONArray("segments");for(int j=0;j<rows.length();j++)segments.put(rows.getJSONObject(j));}
        return AndroidUsageStore.normalizeShard(new JSONObject(header.toString()).put("version",1).put("segments",segments));
    }
    @Test public void firstUploadIsOwnedAndUnchangedCyclesStayLightweight()throws Exception{
        JSONObject mac=shard(MAC,"m",at(5),at(6));remote.save(dayPath(MAC),mac.toString());remote.save(manifestPath(MAC),manifest(MAC,mac).toString());
        JSONObject result=run(MAC);assertEquals(1,result.getInt("uploaded"));assertEquals(1,result.getInt("downloaded"));assertEquals(mac.toString(),remote.files.get(dayPath(MAC)));assertTrue(store.data.containsKey(MAC));
        assertEquals(3,remote.puts.size());assertTrue(remote.puts.stream().allMatch(p->p.contains(OWN)));
        // Export only synthetic loopback payloads for the shared JavaScript reader contract check.
        java.io.File project=new java.io.File(System.getProperty("user.dir"));while(project!=null&&!new java.io.File(project,"shared/usage-model.js").isFile())project=project.getParentFile();
        assertNotNull(project);java.io.File fixture=new java.io.File(project,".mac-build/android-usage-protocol-fixture.json");fixture.getParentFile().mkdirs();
        JSONObject exported=new JSONObject().put("synthetic",true).put("rawDay",remote.files.get(dayPath(OWN))).put("rawManifest",remote.files.get(manifestPath(OWN))).put("parts",new JSONObject(remote.files));
        java.nio.file.Files.write(fixture.toPath(),exported.toString(2).getBytes(StandardCharsets.UTF_8));
        remote.gets.clear();remote.puts.clear();assertEquals(0,run().getInt("uploaded"));
        assertEquals(Collections.singletonList(dayPath(OWN)),remote.gets);assertFalse(remote.gets.contains(dayPath(MAC)));assertTrue(remote.puts.isEmpty());
        remote.gets.clear();run();assertEquals(Collections.singletonList(dayPath(OWN)),remote.gets);
    }
    @Test public void conflictReadsAndMergesBeforeConditionalRetry()throws Exception{
        JSONObject prior=shard(OWN,"p",at(2),at(3));remote.save(dayPath(OWN),prior.toString());remote.conflictDay=true;remote.conflictValue=AndroidUsageStore.mergeShards(prior,shard(OWN,"q",at(4),at(5)));
        assertEquals("ok",run().getString("status"));assertEquals(3,decoded(OWN).getJSONArray("segments").length());assertEquals("bare-1",remote.conditions.get(remote.puts.indexOf(dayPath(OWN))));assertNotNull(remote.conditions.get(remote.puts.lastIndexOf(dayPath(OWN))));
    }
    @Test public void weakAndBareEtagAreNotRequoted()throws Exception{
        remote.save(dayPath(OWN),shard(OWN,"p",at(2),at(3)).toString());remote.tags.put(dayPath(OWN),"W/\"opaque-17\"");run();assertEquals("W/\"opaque-17\"",remote.conditions.get(remote.puts.indexOf(dayPath(OWN))));
    }
    @Test public void missingEtagNeverCausesAnUnconditionalOverwrite()throws Exception{
        String before=shard(OWN,"p",at(2),at(3)).toString();remote.save(dayPath(OWN),before);remote.noEtag=true;
        try{run();fail("Should refuse an unsafe write");}catch(Exception expected){assertTrue(expected.getMessage().contains("ETag"));}
        assertEquals(before,remote.files.get(dayPath(OWN)));assertTrue(remote.puts.isEmpty());assertEquals(1,store.data.get(OWN).getJSONArray("segments").length());
    }
    @Test public void failedManifestPublicationIsDurableAndRetriesWithoutDayUpload()throws Exception{
        remote.failManifest=true;JSONObject waiting=run();assertEquals("deferred",waiting.getString("status"));assertEquals(503,waiting.getInt("httpStatus"));
        assertTrue(store.state.getJSONObject("pendingManifest").has(DAY));String uploaded=remote.files.get(dayPath(OWN));remote.failManifest=false;remote.puts.clear();run();
        assertEquals(uploaded,remote.files.get(dayPath(OWN)));assertFalse(remote.puts.contains(dayPath(OWN)));assertTrue(remote.puts.contains(manifestPath(OWN)));assertEquals(0,store.state.getJSONObject("pendingManifest").length());
    }
    @Test public void changedRemoteDeviceDownloadsOnlyRequestedDay()throws Exception{
        run();JSONObject mac=shard(MAC,"m",at(5),at(6));remote.save(dayPath(MAC),mac.toString());remote.save(manifestPath(MAC),manifest(MAC,mac).toString());remote.puts.clear();remote.gets.clear();assertEquals(1,run(MAC).getInt("downloaded"));assertEquals(mac.toString(),store.data.get(MAC).toString());assertTrue(remote.puts.isEmpty());
    }
    @Test public void ownerIdentityMismatchIsRejectedBeforeAnyWrite()throws Exception{
        remote.save(dayPath(OWN),shard(MAC,"m",at(5),at(6)).toString());try{run();fail("Mismatched owner must fail");}catch(Exception expected){}assertTrue(remote.puts.isEmpty());
    }
    @Test public void dtdAndExternalEntitiesAreRejectedWithoutAnyFollowup()throws Exception{
        final int[] requests={0};UsageCloudProtocol.Transport transport=(m,u,h,b)->{requests[0]++;return new UsageCloudProtocol.Response(207,"<!DOCTYPE d:multistatus [<!ENTITY x SYSTEM 'file:///not-readable'>]><d:multistatus xmlns:d=\"DAV:\">&x;</d:multistatus>","");};
        try{new UsageCloudProtocol(store,transport,"https://example.invalid/dav","Test","test",false).run(DAY,null);fail("DTD must not be parsed");}catch(Exception expected){assertTrue(expected.getMessage().contains("不允许"));}assertEquals(1,requests[0]);assertEquals(1,store.data.size());
    }
    @Test public void insecureOrMalformedDestinationIsRejected()throws Exception{
        for(String base:Arrays.asList("http://example.com/dav","https://name:password@example.com/dav","https://example.com/dav?token=secret"))try{new UsageCloudProtocol(store,(m,u,h,b)->null,base,"Test","u",false);fail(base);}catch(Exception expected){}
        for(String folder:Arrays.asList("../outside","one//two","one\\two"))try{new UsageCloudProtocol(store,(m,u,h,b)->null,"https://example.com/dav",folder,"u",false);fail(folder);}catch(Exception expected){}
    }
    @Test public void changedIntervalUsesOneBlockAndCachedRestartHasNoBodyDownloads()throws Exception{
        JSONArray rows=new JSONArray();for(int i=0;i<1024;i++)rows.put(shard(OWN,"s"+i,at(i),at(i)+30000).getJSONArray("segments").getJSONObject(0));
        JSONObject source=shard(OWN,"unused",at(0),at(1)).put("segments",rows);store.data.put(OWN,AndroidUsageStore.normalizeShard(source));run();
        long full=store.data.get(OWN).toString().getBytes(StandardCharsets.UTF_8).length,before=remote.uploadedBytes;remote.puts.clear();
        rows.getJSONObject(1023).put("end",at(1023)+31000);store.data.put(OWN,AndroidUsageStore.normalizeShard(source));run();
        assertTrue("changed upload must be less than 8 percent of the old whole day",remote.uploadedBytes-before<full*.08);
        assertEquals(1,remote.puts.stream().filter(name->name.contains("/parts/")).count());assertFalse(remote.puts.contains(manifestPath(OWN)));
        remote.puts.clear();before=remote.downloadedBytes;run();assertTrue(remote.puts.isEmpty());assertEquals(before,remote.downloadedBytes);
        String key=store.blobs.keySet().iterator().next();store.blobs.put(key,"corrupt cache");run();assertEquals(1024,store.data.get(OWN).getJSONArray("segments").length());
    }
    @Test public void nativeReaderConsumesSharedJavascriptVersionTwoFixture()throws Exception{
        java.io.File project=new java.io.File(System.getProperty("user.dir"));while(project!=null&&!new java.io.File(project,"shared/usage-model.js").isFile())project=project.getParentFile();assertNotNull(project);
        JSONObject input=new JSONObject(new String(java.nio.file.Files.readAllBytes(new java.io.File(project,"tools/fixtures/js-usage-v2-wire.json").toPath()),StandardCharsets.UTF_8));assertTrue(input.getBoolean("synthetic"));
        JSONObject files=input.getJSONObject("files");for(String name:AndroidUsageTimeline.keys(files))remote.save(name.replace("/dav/CalendarSync/","/dav/Test/"),files.getString(name));store.data.clear();
        UsageCloudProtocol.Transport transport=(method,url,headers,body)->UsageCloudSync.executeBounded(WebDavHttp.newCall(method,url,headers,body==null?null:body.getBytes(StandardCharsets.UTF_8),2000,2000,4000));
        assertEquals("ok",new UsageCloudProtocol(store,transport,server.url("/dav").toString(),"Test","synthetic",true).run("2026-10-04",MAC).getString("status"));
        JSONArray rows=store.data.get(MAC).getJSONArray("segments");assertEquals(2,rows.length());assertEquals("fixture-active",rows.getJSONObject(0).getString("id"));assertEquals("locked",rows.getJSONObject(1).getString("state"));assertEquals("off",rows.getJSONObject(1).getString("displayState"));assertTrue(remote.puts.isEmpty());
    }
    @Test public void corruptRemoteChunkCannotImportOrAcknowledgePartialData()throws Exception{
        run();String part=remote.files.keySet().stream().filter(name->name.contains("/parts/")).findFirst().get();remote.save(part,"{}");store=new Memory();
        try{run();fail("corrupt chunk must fail");}catch(Exception expected){assertTrue(expected.getMessage().contains("校验"));}
        assertEquals(0,store.imports);assertTrue(store.data.isEmpty());assertFalse(store.state.optJSONObject("downloaded")!=null&&store.state.getJSONObject("downloaded").length()>0);
    }

    @Test public void archivedDayUsesOneWholeSnapshotWithoutParts()throws Exception{
        UsageCloudProtocol.Transport transport=(method,url,headers,body)->UsageCloudSync.executeBounded(WebDavHttp.newCall(method,url,headers,body==null?null:body.getBytes(StandardCharsets.UTF_8),2000,2000,4000));
        assertEquals("ok",new UsageCloudProtocol(store,transport,server.url("/dav").toString(),"Test","synthetic",true,()->at(24*60)).run(DAY,null).getString("status"));
        assertEquals(1,new JSONObject(remote.files.get(dayPath(OWN))).getInt("version"));assertEquals(2,remote.puts.size());assertFalse(remote.puts.stream().anyMatch(name->name.contains("/parts/")));
    }
    @Test public void boundedCurrentDayPreservesReceiptsUntilTheNextBatch()throws Exception{
        JSONArray rows=new JSONArray();for(int i=0;i<512;i++)rows.put(shard(OWN,"bounded"+i,at(i),at(i)+30000).getJSONArray("segments").getJSONObject(0));store.data.put(OWN,AndroidUsageStore.normalizeShard(shard(OWN,"unused",at(0),at(1)).put("segments",rows)));
        UsageCloudProtocol.Transport transport=(method,url,headers,body)->UsageCloudSync.executeBounded(WebDavHttp.newCall(method,url,headers,body==null?null:body.getBytes(StandardCharsets.UTF_8),2000,2000,4000));JSONObject first=new UsageCloudProtocol(store,transport,server.url("/dav").toString(),"Test","synthetic",true,()->at(0)).run(DAY,null);
        assertEquals("deferred",first.getString("status"));assertEquals("batch-limit",first.getString("reason"));assertFalse(remote.files.containsKey(manifestPath(OWN)));assertTrue(store.state.getJSONObject("pendingParts").getJSONObject(DAY).length()>0);assertEquals("ok",run().getString("status"));assertEquals(512,decoded(OWN).getJSONArray("segments").length());assertEquals(32,remote.puts.stream().filter(name->name.contains("/parts/")).count());
    }
    @Test public void nativeRateResponsesReturnSpecificDeferredStateAndLastSuccess()throws Exception{
        store.state.put("destination",UsageCloudProtocol.hash("https://example.invalid/dav"+'\0'+"Synthetic"+'\0'+"user")).put("status",new JSONObject().put("status","ok").put("lastSyncedAt",123));final int[] count={0};UsageCloudProtocol.Transport transport=(method,url,headers,body)->{count[0]++;return new UsageCloudProtocol.Response(429,"","","120",null);};
        JSONObject result=new UsageCloudProtocol(store,transport,"https://example.invalid/dav","Synthetic","user",false).run(DAY,null);assertEquals("deferred",result.getString("status"));assertEquals("rate-limit",result.getString("reason"));assertEquals(429,result.getInt("httpStatus"));assertEquals(123,result.getLong("lastSyncedAt"));assertTrue(result.getLong("retryAt")>System.currentTimeMillis()+110000);assertEquals(1,count[0]);
    }

}
