package com.mycalendar.sync;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayInputStream;
import java.net.URI;
import java.net.URLDecoder;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import javax.xml.parsers.DocumentBuilderFactory;
import org.w3c.dom.*;

/** Separate usage-v1 protocol. Own-device writes only, always conditional. */
final class UsageCloudProtocol {
    static final int MAX_BYTES = 24 * 1024 * 1024;
    interface Store {
        String deviceId(); String deviceName(); String timeZone();
        JSONArray listDays() throws Exception;
        JSONObject getShard(String deviceId, String date) throws Exception;
        void importShard(JSONObject value) throws Exception;
        JSONObject getSyncState() throws Exception;
        void setSyncState(JSONObject value) throws Exception;
        void markUploaded(String name, String hash) throws Exception;
        default String readSyncBlob(String hash) throws Exception { return null; }
        default void writeSyncBlob(String hash, String body) throws Exception {}
    }
    interface Transport { Response request(String method, String url, Map<String,String> headers, String body) throws Exception; }
    static final class Response {
        final int status; final String body, etag,retryAfter,serverDate;
        Response(int status,String body,String etag){this(status,body,etag,null,null);}
        Response(int status,String body,String etag,String retryAfter,String serverDate){this.status=status;this.body=body==null?"":body;this.etag=etag==null?"":etag;this.retryAfter=retryAfter;this.serverDate=serverDate;}
    }
    static final class Conflict extends Exception { Conflict(){super("使用时间云端已更新，稍后合并重试");} }
    private final Store store; private final Transport transport;
    private final String folder, root, days, destination;
    private JSONObject state; private boolean foldersReady;
    private final long deadline;private final java.util.function.LongSupplier clock;private int requestCount;private final Set<String> createdFolders=new HashSet<>(),uploadedThisCycle=new HashSet<>();

    UsageCloudProtocol(Store store, Transport transport, String baseUrl, String folder, String username, boolean allowLoopback) throws Exception {this(store,transport,baseUrl,folder,username,allowLoopback,System::currentTimeMillis);}
    UsageCloudProtocol(Store store,Transport transport,String baseUrl,String folder,String username,boolean allowLoopback,java.util.function.LongSupplier clock)throws Exception{
        this.store=store; this.transport=transport;this.clock=clock;
        URI base=new URI(baseUrl);
        boolean loopback=allowLoopback && "http".equals(base.getScheme()) && Arrays.asList("localhost","127.0.0.1","::1","[::1]").contains(base.getHost());
        if (!("https".equals(base.getScheme())||loopback)||base.getHost()==null||base.getUserInfo()!=null||base.getQuery()!=null||base.getFragment()!=null) throw new Exception("使用时间同步需要有效的 HTTPS 地址");
        String path=folder.replaceAll("^/+|/+$", "");
        if(path.isEmpty()||path.matches("(?s).*[\\\\\\x00-\\x1f?#].*"))throw new Exception("同步目录无效");
        StringBuilder encoded=new StringBuilder();for(String part:path.split("/",-1)){if(part.isEmpty()||part.equals(".")||part.equals(".."))throw new Exception("同步目录无效");encoded.append(encode(part)).append('/');}
        this.folder=baseUrl.replaceAll("/+$", "")+"/"+encoded;this.root=this.folder+"usage-v1/";this.days=root+"days/";
        destination=hash(baseUrl.replaceAll("/+$", "")+'\0'+path+'\0'+username);deadline=clock.getAsLong()+180000;
    }
    private static String encode(String value) throws Exception {return URLEncoder.encode(value,"UTF-8").replace("+","%20");}
    static String hash(String text) throws Exception {byte[] bytes=MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));StringBuilder result=new StringBuilder();for(byte b:bytes)result.append(String.format(Locale.ROOT,"%02x",b&255));return result.toString();}
    private Response request(String method,String url,Map<String,String> headers,String body)throws Exception{
        if(Thread.currentThread().isInterrupted()||clock.getAsLong()>deadline||requestCount>=48)throw new SyncRequestBudget.Pause(System.currentTimeMillis()+30000,"batch-limit",0);requestCount++;
        Response r=transport.request(method,url,headers,body);
        if(r.body.getBytes(StandardCharsets.UTF_8).length>MAX_BYTES)throw new Exception("使用时间云端文件过大");
        if(r.status==403&&r.body.matches("(?i)The upstream traffic rate is exhausted\\. The free rate is \\d+ while you want to consume \\d+\\.?"))throw new Exception("坚果云上传流量不足；本机使用记录已保留，可在同步设置查看最近报告的余量");
        if(r.status==429||r.status==503)throw SyncRequestBudget.observe(SyncRequestBudget.normalize(null,System.currentTimeMillis()),r.status,r.retryAfter,r.serverDate,System.currentTimeMillis());
        if(r.status==401)throw new SyncRequestBudget.Failure("坚果云认证失败，请检查账号与应用密码",401,false);
        if(r.status==403)throw new SyncRequestBudget.Failure("坚果云拒绝此次使用时间请求（HTTP 403），记录已保留在本机",403,false);
        if(r.status==412)throw new Conflict();
        if(r.status>=300&&r.status<400&&r.status!=304)throw new Exception("同步服务器要求跳转，请填写最终地址");
        return r;
    }
    private Response get(String url,String etag)throws Exception{Map<String,String> h=new LinkedHashMap<>();if(etag!=null&&!etag.isEmpty())h.put("If-None-Match",etag);Response r=request("GET",url,h,null);if(r.status!=200&&r.status!=304&&r.status!=404)throw new SyncRequestBudget.Failure("读取使用时间失败：HTTP "+r.status,r.status,r.status>=500);return r;}
    private Response put(String url,String body,Response previous)throws Exception{
        Map<String,String> h=new LinkedHashMap<>();h.put("Content-Type","application/json; charset=utf-8");
        if(previous.status==404)h.put("If-None-Match","*");else if(previous.status==200&&!previous.etag.isEmpty())h.put("If-Match",previous.etag);else throw new Exception("云端未提供 ETag，使用时间已保留在本机");
        Response r=request("PUT",url,h,body);if(r.status!=200&&r.status!=201&&r.status!=204)throw new SyncRequestBudget.Failure("上传使用时间失败：HTTP "+r.status,r.status,r.status>=500);return r;
    }
    private void folder(String url)throws Exception{String key=hash(url);if(createdFolders.contains(url)||object("folders").optBoolean(key))return;Response r=request("MKCOL",url,Collections.emptyMap(),null);if(r.status!=201&&r.status!=405)throw new Exception("创建使用时间目录失败：HTTP "+r.status);createdFolders.add(url);object("folders").put(key,true);save();}
    private void ensureFolders()throws Exception{if(foldersReady)return;for(String url:Arrays.asList(folder,root,days))folder(url);foldersReady=true;}
    private JSONObject object(String key)throws Exception{JSONObject item=state.optJSONObject(key);if(item==null){item=new JSONObject();state.put(key,item);}return item;}
    private void save()throws Exception{store.setSyncState(new JSONObject(state.toString()));}
    private static List<String> keys(JSONObject value){List<String> result=new ArrayList<>();Iterator<String> iterator=value.keys();while(iterator.hasNext())result.add(iterator.next());Collections.sort(result);return result;}
    static boolean validId(String value){return value!=null&&value.matches("[A-Za-z0-9_-]{1,100}");}
    static boolean validDate(String value){return AndroidUsageStore.validDate(value);}
    private static JSONObject manifest(JSONObject value,String expected)throws Exception{
        if((value.optInt("version")!=1&&value.optInt("version")!=2)||!validId(value.optString("deviceId"))||!expected.equals(value.optString("deviceId"))||value.optJSONObject("days")==null||value.getJSONObject("days").length()>50000)throw new Exception("无效的使用时间云端目录");
        JSONObject input=value.getJSONObject("days");for(String date:keys(input)){JSONObject item=input.optJSONObject(date);if(!validDate(date)||item==null||!item.optString("hash").matches("[a-f0-9]{64}"))throw new Exception("无效的使用时间云端日期");}
        return value;
    }
    private static String childText(Element element,String name){NodeList list=element.getElementsByTagNameNS("*",name);return list.getLength()==0?"":list.item(0).getTextContent().trim();}
    private void refreshManifests()throws Exception{
        Map<String,String> headers=new LinkedHashMap<>();headers.put("Depth","1");headers.put("Content-Type","application/xml; charset=utf-8");
        Response listing=request("PROPFIND",root,headers,"<?xml version=\"1.0\"?><d:propfind xmlns:d=\"DAV:\"><d:prop><d:getetag/><d:resourcetype/></d:prop></d:propfind>");
        if(listing.status==404){state.put("manifests",new JSONObject()).put("folders",new JSONObject()).put("pendingParts",new JSONObject());createdFolders.clear();foldersReady=false;save();return;}if(listing.status!=207&&listing.status!=200)throw new SyncRequestBudget.Failure("检查使用时间更新失败：HTTP "+listing.status,listing.status,listing.status>=500);
        // Android's parser does not implement Xerces security feature switches.
        // Reject all DTD/entity declarations before parsing, then independently refuse
        // every external resolution. No unsupported-feature fallback can enable XXE.
        String upper=listing.body.toUpperCase(Locale.ROOT);
        if(upper.contains("<!DOCTYPE")||upper.contains("<!ENTITY"))throw new Exception("使用时间目录不允许 DTD 或外部实体");
        DocumentBuilderFactory f=DocumentBuilderFactory.newInstance();f.setNamespaceAware(true);f.setExpandEntityReferences(false);
        javax.xml.parsers.DocumentBuilder builder=f.newDocumentBuilder();
        builder.setEntityResolver((publicId,systemId)->{throw new org.xml.sax.SAXException("使用时间目录不允许外部实体");});
        Document document=builder.parse(new ByteArrayInputStream(listing.body.getBytes(StandardCharsets.UTF_8)));
        NodeList rows=document.getElementsByTagNameNS("*","response");if(rows.getLength()>=750)throw new Exception("使用时间设备目录过大");JSONObject manifests=object("manifests");Set<String> seen=new HashSet<>();
        for(int i=0;i<rows.getLength();i++){
            Element row=(Element)rows.item(i);if(row.getElementsByTagNameNS("*","collection").getLength()>0)continue;
            String href=childText(row,"href");String name=URLDecoder.decode(href.substring(href.lastIndexOf('/')+1),"UTF-8");
            if(!name.matches("manifest-[A-Za-z0-9_-]{1,100}\\.json"))continue;
            seen.add(name);String etag=childText(row,"getetag");JSONObject prior=manifests.optJSONObject(name);
            if(prior!=null&&!etag.isEmpty()&&etag.equals(prior.optString("listingEtag")))continue;
            Response r=get(root+encode(name),prior==null?"":prior.optString("httpEtag"));
            if(r.status==404)continue;if(r.status==304){if(prior!=null){prior.put("listingEtag",etag);manifests.put(name,prior);}continue;}
            JSONObject value=manifest(new JSONObject(r.body),name.substring(9,name.length()-5));
            manifests.put(name,new JSONObject().put("value",value).put("etag",r.etag).put("httpEtag",r.etag).put("listingEtag",etag));
        }
        for(String name:keys(manifests))if(!seen.contains(name))manifests.remove(name);
        state.put("lastManifestCheck",System.currentTimeMillis());save();
    }
    private static boolean validHash(String value){return value!=null&&value.matches("[a-f0-9]{64}");}
    private String partUrl(String id,String date,String key)throws Exception{
        if(!validId(id)||!validDate(date)||!validHash(key))throw new Exception("无效的使用时间分块路径");
        return root+"parts/"+encode(id)+"/"+date+"/"+key+".json";
    }
    private String readPart(String id,String date,String key)throws Exception{
        String body=null;try{body=store.readSyncBlob(key);}catch(Exception ignored){}
        if(body!=null&&key.equals(hash(body)))return body;
        Response got=get(partUrl(id,date,key),"");
        if(got.status!=200||!key.equals(hash(got.body)))throw new Exception("云端使用时间分块缺失或校验失败，本机记录已保留");
        try{store.writeSyncBlob(key,got.body);}catch(Exception ignored){}return got.body;
    }
    private String publishPart(String date,String body)throws Exception{
        String key=hash(body),url=partUrl(store.deviceId(),date,key);
        String cached=null;try{cached=store.readSyncBlob(key);}catch(Exception ignored){}if(cached!=null&&key.equals(hash(cached))){Response previous=get(url,"");if(previous.status==200){if(!key.equals(hash(previous.body)))throw new Exception("云端使用时间分块校验失败");return key;}}
        try{put(url,body,new Response(404,"",""));}catch(Conflict exists){}
        Response got=get(url,"");if(got.status!=200||!key.equals(hash(got.body)))throw new Exception("上传分块尚未通过校验，本机记录已保留");
        try{store.writeSyncBlob(key,got.body);}catch(Exception ignored){}return key;
    }
    private JSONObject dayIndex(JSONObject value,String id,String date)throws Exception{
        JSONArray parts=value.optJSONArray("parts");
        if(value.optInt("version")!=2||!value.optString("kind").equals("chronicle-usage-index")||!id.equals(value.optString("deviceId"))||!date.equals(value.optString("date"))||parts==null||parts.length()>6250||value.optInt("count",-1)<0||value.optInt("count")>100000)throw new Exception("云端使用时间索引无效，请使用最新版岁时");
        Set<String> seen=new HashSet<>();for(int i=0;i<parts.length();i++){String key=parts.getString(i);if(!validHash(key)||!seen.add(key))throw new Exception("云端使用时间分块标识无效");}return value;
    }
    private static final class RemoteDay{
        final Response response;final JSONObject shard,index;
        RemoteDay(Response r,JSONObject s,JSONObject i){response=r;shard=s;index=i;}
    }
    private RemoteDay readRemoteDay(String id,String date)throws Exception{
        String name="day-"+id+"-"+date+".json";JSONObject prior=object("downloaded").optJSONObject(name);
        boolean valid=prior!=null&&prior.has("body")&&hash(prior.getString("body")).equals(prior.optString("hash"));
        Response r=get(days+encode(name),valid?prior.optString("httpEtag"):"");
        if(r.status==304){if(!valid)throw new Exception("使用时间缓存不可用，请重试");r=new Response(200,prior.getString("body"),prior.optString("httpEtag"));}
        if(r.status==404)return new RemoteDay(r,null,null);
        JSONObject value=new JSONObject(r.body),header=null,shard;
        if(value.optInt("version")==1)shard=AndroidUsageStore.normalizeShard(value);
        else{
            header=dayIndex(value,id,date);JSONArray segments=new JSONArray(),parts=header.getJSONArray("parts");long bytes=0;
            JSONObject own=null,identity=null;JSONArray localRows=null;Map<String,Integer> localHashes=new HashMap<>();
            if(id.equals(store.deviceId())){try{own=store.getShard(id,date);}catch(Exception ignored){}if(own!=null){identity=new JSONObject(own.toString());localRows=identity.getJSONArray("segments");identity.remove("segments");for(int offset=0;offset<localRows.length();offset+=16)localHashes.put(hash(partBody(identity,localRows,offset)),offset);}}
            for(int i=0;i<parts.length();i++){
                String key=parts.getString(i),body=localHashes.containsKey(key)?partBody(identity,localRows,localHashes.get(key)):readPart(id,date,key);bytes+=body.getBytes(StandardCharsets.UTF_8).length;
                if(bytes>MAX_BYTES)throw new Exception("云端单日使用时间过大，本机记录已保留");
                JSONObject part=AndroidUsageStore.normalizeShard(new JSONObject(body));JSONArray rows=part.getJSONArray("segments");
                if(!id.equals(part.optString("deviceId"))||!date.equals(part.optString("date"))||rows.length()>16)throw new Exception("使用时间分块标识不匹配");
                for(int j=0;j<rows.length();j++)segments.put(rows.getJSONObject(j));
            }
            shard=AndroidUsageStore.normalizeShard(new JSONObject(header.toString()).put("version",1).put("segments",segments));
            if(shard.getJSONArray("segments").length()!=header.getInt("count"))throw new Exception("使用时间分块不完整，本机记录已保留");
        }
        if(!id.equals(shard.optString("deviceId"))||!date.equals(shard.optString("date")))throw new Exception("云端使用时间设备或日期不匹配");
        return new RemoteDay(r,shard,header);
    }
    private void rememberDay(String name,Response r)throws Exception{
        JSONObject value=new JSONObject().put("hash",hash(r.body)).put("etag",r.etag).put("httpEtag",r.etag);
        if(new JSONObject(r.body).optInt("version")==2)value.put("body",r.body).put("accessedAt",System.currentTimeMillis());JSONObject downloaded=object("downloaded");downloaded.put(name,value);
        List<String> headers=new ArrayList<>();long size=0;for(String key:keys(downloaded)){JSONObject entry=downloaded.getJSONObject(key);if(entry.has("body")){headers.add(key);size+=entry.getString("body").length()*2L;}}
        Collections.sort(headers,(a,b)->Long.compare(downloaded.optJSONObject(a).optLong("accessedAt"),downloaded.optJSONObject(b).optLong("accessedAt")));int count=headers.size();for(String key:headers){if(count<=32&&size<=2*1024*1024)break;if(key.equals(name))continue;JSONObject entry=downloaded.getJSONObject(key);size-=entry.getString("body").length()*2L;entry.remove("body");count--;}

    }
    private static String partBody(JSONObject identity,JSONArray segments,int offset)throws Exception{JSONObject part=new JSONObject(identity.toString());JSONArray rows=new JSONArray();for(int i=offset;i<Math.min(offset+16,segments.length());i++)rows.put(segments.getJSONObject(i));return part.put("segments",rows).toString();}
    private JSONObject uploadPastDay(JSONObject meta)throws Exception{
        String date=meta.getString("date"),name="day-"+store.deviceId()+"-"+date+".json",url=days+encode(name);
        for(int attempt=0;attempt<4;attempt++){
            RemoteDay before=readRemoteDay(store.deviceId(),date);JSONObject own=store.getShard(store.deviceId(),date),merged=before.shard==null?AndroidUsageStore.normalizeShard(own):AndroidUsageStore.mergeShards(before.shard,own);String body=merged.toString(),key=hash(body);
            try{Response after=body.equals(before.response.body)?before.response:put(url,body,before.response);if(!body.equals(before.response.body)){after=get(url,"");if(!body.equals(after.body))throw new Conflict();}
                store.importShard(merged);store.markUploaded(name,key);object("uploaded").put(name,key);rememberDay(name,after);uploadedThisCycle.add(name);object("pendingParts").remove(date);
                JSONObject change=new JSONObject().put("date",date).put("format",1).put("hash",key).put("count",merged.getJSONArray("segments").length()).put("updatedAt",System.currentTimeMillis()).put("timeZone",merged.optString("timeZone",store.timeZone()));object("pendingManifest").put(date,change);save();return change;
            }catch(Conflict changed){if(attempt==3)throw changed;}
        }throw new Exception("历史使用时间尚未合并完成");
    }
    private JSONObject uploadDay(JSONObject meta)throws Exception{
        String date=meta.getString("date"),name="day-"+store.deviceId()+"-"+date+".json",url=days+encode(name);
        if(date.compareTo(AndroidUsageTimeline.day(clock.getAsLong(),meta.optString("timeZone",store.timeZone())))<0)return uploadPastDay(meta);
        for(String folder:Arrays.asList(root+"parts/",root+"parts/"+store.deviceId()+"/",root+"parts/"+store.deviceId()+"/"+date+"/")){
            folder(folder);
        }
        for(int attempt=0;attempt<4;attempt++){
            RemoteDay before=readRemoteDay(store.deviceId(),date);if(before.response.status==200&&before.response.etag.isEmpty())throw new Exception("云端未提供 ETag，本机记录已保留");JSONObject own=store.getShard(store.deviceId(),date);if(own==null)throw new Exception("本机使用时间分片不可用");
            JSONObject upload=before.shard==null?AndroidUsageStore.normalizeShard(own):AndroidUsageStore.mergeShards(before.shard,own);
            JSONObject identity=new JSONObject(upload.toString());JSONArray segments=identity.getJSONArray("segments"),parts=new JSONArray();identity.remove("segments");JSONObject header=new JSONObject(identity.toString());
            header.put("version",2).put("kind","chronicle-usage-index").put("count",segments.length()).put("parts",parts);
            JSONObject receipts=object("pendingParts").optJSONObject(date);if(receipts==null){receipts=new JSONObject();object("pendingParts").put(date,receipts);}Set<String> existing=new HashSet<>(keys(receipts));if(before.index!=null){JSONArray items=before.index.getJSONArray("parts");for(int i=0;i<items.length();i++)existing.add(items.getString(i));}
            for(int offset=0;offset<segments.length();offset+=16){
                JSONObject piece=new JSONObject(identity.toString());JSONArray rows=new JSONArray();for(int i=offset;i<Math.min(offset+16,segments.length());i++)rows.put(segments.getJSONObject(i));piece.put("segments",rows);
                String body=piece.toString(),key=hash(body);if(!existing.contains(key)){publishPart(date,body);receipts.put(key,true);if(parts.length()%16==15)save();}parts.put(key);
            }
            save();String body=header.toString(),localHash=hash(upload.toString());
            try{
                if(!body.equals(before.response.body))put(url,body,before.response);
                Response after=body.equals(before.response.body)?before.response:get(url,"");if(!body.equals(after.body))throw new Conflict();
                store.importShard(upload);store.markUploaded(name,localHash);rememberDay(name,after);uploadedThisCycle.add(name);object("uploaded").put(name,localHash);object("pendingParts").remove(date);
                JSONObject change=new JSONObject().put("date",date).put("format",2).put("hash",hash(body)).put("count",segments.length()).put("updatedAt",System.currentTimeMillis()).put("timeZone",upload.optString("timeZone",store.timeZone()));
                JSONObject current=object("manifests").optJSONObject("manifest-"+store.deviceId()+".json");JSONObject prior=current==null?null:current.getJSONObject("value").getJSONObject("days").optJSONObject(date);
                if(prior==null||prior.optInt("format")!=2)object("pendingManifest").put(date,change);save();return change;
            }catch(Conflict changed){if(attempt==3)throw changed;}
        }throw new Exception("使用时间云端合并未完成");
    }
    private void publishManifest()throws Exception{
        JSONObject pending=object("pendingManifest");if(pending.length()==0)return;String name="manifest-"+store.deviceId()+".json",url=root+encode(name);
        for(int attempt=0;attempt<4;attempt++){
            Response before=get(url,"");JSONObject value=before.status==200?manifest(new JSONObject(before.body),store.deviceId()):new JSONObject().put("version",2).put("deviceId",store.deviceId()).put("days",new JSONObject());
            value.put("deviceName",store.deviceName()).put("timeZone",store.timeZone()).put("platform","android");
            for(String date:keys(pending)){
                JSONObject c=new JSONObject(pending.getJSONObject(date).toString()),prior=value.getJSONObject("days").optJSONObject(date);
                if(c.optInt("format")==2){value.put("version",2);if(prior!=null&&prior.optInt("format")==2)continue;}
                c.remove("date");value.getJSONObject("days").put(date,c);
            }
            try{Response after=before.body.equals(value.toString())?before:put(url,value.toString(),before);Response verified=before.body.equals(value.toString())?before:get(url,"");if(!verified.body.equals(value.toString()))throw new Conflict();object("manifests").put(name,new JSONObject().put("value",value).put("etag",after.etag).put("httpEtag",after.etag).put("listingEtag",after.etag));state.put("pendingManifest",new JSONObject());save();return;}catch(Conflict changed){if(attempt==3)throw changed;}
        }
    }
    private int readDay(String date,String deviceId)throws Exception{
        if(!validDate(date)||(deviceId!=null&&!deviceId.isEmpty()&&!validId(deviceId)))throw new Exception("使用时间查询日期或设备无效");int downloaded=0;JSONObject manifests=object("manifests"),cached=object("downloaded");
        for(String key:keys(manifests)){
            JSONObject value=manifests.getJSONObject(key).getJSONObject("value");String id=value.getString("deviceId");if(deviceId!=null&&!deviceId.isEmpty()&&!id.equals(deviceId))continue;
            JSONObject meta=value.getJSONObject("days").optJSONObject(date);if(meta==null)continue;String name="day-"+id+"-"+date+".json";JSONObject prior=cached.optJSONObject(name);
            if(meta.optInt("format")!=2&&prior!=null&&meta.getString("hash").equals(prior.optString("hash")))continue;
            if(uploadedThisCycle.contains(name))continue;RemoteDay got=readRemoteDay(id,date);if(got.shard==null)continue;store.importShard(got.shard);
            if(prior==null||!prior.optString("hash").equals(hash(got.response.body)))downloaded++;rememberDay(name,got.response);
        }save();return downloaded;
    }
    JSONObject read(String date,String deviceId)throws Exception{
        JSONObject saved=store.getSyncState();state=saved!=null&&destination.equals(saved.optString("destination"))?saved:new JSONObject().put("destination",destination);
        if(store.deviceId().equals(deviceId)){JSONArray local=store.listDays();for(int i=0;i<local.length();i++){JSONObject day=local.getJSONObject(i);if(store.deviceId().equals(day.optString("deviceId"))&&date.equals(day.optString("date")))return new JSONObject().put("status","ok").put("downloaded",0).put("localOnly",true);}}
        long checked=state.optLong("lastManifestCheck"),now=System.currentTimeMillis();
        if(checked<=0||now<checked||now-checked>=300000)refreshManifests();
        return new JSONObject().put("status","ok").put("downloaded",readDay(date,deviceId));
    }
    JSONObject run(String date,String deviceId)throws Exception{
        if(!validId(store.deviceId()))throw new Exception("本机使用时间设备标识无效");JSONObject saved=store.getSyncState();state=saved!=null&&destination.equals(saved.optString("destination"))?saved:new JSONObject().put("destination",destination);
        JSONObject previousStatus=state.optJSONObject("status");state.put("status",new JSONObject().put("status","syncing").put("at",System.currentTimeMillis()).put("lastSyncedAt",previousStatus==null?0:previousStatus.optLong("lastSyncedAt")));save();
        try{
            refreshManifests();JSONArray listed=store.listDays();List<JSONObject> dirty=new ArrayList<>();JSONObject uploaded=object("uploaded");
            for(int i=0;i<listed.length();i++){JSONObject item=listed.getJSONObject(i);if(!store.deviceId().equals(item.optString("deviceId")))continue;String name="day-"+store.deviceId()+"-"+item.getString("date")+".json";JSONObject listing=object("manifests").optJSONObject("manifest-"+store.deviceId()+".json");if(!item.getString("hash").equals(uploaded.optString(name))||listing==null||!listing.getJSONObject("value").getJSONObject("days").has(item.getString("date")))dirty.add(item);}
            Collections.sort(dirty,(a,b)->b.optString("date").compareTo(a.optString("date")));int count=0;
            if(!dirty.isEmpty()||object("pendingManifest").length()>0){ensureFolders();for(JSONObject item:dirty){if(count==3)break;uploadDay(item);count++;}publishManifest();}
            int downloaded=readDay(date,deviceId==null||deviceId.isEmpty()?store.deviceId():deviceId);JSONObject result=new JSONObject().put("status","ok").put("uploaded",count).put("downloaded",downloaded).put("pending",Math.max(0,dirty.size()-count)).put("lastSyncedAt",System.currentTimeMillis());state.put("status",result);save();return result;
        }catch(SyncRequestBudget.Pause pause){JSONObject result=SyncRequestBudget.outcome(pause,previousStatus);state.put("status",result);save();return result;}catch(Exception error){state.put("status",SyncRequestBudget.outcome(error,previousStatus));save();throw error;}
    }
}
