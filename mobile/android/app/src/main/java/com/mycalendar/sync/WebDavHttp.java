package com.mycalendar.sync;

import java.io.IOException;
import java.io.InterruptedIOException;
import java.net.UnknownHostException;
import java.net.Proxy;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SSLException;
import okhttp3.Call;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

/** One pooled native transport for foreground WebDAV and background widgets. */
final class WebDavHttp {
    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS).readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS).callTimeout(90, TimeUnit.SECONDS)
        // Never replay credentials/body to a redirect destination or retry a write.
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build();

    static Call newCall(String method, String url, Map<String, String> headers, byte[] payload,
                        int connectTimeout, int readTimeout, int callTimeout) {
        HttpUrl parsed = HttpUrl.parse(url == null ? "" : url);
        if (parsed == null || !parsed.username().isEmpty() || !parsed.password().isEmpty())
            throw new IllegalArgumentException("同步服务器地址无效，请在账号与应用密码栏填写认证信息");
        String verb = method == null ? "GET" : method.toUpperCase(Locale.ROOT);
        if (!verb.matches("GET|HEAD|PUT|DELETE|OPTIONS|PROPFIND|MKCOL"))
            throw new IllegalArgumentException("不支持的同步请求类型");
        Map<String, String> values = headers == null ? Collections.emptyMap() : headers;
        Request.Builder request = new Request.Builder().url(parsed).tag(Long.class,System.currentTimeMillis());
        String contentType = null;
        for (Map.Entry<String, String> header : values.entrySet()) {
            request.header(header.getKey(), header.getValue());
            if ("content-type".equalsIgnoreCase(header.getKey())) contentType = header.getValue();
        }
        if (payload == null && "PUT".equals(verb)) payload = new byte[0];
        RequestBody body = payload == null ? null : RequestBody.create(payload,
            contentType == null ? null : MediaType.parse(contentType));
        request.method(verb, body);
        OkHttpClient client = CLIENT;
        boolean loopback = "127.0.0.1".equals(parsed.host()) || "localhost".equals(parsed.host()) || "::1".equals(parsed.host());
        if (loopback || connectTimeout > 0 || readTimeout > 0 || callTimeout > 0) {
            OkHttpClient.Builder builder = CLIENT.newBuilder()
                .connectTimeout(clamp(connectTimeout, 20000), TimeUnit.MILLISECONDS)
                .readTimeout(clamp(readTimeout, 60000), TimeUnit.MILLISECONDS)
                .writeTimeout(clamp(readTimeout, 60000), TimeUnit.MILLISECONDS)
                .callTimeout(clamp(callTimeout, 90000), TimeUnit.MILLISECONDS);
            if (loopback) builder.proxy(Proxy.NO_PROXY);
            client = builder.build();
        }
        return client.newCall(request.build());
    }

    private static int clamp(int value, int fallback) {
        return value <= 0 ? fallback : Math.max(100, Math.min(120000, value));
    }

    static final class Result {
        final int status;
        final Map<String, String> headers;
        final byte[] bytes;
        Result(int status, Map<String, String> headers, byte[] bytes) {
            this.status = status; this.headers = headers; this.bytes = bytes;
        }
        String text() { return new String(bytes, StandardCharsets.UTF_8); }
    }

    static Result execute(Call call) throws IOException {
        try (Response response = call.execute()) {
            Map<String, String> headers = new LinkedHashMap<>();
            for (String name : response.headers().names())
                headers.put(name.toLowerCase(Locale.ROOT), response.header(name));
            ResponseBody body = response.body();
            // Error responses can contain sensitive server diagnostics: never pass them to JS/logs.
            byte[] bytes = body == null ? new byte[0] : response.code() >= 300 ? safeErrorBody(body,response.code()) : body.bytes();
            return new Result(response.code(), headers, bytes);
        }
    }

    /** A bounded known quota message is safe to expose; no arbitrary diagnostics. */
    static byte[] safeErrorBody(ResponseBody body,int status)throws IOException{
        if(body==null||status!=403)return new byte[0];
        java.io.InputStream stream=body.byteStream();java.io.ByteArrayOutputStream out=new java.io.ByteArrayOutputStream();byte[] buffer=new byte[2048];int count;
        while(out.size()<16384&&(count=stream.read(buffer,0,Math.min(buffer.length,16384-out.size())))>0)out.write(buffer,0,count);
        return NativeTrafficStore.safeQuota(new String(out.toByteArray(),StandardCharsets.UTF_8)).getBytes(StandardCharsets.UTF_8);
    }
    static void recordTraffic(android.content.Context context,Call call,String endpoint,String username,String source,int status,String errorBody,String dateHeader){
        if(context==null||!"PUT".equals(call.request().method()))return;
        try{long bytes=call.request().body()==null?0:call.request().body().contentLength();Long started=call.request().tag(Long.class);NativeTrafficStore.record(context,endpoint,username,NativeTrafficStore.category(call.request().url().toString(),source),bytes,status,errorBody,dateHeader,started==null?System.currentTimeMillis():started);}catch(Exception|OutOfMemoryError ignored){}
    }
    static Result execute(Call call,android.content.Context context,String endpoint,String username,String source)throws IOException{
        try(WebDavRequestGate gate=WebDavRequestGate.enter(context,call,username)){
            Result result=execute(call);gate.response(result.status,result.headers.get("retry-after"),result.headers.get("date"));recordTraffic(context,call,endpoint,username,source,result.status,result.status==403?result.text():"",result.headers.get("date"));return result;
        }catch(SyncRequestBudget.Pause pause){throw new DeferredIo(pause);}catch(IOException error){throw error;}catch(Exception error){throw new IOException("同步请求计划未能保存");}
    }

    static final class DeferredIo extends IOException{final SyncRequestBudget.Pause pause;DeferredIo(SyncRequestBudget.Pause pause){super(pause.getMessage());this.pause=pause;}}
    static String safeError(Throwable error) {
        if(error instanceof DeferredIo)return error.getMessage();
        if (error instanceof InterruptedIOException) return "同步请求超时，请检查网络后重试";
        if (error instanceof UnknownHostException) return "无法找到同步服务器，请检查网络或服务器地址";
        if (error instanceof SSLException) return "同步服务器的安全连接失败，请检查证书与系统时间";
        if (error instanceof IllegalArgumentException) return "同步请求配置无效，请检查服务器地址与连接设置";
        return "无法连接同步服务器，请检查网络后重试";
    }
}
