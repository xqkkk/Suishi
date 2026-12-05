package com.mycalendar.sync;

import android.content.Context;

import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;

/** 仅供隔离模拟器上的合成测试使用：清空文档存储，或读出库里已经落盘的整份文档。 */
final class DocumentFixture {
    private DocumentFixture() {}

    static File folder(Context context) { return new File(context.getFilesDir(), DocumentFiles.FOLDER); }

    /** 清掉数据库里的两份文档、旧版文档文件、备份文件和导出缓存。 */
    static void clear(Context context) {
        DocumentDb db = DocumentDb.get(context);
        db.remove("syncDoc"); db.remove("legacyData");
        for (File folder : new File[]{folder(context), new File(context.getCacheDir(), "chronicle-documents")}) {
            File[] files = folder.listFiles();
            if (files != null) for (File file : files) {
                File[] inner = file.listFiles();
                if (inner != null) for (File item : inner) item.delete();
                file.delete();
            }
            folder.delete();
        }
    }

    /** 库里这份文档现在的整份内容（由各行还原）；没有返回 null。直接读数据库，不经过应用的缓存。 */
    static String onDisk(Context context, String key) throws Exception { return DocumentDb.get(context).wholeText(key); }

    static String readFile(File file) throws Exception {
        if (!file.isFile()) return null;
        byte[] bytes = new byte[(int) file.length()];
        try (FileInputStream input = new FileInputStream(file)) {
            int offset = 0, count;
            while (offset < bytes.length && (count = input.read(bytes, offset, bytes.length - offset)) > 0) offset += count;
        }
        return new String(bytes, StandardCharsets.UTF_8);
    }
}
