package com.mycalendar.sync;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import android.content.Context;
import android.content.SharedPreferences;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.File;
import java.io.StringWriter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/** 真实安卓环境里的文档数据库：旧数据搬入与留存、按记录写入、写入序号、超大行、导出文件。只用合成数据。 */
@RunWith(AndroidJUnit4.class)
public class DocumentStoreInstrumentedTest {
    private Context context;
    private SharedPreferences legacy;
    private File folder;
    private DocumentDb db;

    private void clear() {
        legacy.edit().remove("syncDoc").remove("legacyData").remove("unrelated").commit();
        DocumentFixture.clear(context);
    }
    @Before public void setUp() {
        context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        legacy = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
        folder = DocumentFixture.folder(context);
        db = DocumentDb.get(context);
        clear();
    }
    @After public void tearDown() { clear(); }

    private static String large(String label, int repeats) {
        StringBuilder text = new StringBuilder("{\"label\":\"").append(label).append("\",\"body\":\"");
        for (int i = 0; i < repeats; i++) text.append("合成正文😀");
        return text.append("\"}").toString();
    }
    private static List<String[]> rows(String... pairs) {
        List<String[]> rows = new ArrayList<>();
        for (int index = 0; index < pairs.length; index += 2) rows.add(new String[]{pairs[index], pairs[index + 1]});
        return rows;
    }
    private static final List<String> NONE = Collections.emptyList();

    @Test public void oldPreferenceDocumentsMoveIntoTheDatabaseAndAreKeptAsBackupFiles() throws Exception {
        String doc = large("doc", 300000), tables = "{\"tables\":{\"a\":{\"name\":\"合成\"}},\"customTags\":[]}";
        assertTrue(legacy.edit().putString("syncDoc", doc).putString("legacyData", tables).putString("unrelated", "kept").commit());
        SyncStore store = new SyncStore(context);
        assertEquals(doc, store.get("syncDoc"));
        assertEquals(tables, store.get("legacyData"));
        assertTrue(db.exists("syncDoc")); assertTrue(db.exists("legacyData"));
        assertEquals("刚搬进来时整份在根里", doc, db.rootText("syncDoc"));
        assertFalse("核对一致并留好备份后才从偏好设置删除", legacy.contains("syncDoc"));
        assertFalse(legacy.contains("legacyData"));
        assertEquals("其他偏好设置不受影响", "kept", legacy.getString("unrelated", null));
        assertEquals("旧数据留作备份文件", doc, DocumentFixture.readFile(DocumentFiles.backup(context.getFilesDir(), "syncDoc")));
        assertEquals(tables, DocumentFixture.readFile(DocumentFiles.backup(context.getFilesDir(), "legacyData")));
        assertEquals(doc, new SyncStore(context).get("syncDoc"));
        long generation = db.generation("syncDoc");
        assertTrue(generation > 0);
        assertEquals(doc, new SyncStore(context).get("syncDoc"));
        assertEquals("搬迁只发生一次", generation, db.generation("syncDoc"));
    }

    @Test public void fileDocumentsFromThePreviousVersionMoveIntoTheDatabaseAndTheFileIsRenamedNotDeleted() throws Exception {
        String doc = large("file", 1000);
        assertTrue(DocumentFiles.write(context.getFilesDir(), "syncDoc", doc));
        assertTrue(new SyncStore(context).prepareDocument("syncDoc") > 0);
        assertEquals(doc, new SyncStore(context).get("syncDoc"));
        assertFalse("旧文件不再留在原名下", DocumentFiles.exists(context.getFilesDir(), "syncDoc"));
        assertEquals(doc, DocumentFixture.readFile(DocumentFiles.backup(context.getFilesDir(), "syncDoc")));
    }

    @Test public void whenTheBackupCannotBeWrittenOldDataStaysWhereItIsAndRetirementIsRetried() throws Exception {
        String doc = "{\"only\":\"copy\"}";
        assertTrue(legacy.edit().putString("syncDoc", doc).commit());
        // 文档目录的位置被一个普通文件占住：写不出备份。
        File blocker = new File(context.getFilesDir(), DocumentFiles.FOLDER);
        assertTrue(blocker.createNewFile());
        SyncStore store = new SyncStore(context);
        assertEquals(doc, store.get("syncDoc"));
        assertTrue("备份没留成之前，偏好设置里的那份必须保留", legacy.contains("syncDoc"));
        assertTrue("数据已在库里，之后以库为准", db.exists("syncDoc"));
        assertTrue(store.commitValue("syncDoc", "{\"new\":true}"));
        assertEquals("{\"new\":true}", store.get("syncDoc"));
        assertEquals("旧数据仍原样留在偏好设置里", doc, legacy.getString("syncDoc", null));
        assertTrue(blocker.delete());
        assertEquals("{\"new\":true}", new SyncStore(context).get("syncDoc"));
        assertFalse("障碍消除后补上备份并退役", legacy.contains("syncDoc"));
        assertEquals("备份的是旧数据，不是库里的新数据", doc, DocumentFixture.readFile(DocumentFiles.backup(context.getFilesDir(), "syncDoc")));
    }

    @Test public void freshInstallHasNoDocumentsAndWholeWritesCreateThem() throws Exception {
        SyncStore store = new SyncStore(context);
        assertNull(store.get("syncDoc"));
        assertEquals("fallback", store.get("legacyData", "fallback"));
        assertEquals(0, store.prepareDocument("syncDoc"));
        assertNull(store.documentDump("syncDoc"));
        assertTrue(store.commitValue("legacyData", "{\"tables\":{}}"));
        assertEquals("{\"tables\":{}}", store.get("legacyData"));
        assertFalse(legacy.contains("legacyData"));
        long generation = db.generation("legacyData");
        assertTrue("内容相同的整份写入不重复写", store.commitValue("legacyData", "{\"tables\":{}}"));
        assertEquals(generation, db.generation("legacyData"));
    }

    @Test public void recordWritesAreAtomicOrderedAndGuardedByTheGeneration() throws Exception {
        long first = db.writeRecords("syncDoc", 0, 1, "{\"diary\":{\"entries\":{}},\"version\":2}", rows(
            "[\"diary\",\"entries\",\"b\"]", "{\"content\":\"第二篇\"}", "[\"diary\",\"entries\",\"a\"]", "{\"content\":\"第一篇\"}"), NONE);
        assertTrue(first > 0);
        // 序号对不上：拒绝，库不变。
        try { db.writeRecords("syncDoc", 0, 1, null, rows("[\"diary\",\"entries\",\"a\"]", "{\"content\":\"过期的写入\"}"), NONE); fail("stale write accepted"); }
        catch (DocumentDb.StaleException stale) { assertEquals(first, stale.generation); }
        assertEquals(first, db.generation("syncDoc"));
        JSONObject whole = new JSONObject(db.wholeText("syncDoc"));
        assertEquals("第一篇", whole.getJSONObject("diary").getJSONObject("entries").getJSONObject("a").getString("content"));
        // 改一行、加一行、删一行；根不传就不变。
        long second = db.writeRecords("syncDoc", first, 1, null, rows(
            "[\"diary\",\"entries\",\"b\"]", "{\"content\":\"改过\"}", "[\"diary\",\"entries\",\"c\"]", "{\"content\":\"新增\"}"), Arrays.asList("[\"diary\",\"entries\",\"a\"]"));
        assertTrue("每次写入换一个更大的序号", second > first);
        StringWriter out = new StringWriter();
        assertEquals(second, db.dump("syncDoc", out));
        JSONObject dump = new JSONObject(out.toString());
        assertEquals(second, dump.getLong("generation")); assertEquals(1, dump.getInt("layout")); assertEquals(2, dump.getJSONObject("root").getInt("version"));
        JSONArray records = dump.getJSONArray("records");
        assertEquals(2, records.length());
        assertEquals("改过的行保持原来的先后位置", "b", records.getJSONArray(0).getJSONArray(0).getString(2));
        assertEquals("改过", records.getJSONArray(0).getJSONObject(1).getString("content"));
        assertEquals("c", records.getJSONArray(1).getJSONArray(0).getString(2));
        // 新文档必须带根；缺根时拒绝且不建文档。
        try { db.writeRecords("legacyData", 0, 1, null, rows("[\"tables\",\"a\"]", "{}"), NONE); fail("document without root accepted"); }
        catch (IllegalArgumentException expected) { assertFalse(db.exists("legacyData")); }
        // 写到一半出错（这里用非法参数模拟）：整个事务回滚。
        List<String[]> broken = rows("[\"diary\",\"entries\",\"d\"]", "{\"content\":\"不该留下\"}"); broken.add(new String[]{"[\"diary\",\"entries\",\"e\"]", null});
        try { db.writeRecords("syncDoc", second, 1, "{\"version\":3}", broken, NONE); fail("broken batch accepted"); } catch (RuntimeException expected) { /* 回滚 */ }
        assertEquals(second, db.generation("syncDoc"));
        JSONObject after = new JSONObject(db.wholeText("syncDoc"));
        assertEquals(2, after.getInt("version")); assertFalse(after.getJSONObject("diary").getJSONObject("entries").has("d"));
        // 删掉再重建：序号不会从头再来，旧的导出文件和缓存不会被误认成新内容。
        db.remove("syncDoc"); assertEquals(0, db.generation("syncDoc"));
        assertTrue(db.writeWhole("syncDoc", "{\"again\":true}") > second);
    }

    @Test public void rowsLargerThanTheCursorWindowRoundTrip() throws Exception {
        // 游标窗口约 2 MB：一篇带内嵌图片的超长日记、或刚搬进来整份在根里的十几 MB 文档，都必须能读回来。
        String hugeRoot = large("root", 700000), hugeRecord = large("record", 250000);
        assertTrue(hugeRoot.length() > 4000000 && hugeRecord.length() > 1500000);
        long whole = db.writeWhole("syncDoc", hugeRoot);
        assertEquals(hugeRoot, db.rootText("syncDoc")); assertEquals(hugeRoot, db.wholeText("syncDoc"));
        db.writeRecords("syncDoc", whole, 1, "{\"diary\":{\"entries\":{}}}", rows(
            "[\"diary\",\"entries\",\"small\"]", "{\"n\":1}", "[\"diary\",\"entries\",\"huge\"]", hugeRecord, "[\"diary\",\"entries\",\"tail\"]", "{\"n\":2}"), NONE);
        JSONObject entries = new JSONObject(db.wholeText("syncDoc")).getJSONObject("diary").getJSONObject("entries");
        assertEquals(new JSONObject(hugeRecord).getString("body"), entries.getJSONObject("huge").getString("body"));
        assertEquals(1, entries.getJSONObject("small").getInt("n")); assertEquals(2, entries.getJSONObject("tail").getInt("n"));
        File file = db.dumpFile("syncDoc", context.getCacheDir());
        JSONObject dump = new JSONObject(DocumentFixture.readFile(file));
        assertEquals(3, dump.getJSONArray("records").length());
        assertEquals(new JSONObject(hugeRecord).getString("body"), dump.getJSONArray("records").getJSONArray(1).getJSONObject(1).getString("body"));
    }

    @Test public void exportFileIsReusedUntilTheDocumentChangesAndOldExportsAreRemoved() throws Exception {
        long created = db.writeRecords("legacyData", 0, 1, "{\"tables\":{}}", rows("[\"tables\",\"a\"]", "{\"name\":\"合成\"}"), NONE);
        File first = db.dumpFile("legacyData", context.getCacheDir());
        assertNotNull(first); long stamp = first.lastModified();
        assertEquals(first, db.dumpFile("legacyData", context.getCacheDir()));
        assertEquals("序号没变时不重新导出", stamp, first.lastModified());
        db.writeRecords("legacyData", created, 1, null, rows("[\"tables\",\"a\"]", "{\"name\":\"改名\"}"), NONE);
        File second = db.dumpFile("legacyData", context.getCacheDir());
        assertFalse(first.equals(second)); assertFalse("旧的导出文件被清掉", first.exists());
        assertEquals("改名", new JSONObject(DocumentFixture.readFile(second)).getJSONArray("records").getJSONArray(0).getJSONObject(1).getString("name"));
        assertEquals("{\"tables\":{\"a\":{\"name\":\"改名\"}}}", new JSONObject(new SyncStore(context).get("legacyData")).toString());
    }
}
