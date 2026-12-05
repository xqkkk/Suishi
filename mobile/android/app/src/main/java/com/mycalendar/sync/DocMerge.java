package com.mycalendar.sync;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.HashSet;
import java.util.Arrays;
import java.util.Set;
import java.util.Calendar;
import java.util.GregorianCalendar;
import java.util.TimeZone;
import java.util.Locale;
import java.util.zip.CRC32;
import java.math.BigDecimal;
import java.nio.ByteBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;

/**
 * 同步文档的离线小组件快照。正文按记录时钟，原生日记详情按字段时钟合并。
 * 可移植尾块只校验、读取和原样保留，重新编码由 shared JS 模型负责。
 *
 * 注意：这里只做「读取与展示」用途的合并，不负责把合并结果写回云端
 * （写回由 App 内的 JS 引擎负责），避免两套实现产生分歧。
 */
public class DocMerge {

    /** 取出 payload 里的 doc 字段；兼容直接就是 doc 的情况 */
    public static JSONObject unwrap(String raw) {
        if (raw == null || raw.isEmpty()) return null;
        try {
            JSONObject parsed = new JSONObject(raw);
            JSONObject doc = parsed.optJSONObject("doc");
            return doc != null ? doc : parsed;
        } catch (Exception e) {
            return null;
        }
    }

    public static JSONObject mergeAll(List<JSONObject> docs) {
        JSONObject result = new JSONObject();
        try {
            result.put("tables", new JSONObject());
            result.put("tags", new JSONObject());
            result.put("version", 2);
            result.put("usage", new JSONObject());
            result.put("usageAnchor", JSONObject.NULL);
            result.put("diary", new JSONObject().put("entries", new JSONObject()).put("categories", new JSONObject()).put("tags", new JSONObject()));
        } catch (Exception ignored) { }

        for (JSONObject doc : docs) {
            if (doc == null) continue;
            mergeInto(result, doc);
        }
        return result;
    }

    /** Reuse one widget accumulator instead of retaining every full device document. */
    static void accumulate(JSONObject target, JSONObject source) {
        if(source!=null)mergeInto(target,source);
    }
    /** Stream a derived cache document without a second full JSON string/byte array. */
    static void writeDocument(java.io.Writer writer,Object value)throws Exception{
        if(value==null||value==JSONObject.NULL){writer.write("null");return;}
        if(value instanceof JSONObject){JSONObject object=(JSONObject)value;writer.write('{');boolean first=true;for(String key:keys(object)){if(!first)writer.write(',');first=false;writeString(writer,key);writer.write(':');writeDocument(writer,object.get(key));}writer.write('}');return;}
        if(value instanceof JSONArray){JSONArray array=(JSONArray)value;writer.write('[');for(int i=0;i<array.length();i++){if(i>0)writer.write(',');writeDocument(writer,array.get(i));}writer.write(']');return;}
        if(value instanceof String){writeString(writer,(String)value);return;}
        writer.write(canonical(value));
    }
    private static void writeString(java.io.Writer writer,String value)throws Exception{
        writer.write('"');int start=0;
        for(int i=0;i<value.length();i++){char character=value.charAt(i);boolean unpaired=Character.isHighSurrogate(character)?i+1>=value.length()||!Character.isLowSurrogate(value.charAt(i+1)):Character.isLowSurrogate(character)&&(i==0||!Character.isHighSurrogate(value.charAt(i-1)));
            if(character!='"'&&character!='\\'&&character>=32&&!unpaired)continue;
            if(i>start)writer.write(value,start,i-start);
            if(character=='"'||character=='\\'){writer.write('\\');writer.write(character);}else{String hex=Integer.toHexString(character);writer.write("\\u");for(int n=hex.length();n<4;n++)writer.write('0');writer.write(hex);}start=i+1;
        }
        if(start<value.length())writer.write(value,start,value.length()-start);writer.write('"');
    }

    private static void mergeInto(JSONObject target, JSONObject source) {
        try {
            JSONObject targetTables = target.getJSONObject("tables");
            JSONObject sourceTables = source.optJSONObject("tables");
            if (sourceTables != null) {
                Iterator<String> ids = sourceTables.keys();
                while (ids.hasNext()) {
                    String id = ids.next();
                    JSONObject incoming = sourceTables.optJSONObject(id);
                    if (incoming == null) continue;
                    JSONObject existing = targetTables.optJSONObject(id);
                    targetTables.put(id, existing == null ? copy(incoming) : mergeTable(existing, incoming));
                }
            }

            JSONObject targetTags = target.getJSONObject("tags");
            JSONObject sourceTags = source.optJSONObject("tags");
            if (sourceTags != null) mergeEntryMap(targetTags, sourceTags);
            mergeEntryMap(target.getJSONObject("usage"), source.optJSONObject("usage"));
            if (source.optJSONObject("usageAnchor") != null) target.put("usageAnchor", copy(newer(target.optJSONObject("usageAnchor"), source.getJSONObject("usageAnchor"))));
            JSONObject diary = target.getJSONObject("diary"), incomingDiary = source.optJSONObject("diary");
            if (incomingDiary != null) {
                JSONObject entries = diary.getJSONObject("entries"), incoming = incomingDiary.optJSONObject("entries");
                for (String id : keys(incoming)) if (incoming.optJSONObject(id) != null) entries.put(id, mergeDiary(entries.optJSONObject(id), incoming.getJSONObject(id)));
                mergeEntryMap(diary.getJSONObject("categories"), incomingDiary.optJSONObject("categories"));
                mergeEntryMap(diary.getJSONObject("tags"), incomingDiary.optJSONObject("tags"));
                JSONObject aliases=incomingDiary.optJSONObject("tagMerges");
                if(aliases!=null){
                    JSONObject normalized=new JSONObject();
                    for(String name:keys(aliases)){
                        JSONObject value=aliases.optJSONObject(name);String from=name.trim().replaceAll("\\s+"," "),to=value==null?"":value.optString("target").trim().replaceAll("\\s+"," ");
                        from=from.substring(0,Math.min(20,from.length()));to=to.substring(0,Math.min(20,to.length()));
                        if(!from.isEmpty()&&!to.isEmpty()&&!from.equals(to))normalized.put(from,new JSONObject().put("target",to).put("updatedAt",clock(value.opt("updatedAt"))));
                    }
                    if(normalized.length()>0){if(!diary.has("tagMerges"))diary.put("tagMerges",new JSONObject());mergeEntryMap(diary.getJSONObject("tagMerges"),normalized);}
                }
                mergeUnknown(diary, incomingDiary, Arrays.asList("entries", "categories", "tags", "tagMerges"));
            }
            if (source.has("calendarMetadata")&&!source.isNull("calendarMetadata")&&source.optJSONObject("calendarMetadata")==null)throw new IllegalArgumentException("Corrupt calendar metadata ledger");
            if (source.optJSONObject("calendarMetadata") != null) target.put("calendarMetadata", mergeCalendarLedger(target.optJSONObject("calendarMetadata"), source.getJSONObject("calendarMetadata")));
            mergeUnknown(target, source, Arrays.asList("version", "tables", "tags", "usage", "usageAnchor", "diary", "calendarMetadata"));
        } catch (Exception error) { throw new IllegalStateException("Cannot safely merge calendar documents", error); }
    }

    private static JSONObject mergeTable(JSONObject left, JSONObject right) throws Exception {
        boolean leftDeleted = left.optBoolean("deleted", false);
        boolean rightDeleted = right.optBoolean("deleted", false);

        if (leftDeleted || rightDeleted) {
            JSONObject winner = newer(left, right);
            if (winner.optBoolean("deleted", false)) {
                JSONObject tomb = new JSONObject();
                tomb.put("deleted", true);
                tomb.put("updatedAt", winner.optLong("updatedAt", 0));
                return tomb;
            }
            return copy(leftDeleted ? right : left);
        }

        JSONObject meta = newer(tableMeta(left), tableMeta(right));
        JSONObject result = new JSONObject();
        result.put("name", meta.optString("name", ""));
        result.put("order", meta.optInt("order", 0));
        result.put("updatedAt", meta.optLong("updatedAt", 0));
        JSONObject archive = newer(validArchive(left), validArchive(right));
        if (archive != null) result.put("archive", copy(archive));
        // 页面所属的表格：与重命名、归档各自独立取较新者；缺失表示旧客户端不认识，不当作移出。
        JSONObject book = newer(validBook(left), validBook(right));
        if (book != null) result.put("book", copy(book));

        JSONObject days = new JSONObject();
        mergeEntryMap(days, left.optJSONObject("days"));
        mergeEntryMap(days, right.optJSONObject("days"));
        result.put("days", days);

        JSONObject todos = new JSONObject();
        mergeTodoMap(todos, left.optJSONObject("todos"));
        mergeTodoMap(todos, right.optJSONObject("todos"));
        result.put("todos", todos);

        JSONObject dayTodos = new JSONObject();
        mergeNestedMap(dayTodos, left.optJSONObject("dayTodos"));
        mergeNestedMap(dayTodos, right.optJSONObject("dayTodos"));
        result.put("dayTodos", dayTodos);

        List<String> known=Arrays.asList("name","order","updatedAt","deleted","archive","book","days","todos","dayTodos");
        mergeUnknown(result,left,known);mergeUnknown(result,right,known);

        return result;
    }

    /** Independent context ledger. Missing on an older device means unknown.
     * Immutable source versions form a union, including same-ID conflicts. */
    private static JSONObject mergeCalendarLedger(JSONObject left, JSONObject right) throws Exception {
        JSONObject result = new JSONObject();
        for (JSONObject ledger : new JSONObject[]{left, right}) for (String table : keys(ledger)) {
            JSONObject dates = ledger.optJSONObject(table); if (dates == null || table.isEmpty()) throw new IllegalArgumentException("Corrupt calendar metadata dates");
            JSONObject target = result.optJSONObject(table); if (target == null) { target = new JSONObject(); result.put(table, target); }
            for (String date : keys(dates)) {
                String key = calendarDate(date); if (key.isEmpty() || dates.optJSONObject(date) == null) throw new IllegalArgumentException("Corrupt calendar metadata date record");
                target.put(key, mergeCalendarRecord(target.optJSONObject(key), dates.getJSONObject(date)));
            }
        }
        return result;
    }
    private static String calendarDate(String raw) {
        if (!raw.matches("\\d{4}-\\d{1,2}-\\d{1,2}")) return "";
        String[] pieces = raw.split("-");
        try { int y=Integer.parseInt(pieces[0]),m=Integer.parseInt(pieces[1]),d=Integer.parseInt(pieces[2]);
            GregorianCalendar date=new GregorianCalendar(TimeZone.getTimeZone("UTC"));date.setLenient(false);date.clear();date.set(y,m-1,d);date.getTimeInMillis();
            return y+"-"+m+"-"+d;
        } catch (Exception e) { return ""; }
    }
    private static void flattenCalendar(Object value, JSONArray path, JSONObject result) throws Exception {
        if (value instanceof JSONObject && ((JSONObject)value).length()>0) for(String key:keys((JSONObject)value)) {
            JSONArray next=new JSONArray(path.toString());next.put(key);flattenCalendar(((JSONObject)value).get(key),next,result);
        } else if(path.length()>0) result.put(canonical(path),copyValue(value));
    }
    private static JSONObject calendarValues(JSONObject record) throws Exception {
        JSONObject result=record==null?null:record.optJSONObject("values");
        if(result!=null) return copy(result);
        result=new JSONObject();if(record!=null&&record.optJSONObject("details")!=null)flattenCalendar(record.getJSONObject("details"),new JSONArray(),result);return result;
    }
    private static JSONObject projectCalendar(JSONObject values, JSONObject clocks) throws Exception {
        JSONObject result=new JSONObject();List<String> paths=keys(values);
        Collections.sort(paths,(a,b)->{try{int length=Integer.compare(new JSONArray(a).length(),new JSONArray(b).length());return length!=0?length:a.compareTo(b);}catch(Exception e){throw new IllegalStateException(e);}});
        for(String key:paths){
            JSONArray path=new JSONArray(key);if(path.length()==0)continue;boolean suppressed=false;
            JSONArray prefix=new JSONArray();
            for(int i=0;i<path.length()-1;i++){prefix.put(path.getString(i));String parent=canonical(prefix);if(values.has(parent)&&clock(clocks.opt(parent))>=clock(clocks.opt(key))){suppressed=true;break;}}
            if(suppressed)continue;JSONObject target=result;
            for(int i=0;i<path.length()-1;i++){String name=path.getString(i);JSONObject child=target.optJSONObject(name);if(child==null){child=new JSONObject();target.put(name,child);}target=child;}
            target.put(path.getString(path.length()-1),copyValue(values.get(key)));
        }
        return result;
    }
    private static JSONObject mergeCalendarRecord(JSONObject left, JSONObject right) throws Exception {
        JSONObject values=new JSONObject(),clocks=new JSONObject();TreeMap<String,JSONObject> sourceMap=new TreeMap<>();long updated=0;
        for(JSONObject record:new JSONObject[]{left,right}){
            if(record==null)continue;
            if(record.has("version")&&record.optInt("version",-1)!=1)throw new IllegalArgumentException("Unsupported calendar metadata version");
            if(record.has("details")&&record.optJSONObject("details")==null||record.has("values")&&record.optJSONObject("values")==null||record.has("sources")&&record.optJSONArray("sources")==null)throw new IllegalArgumentException("Corrupt calendar metadata");
            updated=Math.max(updated,clock(record.opt("updatedAt")));JSONObject incoming=calendarValues(record),incomingClocks=record.optJSONObject("clocks");
            for(String key:keys(incoming)){
                JSONArray path=new JSONArray(key);if(path.length()==0)throw new IllegalArgumentException("Invalid calendar detail path");for(int i=0;i<path.length();i++)path.getString(i);
                long time=incomingClocks==null?0:clock(incomingClocks.opt(key)),old=clock(clocks.opt(key));
                if(!values.has(key)||time>old||time==old&&canonical(incoming.get(key)).compareTo(canonical(values.get(key)))>0){values.put(key,copyValue(incoming.get(key)));clocks.put(key,time);}
            }
            JSONArray sources=record.optJSONArray("sources");if(sources!=null)for(int i=0;i<sources.length();i++){
                JSONObject source=copy(sources.getJSONObject(i)),identity=copy(source);identity.remove("importedAt");String key=canonical(identity);JSONObject previous=sourceMap.get(key);
                if(previous==null||clock(source.opt("importedAt"))<clock(previous.opt("importedAt")))sourceMap.put(key,source);
            }
        }
        JSONArray sources=new JSONArray();for(JSONObject source:sourceMap.values())sources.put(source);
        return new JSONObject().put("version",1).put("values",values).put("details",projectCalendar(values,clocks)).put("clocks",clocks).put("sources",sources).put("updatedAt",updated);
    }

    private static void mergeEntryMap(JSONObject target, JSONObject source) throws Exception {
        if (source == null) return;
        Iterator<String> keys = source.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            JSONObject incoming = source.optJSONObject(key);
            if (incoming == null) continue;
            JSONObject existing = target.optJSONObject(key);
            target.put(key, copy(existing == null ? incoming : newer(existing, incoming)));
        }
    }

    private static void mergeTodoMap(JSONObject target,JSONObject source)throws Exception{
        if(source==null)return;
        for(String id:keys(source)){
            JSONObject incoming=source.optJSONObject(id),previous=target.optJSONObject(id);if(incoming==null)continue;
            JSONObject winner;
            if(previous==null)winner=incoming;
            else if(clock(previous.opt("updatedAt"))!=clock(incoming.opt("updatedAt")))winner=newer(previous,incoming);
            else{JSONObject a=copy(previous),b=copy(incoming);a.remove("notes");a.remove("notesUpdatedAt");b.remove("notes");b.remove("notesUpdatedAt");winner=canonical(a).compareTo(canonical(b))>=0?previous:incoming;}
            JSONObject result=copy(winner);
            if(!winner.optBoolean("deleted")){
                JSONObject note=null;
                for(JSONObject candidate:new JSONObject[]{previous,incoming})if(candidate!=null&&candidate.has("notes")){
                    long time=clock(candidate.opt("notesUpdatedAt"));if(time==0)time=clock(candidate.opt("updatedAt"));
                    long before=note==null?-1:clock(note.opt("notesUpdatedAt"));
                    if(note==null||time>before||time==before&&text(candidate.opt("notes")).compareTo(note.optString("notes"))>=0)note=new JSONObject().put("notes",text(candidate.opt("notes"))).put("notesUpdatedAt",time);
                }
                if(note!=null){result.put("notes",note.getString("notes"));result.put("notesUpdatedAt",note.getLong("notesUpdatedAt"));}
            }
            target.put(id,result);
        }
    }

    private static void mergeNestedMap(JSONObject target, JSONObject source) throws Exception {
        if (source == null) return;
        Iterator<String> dates = source.keys();
        while (dates.hasNext()) {
            String date = dates.next();
            JSONObject incoming = source.optJSONObject(date);
            if (incoming == null) continue;
            JSONObject existing = target.optJSONObject(date);
            if (existing == null) {
                existing = new JSONObject();
                target.put(date, existing);
            }
            mergeTodoMap(existing, incoming);
        }
    }

    private static JSONObject newer(JSONObject left, JSONObject right) {
        if (left == null) return right;
        if (right == null) return left;
        long leftTime = left.optLong("updatedAt", 0);
        long rightTime = right.optLong("updatedAt", 0);
        if (leftTime != rightTime) return leftTime > rightTime ? left : right;
        // 时间戳相同时按内容字典序，保证各端结果一致
        return canonical(left).compareTo(canonical(right)) >= 0 ? left : right;
    }

    /** 键名排序后序列化，等价于 JS 侧的 stableStringify */
    static String canonical(Object value) {
        if (value == null) return "null";
        if (value == JSONObject.NULL) return "null";
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray) value; StringBuilder out = new StringBuilder("[");
            for (int i = 0; i < array.length(); i++) { if (i > 0) out.append(','); out.append(canonical(array.opt(i))); }
            return out.append(']').toString();
        }
        if (value instanceof String) return quote((String) value);
        if (value instanceof Boolean) return value.toString();
        if (value instanceof Number) {
            double number = ((Number) value).doubleValue(); if (Double.isNaN(number) || Double.isInfinite(number)) return "null"; if (number == 0) return "0";
            BigDecimal decimal = new BigDecimal(value.toString()).stripTrailingZeros(); double magnitude = Math.abs(number);
            if (magnitude >= 0.000001 && magnitude < 1e21) return decimal.toPlainString();
            String digits = decimal.unscaledValue().abs().toString(); int exponent = digits.length() - decimal.scale() - 1;
            return (number < 0 ? "-" : "") + digits.charAt(0) + (digits.length() > 1 ? "." + digits.substring(1) : "") + "e" + (exponent >= 0 ? "+" : "") + exponent;
        }
        if (!(value instanceof JSONObject)) return quote(String.valueOf(value));
        JSONObject object = (JSONObject) value;
        List<String> keys = new ArrayList<>();
        Iterator<String> it = object.keys();
        while (it.hasNext()) keys.add(it.next());
        Collections.sort(keys);

        StringBuilder sb = new StringBuilder("{");
        for (int i = 0; i < keys.size(); i++) {
            if (i > 0) sb.append(',');
            String key = keys.get(i);
            sb.append(quote(key)).append(':').append(canonical(object.opt(key)));
        }
        return sb.append('}').toString();
    }

    private static JSONObject copy(JSONObject value) throws Exception { return value == null ? null : new JSONObject(value.toString()); }
    private static Object copyValue(Object value) throws Exception { return value instanceof JSONObject ? copy((JSONObject) value) : value instanceof JSONArray ? new JSONArray(value.toString()) : value == null ? JSONObject.NULL : value; }
    private static List<String> keys(JSONObject object) { List<String> result = new ArrayList<>(); if (object != null) { Iterator<String> it = object.keys(); while (it.hasNext()) result.add(it.next()); } Collections.sort(result); return result; }
    private static void mergeUnknown(JSONObject target, JSONObject source, List<String> known) throws Exception {
        for (String key : keys(source)) if (!known.contains(key) && (!target.has(key) || canonical(source.opt(key)).compareTo(canonical(target.opt(key))) > 0)) target.put(key, copyValue(source.opt(key)));
    }
    private static JSONObject tableMeta(JSONObject table) throws Exception { return new JSONObject().put("name", table.optString("name", "")).put("order", table.optInt("order", 0)).put("updatedAt", clock(table.opt("updatedAt"))); }
    private static JSONObject validArchive(JSONObject table) throws Exception {
        JSONObject archive = table.optJSONObject("archive");
        return archive != null && archive.opt("archived") instanceof Boolean ? new JSONObject().put("archived", archive.getBoolean("archived")).put("updatedAt", clock(archive.opt("updatedAt"))) : null;
    }
    private static JSONObject validBook(JSONObject table) throws Exception {
        JSONObject book = table.optJSONObject("book");
        Object id = book == null ? null : book.opt("id");
        if (!(id instanceof String) || ((String) id).isEmpty() || ((String) id).length() > 160 || Arrays.asList("__proto__", "constructor", "prototype").contains(id)) return null;
        Object name = book.opt("name");
        return new JSONObject().put("id", id).put("name", name instanceof String ? name : "").put("updatedAt", clock(book.opt("updatedAt")));
    }
    /** 页面所属表格的 id；没有 book 字段时就是页面自己的 id（与 shared/calendar-books.js 一致）。 */
    public static String bookId(JSONObject table, String tableId) {
        JSONObject book = table == null ? null : table.optJSONObject("book");
        Object id = book == null ? null : book.opt("id");
        return id instanceof String && !((String) id).isEmpty() && ((String) id).length() <= 160 && !Arrays.asList("__proto__", "constructor", "prototype").contains(id) ? (String) id : tableId;
    }
    public static boolean isArchived(JSONObject table) { JSONObject a = table == null ? null : table.optJSONObject("archive"); return a != null && Boolean.TRUE.equals(a.opt("archived")); }
    private static String quote(String text) {
        StringBuilder out = new StringBuilder("\"");
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            switch (c) {
                case '"': out.append("\\\""); break; case '\\': out.append("\\\\"); break; case '\b': out.append("\\b"); break;
                case '\f': out.append("\\f"); break; case '\n': out.append("\\n"); break; case '\r': out.append("\\r"); break; case '\t': out.append("\\t"); break;
                default:
                    boolean lone = Character.isSurrogate(c) && !(Character.isHighSurrogate(c) && i + 1 < text.length() && Character.isLowSurrogate(text.charAt(i + 1))) && !(Character.isLowSurrogate(c) && i > 0 && Character.isHighSurrogate(text.charAt(i - 1)));
                    if (c < 32 || lone) out.append(String.format(Locale.ROOT, "\\u%04x", (int) c)); else out.append(c);
            }
        }
        return out.append('"').toString();
    }
    private static String text(Object value) { return value == null || value == JSONObject.NULL ? "" : value instanceof String ? (String) value : String.valueOf(value); }
    private static boolean validClock(Object value) { return value instanceof Number && !Double.isNaN(((Number) value).doubleValue()) && !Double.isInfinite(((Number) value).doubleValue()) && ((Number) value).doubleValue() >= 0; }
    private static long clock(Object value) { return validClock(value) ? ((Number) value).longValue() : 0; }
    private static Object timestamp(Object value) { return validClock(value) ? value : JSONObject.NULL; }
    private static Object numberOrNull(Object value) { return value instanceof Number && !Double.isNaN(((Number) value).doubleValue()) && !Double.isInfinite(((Number) value).doubleValue()) ? value : JSONObject.NULL; }
    private static Object nullish(Object value, Object fallback) { return value == null || value == JSONObject.NULL ? fallback : value; }
    private static Object fallback(Object value, Object fallback) { return value == null || value == JSONObject.NULL || Boolean.FALSE.equals(value) || "".equals(value) || value instanceof Number && ((Number) value).doubleValue() == 0 ? fallback : value; }

    private static final String SOURCE = "\n\n<!-- ChronicleSource:v1:", DETAILS = "\n\n<!-- ChronicleDetails:v1:", END = " -->";
    private static final String BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    private static final Set<String> ZONES = new HashSet<>(Arrays.asList(TimeZone.getAvailableIDs()));
    private static class Parts {
        String body, sourceTail = "", nativeTail = ""; JSONObject source, record;
        Parts(String content) { body = content; }
    }
    private static Parts unpack(String content) {
        Parts parts = new Parts(content); JSONObject source = tail(content, SOURCE, 1024 * 1024);
        if (validSource(source)) { int start = content.lastIndexOf(SOURCE); parts.source = source; parts.sourceTail = content.substring(start); parts.body = content.substring(0, start); }
        JSONObject record = tail(parts.body, DETAILS, 512 * 1024);
        if (validDetails(record)) { int start = parts.body.lastIndexOf(DETAILS); parts.record = record; parts.nativeTail = parts.body.substring(start); parts.body = parts.body.substring(0, start); }
        return parts;
    }
    private static JSONObject tail(String text, String prefix, int limit) {
        int start = text.lastIndexOf(prefix), separator = text.lastIndexOf(':');
        if (start < 0 || !text.endsWith(END) || separator < start + prefix.length()) return null;
        try {
            String encoded = text.substring(start + prefix.length(), separator), expected = text.substring(separator + 1, text.length() - END.length());
            if (!expected.matches("[a-fA-F0-9]{8}")) return null;
            byte[] bytes = decode64(encoded, limit); if (!crc(bytes).equalsIgnoreCase(expected)) return null;
            String json = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes)).toString();
            return new JSONObject(json);
        } catch (Exception ignored) { return null; }
    }
    private static boolean validSource(JSONObject value) {
        if (value == null || !(value.opt("version") instanceof Number) || value.optDouble("version", 0) != 1 || !"一本日记".equals(value.opt("sourceApp")) ||
            !(value.opt("batchId") instanceof String) || value.optString("batchId").trim().isEmpty() || value.optJSONObject("record") == null ||
            value.optJSONArray("assets") == null || value.optJSONArray("presentation") == null) return false;
        Object id = value.opt("recordId");
        if (!(id instanceof String && !((String) id).trim().isEmpty()) && !(id instanceof Number && ((Number) id).doubleValue() == ((Number) id).longValue() && Math.abs(((Number) id).doubleValue()) <= 9007199254740991d)) return false;
        JSONArray rows = value.optJSONArray("presentation");
        for (int i = 0; i < rows.length(); i++) { JSONObject row = rows.optJSONObject(i); if (row == null || !(row.opt("label") instanceof String) || !(row.opt("value") instanceof String)) return false; }
        return true;
    }
    private static boolean validDetails(JSONObject value) {
        if (value == null || !(value.opt("version") instanceof Number) || value.optDouble("version", 0) != 1 || value.optJSONObject("details") == null || value.optJSONArray("attachments") == null ||
            !(value.opt("mood") instanceof String) || value.optJSONObject("clocks") == null || !(value.opt("fingerprint") instanceof String) || !value.optString("fingerprint", "").matches("[a-f0-9]{8}")) return false;
        for (String field : keys(value.optJSONObject("clocks"))) if (!validClock(value.optJSONObject("clocks").opt(field))) return false;
        return true;
    }
    // API 22 has no java.util.Base64. A strict local decoder also runs in JVM tests.
    private static byte[] decode64(String text, int limit) throws Exception {
        if (text.isEmpty() || text.length() % 4 != 0 || text.length() > ((limit + 2) / 3) * 4 || !text.matches("[A-Za-z0-9+/]*={0,2}")) throw new Exception("Invalid portable encoding");
        int padding = text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0, size = text.length() / 4 * 3 - padding;
        if (size > limit) throw new Exception("Portable content too large"); byte[] out = new byte[size]; int position = 0;
        for (int i = 0; i < text.length(); i += 4) {
            int a = BASE64.indexOf(text.charAt(i)), b = BASE64.indexOf(text.charAt(i + 1));
            int c = text.charAt(i + 2) == '=' ? 0 : BASE64.indexOf(text.charAt(i + 2)), d = text.charAt(i + 3) == '=' ? 0 : BASE64.indexOf(text.charAt(i + 3));
            if (a < 0 || b < 0 || c < 0 || d < 0) throw new Exception("Invalid portable encoding");
            if (position < size) out[position++] = (byte) ((a << 2) | (b >> 4));
            if (position < size) out[position++] = (byte) ((b << 4) | (c >> 2));
            if (position < size) out[position++] = (byte) ((c << 6) | d);
            if (i + 4 == text.length() && (padding == 2 && (b & 15) != 0 || padding == 1 && (c & 3) != 0)) throw new Exception("Noncanonical portable encoding");
        }
        return out;
    }
    private static String crc(byte[] bytes) { CRC32 crc = new CRC32(); crc.update(bytes); return String.format(Locale.ROOT, "%08x", crc.getValue()); }
    private static JSONObject primaryObject(JSONObject entry, String body) throws Exception {
        return new JSONObject().put("title", text(entry.opt("title"))).put("body", body).put("category", text(entry.opt("category")))
            .put("tags", entry.optJSONArray("tags") == null ? new JSONArray() : entry.optJSONArray("tags"))
            .put("images", entry.optJSONArray("images") == null ? new JSONArray() : entry.optJSONArray("images"))
            .put("createdAt", clock(entry.opt("createdAt")));
    }
    private static String fingerprint(JSONObject entry, String body) throws Exception { return crc(canonical(primaryObject(entry, body).put("date", text(entry.opt("date")))).getBytes(StandardCharsets.UTF_8)); }
    private static JSONObject defaults() throws Exception {
        return new JSONObject("{\"occurredAt\":null,\"recordedAt\":null,\"modifiedAt\":null,\"timeZone\":\"Asia/Shanghai\","
            + "\"location\":{\"address\":\"\",\"latitude\":null,\"longitude\":null,\"accuracy\":null,\"capturedAt\":null},"
            + "\"weather\":{\"condition\":\"\",\"temperature\":\"\",\"code\":null,\"capturedAt\":null},"
            + "\"device\":{\"name\":\"\",\"platform\":\"\",\"osVersion\":\"\",\"appVersion\":\"\"},"
            + "\"appearance\":{\"color\":\"\",\"backgroundType\":null},\"format\":\"plain\",\"pinnedAt\":0,\"trashedAt\":0,"
            + "\"hidden\":false,\"template\":false,\"draft\":false,\"revisionOf\":null,\"revisionAt\":0}");
    }
    private static JSONObject sourceDetails(JSONObject source) throws Exception {
        if (source == null) return null;
        JSONObject raw = source.getJSONObject("record"), details = defaults();
        details.put("occurredAt", timestamp(raw.opt("createTime"))).put("recordedAt", timestamp(raw.opt("recordTime"))).put("modifiedAt", timestamp(raw.opt("updateTime")));
        JSONObject coordinates = sourceCoordinates(raw.opt("latitude"), raw.opt("longitude"));
        details.getJSONObject("location").put("address", fallback(raw.opt("address"), "")).put("latitude", coordinates.opt("latitude")).put("longitude", coordinates.opt("longitude"));
        details.getJSONObject("weather").put("condition", fallback(raw.opt("weather"), "")).put("temperature", nullish(raw.opt("temperature"), ""));
        details.getJSONObject("device").put("name", fallback(raw.opt("device"), ""));
        details.getJSONObject("appearance").put("color", fallback(raw.opt("color"), "")).put("backgroundType", nullish(raw.opt("bt"), JSONObject.NULL));
        return details.put("format", raw.optInt("contentType", 0) == 1 ? "markdown" : "plain").put("pinnedAt", clock(raw.opt("top")));
    }
    private static boolean degreePair(Object latitude, Object longitude) {
        return numberOrNull(latitude) != JSONObject.NULL && numberOrNull(longitude) != JSONObject.NULL && Math.abs(((Number) latitude).doubleValue()) <= 90 && Math.abs(((Number) longitude).doubleValue()) <= 180;
    }
    private static JSONObject sourceCoordinates(Object latitude, Object longitude) throws Exception {
        Object lat = numberOrNull(latitude), lon = numberOrNull(longitude);
        // Official Yiben RecordActivity stores Location degrees multiplied by 1000.
        if (!degreePair(lat, lon) && lat instanceof Number && lon instanceof Number && Math.abs(((Number) lat).doubleValue()) > 1000 && Math.abs(((Number) lon).doubleValue()) > 1000) {
            double decodedLat = ((Number) lat).doubleValue() / 1000, decodedLon = ((Number) lon).doubleValue() / 1000;
            if (degreePair(decodedLat, decodedLon)) { lat = decodedLat; lon = decodedLon; }
        }
        return new JSONObject().put("latitude", lat).put("longitude", lon);
    }
    private static JSONArray sourceAttachments(JSONObject source) throws Exception {
        JSONArray result = new JSONArray(), assets = source == null ? null : source.optJSONArray("assets"); if (assets == null) return result;
        for (int i = 0; i < assets.length(); i++) {
            JSONObject a = assets.optJSONObject(i); if (a == null || !(a.opt("id") instanceof String) || a.optString("id").isEmpty()) continue;
            String id = a.getString("id"), mime = a.optString("mime", "image/jpeg"), filename = a.optString("filename", id + ".jpg");
            JSONObject item = new JSONObject().put("id", id).put("kind", "image").put("mime", mime).put("name", a.optString("sourceName", a.optString("filename", "")))
                .put("size", clock(a.opt("bytes"))).put("sha256", a.optString("sha256", ""))
                .put("original", new JSONObject().put("path", filename).put("sha256", a.optString("sha256", "")).put("bytes", clock(a.opt("bytes"))).put("mime", mime));
            for (String dimension : Arrays.asList("width", "height")) if (a.opt(dimension) instanceof Number && ((Number) a.opt(dimension)).doubleValue() > 0) item.put(dimension, a.opt(dimension));
            if (!a.optString("thumbnail", "").isEmpty()) item.put("preview", new JSONObject().put("path", a.getString("thumbnail")).put("mime", "image/jpeg").put("sha256", a.optString("thumbnailSha256", "")).put("bytes", clock(a.opt("thumbnailBytes"))));
            result.put(item);
        }
        return result;
    }
    private static class NativeFields {
        final Map<String, Object> values = new TreeMap<>(); final Map<String, Long> clocks = new TreeMap<>();
        void accept(String field, Object value, long time) throws Exception {
            if (!values.containsKey(field) || time > clocks.get(field) || time == clocks.get(field) && canonical(value).compareTo(canonical(values.get(field))) > 0) { values.put(field, copyValue(value)); clocks.put(field, time); }
        }
        void add(JSONObject details, JSONArray attachments, Object mood, JSONObject times) throws Exception {
            for (String field : keys(details)) accept("details." + field, details.opt(field), clock(times == null ? null : times.opt("details." + field)));
            if (attachments != null) accept("attachments", attachments, clock(times == null ? null : times.opt("attachments")));
            if (mood instanceof String) accept("mood", mood, clock(times == null ? null : times.opt("mood")));
        }
        long clockFor(String field) { Long result = clocks.get(field); return result == null ? 0 : result; }
        Object get(String field) { return values.get(field); }
    }
    private static NativeFields resolve(JSONObject entry) throws Exception {
        if (entry == null || isDeleted(entry)) return null;
        Parts parts = unpack(text(entry.opt("content"))); JSONObject baseline = sourceDetails(parts.source); NativeFields result = new NativeFields();
        if (parts.record != null) result.add(parts.record.optJSONObject("details"), parts.record.optJSONArray("attachments"), parts.record.opt("mood"), parts.record.optJSONObject("clocks"));
        if (entry.optJSONObject("details") != null || entry.optJSONArray("attachments") != null) result.add(entry.optJSONObject("details"), entry.optJSONArray("attachments"), entry.opt("mood"), entry.optJSONObject("detailsClocks"));
        if (baseline != null) {
            NativeFields source = new NativeFields(); source.add(baseline, sourceAttachments(parts.source), entry.has("mood") ? entry.opt("mood") : "", null);
            for (String field : source.values.keySet()) if (!result.values.containsKey(field)) result.accept(field, source.get(field), 0);
        }
        if (result.values.isEmpty()) return null;
        if (baseline != null && result.clockFor("details.location") == 0 && result.get("details.location") instanceof JSONObject) {
            JSONObject location = (JSONObject) result.get("details.location"), raw = parts.source.getJSONObject("record"), corrected = baseline.getJSONObject("location");
            if (canonical(location.opt("latitude")).equals(canonical(raw.opt("latitude"))) && canonical(location.opt("longitude")).equals(canonical(raw.opt("longitude"))) &&
                (!canonical(corrected.opt("latitude")).equals(canonical(raw.opt("latitude"))) || !canonical(corrected.opt("longitude")).equals(canonical(raw.opt("longitude"))))) {
                location = copy(location); location.put("latitude", corrected.opt("latitude")).put("longitude", corrected.opt("longitude"));
                result.values.put("details.location", location);
            }
        }
        String zone = zone(result.get("details.timeZone")); JSONObject saved = parts.record == null ? baseline : parts.record.optJSONObject("details");
        String savedDate = parts.record != null && !parts.record.optString("dateKey", "").isEmpty() ? parts.record.optString("dateKey") : saved == null ? "" : dateKey(saved.opt("occurredAt"), zone(saved.opt("timeZone")));
        String current = dateKey(result.get("details.occurredAt"), zone), date = text(entry.opt("date")); long updatedAt = clock(entry.opt("updatedAt"));
        if (!savedDate.isEmpty() && !date.isEmpty() && !date.equals(savedDate) && !date.equals(current) && updatedAt > Math.max(result.clockFor("details.occurredAt"), result.clockFor("details.timeZone"))) {
            Long changed = onDate(result.get("details.occurredAt"), zone, date); if (changed != null) result.accept("details.occurredAt", changed, updatedAt);
        }
        boolean changed = parts.record != null && !parts.record.optString("fingerprint").equals(fingerprint(entry, parts.body));
        if (parts.record == null && parts.source != null) {
            JSONObject raw = parts.source.optJSONObject("record");
            changed = raw.opt("content") instanceof String && !parts.body.equals(raw.optString("content")) || raw.opt("title") instanceof String && !text(entry.opt("title")).equals(raw.optString("title").trim());
        }
        if (changed && updatedAt > result.clockFor("details.modifiedAt")) result.accept("details.modifiedAt", updatedAt, updatedAt);
        return result;
    }
    private static JSONObject project(JSONObject entry, NativeFields fields) throws Exception {
        JSONObject out = copy(entry); if (fields == null || isDeleted(entry)) return out;
        JSONObject details = new JSONObject(), clocks = new JSONObject();
        for (String field : fields.values.keySet()) { if (field.startsWith("details.")) details.put(field.substring(8), copyValue(fields.get(field))); else out.put(field, copyValue(fields.get(field))); clocks.put(field, fields.clockFor(field)); }
        out.put("details", details).put("detailsClocks", clocks);
        String date = dateKey(details.opt("occurredAt"), zone(details.opt("timeZone")));
        if (!date.isEmpty() && (fields.clockFor("details.occurredAt") > 0 || fields.clockFor("details.timeZone") > 0)) out.put("date", date);
        if (fields.clockFor("attachments") > 0 && out.optJSONArray("attachments") != null) {
            JSONArray ids = new JSONArray(), images = out.optJSONArray("images"), attachments = out.optJSONArray("attachments"); Set<String> seen = new HashSet<>();
            for (int i = 0; i < attachments.length(); i++) { JSONObject a = attachments.optJSONObject(i); if (a != null && "image".equals(a.optString("kind")) && a.opt("id") instanceof String && seen.add(a.getString("id"))) ids.put(a.getString("id")); }
            if (images != null) for (int i = 0; i < images.length(); i++) if (images.opt(i) instanceof String && seen.add(images.getString(i))) ids.put(images.getString(i));
            out.put("images", ids);
        }
        return out;
    }
    private static JSONObject mergeDiary(JSONObject left, JSONObject right) throws Exception {
        if (left == null) return project(right, resolve(right));
        if (isDeleted(left) || isDeleted(right)) {
            JSONObject winner = newer(left, right);
            return isDeleted(winner) ? new JSONObject().put("deleted", true).put("updatedAt", clock(winner.opt("updatedAt"))) : project(winner, resolve(winner));
        }
        left = project(left, resolve(left)); right = project(right, resolve(right));
        NativeFields a = resolve(left), b = resolve(right); JSONObject winner = newer(left, right);
        if ((a != null || b != null) && clock(left.opt("updatedAt")) == clock(right.opt("updatedAt"))) {
            String ak = canonical(primaryObject(left, unpack(text(left.opt("content"))).body)), bk = canonical(primaryObject(right, unpack(text(right.opt("content"))).body)); int comparison = ak.compareTo(bk);
            winner = comparison == 0 ? (text(left.opt("date")).compareTo(text(right.opt("date"))) >= 0 ? left : right) : comparison > 0 ? left : right;
        }
        NativeFields fields = a == null ? b : a;
        if (a != null && b != null) for (String field : b.values.keySet()) fields.accept(field, b.get(field), b.clockFor(field));
        Parts chosen = unpack(text(winner.opt("content"))), other = unpack(text((winner == left ? right : left).opt("content")));
        if (fields != null && (winner == left ? a : b) == null && !fingerprint(winner, chosen.body).equals(fingerprint(winner == left ? right : left, other.body)) && clock(winner.opt("updatedAt")) > fields.clockFor("details.modifiedAt")) {
            fields.accept("details.modifiedAt", clock(winner.opt("updatedAt")), clock(winner.opt("updatedAt")));
        }
        String source = chosen.sourceTail.compareTo(other.sourceTail) >= 0 ? chosen.sourceTail : other.sourceTail;
        JSONObject out = project(winner, fields); if (!source.isEmpty()) out.put("content", chosen.body + chosen.nativeTail + source);
        return out;
    }
    private static String zone(Object value) { String name = text(value); return ZONES.contains(name) ? name : "Asia/Shanghai"; }
    private static String dateKey(Object value, String zone) {
        if (!validClock(value)) return "";
        Calendar c = new GregorianCalendar(TimeZone.getTimeZone(zone), Locale.ROOT); c.setTimeInMillis(((Number) value).longValue());
        return c.get(Calendar.YEAR) + "-" + (c.get(Calendar.MONTH) + 1) + "-" + c.get(Calendar.DAY_OF_MONTH);
    }
    private static Long onDate(Object value, String zone, String date) {
        if (!validClock(value) || !date.matches("[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}")) return null;
        try {
            String[] d = date.split("-"); Calendar c = new GregorianCalendar(TimeZone.getTimeZone(zone), Locale.ROOT); c.setLenient(false); c.setTimeInMillis(((Number) value).longValue());
            c.set(Calendar.YEAR, Integer.parseInt(d[0])); c.set(Calendar.MONTH, Integer.parseInt(d[1]) - 1); c.set(Calendar.DAY_OF_MONTH, Integer.parseInt(d[2])); return c.getTimeInMillis();
        } catch (IllegalArgumentException ignored) { return null; }
    }

    public static boolean isDeleted(JSONObject entry) {
        return entry == null || entry.optBoolean("deleted", false);
    }
}
