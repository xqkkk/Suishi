package com.mycalendar.sync;

import android.util.Base64;

import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 极简 WebDAV 客户端，供后台同步与桌面小组件使用。
 * 只实现同步需要的 MKCOL / PROPFIND / GET / PUT，逻辑与前端 webdav-client.js 一致。
 */
public class WebDavClient {

    private final String folderUrl;
    private final String authHeader;
    private final android.content.Context context;
    private final String trafficEndpoint,trafficUsername;

    public WebDavClient(String baseUrl, String folder, String username, String password) {
        this(null,baseUrl,folder,username,password);
    }
    public WebDavClient(android.content.Context context,String baseUrl, String folder, String username, String password) {
        this.context=context==null?null:context.getApplicationContext();this.trafficEndpoint=baseUrl;this.trafficUsername=username;
        String base = baseUrl.replaceAll("/+$", "");
        this.folderUrl = base + "/" + encodePath(folder) + "/";
        String raw = username + ":" + password;
        this.authHeader = "Basic " + Base64.encodeToString(raw.getBytes(java.nio.charset.StandardCharsets.UTF_8), Base64.NO_WRAP);
    }

    private static String encodeSegment(String value) {
        try {
            return URLEncoder.encode(value, "UTF-8").replace("+", "%20");
        } catch (Exception e) {
            return value;
        }
    }

    private static String encodePath(String path) {
        String[] parts = path.replaceAll("^/+|/+$", "").split("/");
        for (int i = 0; i < parts.length; i++) parts[i] = encodeSegment(parts[i]);
        StringBuilder encoded = new StringBuilder();
        for (String part : parts) {
            if (encoded.length() > 0) encoded.append('/');
            encoded.append(part);
        }
        return encoded.toString();
    }

    public static class Entry {
        public String name;
        public String etag;
        public long size;
    }

    private WebDavHttp.Result request(String method, String url, String body) throws Exception {
        java.util.Map<String,String> headers = new java.util.LinkedHashMap<>();
        headers.put("Authorization", authHeader);
        headers.put("User-Agent", "ChronicleWidget/1.0");
        if ("PROPFIND".equals(method)) {
            headers.put("Depth", "1"); headers.put("Content-Type", "application/xml; charset=utf-8");
        } else if (body != null) headers.put("Content-Type", "application/json; charset=utf-8");
        WebDavHttp.Result result;
        try {
            result = WebDavHttp.execute(WebDavHttp.newCall(method, url, headers,
                body == null ? null : body.getBytes(java.nio.charset.StandardCharsets.UTF_8), 20000, 20000, 60000),context,trafficEndpoint,trafficUsername,"widget");
        } catch (Exception error) { throw new Exception(WebDavHttp.safeError(error)); }
        if(result.status==403&&!NativeTrafficStore.safeQuota(result.text()).isEmpty())throw new Exception("坚果云上传流量不足；本机数据已保留，可在同步设置查看服务器最近报告的余量");
        if (result.status == 401)
            throw new Exception("坚果云认证失败，请检查账号与应用密码");
        return result;
    }

    public void ensureFolder() throws Exception {
        int status = request("MKCOL", folderUrl, null).status;
        if (status != 201 && status != 405) throw new Exception("创建同步目录失败：HTTP " + status);
    }

    private static final Pattern RESPONSE_SPLIT = Pattern.compile("<[a-zA-Z0-9]*:?response[\\s>]");
    private static final Pattern HREF = Pattern.compile("<[a-zA-Z0-9]*:?href[^>]*>([\\s\\S]*?)</[a-zA-Z0-9]*:?href>");
    private static final Pattern ETAG = Pattern.compile("<[a-zA-Z0-9]*:?getetag[^>]*>([\\s\\S]*?)</[a-zA-Z0-9]*:?getetag>");
    private static final Pattern LENGTH = Pattern.compile("<[a-zA-Z0-9]*:?getcontentlength[^>]*>([\\s\\S]*?)</[a-zA-Z0-9]*:?getcontentlength>");
    private static final Pattern COLLECTION = Pattern.compile("<[a-zA-Z0-9]*:?collection\\s*/?>");

    public List<Entry> list() throws Exception {
        WebDavHttp.Result response = request("PROPFIND", folderUrl, null);
        List<Entry> entries = new ArrayList<>();
        if (response.status == 404) return entries;
        if (response.status != 207 && response.status != 200)
            throw new Exception("列举同步目录失败：HTTP " + response.status);
        String xml = response.text();
        String[] blocks = RESPONSE_SPLIT.split(xml);

        for (int i = 1; i < blocks.length; i++) {
            String block = blocks[i];
            if (COLLECTION.matcher(block).find()) continue;

            Matcher href = HREF.matcher(block);
            if (!href.find()) continue;

            String path = href.group(1).trim();
            String name = path.replaceAll("/+$", "");
            int slash = name.lastIndexOf('/');
            if (slash >= 0) name = name.substring(slash + 1);
            name = java.net.URLDecoder.decode(name, "UTF-8");
            if (!name.toLowerCase().endsWith(".json")) continue;

            Entry entry = new Entry();
            entry.name = name;
            Matcher etag = ETAG.matcher(block);
            entry.etag = etag.find() ? stripEtag(etag.group(1).trim()) : "";
            Matcher len = LENGTH.matcher(block);
            entry.size = len.find() ? parseLong(len.group(1).trim()) : 0;
            entries.add(entry);
        }
        return entries;
    }

    private static long parseLong(String value) {
        try { return Long.parseLong(value); } catch (Exception e) { return 0; }
    }

    private static String stripEtag(String value) {
        return value.replaceAll("^W/", "").replaceAll("^\"|\"$", "");
    }

    public String get(String name) throws Exception {
        WebDavHttp.Result response = request("GET", folderUrl + encodeSegment(name), null);
        if (response.status == 404) return null;
        if (response.status != 200) throw new Exception("下载同步文件失败：HTTP " + response.status);
        return response.text();
    }

    public void put(String name, String content) throws Exception {
        int status = request("PUT", folderUrl + encodeSegment(name), content).status;
        if (status != 200 && status != 201 && status != 204)
            throw new Exception("上传同步文件失败：HTTP " + status);
    }
}
