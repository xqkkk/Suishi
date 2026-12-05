package com.mycalendar.sync;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 原生层显示给用户的文字：桌面小组件、日记提醒通知、系统解锁框，以及交给网页显示的错误与同步状态说明。
 * 界面语言由网页端在每次启动和切换语言时通过 CalendarWidget.setLanguage 告诉原生层（'zh' / 'en'），存在本机偏好里；没设置过按中文。
 *
 * 中文原文就是键：中文界面原样返回，英文界面查下面的表，查不到时仍显示中文。
 * 带数字或嵌套说明的句子写成 {n}、{status}、{message} 占位，已经拼好的中文（包括以前存下的同步状态）也认得出来，
 * {message} 里的说明再查一次表。
 * 只管显示：写进数据库、同步文件和本机状态文件的内容保持中文原样，交给界面的那一刻才翻译。
 */
final class UiText {
    static final String PREFERENCES = "chronicle_native";
    static final String LANGUAGE_KEY = "ui_language";
    private static final String[] WEEKDAYS_ZH = {"日", "一", "二", "三", "四", "五", "六"};
    private static final String[] WEEKDAYS_EN = {"Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"};
    private static final String[] MONTHS_EN = {"January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December"};
    private static final Pattern PLACEHOLDER = Pattern.compile("\\{(n|status|message)\\}");
    private static final Map<String, String> ENGLISH = new LinkedHashMap<>();
    private static final List<Template> TEMPLATES = new ArrayList<>();

    static {
        // 桌面小组件、日记提醒、系统解锁框与打印
        add("日历", "Calendar");
        add("待办", "To-dos");
        add("暂无待办", "No to-dos");
        add("紧急", "Urgent");
        add("重要", "Important");
        add("[图片]", "[Image]");
        add("日记提醒", "Diary reminders");
        add("留一点时间，记录今天。", "Take a moment to record today.");
        add("岁时", "Suishi");
        add("解锁岁时", "Unlock Suishi");
        add("使用系统生物识别或设备锁屏密码", "Use biometrics or your device screen lock");
        add("使用设备锁屏密码验证身份", "Confirm it's you with your device screen lock");
        add("岁时日记", "Suishi Diary");

        // 流量统计
        add("无法读取本机流量统计", "Can't read the traffic stats on this device");
        add("流量校准未保存，请检查输入", "Traffic calibration wasn't saved. Please check what you entered");
        add("流量统计保存失败，请刷新统计", "Traffic stats couldn't be saved. Please refresh the stats");
        add("已有流量统计暂不可读取；历史用量未知", "Saved traffic stats can't be read right now; earlier usage is unknown");

        // 同步连接（WebDAV 原生通道）
        add("同步数据较大，系统内存暂不足；本机数据已保留，请稍后重试", "Sync data is large and memory is low; local data is kept. Please try again later");
        add("同步服务器地址无效，请在账号与应用密码栏填写认证信息", "Invalid sync server address. Put sign-in details in the account and app password fields");
        add("不支持的同步请求类型", "Unsupported sync request type");
        add("同步请求计划未能保存", "The sync request schedule couldn't be saved");
        add("同步请求计划未能保存，本机内容已保留", "The sync request schedule couldn't be saved; local content is kept");
        add("同步请求超时，请检查网络后重试", "Sync request timed out. Check your network and try again");
        add("无法找到同步服务器，请检查网络或服务器地址", "Can't find the sync server. Check your network or the server address");
        add("同步服务器的安全连接失败，请检查证书与系统时间", "Secure connection to the sync server failed. Check the certificate and system time");
        add("同步请求配置无效，请检查服务器地址与连接设置", "Invalid sync request settings. Check the server address and connection settings");
        add("无法连接同步服务器，请检查网络后重试", "Can't connect to the sync server. Check your network and try again");

        // 请求额度与暂停（SyncRequestBudget）
        add("当前离线，使用记录已保存在本机，联网后自动继续", "You're offline. Usage records are saved on this device and sync continues once you're online");
        add("同步请求较多，约 {n} 分钟后自动继续", "Many sync requests. Continuing automatically in about {n} min");
        add("同步服务暂忙，约 {n} 分钟后自动继续", "The sync service is busy. Continuing automatically in about {n} min");
        add("本机内容已保留，约 {n} 分钟后继续下一批同步", "Local content is kept. The next sync batch starts in about {n} min");
        add("正在分批同步，稍后自动继续", "Syncing in batches. Will continue automatically shortly");
        add("使用时间同步文件格式无效，记录已保留在本机", "The screen time sync file is invalid; records are kept on this device");
        add("使用时间同步未完成，记录已保留在本机", "Screen time sync didn't finish; records are kept on this device");

        // 使用时间：插件、云同步
        add("使用时间操作未完成：{message}", "The screen time action didn't finish: {message}");
        add("使用时间同步未完成：{message}", "Screen time sync didn't finish: {message}");
        add("请在系统设置中搜索使用情况访问权限，并开启岁时", "In system Settings, search for Usage access and turn it on for Suishi");
        add("使用时间正在同步", "Screen time is syncing");
        add("请先在菜单中启用坚果云同步", "Turn on Nutstore sync in the menu first");
        add("使用时间云同步已关闭", "Screen time cloud sync is off");
        add("同步设置已改变，请重新同步", "Sync settings changed. Please sync again");
        add("使用时间云端响应过大", "The cloud response for screen time is too large");
        add("使用时间云端已更新，稍后合并重试", "Screen time in the cloud changed; will merge and retry shortly");
        add("使用时间同步需要有效的 HTTPS 地址", "Screen time sync needs a valid HTTPS address");
        add("同步目录无效", "Invalid sync folder");
        add("使用时间云端文件过大", "A screen time file in the cloud is too large");
        // 英文里保留 quota：同步概览按 /流量不足|quota|traffic.*exhausted/ 认出流量不足。
        add("坚果云上传流量不足；本机使用记录已保留，可在同步设置查看最近报告的余量", "Nutstore upload quota is used up; usage records are kept on this device, and Sync settings show the latest reported remaining quota");
        add("坚果云认证失败，请检查账号与应用密码", "Nutstore sign-in failed. Please check the account and app password.");
        add("坚果云拒绝此次使用时间请求（HTTP 403），记录已保留在本机", "Nutstore rejected this screen time request (HTTP 403); records are kept on this device");
        add("同步服务器要求跳转，请填写最终地址", "The sync server asked to redirect. Enter the final address");
        add("读取使用时间失败：HTTP {status}", "Couldn't read screen time: HTTP {status}");
        add("云端未提供 ETag，使用时间已保留在本机", "The cloud didn't provide an ETag; screen time is kept on this device");
        add("上传使用时间失败：HTTP {status}", "Couldn't upload screen time: HTTP {status}");
        add("创建使用时间目录失败：HTTP {status}", "Couldn't create the screen time folder: HTTP {status}");
        add("无效的使用时间云端目录", "Invalid screen time catalog in the cloud");
        add("无效的使用时间云端日期", "Invalid screen time date in the cloud");
        add("检查使用时间更新失败：HTTP {status}", "Couldn't check for screen time updates: HTTP {status}");
        add("使用时间目录不允许 DTD 或外部实体", "The screen time folder listing can't contain a DTD or external entities");
        add("使用时间目录不允许外部实体", "The screen time folder listing can't contain external entities");
        add("使用时间设备目录过大", "The screen time device list is too large");
        add("无效的使用时间分块路径", "Invalid screen time chunk path");
        add("云端使用时间分块缺失或校验失败，本机记录已保留", "A screen time chunk in the cloud is missing or failed its check; records on this device are kept");
        add("云端使用时间分块校验失败", "A screen time chunk in the cloud failed its check");
        add("上传分块尚未通过校验，本机记录已保留", "The uploaded chunk hasn't passed its check yet; records on this device are kept");
        add("云端使用时间索引无效，请使用最新版岁时", "The screen time index in the cloud is invalid. Please use the latest Suishi");
        // 改名（2026-11-23）前存下的同步状态里可能还是旧名称，英文界面照样认得出来。
        add("云端使用时间索引无效，请使用最新版 Chronicle", "The screen time index in the cloud is invalid. Please use the latest Suishi");
        add("云端使用时间分块标识无效", "Invalid screen time chunk ID in the cloud");
        add("使用时间缓存不可用，请重试", "Screen time cache unavailable. Please try again");
        add("云端单日使用时间过大，本机记录已保留", "One day of screen time in the cloud is too large; records on this device are kept");
        add("使用时间分块标识不匹配", "Screen time chunk IDs don't match");
        add("使用时间分块不完整，本机记录已保留", "Screen time chunks are incomplete; records on this device are kept");
        add("云端使用时间设备或日期不匹配", "Screen time device or date in the cloud doesn't match");
        add("历史使用时间尚未合并完成", "Earlier screen time hasn't finished merging");
        add("云端未提供 ETag，本机记录已保留", "The cloud didn't provide an ETag; records on this device are kept");
        add("本机使用时间分片不可用", "Screen time data on this device is unavailable");
        add("使用时间云端合并未完成", "The screen time cloud merge didn't finish");
        add("使用时间查询日期或设备无效", "Invalid date or device in the screen time query");
        add("本机使用时间设备标识无效", "This device's screen time ID is invalid");

        // 使用时间：本机记录
        add("无法建立使用时间存储", "Can't create screen time storage");
        add("使用时间索引无效，原文件已保留", "The screen time index is invalid; the original file is kept");
        add("使用时间采集配置无效，原文件已保留", "Screen time recording settings are invalid; the original file is kept");
        add("系统不支持使用情况记录", "This system doesn't support usage stats");
        add("系统事件过多，已保留上次进度", "Too many system events; progress so far is kept");
        add("无效的使用时间上传确认", "Invalid screen time upload confirmation");
        add("无效缓存编号", "Invalid cache ID");
        add("无效的日期或设备", "Invalid date or device");
        add("无效的使用时间路径", "Invalid screen time path");
        add("无效的使用时间分片", "Invalid screen time day file");
        add("无效的使用时间区间", "Invalid screen time interval");
        add("使用时间日期不匹配", "Screen time date doesn't match");
        add("使用时间分片身份不匹配", "Screen time day files are for different devices or dates");
        add("使用时间文件过大，原文件已保留", "The screen time file is too large; the original file is kept");
        add("无效的使用时间日期", "Invalid screen time date");
    }

    private UiText() { }

    private static final class Template {
        final Pattern pattern; final List<String> names; final String english;
        Template(Pattern pattern, List<String> names, String english) { this.pattern = pattern; this.names = names; this.english = english; }
    }

    private static void add(String chinese, String english) {
        ENGLISH.put(chinese, english);
        Matcher placeholder = PLACEHOLDER.matcher(chinese);
        if (!placeholder.find()) return;
        StringBuilder regex = new StringBuilder(); List<String> names = new ArrayList<>(); int last = 0;
        do {
            regex.append(Pattern.quote(chinese.substring(last, placeholder.start())));
            names.add(placeholder.group(1));
            regex.append("message".equals(placeholder.group(1)) ? "(.+)" : "(\\d+)");
            last = placeholder.end();
        } while (placeholder.find());
        regex.append(Pattern.quote(chinese.substring(last)));
        TEMPLATES.add(new Template(Pattern.compile(regex.toString(), Pattern.DOTALL), names, english));
    }

    /** 供测试核对：全部中文原文与英文。 */
    static Map<String, String> entries() { return Collections.unmodifiableMap(ENGLISH); }

    static boolean supported(String language) { return "zh".equals(language) || "en".equals(language); }

    static String language(Context context) {
        String saved = preferences(context).getString(LANGUAGE_KEY, null);
        return supported(saved) ? saved : "zh";
    }

    static boolean english(Context context) { return "en".equals(language(context)); }

    /** 保存网页端告诉的界面语言；返回是否与原先保存的不同（从没保存过也算不同）。不认识的语言或写不进去时抛异常。 */
    static boolean save(Context context, String language) {
        if (!supported(language)) throw new IllegalArgumentException("Unsupported language");
        SharedPreferences preferences = preferences(context);
        if (language.equals(preferences.getString(LANGUAGE_KEY, null))) return false;
        if (!preferences.edit().putString(LANGUAGE_KEY, language).commit()) throw new IllegalStateException("Language could not be saved");
        return true;
    }

    static String t(Context context, String chinese) { return t(english(context), chinese); }

    /** 中文界面原样返回；英文界面先整句查表，再按带占位的句子认，认不出就仍是原文。 */
    static String t(boolean english, String chinese) {
        if (!english || chinese == null || chinese.isEmpty()) return chinese;
        String exact = ENGLISH.get(chinese);
        if (exact != null) return exact;
        for (Template template : TEMPLATES) {
            Matcher match = template.pattern.matcher(chinese);
            if (!match.matches()) continue;
            Map<String, String> values = new HashMap<>();
            for (int index = 0; index < template.names.size(); index++) {
                String name = template.names.get(index), value = match.group(index + 1);
                values.put(name, "message".equals(name) ? t(true, value) : value);
            }
            return fill(template.english, values);
        }
        return chinese;
    }

    private static String fill(String english, Map<String, String> values) {
        Matcher placeholder = PLACEHOLDER.matcher(english);
        StringBuffer out = new StringBuffer();
        while (placeholder.find()) {
            String value = values.get(placeholder.group(1));
            placeholder.appendReplacement(out, Matcher.quoteReplacement(value == null ? placeholder.group() : value));
        }
        placeholder.appendTail(out);
        return out.toString();
    }

    /** 小组件表头的星期简称，0 是周日（与各端月历一样周日开头）。 */
    static String weekday(boolean english, int index) {
        return (english ? WEEKDAYS_EN : WEEKDAYS_ZH)[((index % 7) + 7) % 7];
    }

    /** 小组件标题里的年月：中文“2026年11月”，英文“November 2026”。 */
    static String monthTitle(boolean english, int year, int month) {
        return english ? MONTHS_EN[(((month - 1) % 12) + 12) % 12] + " " + year : year + "年" + month + "月";
    }

    /** 交给界面的同步状态：顶层与 sync 里的 message 按界面语言显示。只改传入的这份副本，存下的状态不变。 */
    static JSONObject localizeStatus(Context context, JSONObject value) {
        return value == null ? null : localizeStatus(english(context), value);
    }

    static JSONObject localizeStatus(boolean english, JSONObject value) {
        if (!english || value == null) return value;
        translateField(value, "message");
        JSONObject sync = value.optJSONObject("sync");
        if (sync != null) translateField(sync, "message");
        return value;
    }

    /** 把这份副本里某个说明字段换成界面语言（如流量报告的 trackingError）。 */
    static JSONObject localizeField(Context context, JSONObject value, String field) {
        if (value != null && english(context)) translateField(value, field);
        return value;
    }

    private static void translateField(JSONObject value, String field) {
        Object text = value.opt(field);
        if (!(text instanceof String)) return;
        try { value.put(field, t(true, (String) text)); } catch (JSONException ignored) { /* 留着原文 */ }
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }
}
