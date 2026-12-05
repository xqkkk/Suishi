package com.mycalendar.sync;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

/**
 * 2.41.0 的存法：体积大的文档（同步文档、日历界面数据）各存一个文件。
 *
 * 2.42.0 起文档按记录存进 SQLite（见 DocumentDb），这里只剩两件事：读出旧版本留下的文件，
 * 以及在旧数据搬进数据库之后把它留作备份（改名为 <键>.before-db.json，不删除）。
 * 写文件仍是“先完整写进临时文件并落盘，再改名替换”。只用 java.io，便于在本机单元测试里直接验证。
 */
final class DocumentFiles {
    static final String FOLDER = "chronicle-documents";
    private static final String[] KEYS = {"syncDoc", "legacyData"};
    private static final Object LOCK = new Object();
    /** 每个文件上次读到或写入内容的摘要：内容没变时不重写。按文件绝对路径记，进程内有效。 */
    private static final Map<String, byte[]> DIGESTS = new HashMap<>();

    private DocumentFiles() {}

    static boolean handles(String key) {
        for (String item : KEYS) if (item.equals(key)) return true;
        return false;
    }

    static File file(File filesDir, String key) {
        if (!handles(key)) throw new IllegalArgumentException("Unsupported document key");
        return new File(new File(filesDir, FOLDER), key + ".json");
    }

    static boolean exists(File filesDir, String key) {
        synchronized (LOCK) { return file(filesDir, key).isFile(); }
    }

    /** 文件不存在返回 null；读不出来抛异常——调用方不能把“读失败”当成“没有数据”。 */
    static String read(File filesDir, String key) throws IOException {
        synchronized (LOCK) {
            File target = file(filesDir, key);
            if (!target.isFile()) return null;
            byte[] bytes;
            try (FileInputStream input = new FileInputStream(target)) {
                ByteArrayOutputStream output = new ByteArrayOutputStream((int) Math.min(Integer.MAX_VALUE - 16, Math.max(1024, target.length())));
                byte[] buffer = new byte[65536];
                int count;
                while ((count = input.read(buffer)) >= 0) output.write(buffer, 0, count);
                bytes = output.toByteArray();
            }
            DIGESTS.put(target.getAbsolutePath(), digest(bytes));
            return new String(bytes, StandardCharsets.UTF_8);
        }
    }

    /**
     * 原子写入。成功（或内容与磁盘上相同）返回 true；任何一步失败都返回 false，并保留原文件不动。
     */
    static boolean write(File filesDir, String key, String value) {
        if (value == null) return false;
        synchronized (LOCK) { return writeTo(file(filesDir, key), value); }
    }
    private static boolean writeTo(File target, String value) {
        File folder = target.getParentFile(), pending = new File(folder, target.getName() + ".tmp");
        byte[] bytes = value.getBytes(StandardCharsets.UTF_8), mark = digest(bytes);
        if (target.isFile() && Arrays.equals(DIGESTS.get(target.getAbsolutePath()), mark) && target.length() == bytes.length) return true;
        if (!folder.isDirectory() && !folder.mkdirs() && !folder.isDirectory()) return false;
        try (FileOutputStream output = new FileOutputStream(pending)) {
            output.write(bytes);
            output.flush();
            output.getFD().sync();
        } catch (IOException | RuntimeException error) {
            pending.delete();
            return false;
        }
        if (!pending.renameTo(target)) { pending.delete(); return false; }
        DIGESTS.put(target.getAbsolutePath(), mark);
        return true;
    }

    /** 旧数据搬进数据库之后留存的备份文件。 */
    static File backup(File filesDir, String key) {
        if (!handles(key)) throw new IllegalArgumentException("Unsupported document key");
        return new File(new File(filesDir, FOLDER), key + ".before-db.json");
    }

    /**
     * 把旧的文档文件改名留作备份，不删除。已经有一份备份时，这一份在名字里加上时间另存。
     * 没有旧文件视为成功；改名失败返回 false，旧文件原封不动。
     */
    static boolean retire(File filesDir, String key) {
        synchronized (LOCK) {
            File source = file(filesDir, key);
            if (!source.isFile()) return true;
            File target = backup(filesDir, key);
            if (target.exists()) target = new File(target.getParentFile(), key + ".before-db-" + System.currentTimeMillis() + ".json");
            if (!source.renameTo(target)) return false;
            DIGESTS.remove(source.getAbsolutePath());
            return true;
        }
    }

    /** 旧数据只存在于偏好设置里时，先把它写成备份文件并读回核对；已经有备份就不重复写。 */
    static boolean writeBackup(File filesDir, String key, String value) {
        if (value == null) return false;
        synchronized (LOCK) {
            File target = backup(filesDir, key);
            if (target.isFile()) return true;
            if (!writeTo(target, value)) return false;
            try (FileInputStream input = new FileInputStream(target)) {
                ByteArrayOutputStream output = new ByteArrayOutputStream((int) Math.min(Integer.MAX_VALUE - 16, Math.max(1024, target.length())));
                byte[] buffer = new byte[65536]; int count;
                while ((count = input.read(buffer)) >= 0) output.write(buffer, 0, count);
                if (value.equals(new String(output.toByteArray(), StandardCharsets.UTF_8))) return true;
            } catch (IOException error) { /* 视为失败 */ }
            target.delete();
            return false;
        }
    }

    /** 写入后读回核对（迁移旧数据时用），不一致视为失败。 */
    static boolean writeVerified(File filesDir, String key, String value) {
        synchronized (LOCK) {
            if (!write(filesDir, key, value)) return false;
            try { return value.equals(read(filesDir, key)); } catch (IOException error) { return false; }
        }
    }

    private static byte[] digest(byte[] bytes) {
        try { return MessageDigest.getInstance("SHA-256").digest(bytes); }
        catch (Exception error) { return null; }
    }
}
