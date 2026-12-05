package com.mycalendar.sync;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;
import org.junit.Test;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/** 对照样例由界面一侧的拆分代码生成（tools/record-assembly-vectors.js）：原生层还原出的文档必须与原文档相同。 */
public class DocumentAssemblerTest {
    private static JSONObject vectors() throws Exception {
        try (InputStream input = DocumentAssemblerTest.class.getResourceAsStream("/record-assembly-vectors.json")) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream(); byte[] buffer = new byte[8192]; int count;
            while ((count = input.read(buffer)) >= 0) bytes.write(buffer, 0, count);
            return new JSONObject(new String(bytes.toByteArray(), StandardCharsets.UTF_8));
        }
    }
    private static List<String[]> rows(JSONArray records) throws JSONException {
        List<String[]> rows = new ArrayList<>();
        for (int index = 0; index < records.length(); index++) rows.add(new String[]{records.getJSONArray(index).getString(0), records.getJSONArray(index).getString(1)});
        return rows;
    }
    /** 按内容比较两份 JSON（对象不看键的先后，数字按数值）。 */
    private static boolean same(Object a, Object b) throws JSONException {
        if (a instanceof JSONObject && b instanceof JSONObject) {
            JSONObject left = (JSONObject) a, right = (JSONObject) b;
            if (left.length() != right.length()) return false;
            for (java.util.Iterator<String> keys = left.keys(); keys.hasNext();) { String key = keys.next(); if (!right.has(key) || !same(left.get(key), right.get(key))) return false; }
            return true;
        }
        if (a instanceof JSONArray && b instanceof JSONArray) {
            JSONArray left = (JSONArray) a, right = (JSONArray) b;
            if (left.length() != right.length()) return false;
            for (int index = 0; index < left.length(); index++) if (!same(left.get(index), right.get(index))) return false;
            return true;
        }
        if (a instanceof Number && b instanceof Number) return ((Number) a).doubleValue() == ((Number) b).doubleValue();
        return a.equals(b);
    }

    @Test public void assemblesEveryVectorExactlyLikeTheSplittingSide() throws Exception {
        JSONArray vectors = vectors().getJSONArray("vectors");
        assertTrue(vectors.length() >= 8);
        for (int index = 0; index < vectors.length(); index++) {
            JSONObject vector = vectors.getJSONObject(index);
            String text = DocumentAssembler.assemble(vector.getString("root"), rows(vector.getJSONArray("records")));
            assertTrue(vector.getString("name"), same(new JSONTokener(text).nextValue(), vector.get("expected")));
        }
    }

    @Test public void documentWithoutRecordsIsReturnedVerbatim() throws Exception {
        String root = "{ \"kept\" : [1, 2.50, \"原样\"] }";
        assertSame("没有记录时不解析、不改写根", root, DocumentAssembler.assemble(root, new ArrayList<>()));
        assertSame(root, new DocumentAssembler.Builder(root).finish());
        // 即使根不是合法 JSON（旧数据损坏），也原样交回，由上层决定怎么处理。
        assertEquals("broken{", DocumentAssembler.assemble("broken{", new ArrayList<>()));
    }

    @Test public void inconsistentDataIsRejectedInsteadOfOverwritten() throws Exception {
        JSONArray rejected = vectors().getJSONArray("rejected");
        assertTrue(rejected.length() >= 4);
        for (int index = 0; index < rejected.length(); index++) {
            JSONObject vector = rejected.getJSONObject(index);
            try { DocumentAssembler.assemble(vector.getString("root"), rows(vector.getJSONArray("records"))); fail(vector.getString("name")); }
            catch (JSONException expected) { /* 数据不一致：报错，不覆盖 */ }
        }
        List<String[]> rows = new ArrayList<>(); rows.add(new String[]{"[\"a\"]", "1"});
        try { DocumentAssembler.assemble("broken{", rows); fail("corrupt root"); } catch (JSONException expected) { /* 根损坏时不能硬拼 */ }
        // 注：org.json 对不带引号的文本很宽容（会当成字符串），所以这里不靠它拦截损坏的记录值；
        // 每一行都是界面用 JSON.stringify 生成的，本身就是合法 JSON。
    }

    @Test public void recordsKeepTheirOrderAndLaterRowsWin() throws Exception {
        List<String[]> rows = new ArrayList<>();
        rows.add(new String[]{"[\"m\",\"b\"]", "1"}); rows.add(new String[]{"[\"m\",\"a\"]", "2"}); rows.add(new String[]{"[\"m\",\"b\"]", "3"});
        JSONObject result = new JSONObject(DocumentAssembler.assemble("{\"m\":{},\"other\":true}", rows));
        assertEquals(3, result.getJSONObject("m").getInt("b")); assertEquals(2, result.getJSONObject("m").getInt("a")); assertTrue(result.getBoolean("other"));
    }
}
