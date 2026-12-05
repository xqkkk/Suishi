package com.mycalendar.sync;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import static org.junit.Assert.*;

/** 大文档独立文件：原子写入、失败保留原文件、内容不变不重写。只用合成数据。 */
public class DocumentFilesTest {
    @Rule public TemporaryFolder folder = new TemporaryFolder();

    @Test public void writesReadsAndReplacesWholeDocumentsIncludingNonAscii() throws Exception {
        File dir = folder.newFolder("files");
        assertNull(DocumentFiles.read(dir, "syncDoc"));
        assertFalse(DocumentFiles.exists(dir, "syncDoc"));
        StringBuilder large = new StringBuilder("{\"text\":\"");
        for (int i = 0; i < 200000; i++) large.append("合成日记😀\\n");
        String first = large.append("\"}").toString();
        assertTrue(DocumentFiles.write(dir, "syncDoc", first));
        assertEquals(first, DocumentFiles.read(dir, "syncDoc"));
        assertTrue(DocumentFiles.write(dir, "legacyData", "{\"tables\":{}}"));
        assertTrue(DocumentFiles.write(dir, "syncDoc", "{\"second\":true}"));
        assertEquals("{\"second\":true}", DocumentFiles.read(dir, "syncDoc"));
        assertEquals("{\"tables\":{}}", DocumentFiles.read(dir, "legacyData"));
        assertFalse(new File(new File(dir, DocumentFiles.FOLDER), "syncDoc.json.tmp").exists());
    }

    @Test public void unchangedContentIsNotRewritten() throws Exception {
        File dir = folder.newFolder("files");
        assertTrue(DocumentFiles.write(dir, "syncDoc", "{\"a\":1}"));
        File target = DocumentFiles.file(dir, "syncDoc");
        assertTrue(target.setLastModified(1000000000000L));
        assertTrue(DocumentFiles.write(dir, "syncDoc", "{\"a\":1}"));
        assertEquals(1000000000000L, target.lastModified());
        assertTrue(DocumentFiles.write(dir, "syncDoc", "{\"a\":2}"));
        assertNotEquals(1000000000000L, target.lastModified());
    }

    @Test public void failedWriteKeepsThePreviousFileAndCanBeRetried() throws Exception {
        File dir = folder.newFolder("files");
        assertTrue(DocumentFiles.write(dir, "syncDoc", "{\"kept\":true}"));
        // 临时文件的位置被一个目录占住：写不进去，原文件必须原样保留。
        File blocker = new File(new File(dir, DocumentFiles.FOLDER), "syncDoc.json.tmp");
        assertTrue(blocker.mkdir());
        assertFalse(DocumentFiles.write(dir, "syncDoc", "{\"lost\":true}"));
        assertEquals("{\"kept\":true}", DocumentFiles.read(dir, "syncDoc"));
        blocker.delete(); // 失败的写入可能已经清掉这个占位目录
        assertFalse(blocker.exists());
        assertTrue(DocumentFiles.write(dir, "syncDoc", "{\"retried\":true}"));
        assertEquals("{\"retried\":true}", DocumentFiles.read(dir, "syncDoc"));
    }

    @Test public void folderCannotBeCreatedMeansFailureNotSilentLoss() throws Exception {
        File dir = folder.newFolder("files");
        try (FileOutputStream out = new FileOutputStream(new File(dir, DocumentFiles.FOLDER))) { out.write("not a folder".getBytes(StandardCharsets.UTF_8)); }
        assertFalse(DocumentFiles.write(dir, "syncDoc", "{}"));
        assertFalse(DocumentFiles.writeVerified(dir, "syncDoc", "{}"));
        assertNull(DocumentFiles.read(dir, "syncDoc"));
    }

    @Test public void onlyKnownDocumentKeysAreHandled() {
        assertTrue(DocumentFiles.handles("syncDoc"));
        assertTrue(DocumentFiles.handles("legacyData"));
        assertFalse(DocumentFiles.handles("syncConfig"));
        assertFalse(DocumentFiles.handles("../escape"));
        try { DocumentFiles.file(new File("."), "../escape"); fail(); } catch (IllegalArgumentException expected) { }
        assertFalse(DocumentFiles.write(new File("."), "syncDoc", null));
    }

    @Test public void retiringRenamesTheOldFileToABackupAndNeverOverwritesAnEarlierBackup() throws Exception {
        File dir = folder.newFolder("files");
        assertTrue("没有旧文件也算完成", DocumentFiles.retire(dir, "syncDoc"));
        assertTrue(DocumentFiles.write(dir, "syncDoc", "{\"first\":1}"));
        assertTrue(DocumentFiles.retire(dir, "syncDoc"));
        assertFalse(DocumentFiles.exists(dir, "syncDoc"));
        File backup = DocumentFiles.backup(dir, "syncDoc");
        assertEquals("{\"first\":1}", new String(java.nio.file.Files.readAllBytes(backup.toPath()), StandardCharsets.UTF_8));
        assertNull("改名后旧位置读不到，不会被当成现役数据", DocumentFiles.read(dir, "syncDoc"));
        // 以后又出现一份旧文件：另存，不覆盖第一份备份。
        assertTrue(DocumentFiles.write(dir, "syncDoc", "{\"second\":2}"));
        assertTrue(DocumentFiles.retire(dir, "syncDoc"));
        assertEquals("{\"first\":1}", new String(java.nio.file.Files.readAllBytes(backup.toPath()), StandardCharsets.UTF_8));
        File[] kept = backup.getParentFile().listFiles((parent, name) -> name.startsWith("syncDoc.before-db-"));
        assertEquals(1, kept.length);
        assertEquals("{\"second\":2}", new String(java.nio.file.Files.readAllBytes(kept[0].toPath()), StandardCharsets.UTF_8));
        assertEquals("同一内容退役后再写回，不能因为缓存的摘要而被跳过", true, DocumentFiles.write(dir, "syncDoc", "{\"second\":2}") && DocumentFiles.exists(dir, "syncDoc"));
    }

    @Test public void backupOfPreferenceOnlyDataIsVerifiedWrittenOnceAndFailureLeavesNothingBehind() throws Exception {
        File dir = folder.newFolder("files");
        assertFalse(DocumentFiles.writeBackup(dir, "syncDoc", null));
        assertTrue(DocumentFiles.writeBackup(dir, "syncDoc", "{\"old\":\"合成😀\"}"));
        File backup = DocumentFiles.backup(dir, "syncDoc");
        assertEquals("{\"old\":\"合成😀\"}", new String(java.nio.file.Files.readAllBytes(backup.toPath()), StandardCharsets.UTF_8));
        assertTrue("已经有备份就不再改写", DocumentFiles.writeBackup(dir, "syncDoc", "{\"newer\":true}"));
        assertEquals("{\"old\":\"合成😀\"}", new String(java.nio.file.Files.readAllBytes(backup.toPath()), StandardCharsets.UTF_8));
        assertFalse("备份不算现役文档", DocumentFiles.exists(dir, "syncDoc"));
        // 目录的位置被普通文件占住：写不出备份，如实返回失败。
        File blockedDir = folder.newFolder("blocked");
        assertTrue(new File(blockedDir, DocumentFiles.FOLDER).createNewFile());
        assertFalse(DocumentFiles.writeBackup(blockedDir, "legacyData", "{}"));
        try { DocumentFiles.backup(dir, "../escape"); fail(); } catch (IllegalArgumentException expected) { }
    }
}
