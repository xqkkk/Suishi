package com.mycalendar.sync;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import javax.net.ssl.SSLException;
import org.json.JSONObject;
import org.junit.Test;

public class UiTextTest {
    private static final Pattern NOT_ENGLISH = Pattern.compile("[\\p{IsHan}\\u3000-\\u303f\\uff00-\\uffef]");
    private static final Pattern PLACEHOLDER = Pattern.compile("\\{[a-z]+\\}");

    @Test public void chineseInterfaceGetsTheOriginalTextBack() {
        for (String chinese : UiText.entries().keySet()) assertSame(chinese, UiText.t(false, chinese));
        assertEquals("同步请求较多，约 5 分钟后自动继续", UiText.t(false, "同步请求较多，约 5 分钟后自动继续"));
        assertEquals("2026年11月", UiText.monthTitle(false, 2026, 11));
        assertEquals("[图片]", WidgetText.IMAGE_PLACEHOLDER);
    }

    @Test public void englishEntriesAreCleanAndKeepTheirPlaceholders() {
        for (Map.Entry<String, String> entry : UiText.entries().entrySet()) {
            assertFalse("Chinese or full-width text in: " + entry.getValue(), NOT_ENGLISH.matcher(entry.getValue()).find());
            assertEquals("Placeholders differ for " + entry.getKey(), placeholders(entry.getKey()), placeholders(entry.getValue()));
        }
    }

    @Test public void composedAndStoredMessagesAreRecognised() {
        assertEquals("Many sync requests. Continuing automatically in about 5 min", UiText.t(true, "同步请求较多，约 5 分钟后自动继续"));
        assertEquals("Screen time sync didn't finish: Couldn't read screen time: HTTP 503", UiText.t(true, "使用时间同步未完成：读取使用时间失败：HTTP 503"));
        assertEquals("The screen time action didn't finish: Invalid date or device", UiText.t(true, "使用时间操作未完成：无效的日期或设备"));
        // 系统给的英文说明、认不出的中文：原样保留，不丢内容。
        assertEquals("The screen time action didn't finish: timeout", UiText.t(true, "使用时间操作未完成：timeout"));
        assertEquals("合成的未知说明", UiText.t(true, "合成的未知说明"));
        assertEquals("", UiText.t(true, ""));
    }

    @Test public void everyBudgetAndTransportMessageHasEnglish() throws Exception {
        long retryAt = System.currentTimeMillis() + 3 * 60000;
        for (String reason : new String[]{"network-offline", "rate-limit", "service-busy", "request-budget", "batch-limit", ""}) {
            assertEnglish(UiText.t(true, SyncRequestBudget.message(retryAt, reason)));
            JSONObject outcome = UiText.localizeStatus(true, SyncRequestBudget.outcome(new SyncRequestBudget.Pause(retryAt, reason, 0), null));
            assertEnglish(outcome.getString("message"));
        }
        assertEnglish(UiText.t(true, SyncRequestBudget.safeMessage(new org.json.JSONException("synthetic"))));
        assertEnglish(UiText.t(true, SyncRequestBudget.safeMessage(new Exception("<synthetic/>"))));
        for (Throwable error : new Throwable[]{new InterruptedIOException(), new UnknownHostException(), new SSLException("synthetic"),
                new IllegalArgumentException(), new IOException(), new WebDavHttp.DeferredIo(new SyncRequestBudget.Pause(retryAt, "rate-limit", 429))}) {
            assertEnglish(UiText.t(true, WebDavHttp.safeError(error)));
        }
    }

    @Test public void statusMessagesAreTranslatedOnlyInTheCopyHandedToTheInterface() throws Exception {
        String raw = "{\"status\":\"ok\",\"message\":\"使用时间正在同步\",\"sync\":{\"status\":\"error\",\"message\":\"坚果云认证失败，请检查账号与应用密码\",\"at\":5},\"deviceName\":\"合成设备\"}";
        JSONObject chinese = UiText.localizeStatus(false, new JSONObject(raw));
        assertEquals(new JSONObject(raw).toString(), chinese.toString());
        JSONObject english = UiText.localizeStatus(true, new JSONObject(raw));
        assertEquals("Screen time is syncing", english.getString("message"));
        assertEquals("Nutstore sign-in failed. Please check the account and app password.", english.getJSONObject("sync").getString("message"));
        assertEquals(5, english.getJSONObject("sync").getInt("at"));
        assertEquals("合成设备", english.getString("deviceName"));
    }

    @Test public void quotaMessageStaysRecognisableForTheSyncOverview() {
        // shared/sync-overview.js 用这个规则把“流量不足”和其他失败分开。
        Pattern overview = Pattern.compile("流量不足|quota|traffic.*exhausted", Pattern.CASE_INSENSITIVE);
        assertTrue(overview.matcher(UiText.t(true, "坚果云上传流量不足；本机使用记录已保留，可在同步设置查看最近报告的余量")).find());
    }

    @Test public void widgetTextsStartOnSundayAndFollowTheLanguage() {
        assertEquals("日一二三四五六", String.join("", weekdays(false)));
        assertEquals("Sun Mon Tue Wed Thu Fri Sat", String.join(" ", weekdays(true)));
        assertEquals("November 2026", UiText.monthTitle(true, 2026, 11));
        assertEquals("January 2027", UiText.monthTitle(true, 2027, 1));
        assertEquals("To-dos", UiText.t(true, "待办"));
        assertEquals("No to-dos", UiText.t(true, "暂无待办"));
        assertEquals("首战\n[Image]\n回家", WidgetText.cell("首战\n![](chronicle-asset:img_0123456789abcdef)\n回家", UiText.t(true, WidgetText.IMAGE_PLACEHOLDER)));
        assertEquals("首战\n[图片]\n回家", WidgetText.cell("首战\n![](chronicle-asset:img_0123456789abcdef)\n回家", UiText.t(false, WidgetText.IMAGE_PLACEHOLDER)));
    }

    @Test public void reminderDefaultFollowsTheLanguageButCustomTextStaysAsWritten() {
        String english = UiText.t(true, JournalReminderMessage.DEFAULT);
        assertEnglish(english);
        assertEquals(english, JournalReminderMessage.content(false, "合成自定义", english));
        assertEquals(english, JournalReminderMessage.content(true, "  ", english));
        assertEquals("合成自定义", JournalReminderMessage.content(true, "合成自定义", english));
        assertEquals(JournalReminderMessage.DEFAULT, JournalReminderMessage.content(false, "合成自定义", UiText.t(false, JournalReminderMessage.DEFAULT)));
    }

    /**
     * 原生代码里会显示给用户的中文都要有英文：每段中文字面量都得出现在 UiText 的某条原文里（拼接的片段算在整句模板里）。
     * 不检查：UiText 本身；只进日志、或只在后台小组件同步里用的文件；与数据比较的固定值。
     */
    @Test public void everyInterfaceStringInNativeCodeHasEnglish() throws Exception {
        Set<String> internal = new HashSet<>(Arrays.asList("UiText.java", "WidgetSync.java", "WidgetSyncSupport.java", "WebDavClient.java", "SyncStore.java", "DocMerge.java"));
        File folder = sourceFolder();
        File[] files = folder.listFiles((dir, name) -> name.endsWith(".java"));
        assertNotNull(files);
        assertTrue("Expected the native sources", files.length > 20);
        Set<String> missing = new TreeSet<>();
        int checked = 0;
        for (File file : files) {
            if (internal.contains(file.getName())) continue;
            for (String literal : literals(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8))) {
                if (!literal.matches("(?s).*\\p{IsHan}.*") || literal.contains("\\\\p{IsHan}")) continue; // 后者是解析用的正则
                checked++;
                boolean covered = false;
                for (String key : UiText.entries().keySet()) if (key.contains(literal)) { covered = true; break; }
                if (!covered) missing.add(file.getName() + ": " + literal);
            }
        }
        assertTrue("Scanner found too few Chinese literals: " + checked, checked > 80);
        assertTrue("Native interface text without English: " + missing, missing.isEmpty());
    }

    private static File sourceFolder() {
        for (String candidate : new String[]{"src/main/java/com/mycalendar/sync", "app/src/main/java/com/mycalendar/sync"}) {
            File folder = new File(candidate);
            if (folder.isDirectory()) return folder.getAbsoluteFile();
        }
        throw new AssertionError("Native source folder not found from " + new File("").getAbsolutePath());
    }

    /** Java 源码里的字符串字面量（跳过注释与字符字面量）。 */
    private static List<String> literals(String source) {
        List<String> out = new ArrayList<>();
        int i = 0, n = source.length();
        while (i < n) {
            if (source.startsWith("//", i)) { int end = source.indexOf('\n', i); i = end < 0 ? n : end; }
            else if (source.startsWith("/*", i)) { int end = source.indexOf("*/", i + 2); i = end < 0 ? n : end + 2; }
            else if (source.startsWith("\"\"\"", i)) { int end = source.indexOf("\"\"\"", i + 3); out.add(source.substring(i + 3, end)); i = end + 3; }
            else if (source.charAt(i) == '"' || source.charAt(i) == '\'') {
                char quote = source.charAt(i); StringBuilder value = new StringBuilder(); int j = i + 1;
                while (source.charAt(j) != quote) { if (source.charAt(j) == '\\') { value.append(source, j, j + 2); j += 2; } else value.append(source.charAt(j++)); }
                if (quote == '"') out.add(value.toString());
                i = j + 1;
            } else i++;
        }
        return out;
    }

    private static List<String> weekdays(boolean english) {
        List<String> out = new ArrayList<>();
        for (int index = 0; index < 7; index++) out.add(UiText.weekday(english, index));
        return out;
    }

    private static Set<String> placeholders(String text) {
        Set<String> out = new TreeSet<>(); Matcher match = PLACEHOLDER.matcher(text);
        while (match.find()) out.add(match.group());
        return out;
    }

    private static void assertEnglish(String text) {
        assertNotNull(text);
        assertFalse("Not translated: " + text, NOT_ENGLISH.matcher(text).find());
    }
}
