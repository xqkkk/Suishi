package com.mycalendar.sync;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.Collections;
import java.util.Locale;
import java.util.zip.CRC32;
import static org.junit.Assert.*;

public class DocMergeTest {
    @Test public void pageBookHasItsOwnClockAndSurvivesOldClientsInEveryOrder() throws Exception {
        // 页面所属的表格（book）与页面名、归档各自取较新者；旧客户端没有这个字段时不能把页面移出表格。
        JSONObject base=j("{\"tables\":{\"r\":{\"name\":\"Daily Routine\",\"order\":0,\"updatedAt\":100,\"book\":{\"id\":\"r\",\"name\":\"主表格\",\"updatedAt\":100},\"days\":{},\"todos\":{},\"dayTodos\":{}}}}");
        JSONObject renamed=j("{\"tables\":{\"r\":{\"name\":\"Daily Routine\",\"order\":0,\"updatedAt\":100,\"book\":{\"id\":\"r\",\"name\":\"日常\",\"updatedAt\":200},\"days\":{},\"todos\":{},\"dayTodos\":{}}}}");
        JSONObject oldClient=j("{\"tables\":{\"r\":{\"name\":\"作息\",\"order\":0,\"updatedAt\":300,\"days\":{},\"todos\":{},\"dayTodos\":{}}}}");
        JSONObject[] docs={base,renamed,oldClient};
        for(int[] order:new int[][]{{0,1,2},{0,2,1},{1,0,2},{1,2,0},{2,0,1},{2,1,0}}){
            JSONObject table=DocMerge.mergeAll(Arrays.asList(docs[order[0]],docs[order[1]],docs[order[2]])).getJSONObject("tables").getJSONObject("r");
            assertEquals("日常",table.getJSONObject("book").getString("name"));
            assertEquals(200,table.getJSONObject("book").getLong("updatedAt"));
            assertEquals("作息",table.getString("name"));
        }
        assertEquals("r",DocMerge.bookId(base.getJSONObject("tables").getJSONObject("r"),"r"));
        assertEquals("p",DocMerge.bookId(oldClient.getJSONObject("tables").getJSONObject("r"),"p"));
        assertEquals("p",DocMerge.bookId(j("{\"book\":{\"id\":\"__proto__\"}}"),"p"));
    }
    @Test public void todoWidgetCollectsEveryPageOfTheCurrentTableWithPageIds() throws Exception {
        JSONObject tables=j("{\"r\":{\"name\":\"Daily Routine\",\"book\":{\"id\":\"r\",\"name\":\"主表格\"},\"todos\":{},\"dayTodos\":{}},"
            +"\"r-todo\":{\"name\":\"待办\",\"book\":{\"id\":\"r\",\"name\":\"主表格\"},\"todos\":{\"t1\":{\"text\":\"读论文\",\"order\":0}},\"dayTodos\":{\"2026-11-10\":{\"d1\":{\"text\":\"准备材料\",\"urgent\":true}},\"2026-11-11\":{\"d2\":{\"text\":\"已完成\",\"done\":true}}}},"
            +"\"other\":{\"name\":\"Blank\",\"todos\":{\"x\":{\"text\":\"别的表格\"}},\"dayTodos\":{}},"
            +"\"hidden\":{\"name\":\"归档页\",\"book\":{\"id\":\"r\",\"name\":\"主表格\"},\"archive\":{\"archived\":true,\"updatedAt\":1},\"todos\":{\"h\":{\"text\":\"归档页的待办\"}},\"dayTodos\":{}}}");
        JSONArray items=WidgetSync.collectPendingTodos(tables,"r");
        assertEquals(2,items.length());
        assertEquals("d1",items.getJSONObject(0).getString("id"));
        assertEquals("r-todo",items.getJSONObject(0).getString("p"));
        assertEquals("t1",items.getJSONObject(1).getString("id"));
        assertEquals("r-todo",items.getJSONObject(1).getString("p"));
        assertEquals(1,WidgetSync.collectPendingTodos(tables,"other").length());
        assertEquals("主表格",WidgetSync.bookName(tables.getJSONObject("r-todo")));
        assertEquals("Blank",WidgetSync.bookName(tables.getJSONObject("other")));
    }
    @Test public void calendarImportedDefaultsNeverOverrideConcurrentManualEditsOrClears() throws Exception {
        String raw;try(java.io.InputStream stream=getClass().getResourceAsStream("/calendar-native-import-priority.json")){assertNotNull(stream);raw=new String(stream.readAllBytes(),StandardCharsets.UTF_8);}
        JSONArray cases=j(raw).getJSONArray("cases");
        for(int i=0;i<cases.length();i++){
            JSONObject fixture=cases.getJSONObject(i);JSONArray docs=fixture.getJSONArray("docs");String expected=DocMerge.canonical(fixture.getJSONObject("expected"));
            for(int[] order:new int[][]{{0,1},{1,0}}){
                JSONObject result=DocMerge.mergeAll(Arrays.asList(docs.getJSONObject(order[0]),docs.getJSONObject(order[1])));
                assertEquals(fixture.getString("name"),expected,DocMerge.canonical(result.getJSONObject("calendarMetadata")));
                assertEquals(2,result.getJSONObject("calendarMetadata").getJSONObject("a").getJSONObject("2026-10-5").getJSONArray("sources").length());
            }
        }
    }
    @Test public void calendarMetadataMatchesSharedJsFixtureInEveryMergeOrder() throws Exception {
        String raw;try(java.io.InputStream stream=getClass().getResourceAsStream("/calendar-native-parity.json")){assertNotNull(stream);raw=new String(stream.readAllBytes(),StandardCharsets.UTF_8);}
        JSONObject fixture=j(raw);JSONArray docs=fixture.getJSONArray("docs");String expected=DocMerge.canonical(fixture.getJSONObject("expected"));
        for(int[] order:new int[][]{{0,1,2},{0,2,1},{1,0,2},{1,2,0},{2,0,1},{2,1,0}}){
            JSONObject result=DocMerge.mergeAll(Arrays.asList(docs.getJSONObject(order[0]),docs.getJSONObject(order[1]),docs.getJSONObject(order[2])));
            assertEquals(expected,DocMerge.canonical(result.getJSONObject("calendarMetadata")));
            JSONObject incremental=DocMerge.mergeAll(Arrays.asList(DocMerge.mergeAll(Arrays.asList(docs.getJSONObject(order[0]),docs.getJSONObject(order[1]))),docs.getJSONObject(order[2])));
            assertEquals(expected,DocMerge.canonical(incremental.getJSONObject("calendarMetadata")));
        }
    }
    @Test public void calendarMetadataPreservesOldClientEditsAndSameIdSourceVersions() throws Exception {
        JSONObject one=j("{\"tables\":{\"a\":{\"name\":\"A\",\"days\":{\"2026-10-5\":{\"text\":\"before\",\"updatedAt\":1}}}},\"calendarMetadata\":{\"a\":{\"2026-10-05\":{\"details\":{\"location\":{\"address\":\"old\",\"latitude\":1},\"weather\":{\"temperature\":\"20\"}},\"clocks\":{\"[\\\"location\\\",\\\"address\\\"]\":10,\"[\\\"location\\\",\\\"latitude\\\"]\":10,\"[\\\"weather\\\",\\\"temperature\\\"]\":10},\"sources\":[{\"id\":\"same\",\"snapshot\":{\"content\":\"original one\"},\"importedAt\":10}],\"updatedAt\":10}}}}");
        JSONObject two=j("{\"tables\":{\"a\":{\"name\":\"A\",\"days\":{\"2026-10-5\":{\"text\":\"old client correction\",\"updatedAt\":50}}}},\"calendarMetadata\":{\"a\":{\"2026-10-5\":{\"details\":{\"weather\":{\"condition\":\"rain\"}},\"clocks\":{\"[\\\"weather\\\",\\\"condition\\\"]\":20},\"sources\":[{\"id\":\"same\",\"snapshot\":{\"content\":\"original two\"},\"importedAt\":20}],\"updatedAt\":20}}}}");
        JSONObject merged=DocMerge.mergeAll(Arrays.asList(one,two));JSONObject cell=merged.getJSONObject("calendarMetadata").getJSONObject("a").getJSONObject("2026-10-5");
        assertEquals(2,cell.getJSONArray("sources").length());assertEquals("20",cell.getJSONObject("details").getJSONObject("weather").getString("temperature"));assertEquals("rain",cell.getJSONObject("details").getJSONObject("weather").getString("condition"));assertEquals("old client correction",merged.getJSONObject("tables").getJSONObject("a").getJSONObject("days").getJSONObject("2026-10-5").getString("text"));
        assertEquals(DocMerge.canonical(merged),DocMerge.canonical(DocMerge.mergeAll(Arrays.asList(two,one))));
        JSONObject old=clone(two);old.remove("calendarMetadata");assertEquals(1,DocMerge.mergeAll(Arrays.asList(one,old)).getJSONObject("calendarMetadata").getJSONObject("a").getJSONObject("2026-10-5").getJSONArray("sources").length());
    }
    @Test public void calendarMetadataParentClearAndLaterChildConverge() throws Exception {
        JSONObject a=j("{\"calendarMetadata\":{\"a\":{\"2026-10-5\":{\"details\":{\"location\":{\"address\":\"old\",\"latitude\":1}},\"clocks\":{\"[\\\"location\\\",\\\"address\\\"]\":1,\"[\\\"location\\\",\\\"latitude\\\"]\":1}}}}}");
        JSONObject b=j("{\"calendarMetadata\":{\"a\":{\"2026-10-5\":{\"details\":{\"location\":null},\"clocks\":{\"[\\\"location\\\"]\":2}}}}}");
        JSONObject c=j("{\"calendarMetadata\":{\"a\":{\"2026-10-5\":{\"details\":{\"location\":{\"address\":\"new\"}},\"clocks\":{\"[\\\"location\\\",\\\"address\\\"]\":3}}}}}");
        JSONObject merged=DocMerge.mergeAll(Arrays.asList(a,b,c)),loc=merged.getJSONObject("calendarMetadata").getJSONObject("a").getJSONObject("2026-10-5").getJSONObject("details").getJSONObject("location");
        assertEquals("new",loc.getString("address"));assertFalse(loc.has("latitude"));
        assertEquals(DocMerge.canonical(merged),DocMerge.canonical(DocMerge.mergeAll(Arrays.asList(DocMerge.mergeAll(Arrays.asList(c,b)),a))));
    }
    private static final long WHEN = Instant.parse("2026-10-01T14:32:41.321Z").toEpochMilli();
    private JSONObject j(String value) throws Exception { return new JSONObject(value); }
    private JSONObject clone(JSONObject value) throws Exception { return new JSONObject(value.toString()); }
    private JSONObject entry(String body, long updatedAt) throws Exception {
        return new JSONObject().put("title", "Synthetic").put("content", body).put("date", "2026-10-1").put("category", "cat")
            .put("tags", new JSONArray().put("a")).put("images", new JSONArray()).put("mood", "").put("createdAt", WHEN).put("updatedAt", updatedAt);
    }
    private JSONObject doc(JSONObject entry) throws Exception {
        return new JSONObject().put("tables", new JSONObject()).put("tags", new JSONObject()).put("diary", new JSONObject()
            .put("entries", new JSONObject().put("note", entry)).put("categories", new JSONObject()).put("tags", new JSONObject()));
    }
    private JSONObject merged(JSONObject... entries) throws Exception {
        java.util.List<JSONObject> docs = new java.util.ArrayList<>(); for (JSONObject value : entries) docs.add(doc(value));
        return DocMerge.mergeAll(docs).getJSONObject("diary").getJSONObject("entries").getJSONObject("note");
    }
    private String crc(String value) { CRC32 crc = new CRC32(); crc.update(value.getBytes(StandardCharsets.UTF_8)); return String.format(Locale.ROOT, "%08x", crc.getValue()); }
    private String capsule(String name, JSONObject value) { String json = value.toString(); return "\n\n<!-- " + name + ":v1:" + Base64.getEncoder().encodeToString(json.getBytes(StandardCharsets.UTF_8)) + ":" + crc(json) + " -->"; }
    private String fingerprint(JSONObject e, String body) throws Exception {
        return crc(DocMerge.canonical(new JSONObject().put("title", e.getString("title")).put("body", body).put("date", e.getString("date"))
            .put("category", e.getString("category")).put("tags", e.getJSONArray("tags")).put("images", e.getJSONArray("images")).put("createdAt", e.getLong("createdAt"))));
    }
    private String sourceTail() throws Exception {
        JSONObject record = new JSONObject().put("content", "Original\r\n正文").put("title", "Synthetic").put("createTime", WHEN).put("updateTime", WHEN + 1)
            .put("recordTime", JSONObject.NULL).put("device", "Original device").put("address", "Original place").put("weather", "晴").put("temperature", "21℃")
            .put("latitude", 0).put("longitude", 1.25).put("contentType", 1).put("top", WHEN);
        JSONArray assets = new JSONArray().put(new JSONObject().put("id", "img_synthetic").put("mime", "image/png").put("bytes", 10).put("width", 1200).put("height", 800));
        return capsule("ChronicleSource", new JSONObject().put("version", 1).put("sourceApp", "一本日记").put("batchId", "synthetic").put("recordId", "note")
            .put("record", record).put("presentation", new JSONArray()).put("assets", assets));
    }
    private JSONObject portable(JSONObject e, JSONObject details, JSONObject clocks) throws Exception {
        JSONObject result = clone(e); String body = e.getString("content");
        JSONObject record = new JSONObject().put("version", 1).put("details", details).put("attachments", new JSONArray()).put("mood", "平静").put("clocks", clocks)
            .put("fingerprint", fingerprint(e, body)).put("dateKey", e.getString("date"));
        result.put("content", body + capsule("ChronicleDetails", record)); return result;
    }
    @Test public void canonicalArraysKeepTypesAndNestedValues() throws Exception {
        JSONObject input = j("{\"z\":[1.0,true,null,[2,false],{\"b\":2,\"a\":1}],\"html\":\"</script>\",\"small\":1e-7,\"big\":1e21}");
        assertEquals("{\"big\":1e+21,\"html\":\"</script>\",\"small\":1e-7,\"z\":[1,true,null,[2,false],{\"a\":1,\"b\":2}]}", DocMerge.canonical(input));
    }
    @Test public void diaryMapsAndUsageMergeWithoutAliasingInputs() throws Exception {
        JSONObject a = doc(entry("A", 10)), b = doc(entry("B", 20));
        a.getJSONObject("diary").getJSONObject("categories").put("one", j("{\"name\":\"One\",\"updatedAt\":2}"));
        b.getJSONObject("diary").getJSONObject("tags").put("tag", j("{\"order\":1,\"updatedAt\":3}"));
        a.put("usage", j("{\"device\":{\"days\":{\"2026-10-1\":42},\"updatedAt\":9}}"));
        a.put("future", j("{\"nested\":[true,7]}")); String before = DocMerge.canonical(a);
        JSONObject out = DocMerge.mergeAll(Arrays.asList(a, b));
        assertEquals("B", out.getJSONObject("diary").getJSONObject("entries").getJSONObject("note").getString("content"));
        assertTrue(out.getJSONObject("diary").getJSONObject("categories").has("one"));
        assertTrue(out.getJSONObject("diary").getJSONObject("tags").has("tag")); assertTrue(out.getJSONObject("usage").has("device"));
        out.getJSONObject("future").put("nested", "modified result"); assertEquals(before, DocMerge.canonical(a));
    }
    @Test public void diaryTagMergesCombinePerKeyWithoutRewritingEntries() throws Exception {
        JSONObject original = entry("Original\r\n正文" + sourceTail(), WHEN + 100);
        JSONObject a = doc(clone(original)), b = doc(clone(original));
        a.getJSONObject("diary").put("tagMerges", j("{\"读书\":{\"target\":\"阅读\",\"updatedAt\":10}}"));
        b.getJSONObject("diary").put("tagMerges", j("{\"其它随想\":{\"target\":\"其它\",\"updatedAt\":20}}"));
        String beforeA = DocMerge.canonical(a), beforeB = DocMerge.canonical(b);
        JSONObject forward = DocMerge.mergeAll(Arrays.asList(a, b)), reverse = DocMerge.mergeAll(Arrays.asList(b, a));
        JSONObject aliases = forward.getJSONObject("diary").getJSONObject("tagMerges");
        assertEquals(2, aliases.length()); assertEquals("阅读", aliases.getJSONObject("读书").getString("target"));
        assertEquals("其它", aliases.getJSONObject("其它随想").getString("target"));
        assertEquals(DocMerge.canonical(forward), DocMerge.canonical(reverse));
        JSONObject outputEntry = forward.getJSONObject("diary").getJSONObject("entries").getJSONObject("note");
        assertEquals(original.getString("content"), outputEntry.getString("content"));
        assertEquals(original.getLong("updatedAt"), outputEntry.getLong("updatedAt"));
        assertEquals(DocMerge.canonical(merged(original)), DocMerge.canonical(outputEntry));
        assertEquals(beforeA, DocMerge.canonical(a)); assertEquals(beforeB, DocMerge.canonical(b));
    }
    @Test public void diaryTagMergeClocksAreIndependentAndOldClientMissingMapDoesNotEraseAliases() throws Exception {
        JSONObject a = doc(entry("Exact body", 100)), b = doc(entry("Exact body", 100)), old = doc(entry("Exact body", 100));
        a.getJSONObject("diary").put("tagMerges", j("{\"读书\":{\"target\":\"阅读\",\"updatedAt\":50},\"其它随想\":{\"target\":\"其它\",\"updatedAt\":20}}"));
        b.getJSONObject("diary").put("tagMerges", j("{\"读书\":{\"target\":\"旧目标\",\"updatedAt\":10}}"));
        JSONObject forward = DocMerge.mergeAll(Arrays.asList(a, b, old)), reverse = DocMerge.mergeAll(Arrays.asList(old, b, a));
        JSONObject aliases = forward.getJSONObject("diary").getJSONObject("tagMerges");
        assertEquals(2, aliases.length()); assertEquals("阅读", aliases.getJSONObject("读书").getString("target"));
        assertEquals(50L, aliases.getJSONObject("读书").getLong("updatedAt"));
        assertEquals("其它", aliases.getJSONObject("其它随想").getString("target"));
        assertEquals(DocMerge.canonical(forward), DocMerge.canonical(reverse));
        assertEquals("Exact body", forward.getJSONObject("diary").getJSONObject("entries").getJSONObject("note").getString("content"));
    }
    @Test public void nativeFieldsUseTheirOwnClocksAndMissingMeansUnknown() throws Exception {
        JSONObject a = entry("Older body", 20).put("details", j("{\"location\":{\"address\":\"New place\"},\"device\":{\"name\":\"Keep device\"},\"unknown\":[false,1]}"))
            .put("detailsClocks", j("{\"details.location\":50,\"details.device\":0,\"details.unknown\":0}"));
        JSONObject b = entry("Newer body", 30).put("details", j("{\"location\":{\"address\":\"Old place\"},\"weather\":{\"condition\":\"Rain\"}}"))
            .put("detailsClocks", j("{\"details.location\":10,\"details.weather\":60,\"mood\":70}" )).put("mood", "开心");
        JSONObject out = merged(a,b); assertEquals("Newer body", out.getString("content"));
        assertEquals("New place", out.getJSONObject("details").getJSONObject("location").getString("address"));
        assertEquals("Rain", out.getJSONObject("details").getJSONObject("weather").getString("condition"));
        assertEquals("Keep device", out.getJSONObject("details").getJSONObject("device").getString("name")); assertEquals("开心", out.getString("mood"));
        assertEquals(DocMerge.canonical(out), DocMerge.canonical(merged(b,a)));
    }
    @Test public void sourceOnlyMaterializesZeroClockDetailsWithoutChangingBytes() throws Exception {
        JSONObject e = entry("Original\r\n正文" + sourceTail(), WHEN + 100); JSONObject out = merged(e);
        assertEquals(e.getString("content"), out.getString("content"));
        assertEquals(WHEN, out.getJSONObject("details").getLong("occurredAt")); assertTrue(out.getJSONObject("details").isNull("recordedAt"));
        assertEquals("markdown", out.getJSONObject("details").getString("format")); assertEquals(0, out.getJSONObject("detailsClocks").getLong("details.device"));
        assertEquals(1200, out.getJSONArray("attachments").getJSONObject(0).getInt("width"));
        assertEquals(DocMerge.canonical(out), DocMerge.canonical(merged(out)));
    }
    @Test public void strippedDetailsRecoverFromCarrierAndOldSourceCannotOverride() throws Exception {
        JSONObject e = entry("Original\r\n正文", WHEN + 100);
        JSONObject carrier = portable(e, new JSONObject().put("occurredAt", WHEN).put("timeZone", "Asia/Shanghai").put("device", j("{\"name\":\"New device\"}")), j("{\"details.device\":100}"));
        carrier.put("content", carrier.getString("content") + sourceTail());
        JSONObject out = merged(carrier, entry("New body", WHEN + 200));
        assertEquals("New device", out.getJSONObject("details").getJSONObject("device").getString("name"));
        assertEquals("New body" + sourceTail(), out.getString("content"));
        assertEquals(WHEN, out.getJSONObject("details").getLong("occurredAt"));
    }
    @Test public void nativeDateWinsOverStaleBodyEditButRealLegacyDateEditApplies() throws Exception {
        JSONObject old = portable(entry("Original", WHEN + 10), new JSONObject().put("occurredAt", WHEN).put("timeZone", "Asia/Shanghai"), j("{\"details.occurredAt\":1}"));
        JSONObject newer = clone(old).put("updatedAt", WHEN + 50).put("details", new JSONObject().put("occurredAt", WHEN + 86400000L).put("timeZone", "Asia/Shanghai"))
            .put("detailsClocks", new JSONObject().put("details.occurredAt", WHEN + 50)).put("date", "2026-10-2");
        JSONObject oldBody = clone(old).put("updatedAt", WHEN + 100).put("content", old.getString("content").replace("Original", "Changed"));
        JSONObject out = merged(newer, oldBody);
        assertEquals("2026-10-2", out.getString("date")); assertEquals(WHEN + 86400000L, out.getJSONObject("details").getLong("occurredAt"));
        JSONObject changedDate = clone(old).put("updatedAt", WHEN + 200).put("date", "2026-10-3");
        JSONObject changed = merged(newer, changedDate);
        assertEquals("2026-10-3", changed.getString("date")); assertEquals(WHEN + 2 * 86400000L, changed.getJSONObject("details").getLong("occurredAt"));
        assertEquals(321, changed.getJSONObject("details").getLong("occurredAt") % 1000);
    }
    @Test public void timezoneDateProjectionUsesLatestIndependentZone() throws Exception {
        JSONObject a = entry("Time", 10).put("details", new JSONObject().put("occurredAt", WHEN + 4 * 3600000L).put("timeZone", "Asia/Shanghai"))
            .put("detailsClocks", j("{\"details.occurredAt\":100,\"details.timeZone\":1}"));
        JSONObject b = entry("Time", 20).put("details", j("{\"timeZone\":\"America/New_York\"}")).put("detailsClocks", j("{\"details.timeZone\":200}"));
        assertEquals("2026-10-2", merged(a).getString("date")); assertEquals("2026-10-1", merged(a,b).getString("date"));
    }
    @Test public void equalClockBodyTieIgnoresDetailsAndIsAssociative() throws Exception {
        JSONObject a = entry("a", 100).put("details", j("{\"weather\":{\"condition\":\"zzzz\"}}")),
            b = entry("z", 100).put("details", j("{\"location\":{\"address\":\"a\"}}")), c = entry("c", 100).put("details", j("{\"hidden\":true}"));
        JSONObject out = merged(a,b,c); assertEquals("z", out.getString("content"));
        assertEquals(DocMerge.canonical(out), DocMerge.canonical(merged(c,b,a)));
        assertEquals(DocMerge.canonical(out), DocMerge.canonical(merged(a, merged(b,c))));
        assertEquals(DocMerge.canonical(out), DocMerge.canonical(merged(out,out)));
    }
    @Test public void hardTombstoneWinsAndKeepsNoPrivateBody() throws Exception {
        JSONObject e = entry("Private body", 10).put("details", j("{\"hidden\":true}")), tomb = j("{\"deleted\":true,\"updatedAt\":20}");
        JSONObject out = merged(e,tomb); assertTrue(out.getBoolean("deleted")); assertEquals(2, out.length());
        assertEquals(DocMerge.canonical(out), DocMerge.canonical(merged(tomb,e)));
        assertFalse(merged(tomb, entry("Deliberate later edit", 30)).optBoolean("deleted", false));
    }
    @Test public void archiveClockIndependentFromRenameAndOldMissingField() throws Exception {
        JSONObject a = doc(entry("a", 1)), b = doc(entry("b", 2));
        a.getJSONObject("tables").put("table", j("{\"name\":\"Old name\",\"order\":0,\"updatedAt\":10,\"archive\":{\"archived\":true,\"updatedAt\":50}}"));
        b.getJSONObject("tables").put("table", j("{\"name\":\"New name\",\"order\":0,\"updatedAt\":100}"));
        JSONObject out = DocMerge.mergeAll(Arrays.asList(a,b)).getJSONObject("tables").getJSONObject("table");
        assertEquals("New name", out.getString("name")); assertTrue(DocMerge.isArchived(out));
        b.getJSONObject("tables").getJSONObject("table").put("archive", j("{\"archived\":false,\"updatedAt\":60}"));
        assertFalse(DocMerge.isArchived(DocMerge.mergeAll(Arrays.asList(a,b)).getJSONObject("tables").getJSONObject("table")));
    }
    @Test public void invalidCapsulesRemainVisibleAndCannotInjectMetadata() throws Exception {
        String tail = sourceTail(), broken = tail.substring(0, tail.length() - 12) + "00000000 -->";
        JSONObject e = entry("Body" + broken, 100); JSONObject out = merged(e);
        assertEquals(e.getString("content"), out.getString("content")); assertFalse(out.has("details"));
        JSONObject invalid = portable(entry("Body", 10), j("{\"device\":{\"name\":\"Bad\"}}"), j("{\"details.device\":-1}"));
        assertFalse(merged(invalid).has("details")); assertEquals(invalid.getString("content"), merged(invalid).getString("content"));
    }
    @Test public void versionedAttachmentsRestoreMoreThanTwentyLegacyImages() throws Exception {
        JSONObject e = entry("Images", 100).put("details", j("{\"format\":\"plain\"}")).put("detailsClocks", j("{\"attachments\":50}"));
        JSONArray attachments = new JSONArray(), images = new JSONArray();
        for (int i = 0; i < 27; i++) { attachments.put(new JSONObject().put("id", "img_" + i).put("kind", "image")); if (i < 20) images.put("img_" + i); }
        e.put("attachments", attachments).put("images", images); JSONObject out = merged(e);
        assertEquals(27, out.getJSONArray("images").length()); assertEquals(27, out.getJSONArray("attachments").length());
    }
    @Test public void sourceThousandDegreeUnitsDecodeAndOldZeroClockProjectionRepairs() throws Exception {
        String tail = sourceTail(), prefix = "\n\n<!-- ChronicleSource:v1:";
        String encoded = tail.substring(prefix.length(), tail.lastIndexOf(':'));
        JSONObject source = new JSONObject(new String(Base64.getDecoder().decode(encoded), StandardCharsets.UTF_8));
        source.getJSONObject("record").put("latitude", 31171.051).put("longitude", 121529.182);
        JSONObject e = entry("Original\r\n正文" + capsule("ChronicleSource", source), WHEN + 100), out = merged(e);
        assertEquals(e.getString("content"), out.getString("content"));
        assertEquals(31.171051, out.getJSONObject("details").getJSONObject("location").getDouble("latitude"), 1e-10);
        assertEquals(121.529182, out.getJSONObject("details").getJSONObject("location").getDouble("longitude"), 1e-10);
        out.getJSONObject("details").getJSONObject("location").put("latitude", 31171.051).put("longitude", 121529.182);
        assertEquals(31.171051, merged(out).getJSONObject("details").getJSONObject("location").getDouble("latitude"), 1e-10);
        out.getJSONObject("detailsClocks").put("details.location", WHEN + 200);
        assertEquals(31171.051, merged(out).getJSONObject("details").getJSONObject("location").getDouble("latitude"), 1e-10);
        source.getJSONObject("record").put("latitude", -12.25).put("longitude", 123.5);
        JSONObject ordinary = merged(entry("Original\r\n正文" + capsule("ChronicleSource", source), WHEN + 100));
        assertEquals(-12.25, ordinary.getJSONObject("details").getJSONObject("location").getDouble("latitude"), 0);
    }
    @Test public void nativeEventGroupsMergeIndependentlyFromBodyAndOtherEvents() throws Exception {
        JSONObject a = entry("Old body", 10).put("details", j("{\"recordKind\":\"event\",\"event\":{\"typeId\":\"type\",\"kind\":\"number\",\"value\":7}}"))
            .put("detailsClocks", j("{\"details.recordKind\":1,\"details.event\":50}"));
        JSONObject b = entry("New body", 20).put("details", j("{\"recordKind\":\"event\",\"event\":{\"typeId\":\"type\",\"kind\":\"number\",\"value\":1}}"))
            .put("detailsClocks", j("{\"details.event\":2}"));
        JSONObject result = merged(a,b); assertEquals("New body", result.getString("content")); assertEquals(7,result.getJSONObject("details").getJSONObject("event").getInt("value"));
        JSONObject left = doc(a), right = doc(b); right.getJSONObject("diary").getJSONObject("entries").put("second-event", entry("Independent",30).put("details",j("{\"recordKind\":\"event\"}")));
        assertEquals(2,DocMerge.mergeAll(Arrays.asList(left,right)).getJSONObject("diary").getJSONObject("entries").length());
    }
    @Test public void eventTypeCarrierRetainsExactStringOptionIds() throws Exception {
        JSONObject details = j("{\"recordKind\":\"event-type\",\"eventType\":{\"name\":\"Choice\",\"options\":[{\"id\":\"684531351663149056\",\"label\":\"A\"},{\"id\":\"684531351663149057\",\"label\":\"B\"}]}}" );
        JSONObject e = portable(entry("", 10), details, j("{\"details.recordKind\":1,\"details.eventType\":5}")), out = merged(e);
        assertEquals(e.getString("content"),out.getString("content"));
        JSONArray options=out.getJSONObject("details").getJSONObject("eventType").getJSONArray("options");
        assertEquals("684531351663149056",options.getJSONObject(0).getString("id"));assertEquals("684531351663149057",options.getJSONObject(1).getString("id"));
    }
    @Test public void todoNotesSurviveOlderCompletionAndExplicitClear()throws Exception{
        JSONObject base=new JSONObject().put("tables",new JSONObject().put("a",new JSONObject().put("todos",new JSONObject().put("x",new JSONObject().put("text","Synthetic exam").put("notes","Time\nFull address").put("notesUpdatedAt",10).put("updatedAt",11)))));
        JSONObject old=clone(base),item=old.getJSONObject("tables").getJSONObject("a").getJSONObject("todos").getJSONObject("x");item.remove("notes");item.remove("notesUpdatedAt");item.put("done",true).put("updatedAt",30);
        JSONObject merged=DocMerge.mergeAll(Arrays.asList(base,old)).getJSONObject("tables").getJSONObject("a").getJSONObject("todos").getJSONObject("x");assertEquals("Time\nFull address",merged.getString("notes"));assertTrue(merged.getBoolean("done"));
        JSONObject clear=clone(base);clear.getJSONObject("tables").getJSONObject("a").getJSONObject("todos").getJSONObject("x").put("notes","").put("notesUpdatedAt",40).put("updatedAt",41);
        item.put("updatedAt",50);assertEquals("",DocMerge.mergeAll(Arrays.asList(clear,old)).getJSONObject("tables").getJSONObject("a").getJSONObject("todos").getJSONObject("x").getString("notes"));
    }
    @Test public void todoIndependentNotesClocksAreAssociativeAtEqualRecordTimes()throws Exception{
        java.util.List<JSONObject> docs=new java.util.ArrayList<>();int n=0;for(String title:new String[]{"A","B","A"}){JSONObject item=new JSONObject().put("text",title).put("notes","Notes "+n).put("notesUpdatedAt",20+n++).put("updatedAt",15);docs.add(new JSONObject().put("tables",new JSONObject().put("a",new JSONObject().put("dayTodos",new JSONObject().put("2026-11-14",new JSONObject().put("x",item))))));}
        String expected=DocMerge.canonical(DocMerge.mergeAll(docs));for(int[] order:new int[][]{{0,1,2},{2,0,1},{1,2,0}}){JSONObject merged=DocMerge.mergeAll(Arrays.asList(docs.get(order[0]),docs.get(order[1]),docs.get(order[2])));assertEquals(expected,DocMerge.canonical(merged));assertEquals(expected,DocMerge.canonical(DocMerge.mergeAll(Arrays.asList(DocMerge.mergeAll(Arrays.asList(docs.get(order[0]),docs.get(order[1]))),docs.get(order[2])))));}
    }

}
