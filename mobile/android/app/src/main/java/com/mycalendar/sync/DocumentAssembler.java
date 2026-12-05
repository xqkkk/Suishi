package com.mycalendar.sync;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

/**
 * 把“根 + 若干条记录”还原成整份文档（供后台同步、小组件这些需要整份内容的原生代码用）。
 *
 * 文档怎么拆成记录由界面一侧的 record-store.js 决定，原生层不拆、只还原：每条记录带着自己的路径，
 * 照路径放回根里即可，所以这里不需要知道拆分规则。只用 org.json，便于在本机单元测试里验证。
 */
final class DocumentAssembler {
    private DocumentAssembler() {}

    /** 还原过程：先 start(根)，再逐条 put(路径, 值)，最后 finish()。 */
    static final class Builder {
        private final String rootText;
        private Object root;
        private int records;

        Builder(String rootText) { this.rootText = rootText; }

        /** path 是 JSON 数组文本（如 ["diary","entries","abc"]），value 是这条记录的 JSON 文本。 */
        void put(String path, String value) throws JSONException {
            if (root == null) root = new JSONTokener(rootText).nextValue();
            if (!(root instanceof JSONObject)) throw new JSONException("Record parent is not an object");
            JSONArray keys = new JSONArray(path);
            if (keys.length() == 0) throw new JSONException("Empty record path");
            JSONObject cursor = (JSONObject) root;
            for (int index = 0; index < keys.length() - 1; index++) {
                String key = keys.getString(index);
                Object next = cursor.opt(key);
                // 上级位置缺失就补一个空对象，记录不能丢；被别的类型占着说明数据不一致，报错而不是覆盖。
                if (next == null) { next = new JSONObject(); cursor.put(key, next); }
                else if (!(next instanceof JSONObject)) throw new JSONException("Record parent is not an object");
                cursor = (JSONObject) next;
            }
            cursor.put(keys.getString(keys.length() - 1), new JSONTokener(value).nextValue());
            records++;
        }

        /** 没有记录时原样返回根的文本（整份文档还没拆过，或本来就很小）。 */
        String finish() { return records == 0 ? rootText : root.toString(); }
    }

    static String assemble(String rootText, Iterable<String[]> rows) throws JSONException {
        Builder builder = new Builder(rootText);
        for (String[] row : rows) builder.put(row[0], row[1]);
        return builder.finish();
    }
}
