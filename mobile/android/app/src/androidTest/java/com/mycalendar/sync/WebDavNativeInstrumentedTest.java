package com.mycalendar.sync;

import static org.junit.Assert.*;
import android.app.Instrumentation;
import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import android.webkit.WebStorage;
import android.webkit.WebView;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.net.InetAddress;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import okhttp3.mockwebserver.SocketPolicy;
import org.json.JSONObject;
import org.json.JSONTokener;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Real release bridge + native sockets, only synthetic data on an explicitly isolated emulator. */
@RunWith(AndroidJUnit4.class)
public class WebDavNativeInstrumentedTest {
    private Instrumentation instrumentation;
    private ActivityScenario<MainActivity> scenario;
    private WebView webView;
    private MockWebServer server;
    private String base;

    @Before public void start() throws Exception {
        instrumentation = InstrumentationRegistry.getInstrumentation();
        assertEquals("Explicit emulator isolation required", "true",
            InstrumentationRegistry.getArguments().getString("chronicleIsolatedEmulator"));
        String device = (Build.FINGERPRINT + " " + Build.MODEL + " " + Build.HARDWARE).toLowerCase(Locale.ROOT);
        assertTrue("Never run this fixture on a physical phone", device.contains("emulator") || device.contains("sdk_gphone") || device.contains("ranchu"));
        Context context = instrumentation.getTargetContext();
        server = new MockWebServer(); server.start(InetAddress.getByName("127.0.0.1"), 0);
        base = "http://127.0.0.1:" + server.getPort() + "/dav";
        JSONObject config = new JSONObject().put("enabled", false).put("username", "").put("password", "")
            .put("baseUrl", base).put("folder", "synthetic-offline");
        DocumentFixture.clear(context);
        assertTrue(context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE).edit().clear()
            .putString("syncConfig", config.toString()).putString("deviceId", "isolated-webdav-test").commit());
        assertTrue(context.getSharedPreferences("chronicle_sync_runtime", Context.MODE_PRIVATE).edit().clear().commit());
        assertTrue(context.getSharedPreferences("chronicle_native", Context.MODE_PRIVATE).edit().clear().commit());
        instrumentation.runOnMainSync(() -> WebStorage.getInstance().deleteAllData());
        scenario = ActivityScenario.launch(MainActivity.class);
        scenario.onActivity(activity -> webView = activity.getBridge().getWebView());
        long deadline = SystemClock.elapsedRealtime() + 30000;
        while (!Boolean.TRUE.equals(evaluate("Boolean(window.MobileDiary?.getDoc()?.diary && window.Capacitor?.Plugins?.ChronicleWebDav && window.CalendarWebDAV?.createNativeTransport)"))) {
            assertTrue("App bridge initialization", SystemClock.elapsedRealtime() < deadline); SystemClock.sleep(100);
        }
    }
    @After public void stop() throws Exception {
        if (scenario != null) scenario.close();
        if (server != null) server.shutdown();
    }
    private String clientExpression() {
        return "CalendarWebDAV.create({baseUrl:" + JSONObject.quote(base) + ",folder:'合成/日记',username:'fixture-user',password:'fixture-secret-native-104',transport:CalendarWebDAV.createNativeTransport(Capacitor.Plugins.ChronicleWebDav)})";
    }
    @Test public void actualSettingsConnectionButtonUsesSupportedBridge() throws Exception {
        server.enqueue(new MockResponse().setResponseCode(405));
        server.enqueue(new MockResponse().setResponseCode(207).setBody("<d:multistatus xmlns:d=\"DAV:\" />"));
        JSONObject result = runJs("document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('sync');document.getElementById('syncConnectionFold').open=true;document.getElementById('cfgUser').value='fixture-user';document.getElementById('cfgPass').value='fixture-secret-native-104';document.getElementById('cfgFolder').value='合成';document.getElementById('settingsTestBtn').click();const start=Date.now();while(Date.now()-start<6000){const text=document.getElementById('toast').textContent;if(text.includes('连接成功')||text.includes('连接失败'))return{text};await new Promise(resolve=>setTimeout(resolve,40));}return{text:'no result'};");
        assertTrue("Actual app connection action succeeds", result.getString("text").contains("连接成功"));
        assertEquals("MKCOL", server.takeRequest(2, TimeUnit.SECONDS).getMethod());
        assertEquals("PROPFIND", server.takeRequest(2, TimeUnit.SECONDS).getMethod());
    }
    @Test public void foregroundBridgeSendsRealWebDavRequestsAndPreservesContent() throws Exception {
        server.enqueue(new MockResponse().setResponseCode(201));
        server.enqueue(new MockResponse().setResponseCode(207).setBody("<d:multistatus xmlns:d=\"DAV:\"><d:response><d:href>/dav/合成/日记/device-test.json</d:href><d:getetag>\"one\"</d:getetag><d:getcontentlength>12</d:getcontentlength></d:response></d:multistatus>"));
        server.enqueue(new MockResponse().setResponseCode(201).setHeader("ETag", "\"two\""));
        server.enqueue(new MockResponse().setBody("{\"正文\":\"原文 🤦\"}").setHeader("ETag", "\"two\""));
        JSONObject result = runJs("const c=" + clientExpression() + ";await c.ensureFolder();const entries=await c.list();await c.put('device-test.json','{\"正文\":\"原文 🤦\"}');const read=await c.get('device-test.json');return{count:entries.length,name:entries[0].name,text:read.content,etag:read.etag};");
        assertEquals(1, result.getInt("count")); assertEquals("device-test.json", result.getString("name"));
        assertEquals("{\"正文\":\"原文 🤦\"}", result.getString("text")); assertEquals("two", result.getString("etag"));
        for (String method : new String[]{"MKCOL", "PROPFIND", "PUT", "GET"}) {
            RecordedRequest request = server.takeRequest(2, TimeUnit.SECONDS); assertNotNull(request); assertEquals(method, request.getMethod());
            assertTrue(request.getPath().startsWith("/dav/%E5%90%88%E6%88%90/%E6%97%A5%E8%AE%B0/"));
            if (method.equals("PROPFIND")) assertEquals("1", request.getHeader("Depth"));
            if (method.equals("PUT")) assertEquals("{\"正文\":\"原文 🤦\"}", request.getBody().readUtf8());
            assertNotNull(request.getHeader("Authorization"));
        }
    }
    @Test public void backgroundWidgetUsesSameSupportedTransport() throws Exception {
        server.enqueue(new MockResponse().setResponseCode(405));
        server.enqueue(new MockResponse().setResponseCode(207).setBody("<d:multistatus><d:response><d:href>/dav/test.json</d:href><d:getetag>\"one\"</d:getetag></d:response></d:multistatus>"));
        server.enqueue(new MockResponse().setResponseCode(204));
        server.enqueue(new MockResponse().setBody("合成原文"));
        WebDavClient client = new WebDavClient(base, "合成/日记", "fixture-user", "fixture-secret-native-104");
        client.ensureFolder(); assertEquals("test.json", client.list().get(0).name);
        client.put("test.json", "合成原文"); assertEquals("合成原文", client.get("test.json"));
        for (String method : new String[]{"MKCOL", "PROPFIND", "PUT", "GET"}) {
            RecordedRequest request = server.takeRequest(2, TimeUnit.SECONDS); assertNotNull(request); assertEquals(method, request.getMethod());
        }
    }
    @Test public void authenticationErrorIsActionableAndDoesNotExposeCredentials() throws Exception {
        server.enqueue(new MockResponse().setResponseCode(401).setBody("fixture-secret-native-104 echo"));
        JSONObject result = runJs("try{await (" + clientExpression() + ").list();return{unexpected:true};}catch(error){return{message:error.message};}");
        assertTrue(result.getString("message").contains("认证失败"));
        assertFalse(result.getString("message").contains("fixture-secret"));
        assertFalse(result.getString("message").contains("127.0.0.1"));
    }
    @Test public void nativeBridgeTimeoutIsBoundedAndSafe() throws Exception {
        server.enqueue(new MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE));
        JSONObject result = runJs("const start=Date.now();try{await Capacitor.Plugins.ChronicleWebDav.request({method:'PROPFIND',url:" + JSONObject.quote(base + "/fixture-secret-native-104") + ",headers:{Authorization:'Basic fixture-secret-native-104'},readTimeout:250,callTimeout:350});return{unexpected:true};}catch(error){return{message:error.message,elapsed:Date.now()-start};}");
        assertTrue(result.getString("message").contains("超时")); assertFalse(result.getString("message").contains("fixture-secret"));
        assertTrue(result.getLong("elapsed") < 4000);
    }
    @Test public void binaryRoundTripAndDeleteUseNativeBridge() throws Exception {
        server.enqueue(new MockResponse().setResponseCode(201));
        server.enqueue(new MockResponse().setBody(new okio.Buffer().write(new byte[]{0,-1,1,2})));
        server.enqueue(new MockResponse().setResponseCode(204));
        JSONObject result=runJs("const transport=CalendarWebDAV.createNativeTransport(Capacitor.Plugins.ChronicleWebDav);const url="+JSONObject.quote(base+"/image")+";await transport({method:'PUT',url,binaryBase64:'AP8BAg=='});const read=await transport({method:'GET',url,wantBinary:true});const remove=await transport({method:'DELETE',url});return{bytes:read.base64,status:remove.status};");
        assertEquals("AP8BAg==",result.getString("bytes"));assertEquals(204,result.getInt("status"));
        assertArrayEquals(new byte[]{0,-1,1,2},server.takeRequest(2,TimeUnit.SECONDS).getBody().readByteArray());
    }
    @Test public void trafficCombinesForegroundBinaryWidgetAndNativeUsageWithoutDoubleCounting() throws Exception {
        Context context=instrumentation.getTargetContext();String user="traffic-fixture";
        server.enqueue(new MockResponse().setResponseCode(201));
        JSONObject first=runJs("const c=CalendarWebDAV.create({baseUrl:"+JSONObject.quote(base)+",folder:'synthetic',username:'traffic-fixture',password:'fixture-only',transport:CalendarWebDAV.createNativeTransport(Capacitor.Plugins.ChronicleWebDav)});await c.put('device-note.json','中文🙂');return await Capacitor.Plugins.CalendarWidget.readTrafficReport({endpoint:"+JSONObject.quote(base)+",username:'traffic-fixture'});");
        assertEquals(1,first.getJSONObject("report").getJSONObject("totals").getLong("requests"));
        long textBytes="中文🙂".getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
        assertEquals(textBytes,first.getJSONObject("report").getJSONObject("totals").getLong("bytes"));
        server.enqueue(new MockResponse().setResponseCode(204));new WebDavClient(context,base,"synthetic",user,"fixture-only").put("device-widget.json","完成");
        server.enqueue(new MockResponse().setResponseCode(201));
        okhttp3.Call usage=WebDavHttp.newCall("PUT",base+"/synthetic/usage-v1/days/day.json",java.util.Collections.emptyMap(),new byte[]{123,125},1000,1000,3000);
        UsageCloudSync.executeBounded(usage,context,base,user);
        server.enqueue(new MockResponse().setResponseCode(201));
        JSONObject result=runJs("const transport=CalendarWebDAV.createNativeTransport(Capacitor.Plugins.ChronicleWebDav);await transport({method:'PUT',url:"+JSONObject.quote(base+"/synthetic/images/test.bin")+",trafficEndpoint:"+JSONObject.quote(base)+",trafficUsername:'traffic-fixture',binaryBase64:'AP8BAg=='});return await Capacitor.Plugins.CalendarWidget.readTrafficReport({endpoint:"+JSONObject.quote(base)+",username:'traffic-fixture'});");
        JSONObject totals=result.getJSONObject("report").getJSONObject("totals"),sources=totals.getJSONObject("sources");
        assertEquals(4,totals.getLong("requests"));assertEquals(textBytes+"完成".getBytes(java.nio.charset.StandardCharsets.UTF_8).length+6,totals.getLong("bytes"));
        for(String name:new String[]{"calendar","media","widget","usage"})assertEquals(name,1,sources.getJSONObject(name).getLong("requests"));
        assertEquals(0,sources.getJSONObject("memo").getLong("requests"));
        for(int i=0;i<4;i++)assertEquals("PUT",server.takeRequest(2,TimeUnit.SECONDS).getMethod());
        JSONObject other=NativeTrafficStore.read(context,base,"different-fixture");assertEquals(0,other.getJSONObject("totals").getLong("bytes"));
    }

    @Test public void trafficQuotaFailureKeepsSafeServerSnapshotButDoesNotCountRejectedBytes() throws Exception {
        String quota="The upstream traffic rate is exhausted. The free rate is 110468 while you want to consume 200000";
        server.enqueue(new MockResponse().setResponseCode(403).setHeader("Date","Fri, 09 Oct 2026 08:00:00 GMT").setBody("<message>"+quota+"</message><private>fixture-secret-native-104</private>"));
        JSONObject failure=runJs("try{await ("+clientExpression()+").put('device-quota.json','正文');return{unexpected:true};}catch(error){return{message:error.message,report:(await Capacitor.Plugins.CalendarWidget.readTrafficReport({endpoint:"+JSONObject.quote(base)+",username:'fixture-user'})).report};}");
        assertTrue(failure.getString("message").contains("流量不足"));assertFalse(failure.toString().contains("fixture-secret"));
        JSONObject report=failure.getJSONObject("report"),account=report.getJSONObject("account");assertEquals(0,report.getJSONObject("totals").getLong("requests"));assertEquals(110468,account.getLong("remainingBytes"));assertEquals(200000,account.getLong("requiredBytes"));assertEquals("server-403",account.getString("source"));assertTrue(account.getBoolean("serverTimeKnown"));
        server.enqueue(new MockResponse().setResponseCode(403).setBody("Forbidden fixture-secret-native-104"));
        JSONObject denied=runJs("try{await ("+clientExpression()+").put('device-denied.json','正文');return{unexpected:true};}catch(error){return{message:error.message,report:(await Capacitor.Plugins.CalendarWidget.readTrafficReport({endpoint:"+JSONObject.quote(base)+",username:'fixture-user'})).report};}");
        assertFalse(denied.getString("message").contains("fixture-secret"));assertFalse(denied.getString("message").contains("流量不足"));assertEquals(110468,denied.getJSONObject("report").getJSONObject("account").getLong("remainingBytes"));
        server.takeRequest(2,TimeUnit.SECONDS);server.takeRequest(2,TimeUnit.SECONDS);
    }

    @Test public void trafficScopeCalibrationAndMalformedArchiveAreHonestAndDurable() throws Exception {
        Context context=instrumentation.getTargetContext();String endpoint="HTTPS://DAV.Example:443/dav///?x=1",user=" User ";
        JSONObject cross=runJs("const input={endpoint:'HTTPS://DAV.Example:443/dav///?x=1',username:' User '};const read=await Capacitor.Plugins.CalendarWidget.readTrafficReport(input);return{native:read.report.scope,js:await CalendarSyncTraffic.scopeFor(input.endpoint,input.username)};");
        assertEquals(cross.getString("js"),cross.getString("native"));assertEquals(NativeTrafficStore.scope(endpoint,user),cross.getString("native"));
        String unique="calibration-"+System.nanoTime();NativeTrafficStore.record(context,base,unique,"calendar",9,201,"",null);
        JSONObject calibrated=NativeTrafficStore.calibrate(context,base,unique,new JSONObject().put("plan","free").put("limitBytes",1000000).put("remainingBytes",500000));
        assertEquals(9,calibrated.getJSONObject("totals").getLong("bytes"));assertEquals("manual",calibrated.getJSONObject("account").getString("source"));
        NativeTrafficStore.record(context,base,unique,"calendar",100,403,"The upstream traffic rate is exhausted. The free rate is 1 while you want to consume 100",null,calibrated.getJSONObject("account").getLong("observedAt")-1);
        assertEquals(500000,NativeTrafficStore.read(context,base,unique).getJSONObject("account").getLong("remainingBytes"));
        java.io.File file=new java.io.File(context.getFilesDir(),"sync-traffic-v1/"+NativeTrafficStore.scope(base,unique)+".json");
        JSONObject invalid=NativeTrafficStore.read(context,base,unique);invalid.getJSONObject("totals").put("bytes",-1);
        byte[] raw=invalid.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);try(java.io.FileOutputStream stream=new java.io.FileOutputStream(file)){stream.write(raw);}
        JSONObject broken=NativeTrafficStore.read(context,base,unique);assertTrue(broken.isNull("totals"));assertTrue(broken.isNull("startedAt"));assertFalse(broken.isNull("trackingError"));
        NativeTrafficStore.record(context,base,unique,"calendar",10,201,"",null);
        try(java.io.FileInputStream input=new java.io.FileInputStream(file)){assertArrayEquals(raw,input.readAllBytes());}
        assertThrows(Exception.class,()->NativeTrafficStore.calibrate(context,base,unique,new JSONObject().put("plan","free")));
        assertTrue(file.delete());
    }

    @Test public void quotaRecordingPreservesServerSnapshotAndBindsEachUsedValueToItsPeriod() throws Exception {
        Context context=instrumentation.getTargetContext();String user="period-fixture-"+System.nanoTime();
        NativeTrafficStore.record(context,base,user,"usage",200000,403,"The upstream traffic rate is exhausted. The free rate is 110468 while you want to consume 200000","Fri, 09 Oct 2026 08:00:00 GMT");
        JSONObject before=NativeTrafficStore.read(context,base,user),previous=before.getJSONObject("account");
        JSONObject patch=new JSONObject().put("plan","free").put("planTentative",true).put("nextResetDate","2099-11-04").put("uploadUsedBytes",500000).put("downloadUsedBytes",600000).put("uploadLimitBytes",1000000).put("downloadLimitBytes",3000000);
        JSONObject bridge=runJs("return await Capacitor.Plugins.CalendarWidget.calibrateTraffic({endpoint:"+JSONObject.quote(base)+",username:"+JSONObject.quote(user)+",account:"+patch.toString()+"});");
        JSONObject account=bridge.getJSONObject("report").getJSONObject("account");
        for(String key:new String[]{"remainingBytes","requiredBytes","capturedAt","observedAt","source","serverTimeKnown"})assertEquals(key,previous.get(key),account.get(key));
        assertEquals("free",account.getString("plan"));assertTrue(account.getBoolean("planTentative"));assertEquals("user-tentative",account.getString("planSource"));assertEquals("2099-11-04",account.getString("uploadUsedResetDate"));assertEquals("2099-11-04",account.getString("downloadUsedResetDate"));
        long usedAt=account.getLong("uploadUsedObservedAt");
        JSONObject next=NativeTrafficStore.calibrate(context,base,user,new JSONObject().put("nextResetDate","2099-12-04")).getJSONObject("account");
        assertEquals("2099-11-04",next.getString("uploadUsedResetDate"));assertEquals(usedAt,next.getLong("uploadUsedObservedAt"));assertEquals(500000,next.getLong("uploadUsedBytes"));
        JSONObject stale=runJs("const report=await Capacitor.Plugins.CalendarWidget.readTrafficReport({endpoint:"+JSONObject.quote(base)+",username:"+JSONObject.quote(user)+"});return {state:CalendarSyncTraffic.accountPeriodState(report.report.account,'2099-11-05')};");
        assertTrue(stale.getJSONObject("state").getBoolean("uploadUsedStale"));assertTrue(stale.getJSONObject("state").getBoolean("downloadUsedStale"));
        String durable=NativeTrafficStore.read(context,base,user).toString();
        assertThrows(Exception.class,()->NativeTrafficStore.calibrate(context,base,user,new JSONObject().put("uploadUsedBytes",123).put("nextResetDate","2099-02-29")));
        assertEquals(durable,NativeTrafficStore.read(context,base,user).toString());
    }

    /** 套餐、上限与清零周期已写死在 shared/sync-plan.js；表单只剩坚果云网页上的两个可选读数（已用上传、已用下载）。 */
    @Test public void nativeQuotaFormSavesOnlyEditedFieldsAndKeepsUnknownValuesUnknown() throws Exception {
        Context context=instrumentation.getTargetContext();String user="quota-ui-"+System.nanoTime();
        NativeTrafficStore.record(context,base,user,"usage",200000,403,"The upstream traffic rate is exhausted. The free rate is 110468 while you want to consume 200000","Fri, 09 Oct 2026 08:00:00 GMT");
        JSONObject original=NativeTrafficStore.read(context,base,user).getJSONObject("account");
        String identity="{endpoint:"+JSONObject.quote(base)+",username:"+JSONObject.quote(user)+"}";
        JSONObject rendered=runJs("document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('sync');ChronicleTrafficSettings.configure({baseUrl:"+JSONObject.quote(base)+",username:"+JSONObject.quote(user)+"});await ChronicleTrafficSettings.render();"
            +"const panel=document.getElementById('syncTrafficPanel'),status=panel.querySelector('[data-traffic-calibration-status]'),record=panel.querySelector('details.traffic-record');"
            +"const save=async expected=>{status.textContent='';panel.querySelector('[data-traffic-save]').click();const start=Date.now();while(Date.now()-start<3000&&!status.textContent.includes(expected))await new Promise(resolve=>setTimeout(resolve,20));return status.textContent;};"
            +"const account=async()=>(await Capacitor.Plugins.CalendarWidget.readTrafficReport("+identity+")).report.account;"
            +"document.getElementById('syncTrafficFold').open=true;"
            +"const fixed={plan:panel.querySelector('[data-traffic-plan]').textContent,quota:panel.querySelector('[data-traffic-quota]').textContent,manual:panel.querySelectorAll('[data-traffic-plan-input],[data-traffic-plan-confirmed],[data-traffic-reset-input],[data-traffic-upload-limit-input],[data-traffic-download-limit-input]').length,fields:panel.querySelectorAll('input,select,textarea').length,collapsed:!record.open};"
            +"record.open=true;const upload=panel.querySelector('[data-traffic-upload-used-input]'),download=panel.querySelector('[data-traffic-download-used-input]'),blank=upload.value+'|'+download.value;"
            +"upload.value='10';const first=await save('已保存'),afterFirst=await account(),line=panel.querySelector('[data-traffic-account]'),reading={hidden:line.hidden,text:line.textContent};"
            +"const unchanged=await save('记录已是最新'),afterUnchanged=await account();"
            +"download.value='20';const second=await save('已保存'),afterSecond=await account();"
            +"return {fixed,blank,first,reading,afterFirst,unchanged,afterUnchanged,second,afterSecond,uploadField:upload.value,downloadField:download.value};");
        JSONObject fixed=rendered.getJSONObject("fixed");
        assertEquals("免费版",fixed.getString("plan"));assertEquals("每月上传 1 GB · 下载 3 GB · 每月 3 日 0:00 清零",fixed.getString("quota").replace('\u00a0',' '));
        assertEquals("Plan, limits and reset date must not be hand-entered",0,fixed.getInt("manual"));assertEquals("Only the two optional web readings remain",2,fixed.getInt("fields"));assertTrue(fixed.getBoolean("collapsed"));
        assertEquals("Unknown readings must start blank","|",rendered.getString("blank"));
        assertTrue(rendered.getString("first"),rendered.getString("first").contains("已保存"));
        JSONObject account=rendered.getJSONObject("afterFirst");assertEquals(10L*1024*1024,account.getLong("uploadUsedBytes"));assertTrue("Unedited download reading must stay unknown",account.isNull("downloadUsedBytes"));
        for(String key:new String[]{"remainingBytes","requiredBytes","capturedAt","observedAt","source","serverTimeKnown"})assertEquals(key,original.get(key),account.get(key));
        for(String key:new String[]{"plan","nextResetDate","uploadLimitBytes","downloadLimitBytes"})assertEquals("The form must not write "+key,String.valueOf(original.opt(key)),String.valueOf(account.opt(key)));
        JSONObject reading=rendered.getJSONObject("reading");String shown=reading.getString("text").replace('\u00a0',' ');
        assertFalse(reading.getBoolean("hidden"));assertTrue(shown,shown.contains("已用上传")&&shown.contains("/ 1 GB"));assertFalse("Unknown download reading must not be displayed: "+shown,shown.contains("已用下载"));
        assertTrue(rendered.getString("unchanged"),rendered.getString("unchanged").contains("记录已是最新"));assertEquals("Saving without edits must not write",account.toString(),rendered.getJSONObject("afterUnchanged").toString());
        assertTrue(rendered.getString("second"),rendered.getString("second").contains("已保存"));
        JSONObject both=rendered.getJSONObject("afterSecond");assertEquals(20L*1024*1024,both.getLong("downloadUsedBytes"));assertEquals(10L*1024*1024,both.getLong("uploadUsedBytes"));
        assertEquals("Editing only the download reading must not re-stamp the upload reading",account.getLong("uploadUsedObservedAt"),both.getLong("uploadUsedObservedAt"));
        assertEquals("10",rendered.getString("uploadField"));assertEquals("20",rendered.getString("downloadField"));
        for(String key:new String[]{"remainingBytes","requiredBytes","capturedAt","observedAt","source","serverTimeKnown"})assertEquals(key,original.get(key),both.get(key));
        assertEquals(0,server.getRequestCount());
    }

    @Test public void screenshotQuotaReadingsStayRoundedAndNeverBecomeExactByteAmounts() throws Exception {
        Context context=instrumentation.getTargetContext();String user="screenshot-fixture-"+System.nanoTime();
        NativeTrafficStore.record(context,base,user,"usage",200000,403,"The upstream traffic rate is exhausted. The free rate is 110468 while you want to consume 200000","Fri, 09 Oct 2026 08:00:00 GMT");
        JSONObject original=NativeTrafficStore.read(context,base,user).getJSONObject("account");
        JSONObject snapshot=new JSONObject().put("source","account-screenshot").put("observedAt",System.currentTimeMillis()).put("observedDate","2030-02-08").put("uploadUsed","1.00 GB").put("uploadLimit","1.00 GB").put("uploadRemaining","3.20 KB").put("downloadUsed","1.12 GB").put("downloadLimit","3.00 GB").put("downloadRemaining","1.88 GB").put("resetInDays",23).put("estimatedResetDate","2030-03-03");
        JSONObject response=runJs("const value=await Capacitor.Plugins.CalendarWidget.calibrateTraffic({endpoint:"+JSONObject.quote(base)+",username:"+JSONObject.quote(user)+",account:{displaySnapshot:"+snapshot.toString()+"}});return {account:CalendarSyncTraffic.normalizeAccount(value.report.account)};");
        JSONObject account=response.getJSONObject("account");assertEquals(snapshot.toString(),NativeTrafficStore.read(context,base,user).getJSONObject("account").getJSONObject("displaySnapshot").toString());
        assertEquals("1.00 GB",account.getJSONObject("displaySnapshot").getString("uploadUsed"));assertEquals("1.88 GB",account.getJSONObject("displaySnapshot").getString("downloadRemaining"));
        for(String key:new String[]{"uploadUsedBytes","downloadUsedBytes","uploadLimitBytes","downloadLimitBytes","nextResetDate"})assertTrue(key,account.isNull(key));
        for(String key:new String[]{"remainingBytes","requiredBytes","capturedAt","observedAt","source","serverTimeKnown"})assertEquals(key,original.get(key),account.get(key));
        String durable=NativeTrafficStore.read(context,base,user).toString();JSONObject extra=new JSONObject(snapshot.toString()).put("email","fixture@example.invalid");
        assertThrows(Exception.class,()->NativeTrafficStore.calibrate(context,base,user,new JSONObject().put("displaySnapshot",extra)));
        JSONObject wrongDate=new JSONObject(snapshot.toString()).put("estimatedResetDate","2030-03-04");assertThrows(Exception.class,()->NativeTrafficStore.calibrate(context,base,user,new JSONObject().put("displaySnapshot",wrongDate)));
        assertEquals(durable,NativeTrafficStore.read(context,base,user).toString());
        JSONObject cleared=NativeTrafficStore.calibrate(context,base,user,new JSONObject().put("displaySnapshot",JSONObject.NULL)).getJSONObject("account");assertTrue(cleared.isNull("displaySnapshot"));assertTrue(cleared.getLong("displaySnapshotObservedAt")>0);assertEquals(original.getLong("remainingBytes"),cleared.getLong("remainingBytes"));
    }

    private JSONObject runJs(String body) throws Exception {
        evaluate("(()=>{window.__davTest=null;(async()=>{"+body+"})().then(value=>window.__davTest={ok:true,value},error=>window.__davTest={ok:false,error:String(error)});return true;})()");
        long deadline=SystemClock.elapsedRealtime()+10000;
        while(SystemClock.elapsedRealtime()<deadline){Object value=evaluate("window.__davTest");if(value instanceof JSONObject){JSONObject result=(JSONObject)value;assertTrue("Native WebDAV bridge operation failed: "+result.optString("error"),result.optBoolean("ok"));return result.getJSONObject("value");}SystemClock.sleep(50);}
        throw new AssertionError("Native WebDAV bridge did not finish");
    }
    private Object evaluate(String expression) throws Exception {
        CountDownLatch latch=new CountDownLatch(1);AtomicReference<String> result=new AtomicReference<>();
        instrumentation.runOnMainSync(()->webView.evaluateJavascript("JSON.stringify(("+expression+"))",value->{result.set(value);latch.countDown();}));
        assertTrue(latch.await(10,TimeUnit.SECONDS));Object encoded=new JSONTokener(result.get()).nextValue();
        return encoded instanceof String ? new JSONTokener((String)encoded).nextValue() : JSONObject.NULL;
    }
}
