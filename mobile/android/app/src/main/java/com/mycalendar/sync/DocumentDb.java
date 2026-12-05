package com.mycalendar.sync;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteDoneException;
import android.database.sqlite.SQLiteOpenHelper;
import android.database.sqlite.SQLiteStatement;

import org.json.JSONException;

import java.io.BufferedWriter;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStreamWriter;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * 大文档（同步文档、日历界面数据）的本机数据库：一份文档 = 一行“根” + 每条记录一行。
 *
 * 以前整份文档是一个十几 MB 的文件，每次保存整份重写。现在界面算出哪些记录变了，只把这些行交过来，
 * 在一个事务里写完——要么全部生效，要么一行都不变。每份文档有一个写入序号（generation），每次写入换一个更大的：
 * 界面带着它上次看到的序号来写，对不上说明后台在这期间写过，这次写入被拒绝，界面重新读取后再写。
 * 序号取自整个库共用的计数器，只增不减、不重复使用，所以“文档 + 序号”可以放心地当作内容的标识（导出文件、缓存都靠它）。
 */
final class DocumentDb extends SQLiteOpenHelper {
    static final String NAME = "chronicle-documents.db";
    /** 单行超过这个字符数就不走游标窗口（窗口约 2 MB，装不下会抛异常），改为单独取值。 */
    private static final int INLINE_CHARS = 262144;
    private static DocumentDb instance;

    static synchronized DocumentDb get(Context context) {
        if (instance == null) instance = new DocumentDb(context.getApplicationContext());
        return instance;
    }

    /** 写入时发现库里的序号已经不是调用方看到的那个。 */
    static final class StaleException extends Exception {
        final long generation;
        StaleException(long generation) { super("Document changed since it was read"); this.generation = generation; }
    }

    private DocumentDb(Context context) { super(context, NAME, null, 1); }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE doc_roots(doc TEXT PRIMARY KEY,value TEXT NOT NULL,layout INTEGER NOT NULL,generation INTEGER NOT NULL)");
        // id 递增：读出来的先后就是写入的先后，与文档里键的先后一致。
        db.execSQL("CREATE TABLE doc_records(id INTEGER PRIMARY KEY,doc TEXT NOT NULL,path TEXT NOT NULL,value TEXT NOT NULL,UNIQUE(doc,path))");
        db.execSQL("CREATE TABLE doc_counter(name TEXT PRIMARY KEY,value INTEGER NOT NULL)");
        db.execSQL("INSERT INTO doc_counter(name,value) VALUES('generation',0)");
    }
    @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) { /* 目前只有第 1 版 */ }

    private static long generation(SQLiteDatabase db, String key) {
        try (Cursor cursor = db.rawQuery("SELECT generation FROM doc_roots WHERE doc=?", new String[]{key})) {
            return cursor.moveToFirst() ? cursor.getLong(0) : 0;
        }
    }
    /** 取下一个写入序号（必须在事务里调用）。 */
    private static long nextGeneration(SQLiteDatabase db) {
        db.execSQL("UPDATE doc_counter SET value=value+1 WHERE name='generation'");
        try (Cursor cursor = db.rawQuery("SELECT value FROM doc_counter WHERE name='generation'", null)) {
            if (!cursor.moveToFirst()) throw new IllegalStateException("Generation counter is missing");
            return cursor.getLong(0);
        }
    }
    /** 这份文档的写入序号；库里还没有它时为 0。 */
    synchronized long generation(String key) { return generation(getReadableDatabase(), key); }
    synchronized boolean exists(String key) { return generation(key) > 0; }

    private static String rootText(SQLiteDatabase db, String key) {
        // 不经游标窗口，值再大也能取。
        try (SQLiteStatement statement = db.compileStatement("SELECT value FROM doc_roots WHERE doc=?")) {
            statement.bindString(1, key);
            return statement.simpleQueryForString();
        } catch (SQLiteDoneException missing) { return null; }
    }
    synchronized String rootText(String key) { return rootText(getReadableDatabase(), key); }

    private interface RecordVisitor { void visit(String path, String value) throws IOException, JSONException; }
    private static void records(SQLiteDatabase db, String key, RecordVisitor visitor) throws IOException, JSONException {
        try (Cursor cursor = db.rawQuery("SELECT id,path,CASE WHEN length(value)<=" + INLINE_CHARS + " THEN value END FROM doc_records WHERE doc=? ORDER BY id", new String[]{key});
             SQLiteStatement large = db.compileStatement("SELECT value FROM doc_records WHERE id=?")) {
            while (cursor.moveToNext()) {
                String value = cursor.isNull(2) ? null : cursor.getString(2);
                if (value == null) { large.bindLong(1, cursor.getLong(0)); value = large.simpleQueryForString(); }
                visitor.visit(cursor.getString(1), value);
            }
        }
    }

    private static void putRoot(SQLiteDatabase db, String key, String value, int layout, long generation) {
        try (SQLiteStatement update = db.compileStatement("UPDATE doc_roots SET value=?,layout=?,generation=? WHERE doc=?")) {
            update.bindString(1, value); update.bindLong(2, layout); update.bindLong(3, generation); update.bindString(4, key);
            if (update.executeUpdateDelete() > 0) return;
        }
        db.execSQL("INSERT INTO doc_roots(doc,value,layout,generation) VALUES(?,?,?,?)", new Object[]{key, value, layout, generation});
    }

    /** 整份文档写成一行根、不拆（layout 0）：旧数据搬入、以及旧接口的整份写入都走这里。界面下次保存时会按规则拆开。 */
    synchronized long writeWhole(String key, String text) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            long next = nextGeneration(db);
            db.execSQL("DELETE FROM doc_records WHERE doc=?", new Object[]{key});
            putRoot(db, key, text, 0, next);
            db.setTransactionSuccessful();
            return next;
        } finally { db.endTransaction(); }
    }

    /**
     * 按记录写入。base 是调用方上次看到的序号（库里还没有这份文档时为 0）；对不上抛 StaleException，什么都不改。
     * root 为 null 表示根没变；库里还没有这份文档时必须给根。upserts 每项是 {路径, 值}，deletes 是路径。
     */
    synchronized long writeRecords(String key, long base, int layout, String root, List<String[]> upserts, List<String> deletes) throws StaleException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            long current = generation(db, key);
            if (current != base) throw new StaleException(current);
            if (current == 0 && root == null) throw new IllegalArgumentException("A new document needs its root");
            long next = nextGeneration(db);
            if (root != null) putRoot(db, key, root, layout, next);
            else db.execSQL("UPDATE doc_roots SET layout=?,generation=? WHERE doc=?", new Object[]{layout, next, key});
            if (!deletes.isEmpty()) try (SQLiteStatement remove = db.compileStatement("DELETE FROM doc_records WHERE doc=? AND path=?")) {
                for (String path : deletes) { remove.bindString(1, key); remove.bindString(2, path); remove.executeUpdateDelete(); }
            }
            // 先改已有的行（保留它原来的先后位置），没有这一行再新增。不用 UPSERT 语法，旧系统自带的 SQLite 也能跑。
            if (!upserts.isEmpty()) try (SQLiteStatement update = db.compileStatement("UPDATE doc_records SET value=? WHERE doc=? AND path=?");
                                         SQLiteStatement insert = db.compileStatement("INSERT INTO doc_records(doc,path,value) VALUES(?,?,?)")) {
                for (String[] row : upserts) {
                    update.bindString(1, row[1]); update.bindString(2, key); update.bindString(3, row[0]);
                    if (update.executeUpdateDelete() == 0) { insert.bindString(1, key); insert.bindString(2, row[0]); insert.bindString(3, row[1]); insert.executeInsert(); }
                }
            }
            db.setTransactionSuccessful();
            return next;
        } finally { db.endTransaction(); }
    }

    /** 还原出整份文档的文本；库里没有时返回 null。 */
    synchronized String wholeText(String key) throws JSONException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            String root = rootText(db, key);
            if (root == null) return null;
            DocumentAssembler.Builder builder = new DocumentAssembler.Builder(root);
            try { records(db, key, builder::put); } catch (IOException impossible) { throw new IllegalStateException(impossible); }
            db.setTransactionSuccessful();
            return builder.finish();
        } finally { db.endTransaction(); }
    }

    /**
     * 把这份文档的全部行导出给界面：{"generation":N,"layout":L,"root":根,"records":[[路径,值],…]}。
     * 根、路径、值本身都是 JSON 文本，直接拼接即可，不需要解析。返回序号；库里没有这份文档时返回 0、不写任何内容。
     */
    synchronized long dump(String key, Writer out) throws IOException {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            long generation = generation(db, key);
            if (generation == 0) return 0;
            int layout;
            try (Cursor cursor = db.rawQuery("SELECT layout FROM doc_roots WHERE doc=?", new String[]{key})) { cursor.moveToFirst(); layout = cursor.getInt(0); }
            out.write("{\"generation\":" + generation + ",\"layout\":" + layout + ",\"root\":");
            out.write(rootText(db, key));
            out.write(",\"records\":[");
            final boolean[] first = {true};
            try {
                records(db, key, (path, value) -> {
                    if (!first[0]) out.write(',');
                    first[0] = false;
                    out.write('['); out.write(path); out.write(','); out.write(value); out.write(']');
                });
            } catch (JSONException impossible) { throw new IllegalStateException(impossible); }
            out.write("]}");
            db.setTransactionSuccessful();
            return generation;
        } finally { db.endTransaction(); }
    }

    /**
     * 导出到缓存目录里的文件，界面直接读这个文件。同一个序号的导出文件可以反复用；序号变了就重新导出，并清掉旧的。
     * 库里没有这份文档时返回 null。
     */
    synchronized File dumpFile(String key, File cacheDir) throws IOException {
        long generation = generation(key);
        if (generation == 0) return null;
        File folder = new File(cacheDir, "chronicle-documents");
        if (!folder.isDirectory() && !folder.mkdirs() && !folder.isDirectory()) throw new IOException("Cannot create export folder");
        File target = new File(folder, key + "-" + generation + ".json");
        File[] old = folder.listFiles();
        if (old != null) for (File file : old) if (file.getName().startsWith(key + "-") && !file.equals(target)) file.delete();
        if (target.isFile()) return target;
        File pending = new File(folder, key + "-" + generation + ".json.tmp");
        try (Writer out = new BufferedWriter(new OutputStreamWriter(new FileOutputStream(pending), StandardCharsets.UTF_8), 1 << 16)) {
            if (dump(key, out) != generation) throw new IOException("Document changed during export");
        } catch (IOException | RuntimeException error) { pending.delete(); throw error; }
        if (!pending.renameTo(target)) { pending.delete(); throw new IOException("Cannot publish export"); }
        return target;
    }

    /** 从库里去掉一份文档（只在旧数据搬入后核对不一致时用，旧数据此时仍在原处）。 */
    synchronized void remove(String key) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try { db.execSQL("DELETE FROM doc_records WHERE doc=?", new Object[]{key}); db.execSQL("DELETE FROM doc_roots WHERE doc=?", new Object[]{key}); db.setTransactionSuccessful(); }
        finally { db.endTransaction(); }
    }
}
