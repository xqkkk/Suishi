package com.mycalendar.sync;

import org.json.JSONArray;
import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;

/** Pure cache/operation rules; tested without Android or a real cloud account. */
final class WidgetSyncSupport {
    interface Cache { String read(String key) throws Exception; boolean exists(String key); void write(String key,String value) throws Exception; default void writeDocument(String key,JSONObject value)throws Exception{write(key,DocMerge.canonical(value));} }
    interface Fetcher { String get(String name) throws Exception; }
    static String hash(String text) throws Exception { byte[] bytes=MessageDigest.getInstance("SHA-256").digest((text==null?"":text).getBytes(StandardCharsets.UTF_8));StringBuilder value=new StringBuilder();for(byte item:bytes)value.append(String.format(Locale.ROOT,"%02x",item&255));return value.toString(); }
    static String fileKey(String name) throws Exception{return "remote-"+hash(name);}
    static JSONObject catalog(List<WebDavClient.Entry> entries)throws Exception{JSONObject result=new JSONObject();for(WebDavClient.Entry item:entries)result.put(item.name,new JSONObject().put("etag",item.etag==null?"":item.etag).put("size",item.size));return result;}
    static boolean reusable(List<WebDavClient.Entry> entries,JSONObject manifest,Cache cache)throws Exception{
        if(manifest.length()!=entries.size())return false;
        for(WebDavClient.Entry item:entries){JSONObject saved=manifest.optJSONObject(item.name);if(item.etag==null||item.etag.isEmpty()||saved==null||!item.etag.equals(saved.optString("etag"))||item.size!=saved.optLong("size")||!cache.exists(fileKey(item.name)))return false;}return true;
    }
    static JSONObject updateCache(List<WebDavClient.Entry> entries,JSONObject prior,Cache cache,Fetcher fetch)throws Exception{
        JSONObject next=new JSONObject();for(WebDavClient.Entry item:entries){String key=fileKey(item.name);JSONObject before=prior.optJSONObject(item.name);boolean cached=item.etag!=null&&!item.etag.isEmpty()&&before!=null&&item.etag.equals(before.optString("etag"))&&item.size==before.optLong("size")&&cache.exists(key);
            if(cached){next.put(item.name,new JSONObject(before.toString()));continue;}
            String raw=fetch.get(item.name);if(raw==null)continue;if(DocMerge.unwrap(raw)==null)throw new Exception("同步文件格式无效，保留上次快照");
            if(!raw.equals(cache.read(key)))cache.write(key,raw);
            next.put(item.name,new JSONObject().put("etag",item.etag==null?"":item.etag).put("size",item.size).put("hash",hash(raw)));
        }return next;
    }
    static List<JSONObject> documents(JSONObject manifest,Cache cache)throws Exception{List<String> names=new ArrayList<>();Iterator<String> keys=manifest.keys();while(keys.hasNext())names.add(keys.next());Collections.sort(names);List<JSONObject> docs=new ArrayList<>();for(String name:names){JSONObject doc=DocMerge.unwrap(cache.read(fileKey(name)));if(doc!=null)docs.add(doc);}return docs;}
    static JSONObject mergeDocuments(JSONObject manifest,Cache cache,String local)throws Exception{
        List<String> names=new ArrayList<>();manifest.keys().forEachRemaining(names::add);Collections.sort(names);
        JSONObject merged=DocMerge.mergeAll(Collections.emptyList());
        for(String name:names){String raw=cache.read(fileKey(name));JSONObject incoming=DocMerge.unwrap(raw);raw=null;if(incoming==null)throw new Exception("缓存的同步文档暂无法读取，保留上次快照");DocMerge.accumulate(merged,incoming);incoming=null;}
        if(local!=null&&!local.isEmpty()){JSONObject incoming=DocMerge.unwrap(local);if(incoming==null)throw new Exception("本机同步文档暂无法读取，保留上次快照");DocMerge.accumulate(merged,incoming);incoming=null;}
        String previous=cache.read("merged");if(previous!=null){JSONObject incoming=DocMerge.unwrap(previous);if(incoming==null)throw new Exception("上次合并快照暂无法读取，保留现有数据");DocMerge.accumulate(merged,incoming);}
        return merged;
    }
    static String readText(java.io.InputStream input,long bytes)throws Exception{
        try(java.io.InputStream stream=input;java.io.Reader reader=new java.io.InputStreamReader(stream,StandardCharsets.UTF_8.newDecoder().onMalformedInput(java.nio.charset.CodingErrorAction.REPORT).onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPORT))){int capacity=(int)Math.max(16,Math.min(bytes,Integer.MAX_VALUE-16));StringBuilder text=new StringBuilder(capacity);char[] buffer=new char[8192];int count;while((count=reader.read(buffer))>=0)text.append(buffer,0,count);return text.toString();}
    }
    static boolean sameSnapshot(JSONObject before,JSONObject after)throws Exception{if(before==null||after==null)return false;JSONObject a=new JSONObject(before.toString()),b=new JSONObject(after.toString());a.remove("updatedAt");b.remove("updatedAt");return DocMerge.canonical(a).equals(DocMerge.canonical(b));}
    /** Read-only CJN view; inactive links use independent calendar snapshots, never diary text. */
    static Map<String,String> calendarTextsForSnapshot(JSONObject doc,String tableId){
        Map<String,String> result=new HashMap<>();if(tableId==null||Arrays.asList("__proto__","constructor","prototype").contains(tableId))return result;JSONObject tables=doc==null?null:doc.optJSONObject("tables"),table=tables==null?null:tables.optJSONObject(tableId);
        if(table==null||DocMerge.isDeleted(table))return result;JSONObject days=table.optJSONObject("days"),diary=doc.optJSONObject("diary"),entries=diary==null?null:diary.optJSONObject("entries");if(days==null||entries==null)return result;
        List<String> ids=new ArrayList<>();entries.keys().forEachRemaining(ids::add);Collections.sort(ids);
        for(String id:ids){JSONObject entry=entries.optJSONObject(id);if(entry==null||DocMerge.isDeleted(entry))continue;JSONObject details=entry.optJSONObject("details");if(details==null||details.optBoolean("template")||details.optBoolean("draft")||!details.optString("revisionOf","").isEmpty())continue;
            String kind=details.optString("recordKind","");if(kind.equals("event")||kind.equals("event-type"))continue;
            JSONObject link=details.optJSONObject("calendarLink");if(link==null||!(link.opt("version") instanceof Number)||link.optDouble("version")!=1||!(link.opt("active") instanceof Boolean)||!tableId.equals(link.optString("tableId")))continue;
            String date=normalDate(link.optString("dateKey"));if(date.isEmpty())continue;JSONObject cell=findCalendarCell(days,date);if(cell==null||DocMerge.isDeleted(cell))continue;
            String text;
            if(link.optBoolean("active")){
                if(details.optBoolean("hidden")||details.optLong("trashedAt")>0||!date.equals(normalDate(entry.optString("date"))))continue;
                JSONObject body=details.optJSONObject("calendarText");if(!validCalendarText(body))continue;text=body.optString("text");
            }else{
                JSONObject snapshot=link.optJSONObject("calendarSnapshot");if(snapshot==null||!(snapshot.opt("text") instanceof String)||!(snapshot.opt("updatedAt") instanceof Number)||snapshot.optDouble("updatedAt")<0)continue;
                text=snapshot.optString("text");long threshold=Math.max(Math.max(0,snapshot.optLong("updatedAt")),Math.max(0,snapshot.optLong("calendarTextClock")));
                JSONObject clocks=entry.optJSONObject("detailsClocks"),independent=details.optJSONObject("calendarCellText");long changed=clocks==null?0:Math.max(0,clocks.optLong("details.calendarCellText"));
                if(validCalendarText(independent)&&changed>threshold)text=independent.optString("text");
            }
            result.put(date,text);
        }return result;
    }
    static boolean validCalendarText(JSONObject value){return value!=null&&value.opt("version") instanceof Number&&value.optDouble("version")==1&&value.opt("text") instanceof String;}
    static String normalDate(String value){try{if(!value.matches("[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}"))return "";String[] parts=value.split("-");int year=Integer.parseInt(parts[0]),month=Integer.parseInt(parts[1]),day=Integer.parseInt(parts[2]);if(year<100)return "";java.time.LocalDate.of(year,month,day);return year+"-"+month+"-"+day;}catch(RuntimeException invalid){return "";}}
    static JSONObject findCalendarCell(JSONObject days,String date){if(days==null)return null;JSONObject exact=days.optJSONObject(date);if(exact!=null)return exact;List<String> keys=new ArrayList<>();days.keys().forEachRemaining(keys::add);Collections.sort(keys);for(String key:keys)if(date.equals(normalDate(key)))return days.optJSONObject(key);return null;}
    static String actionKey(JSONObject action)throws Exception{return action.has("opId")?action.getString("opId"):DocMerge.canonical(action);}
    static JSONArray acknowledge(JSONArray live,Set<String> accepted)throws Exception{JSONArray result=new JSONArray();for(int i=0;i<live.length();i++){JSONObject value=live.optJSONObject(i);if(value==null||!accepted.contains(actionKey(value)))result.put(live.get(i));}return result;}
    static JSONObject todoHolder(JSONObject table,String date){return date.isEmpty()?table.optJSONObject("todos"):table.optJSONObject("dayTodos")==null?null:table.optJSONObject("dayTodos").optJSONObject(date);}
    static final class Actions { final JSONObject patch=new JSONObject();final Set<String> accepted=new HashSet<>(); }
    static Actions apply(JSONObject merged,JSONArray pending)throws Exception{
        Actions result=new Actions();JSONObject tables=merged.optJSONObject("tables"),patchTables=new JSONObject();if(tables==null)return result;
        for(int i=0;i<pending.length();i++){JSONObject action=pending.optJSONObject(i);if(action==null)continue;String id=action.optString("id"),date=action.optString("date"),target=action.optString("tableId");
            // Old queued actions without a table id may be resolved only uniquely.
            if(target.isEmpty()){List<String> matches=new ArrayList<>();Iterator<String> keys=tables.keys();while(keys.hasNext()){String candidate=keys.next();JSONObject table=tables.optJSONObject(candidate);if(table==null||DocMerge.isDeleted(table)||DocMerge.isArchived(table))continue;JSONObject holder=todoHolder(table,date);if(holder!=null&&holder.has(id))matches.add(candidate);}if(matches.size()!=1)continue;target=matches.get(0);}
            JSONObject table=tables.optJSONObject(target);if(table==null||DocMerge.isDeleted(table)){result.accepted.add(actionKey(action));continue;}if(DocMerge.isArchived(table))continue;
            JSONObject holder=todoHolder(table,date),entry=holder==null?null:holder.optJSONObject(id);if(entry==null||DocMerge.isDeleted(entry)){result.accepted.add(actionKey(action));continue;}
            long at=action.optLong("at",0);if(at<entry.optLong("updatedAt",0)){result.accepted.add(actionKey(action));continue;}
            JSONObject updated=new JSONObject(entry.toString());updated.put("done",action.optBoolean("done"));updated.put("updatedAt",at);holder.put(id,updated);
            JSONObject patchTable=patchTables.optJSONObject(target);if(patchTable==null){patchTable=new JSONObject().put("name",table.optString("name")).put("order",table.optInt("order",0)).put("updatedAt",table.optLong("updatedAt",0)).put("days",new JSONObject()).put("todos",new JSONObject()).put("dayTodos",new JSONObject());if(table.has("archive"))patchTable.put("archive",table.get("archive"));patchTables.put(target,patchTable);}
            JSONObject patchHolder=patchTable.getJSONObject("todos");if(!date.isEmpty()){JSONObject days=patchTable.getJSONObject("dayTodos");if(!days.has(date))days.put(date,new JSONObject());patchHolder=days.getJSONObject(date);}patchHolder.put(id,updated);result.accepted.add(actionKey(action));
        }
        result.patch.put("tables",patchTables).put("tags",new JSONObject());return result;
    }
    static JSONObject accumulate(JSONObject prior,JSONObject patch){return DocMerge.mergeAll(Arrays.asList(prior==null?new JSONObject():prior,patch));}
}
