package com.mycalendar.sync;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import android.Manifest;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Instrumentation;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.os.Build;
import android.os.SystemClock;
import android.util.Xml;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.webkit.WebStorage;
import android.webkit.WebView;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONObject;
import org.json.JSONArray;
import org.json.JSONTokener;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.xmlpull.v1.XmlPullParser;

import java.util.Locale;
import java.util.List;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Real release-WebView/Capacitor integration tests, using synthetic records only.
 *
 * Mandatory runner argument: -e chronicleIsolatedEmulator true.
 * Run only in a disposable emulator: this suite clears the app's preferences and
 * WebStorage BEFORE launching its Activity. It never opens the user's cloud
 * account or enables notifications. The explicit denial case requests Android
 * permission dialogs and only activates their deny action; it never grants a
 * permission, acquires a location, or starts recording.
 */
@RunWith(AndroidJUnit4.class)
public class ChronicleNativeInstrumentedTest {
    private Instrumentation instrumentation;
    private Context context;
    private ActivityScenario<MainActivity> scenario;
    private WebView webView;
    private JSONObject usageFixture;

    @Before public void launchIsolatedFixture() throws Exception {
        instrumentation = InstrumentationRegistry.getInstrumentation();
        assertEquals("Explicit isolation argument required before clearing data", "true",
            InstrumentationRegistry.getArguments().getString("chronicleIsolatedEmulator"));
        String device = (Build.FINGERPRINT + " " + Build.MODEL + " " + Build.PRODUCT + " " + Build.HARDWARE).toLowerCase(Locale.ROOT);
        assertTrue("Never run this synthetic fixture on a physical phone",
            device.contains("emulator") || device.contains("sdk_gphone") || device.contains("goldfish") || device.contains("ranchu"));
        context = instrumentation.getTargetContext();
        assertEquals("com.mycalendar.sync", context.getPackageName());
        JSONObject config = new JSONObject().put("enabled", false).put("username", "").put("password", "")
            .put("baseUrl", "http://127.0.0.1:9").put("folder", "instrumentation-synthetic");
        String legacy = "{\"tables\":{\"a\":{\"name\":\"合成甲表\",\"data\":{},\"todoData\":{},\"todos\":[{\"id\":\"same-id\",\"text\":\"合成甲任务\",\"done\":false,\"createdAt\":1}]},"
            + "\"b\":{\"name\":\"合成乙表\",\"data\":{},\"todoData\":{},\"todos\":[{\"id\":\"same-id\",\"text\":\"合成乙任务\",\"done\":false,\"createdAt\":1}]},"
            + "\"archived\":{\"name\":\"合成归档表\",\"archived\":true,\"data\":{},\"todoData\":{},\"todos\":[{\"id\":\"archived-task\",\"text\":\"不应显示的归档任务\",\"done\":false,\"createdAt\":1}]}},\"customTags\":[]}";
        DocumentFixture.clear(context);
        assertTrue(context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE).edit().clear()
            .putString("syncConfig", config.toString()).putString("legacyData", legacy)
            .putString("currentTableId", "a").putString("deviceId", "isolated-android-instrumentation").commit());
        assertTrue(context.getSharedPreferences("chronicle_sync_runtime",Context.MODE_PRIVATE).edit().clear().commit());
        assertTrue(context.getSharedPreferences("chronicle_native", Context.MODE_PRIVATE).edit().clear()
            .putBoolean("reminder_enabled", false).putBoolean("privacy_lock", false).commit());
        seedSyntheticUsageCache();
        instrumentation.runOnMainSync(() -> WebStorage.getInstance().deleteAllData());
        scenario = ActivityScenario.launch(MainActivity.class);
        scenario.onActivity(activity -> webView = activity.getBridge().getWebView());
        assertNotNull(webView);
        await("App initialization", "Boolean(window.MobileChronicle && window.MobileDiary && MobileDiary.getDoc()?.diary && document.getElementById('journalLockState'))", 30000);
        runJs("await Capacitor.Plugins.ChronicleUsage.importShard({shard:" + usageFixture.toString() + "}); return true;", 10000);
        runJs("""
            window.__testAssert = (condition, message) => { if (!condition) throw new Error(message); };
            window.__testReveal = element => {
                __testAssert(Boolean(element),'Missing control to reveal');
                for(let parent=element.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
                return element;
            };
            window.__testInput = (selector, value) => {
                const element = document.querySelector(selector);
                __testAssert(Boolean(element), 'Missing input: '+selector);
                __testReveal(element);
                element.value = value;
                element.dispatchEvent(new Event('input', {bubbles:true}));
                element.dispatchEvent(new Event('change', {bubbles:true}));
            };
            window.__testClickText = (text, scope=document) => {
                const button = [...scope.querySelectorAll('button')].find(node => node.textContent.trim() === text);
                __testAssert(Boolean(button), 'Missing action: '+text); __testReveal(button).click();
            };
            localStorage.setItem('chronicle.autoContext', 'false');
            const config = JSON.parse((await Capacitor.Plugins.CalendarWidget.readSyncState()).syncConfig);
            __testAssert(config.enabled === false && config.username === '' && config.password === '' && config.baseUrl === 'http://127.0.0.1:9', 'Synthetic sync configuration was not preserved');
            __testAssert(Capacitor.isNativePlatform() && Capacitor.getPlatform()==='android', 'Native platform required');
            return true;
            """, 10000);
    }

    @After public void closeFixture() throws Exception {
        if (context != null) {
            SharedPreferences prefs = context.getSharedPreferences("CapacitorStorage", Context.MODE_PRIVATE);
            String raw = new SyncStore(context).get("syncConfig", "{}");
            JSONObject config = new JSONObject(raw);
            assertFalse("Test must never enable cloud sync", config.optBoolean("enabled", true));
            assertEquals("", config.optString("username"));
            assertEquals("", config.optString("password"));
            assertFalse("Test must never enable notifications", context.getSharedPreferences("chronicle_native", Context.MODE_PRIVATE).getBoolean("reminder_enabled", true));
        }
        if (scenario != null) scenario.close();
    }

    @Test public void nativeDeviceAndDisabledReminderSettings() throws Exception {
        JSONObject result = runJs("""
            const device = await Capacitor.Plugins.JournalContext.getDevice();
            __testAssert(device.platform === 'Android' && device.name && device.osVersion && device.timeZone, 'Native device metadata missing');
            __testAssert(typeof device.appVersion==='string' && device.recordedAt > 0, 'Native version/time metadata missing');
            const changed = await Capacitor.Plugins.JournalContext.setReminder({enabled:false,hour:20,minute:17,custom:true,message:'合成提醒：记录今天的三件事'});
            __testAssert(changed.status==='ok','Disabled reminder settings failed');
            const prefs = await Capacitor.Plugins.JournalContext.getPreferences();
            __testAssert(prefs.reminderEnabled===false && prefs.reminderCustom===true && prefs.reminderHour===20 && prefs.reminderMinute===17 && prefs.reminderMessage==='合成提醒：记录今天的三件事','Reminder preferences did not round trip');
            return {platform:device.platform,version:device.appVersion,reminderEnabled:prefs.reminderEnabled};
            """, 10000);
        assertEquals("Android", result.getString("platform"));
        assertEquals(BuildConfig.VERSION_NAME, result.getString("version"));
        assertFalse(result.getBoolean("reminderEnabled"));
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION));
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION));
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.RECORD_AUDIO));
        if (Build.VERSION.SDK_INT >= 33) assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS));
    }

    @Test public void nativeLocationAndMicrophoneDenialDoNotBlockSaving() throws Exception {
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION));
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION));
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.RECORD_AUDIO));
        denyPermissionRequest("Capacitor.Plugins.JournalContext.locate({includeAddress:false})", "location");
        denyPermissionRequest("Capacitor.Plugins.JournalContext.requestMicrophone()", "microphone");
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION));
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION));
        assertEquals(PackageManager.PERMISSION_DENIED, context.checkSelfPermission(Manifest.permission.RECORD_AUDIO));
        runJs("""
            MobileChronicle.switchPane('diary');document.getElementById('diaryNewBtn').click();
            __testInput('#diaryTitle','拒绝权限后的合成日记');__testInput('#diaryContent','未授予定位和麦克风权限，保存应继续成功。');
            document.getElementById('diarySaveBtn').click();
            __testAssert(!MobileDiary.isEditing(),'Permission refusal blocked editor save');
            __testAssert(CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).some(entry=>entry.title==='拒绝权限后的合成日记'),'Permission refusal lost diary');
            return true;
            """, 10000);
    }

    @Test public void sixWorkspacesAndCrossTableTodoRouting() throws Exception {
        runJs("""
            // 底部导航当前顺序：日历、日记、待办、备忘录、时间轴、回顾（与 tools/mobile-chronicle.test.js 一致）。
            const order=[...document.querySelectorAll('.nav-item')].map(item=>item.dataset.pane).join(',');
            __testAssert(order==='calendar,diary,todo,memos,usage,review', 'Six workspace controls in requested order expected: '+order);
            for (const [key,id] of [['calendar','paneCalendar'],['diary','paneDiary'],['todo','paneTodo'],['memos','paneMemos'],['usage','paneUsage'],['review','paneReview']]) {
                const control=document.querySelector('.nav-item[data-pane="'+key+'"]');
                __testAssert(Boolean(control),'Missing workspace '+key);control.click();await new Promise(resolve=>setTimeout(resolve,0));
                __testAssert(document.body.dataset.activePane===key,'Workspace did not activate '+key);
                __testAssert(getComputedStyle(document.getElementById(id)).display!=='none','Workspace hidden '+key);
                __testAssert([...document.querySelectorAll('#appBody > .pane')].filter(node=>getComputedStyle(node).display!=='none').length===1,'Another workspace is sharing the current screen');
            }
            document.querySelector('.nav-item[data-pane=todo]').click();
            __testAssert(document.querySelectorAll('#todoList .todo-item').length===1,'Todo should default to current calendar');
            __testInput('#todoTableFilter','');
            const rows=[...document.querySelectorAll('#todoList .todo-item')];
            __testAssert(rows.length===2, 'Archived todos leaked into active list');
            rows.find(row=>row.textContent.includes('合成乙任务')).querySelector('.todo-check').click();
            const tables=MobileChronicle.getTables();
            __testAssert(tables.b.todos[0].done && !tables.a.todos[0].done && !tables.archived.todos[0].done,'Same-id todo crossed table boundaries');
            document.querySelector('.nav-item[data-pane=review]').click();
            return true;
            """, 10000);
        // 待办数量现在显示在“近期回顾”的统计卡里（所有未归档日历合计），不再单独写一行。
        await("Review statistic cards rendered","document.querySelectorAll('#mobileReviewContent .review-card').length===4",10000);
        runJs("""
            const cards=[...document.querySelectorAll('#mobileReviewContent .review-card')],value=label=>cards.find(card=>card.querySelector('.review-card-label').textContent===label)?.querySelector('.review-card-value').textContent;
            __testAssert(cards.map(card=>card.querySelector('.review-card-label').textContent).join(',')==='记录了的日子,日记,已完成待办,未完成待办','Review statistic cards changed');
            __testAssert(value('已完成待办')==='1'&&value('未完成待办')==='1','Review task counts are missing, cross calendars incorrectly or include the archived calendar: '+value('已完成待办')+' / '+value('未完成待办'));
            return true;
            """, 10000);
        captureScreenshot("review.png");
    }

    @Test public void largeArchiveCellSaveStaysDurableAndNoOpDoesNotRewriteNativeStorage() throws Exception {
        JSONObject metrics=runJs("""
            const table=MobileChronicle.getTables().a,key='2026-10-2';
            table.data[key]={text:'原生大档案基线',color:'blue'};MobileChronicle.saveTables();await MobileChronicle.flushLocal();
            const doc=MobileDiary.getDoc(),filler='synthetic archive text '.repeat(400),sources=[];
            for(let i=0;i<700;i++){
                const entry={id:'large-native-'+i,date:'2020-1-1',title:'合成历史 '+i,content:i+' '+filler,tags:[],images:[],category:'',mood:'',createdAt:100+i,updatedAt:100+i};
                doc.diary.entries[entry.id]=entry;sources.push({id:'large-source-'+i,snapshot:entry,importedAt:100+i});
            }
            doc.calendarMetadata ||= {};doc.calendarMetadata.a={'2020-1-1':{version:1,details:{},clocks:{},sources,updatedAt:1000}};
            table.calendarMetadata=doc.calendarMetadata.a;
            MobileChronicle.saveTables();MobileDiary.persist();await MobileChronicle.flushLocal();
            const before=await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'}),bytes=new TextEncoder().encode(before.value).length;
            __testAssert(bytes>10*1024*1024,'Large native fixture is too small');
            const archiveBefore=CalendarSyncModel.stableStringify({diary:doc.diary,metadata:doc.calendarMetadata});
            MobileChronicle.openJournalDay(key);const start=performance.now();let last=start,maxGap=0;
            const heartbeat=setInterval(()=>{const now=performance.now();maxGap=Math.max(maxGap,now-last);last=now;},16);
            const close=()=>new Promise((resolve,reject)=>{const mask=document.getElementById('editorMask');let timeout;const observer=new MutationObserver(()=>{if(!mask.classList.contains('show')){observer.disconnect();clearTimeout(timeout);resolve();}});observer.observe(mask,{attributes:true,attributeFilter:['class']});timeout=setTimeout(()=>{observer.disconnect();reject(Error('Calendar editor did not close'));},20000);});
            const closed=close();__testInput('#editorText','原生大档案修改后');document.getElementById('editorMask').click();await closed;
            const elapsed=performance.now()-start;await new Promise(resolve=>setTimeout(resolve,20));clearInterval(heartbeat);
            const persisted=JSON.parse((await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value);
            __testAssert(persisted.tables.a.days[key].text==='原生大档案修改后','Native file did not contain the saved cell');
            __testAssert(CalendarSyncModel.stableStringify({diary:persisted.diary,metadata:persisted.calendarMetadata})===archiveBefore,'Saving changed unrelated original records');
            const originalSet=Capacitor.Plugins.Preferences.set,originalDocument=Capacitor.Plugins.CalendarWidget.writeDocument;let writes=0;Capacitor.Plugins.Preferences.set=async(...args)=>{writes++;return originalSet.apply(Capacitor.Plugins.Preferences,args);};
            Capacitor.Plugins.CalendarWidget.writeDocument=async(...args)=>{writes++;return originalDocument.apply(Capacitor.Plugins.CalendarWidget,args);};
            const originalRecords=Capacitor.Plugins.CalendarWidget.writeRecords;Capacitor.Plugins.CalendarWidget.writeRecords=async(...args)=>{writes++;return originalRecords.apply(Capacitor.Plugins.CalendarWidget,args);};
            let noOpMs;
            try{MobileChronicle.openJournalDay(key);const begin=performance.now(),done=close();document.getElementById('editorMask').click();await done;noOpMs=performance.now()-begin;__testAssert(writes===0,'No-op close rewrote native storage');}finally{Capacitor.Plugins.Preferences.set=originalSet;Capacitor.Plugins.CalendarWidget.writeDocument=originalDocument;Capacitor.Plugins.CalendarWidget.writeRecords=originalRecords;}
            return{documentBytes:bytes,saveElapsedMs:elapsed,maxEventLoopGapMs:maxGap,noOpElapsedMs:noOpMs,noOpNativeWrites:writes,archiveUnchanged:true};
            """,60000);
        File output=new File(context.getExternalFilesDir(null),"screenshots");assertTrue(output.isDirectory()||output.mkdirs());
        try(FileOutputStream stream=new FileOutputStream(new File(output,"large-archive-save-metrics.json"))){stream.write(metrics.toString(2).getBytes(java.nio.charset.StandardCharsets.UTF_8));}
        assertTrue(metrics.getBoolean("archiveUnchanged"));assertEquals(0,metrics.getInt("noOpNativeWrites"));
    }

    @Test public void foldedNavigationShowsOnlyCurrentWorkspaceAndPrioritizesContent() throws Exception {
        try {
            runJs("""
                const doc=MobileDiary.getDoc();
                for(let i=0;i<8;i++)CalendarSyncModel.saveDiaryEntry(doc,{id:'layout-native-'+i,date:'2026-10-05',title:'合成布局记录 '+i,content:'用于核验正文与筛选布局的合成文字。'});
                MobileDiary.persist();await MobileChronicle.flushLocal();
                window.__layoutDoc=CalendarSyncModel.stableStringify(MobileDiary.getDoc());
                await MobileChronicle.switchPane('diary');return true;
                """,15000);
            int[][] sizes={{640,1480},{780,1688},{1680,1900},{780,1688}};
            for(int i=0;i<sizes.length;i++) {
                hideSyntheticKeyboard();setSyntheticWindow(sizes[i][0],sizes[i][1],320);
                runJs("""
                    __testAssert(document.body.dataset.activePane==='diary','Folding changed the selected workspace');
                    const visible=node=>getComputedStyle(node).display!=='none'&&node.getBoundingClientRect().height>0;
                    for(const [key,id]of [['calendar','paneCalendar'],['diary','paneDiary'],['memos','paneMemos'],['todo','paneTodo'],['usage','paneUsage'],['review','paneReview']]){
                        await MobileChronicle.switchPane(key);await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);
                        const panes=[...document.querySelectorAll('#appBody > .pane')].filter(visible);
                        __testAssert(panes.length===1&&panes[0].id===id,'Workspace must own the page at '+innerWidth+': '+key);
                        const bounds=panes[0].getBoundingClientRect(),body=document.getElementById('appBody').getBoundingClientRect();
                        __testAssert(bounds.width>=body.width-2,'Workspace is still restricted to a side column: '+key);
                        __testAssert(visible(document.querySelector('.month-navigation'))===(key==='calendar'),'Calendar month controls leaked into '+key);
                        __testAssert(visible(document.getElementById('tableTabs'))===(key==='calendar'),'Calendar tabs leaked into '+key);
                        __testAssert(document.documentElement.scrollWidth<=innerWidth+1,'Horizontal overflow in '+key);
                        const first=key==='diary'?document.querySelector('#diaryList .diary-card'):key==='todo'?document.querySelector('#todoList .todo-item'):null;
                        if(first){const r=first.getBoundingClientRect(),nav=document.getElementById('bottomNav').getBoundingClientRect();__testAssert(r.top<=300,'Controls hide core content: '+key+' '+r.top);__testAssert(nav.top-r.top>=(nav.top-bounds.top)/2,'List receives less than half the usable page: '+key);}
                    }
                    for(const node of document.querySelectorAll('#bottomNav button')){const r=node.getBoundingClientRect();__testAssert(r.width>=44&&r.height>=44,'Navigation touch area too small');}
                    __testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===__layoutDoc,'Navigation or fold edited business records');
                    await MobileChronicle.switchPane('diary');return true;
                    """,20000);
                captureScreenshot("layout-content-first-"+i+".png");
            }
        } finally { resetSyntheticWindow(); }
    }

    @Test public void usagePageShowsCachedMacTimelineAndNativeAndroidSettingsWithoutCloudWrites() throws Exception {
        runJs("""
            __testAssert(Boolean(window.ChronicleUsageMobile),'Usage cache service missing');
            const data=await ChronicleUsageMobile.query({date:'2026-10-04',deviceId:'mac-native-fixture'});
            __testAssert(data.segments.length===3,'Native UTF-8 Filesystem cache did not retain every interval');
            __testAssert(data.timeZone==='Asia/Shanghai'&&data.date==='2026-10-04','Cached Mac time zone/date changed');
            __testAssert(data.segments[0].title==='合成窗口标题 <b>不是 HTML</b>'&&data.segments[1].state==='paused','Cached title or paused interval lost');
            __testAssert(data.segments[2].locked===true&&data.segments[2].displayState==='off'&&data.segments[2].systemState==='awake','Overlapping lock/display/system state fields lost');
            const state=await ChronicleUsageMobile.status();
            __testAssert(state.captureSupported===true&&state.platform==='android'&&state.permission==='denied'&&state.titleSupported===false,'Native Android recorder must require explicit system authorization');
            const sync=await ChronicleUsageMobile.syncNow({date:'2026-10-04'});
            __testAssert(sync.status==='disabled','Synthetic fixture must not connect to cloud');
            MobileChronicle.switchPane('usage');
            return true;
            """, 10000);
        openUsageDay("Synthetic MacBook","2026-10-04");
        runJs(USAGE_JS+"""
            __testAssert(usageMode()==='timeline','The 时间轴 narrative must be the default way to read a day');
            const paragraph=one('.ut-entries .ut-entry[data-kind=activity]');
            __testAssert(Number(paragraph.dataset.start)===Date.parse('2026-10-04T01:00:00Z')&&paragraph.querySelector('.ut-entry-time strong').textContent==='09:00'&&paragraph.querySelector('.ut-entry-time span').textContent==='09:05','Cached Mac interval is not shown at its exact recorded time');
            __testAssert(paragraph.querySelector('.ut-entry-title').textContent==='合成窗口标题 <b>不是 HTML</b>'&&!paragraph.querySelector('b'),'Remote window title must remain literal text in the timeline');
            setMode('sessions');
            return true;
            """, 10000);
        await("Cached native timeline visible", "document.querySelector('#mobileUsageContent .ut-sessions')?.textContent.includes('合成窗口标题')", 10000);
        runJs(USAGE_JS+"""
            __testAssert(one('.ut-status').textContent.includes('尚未开启“使用情况访问”权限')&&one('.ut-status').dataset.tone==='warn','Native permission status missing');
            __testAssert(!one('.ut-notice').hidden&&one('.ut-notice').textContent.includes('菜单 → 记录'),'Permission hint must point to the shared record settings');
            __testAssert(one('.ut-device[aria-pressed=true]').title==='Synthetic MacBook'&&all('.ut-device[aria-pressed=true]').length===1,'Wrong device shown');
            // 设备时区与本机不同才显示脚注；无论本机时区如何，时间都按记录设备的时区显示。
            const localZone=Intl.DateTimeFormat().resolvedOptions().timeZone,footnote=one('.ut-footnote');
            __testAssert(localZone==='Asia/Shanghai'?footnote.hidden:(!footnote.hidden&&footnote.textContent.includes('Asia/Shanghai')),'Mac time zone missing');
            __testAssert(one('.ut-session[data-state=paused]').textContent.includes('暂停记录'),'Paused state absent from timeline');
            const active=one('.ut-session[data-state=active]');
            __testAssert(active.querySelector('.ut-session-time').textContent==='09:00–09:05'&&active.querySelector('.ut-session-duration').textContent==='5 分','Exact interval timestamps incorrect: '+active.textContent);
            __testAssert(!active.querySelector('b')&&active.querySelector('.ut-session-windows').textContent==='合成窗口标题 <b>不是 HTML</b>','Remote window title must remain literal text');
            __testAssert(one('.ut-session[data-state=locked] .ut-flag').textContent==='屏幕熄灭','Overlapping lock/display state is no longer visible');
            __testAssert(getComputedStyle(document.querySelector('.nav-item[data-pane=usage] span')).webkitMaskImage.includes('data:image/svg+xml'),'Usage navigation must render its line icon instead of a solid square');
            __testAssert(![...host.querySelectorAll('button')].some(button=>button.textContent==='记录设置'),'Recording settings must only be in the shared menu');
            __testAssert(!host.querySelector('.ut-status button'),'Usage status must not contain a separate settings shortcut');
            document.getElementById('settingsBtn').click();document.getElementById('settingsTab-record').click();await MobileUsageWorkspace.refreshSettings();
            __testAssert(document.getElementById('settingsMask').classList.contains('show')&&!document.getElementById('settingsPanel-record').hidden,'Shared record settings menu did not open');
            __testAssert(document.querySelectorAll('#mobileUsageSettings input[type=checkbox]').length===4,'Four native capture/sync settings expected');
            __testAssert(document.getElementById('mobileUsagePermission').textContent.includes('使用情况访问'),'Permission action missing');
            document.getElementById('settingsCloseBtn').click();
            return true;
            """, 10000);
        captureScreenshot("usage-native-android-and-mac.png");
        runJs("document.querySelector('#mobileUsageContent .ut-detail').scrollIntoView({block:'start'});return true;", 10000);
        captureScreenshot("usage-native-timeline.png");
    }

    // 2.31 起默认概览从“288 个五分钟圆点”改为“全天时间条 + 24 根每小时柱 + 时间轴叙述”；逐条的“明细”仍是可选看法。
    @Test public void defaultUsageDotsShowNativeFiveMinuteAppDetailsAndKeepFullTimelineOptional() throws Exception {
        runJs("MobileChronicle.switchPane('usage');return true;",10000);
        await("Hourly overview ready","document.querySelectorAll('#mobileUsageContent .ut-hour').length===24&&!document.querySelector('#mobileUsageContent[aria-busy=true]')",15000);
        runJs(USAGE_JS+"""
            __testAssert(usageMode()==='timeline'&&one('.ut-sessions').hidden&&!one('.ut-entries').hidden,'The record-by-record list must not be the default view');
            return true;
            """,10000);
        openUsageDay("Synthetic MacBook","2026-10-04");
        runJs(USAGE_JS+"""
            window.__dotsRawBefore=await rawSegments('2026-10-04','mac-native-fixture');
            const columns=all('.ut-hour'),hoursToggle=one('.ut-hours .ut-fold-toggle');
            // 2.50.4：每小时、应用默认收起，点开后照常显示 24 根柱子。
            __testAssert(hoursToggle.getAttribute('aria-expanded')==='false'&&one('.ut-hour-columns').getBoundingClientRect().height===0&&!one('.ut-ribbon-wrap').hidden&&one('.ut-ribbon').getBoundingClientRect().height>0,'Default day must show the day ribbon with the hourly chart collapsed');
            hoursToggle.click();await new Promise(resolve=>requestAnimationFrame(resolve));
            __testAssert(columns.length===24&&one('.ut-hour-columns').getBoundingClientRect().height>100,'Expanded hourly chart must show 24 visible hours');
            columns[3].focus();columns[3].dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));
            __testAssert(document.activeElement===columns[0],'Home does not reach the first hour');
            for(let i=0;i<9;i++)document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));
            __testAssert(document.activeElement===columns[9],'Hourly keyboard step does not select 09:00');
            const label=columns[9].getAttribute('aria-label');
            __testAssert(label.includes('09:00–10:00')&&label.includes('活跃 5 分')&&label.includes('合成编辑器 5 分'),'Hour column omitted its application or duration: '+label);
            document.activeElement.click();
            __testAssert(hour(9).getAttribute('aria-pressed')==='true'&&all('.ut-hour[aria-pressed=true]').length===1&&one('.ut-detail-title').textContent==='09:00–10:00 时间轴','Selecting the hour did not scope the timeline');
            const scope=one('.ut-ribbon-scope');
            __testAssert(!scope.hidden&&Math.abs(parseFloat(scope.style.left)-37.5)<.01&&Math.abs(parseFloat(scope.style.width)-100/24)<.01,'Selected hour is not framed on the day ribbon');
            const entries=all('.ut-entries .ut-entry'),activity=entries.find(node=>node.dataset.kind==='activity'),next=entries[entries.indexOf(activity)+1];
            __testAssert(Number(activity.dataset.start)===Date.parse('2026-10-04T01:00:00Z')&&Number(next.dataset.start)-Number(activity.dataset.start)===300000&&activity.querySelector('.ut-entry-duration').textContent==='5 分','Hour detail is not the recorded five-minute period');
            __testAssert(activity.textContent.includes('合成编辑器')&&activity.querySelector('.ut-badge'),'Hour detail omitted its application');
            __testAssert(next.dataset.kind==='paused'&&next.textContent.includes('暂停记录')&&entries[entries.indexOf(next)+1].dataset.kind==='away','Adjacent period or screen state is incorrect');
            one('[aria-label="下一小时"]').click();
            __testAssert(one('.ut-detail-title').textContent==='10:00–11:00 时间轴'&&hour(10).getAttribute('aria-pressed')==='true'&&!host.querySelector('.ut-entries .ut-entry[data-kind=activity]'),'Hour step did not move to the next, empty hour');
            one('[aria-label="上一小时"]').click();
            one('.ut-app[data-app-key="test.synthetic.editor"]').click();
            __testAssert(one('.ut-app[data-app-key="test.synthetic.editor"]').getAttribute('aria-pressed')==='true'&&!one('.ut-filter-note').hidden&&one('.ut-filter-note').textContent.includes('合成编辑器'),'Selected app is not reflected in the overview');
            __testAssert(hour(9).getAttribute('aria-pressed')==='true'&&one('.ut-count').textContent==='找到 1 段','Selecting an app lost the selected hour or its matching period');
            __testAssert(usageMode()==='timeline'&&one('.ut-sessions').hidden,'Selecting hours or apps opened all raw details');
            setMode('sessions');
            __testAssert(!one('.ut-sessions').hidden&&one('.ut-entries').hidden&&one('.ut-sessions').textContent.includes('合成窗口标题'),'The optional record-by-record view is unavailable');
            setMode('timeline');
            __testAssert(await rawSegments('2026-10-04','mac-native-fixture')===__dotsRawBefore,'Viewing the overview altered native history');
            __testAssert(document.documentElement.scrollWidth<=innerWidth+1,'Default overview overflows phone width');return true;
            """,15000);
        captureScreenshot("usage-native-default-dots.png");
    }

    @Test public void widgetStreamingCacheRollsBackFailuresAndCanRetryWithoutLosingOriginalBytes() throws Exception {
        Class<?> type=Class.forName("com.mycalendar.sync.WidgetSync$DiskCache");
        java.lang.reflect.Constructor<?> constructor=type.getDeclaredConstructor(Context.class,String.class);constructor.setAccessible(true);
        Object cache=constructor.newInstance(context,"instrumentation-atomic-stream");
        java.lang.reflect.Method write=type.getDeclaredMethod("writeDocument",String.class,JSONObject.class);write.setAccessible(true);
        java.lang.reflect.Method fileMethod=type.getDeclaredMethod("file",String.class);fileMethod.setAccessible(true);
        File file=(File)fileMethod.invoke(cache,"merged");
        JSONObject original=new JSONObject().put("body","合成原资料 👋").put("largeInteger",Long.MAX_VALUE).put("unknown",new JSONObject().put("keep",true));
        write.invoke(cache,"merged",original);
        byte[] before=java.nio.file.Files.readAllBytes(file.toPath());
        for(boolean outOfMemory:new boolean[]{false,true}){
            Object broken=new Object(){@Override public String toString(){if(outOfMemory)throw new OutOfMemoryError("synthetic cache writer pressure");throw new IllegalStateException("synthetic cache writer failure");}};
            JSONObject candidate=new JSONObject().put("aa_partial","synthetic partial data ".repeat(2048)).put("zz_failure",broken);
            try{write.invoke(cache,"merged",candidate);org.junit.Assert.fail("Injected stream failure must not commit");}
            catch(java.lang.reflect.InvocationTargetException expected){assertTrue(expected.getCause() instanceof IllegalStateException||expected.getCause() instanceof OutOfMemoryError);}
            org.junit.Assert.assertArrayEquals("Failed stream write replaced original cache bytes",before,java.nio.file.Files.readAllBytes(file.toPath()));
        }
        JSONObject next=new JSONObject().put("body","合成重试成功").put("largeInteger",Long.MAX_VALUE);
        write.invoke(cache,"merged",next);
        JSONObject restored=new JSONObject(new String(java.nio.file.Files.readAllBytes(file.toPath()),java.nio.charset.StandardCharsets.UTF_8));
        assertEquals("合成重试成功",restored.getString("body"));assertEquals(Long.MAX_VALUE,restored.getLong("largeInteger"));
    }

    @Test public void startupExitDiagnosticsAreBoundedAndContainNoTraceOrPrivatePayload() throws Exception {
        runJs("""
            await MobileChronicle.flushLocal();
            const archive=async()=>(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;
            const before=await archive();__testAssert(typeof before==='string'&&before.length>2,'Archive fixture missing');
            const result=await Capacitor.Plugins.CalendarWidget.readStartupDiagnostics();
            __testAssert(result.supported===true&&result.apiLevel>=30&&Array.isArray(result.exits)&&result.exits.length<=5,'Unexpected own-package exit diagnostics shape');
            // 2.3x 起每条记录多了系统的简短说明（截到 160 字）、退出时的前后台状态、进程名与进程号；仍不含跟踪数据或应用内容。
            const allowed=['reason','timestamp','pssKiB','rssKiB','description','importance','processName','pid'];
            for(const entry of result.exits){
                __testAssert(Object.keys(entry).every(key=>allowed.includes(key)),'Exit diagnostics exposed raw traces or unrelated application data: '+Object.keys(entry));
                __testAssert(Number.isFinite(entry.reason)&&Number.isFinite(entry.timestamp),'Exit reason/time missing');
                __testAssert(typeof entry.description==='string'&&entry.description.length<=160&&!/[\\r\\n]/.test(entry.description),'Exit description is unbounded or multi-line (possible trace)');
                __testAssert(Number.isFinite(entry.importance)&&Number.isInteger(entry.pid)&&Number.isFinite(entry.pssKiB)&&Number.isFinite(entry.rssKiB),'Exit state fields are not plain numbers');
                // 只应是本应用自己的进程，或系统为它起的 WebView 沙盒渲染进程。
                __testAssert(typeof entry.processName==='string'&&entry.processName.length<=200&&(entry.processName==='com.mycalendar.sync'||entry.processName.startsWith('com.mycalendar.sync:')||/^[\\w.]+:sandboxed_process\\d+:[\\w.]+:\\d+$/.test(entry.processName)),'Exit diagnostics describe a process outside this app: '+entry.processName);
            }
            const payload=JSON.stringify(result);
            __testAssert(payload.length<5*800&&!payload.includes('合成')&&!/\\bat [\\w.$]+\\(/.test(payload),'Exit diagnostics are unbounded or carry application content/stack frames');
            __testAssert(await archive()===before,'Reading diagnostics changed the archive');
            window.__exitDiagnostics=result;
            document.getElementById('settingsBtn').click();document.getElementById('settingsTab-sync').click();
            __testReveal(document.getElementById('startupExitDiagnostics')).open=true;return true;
            """,15000);
        await("Exit diagnostics rendered","document.getElementById('startupExitDiagnosticsBody').textContent.includes('说明：')",15000);
        runJs("""
            const text=document.getElementById('startupExitDiagnosticsBody').textContent;
            for(const entry of __exitDiagnostics.exits){
                __testAssert(!entry.description||!text.includes(entry.description),'Settings show the raw system description instead of a known explanation');
                __testAssert(!text.includes(entry.processName),'Settings show process names');
            }
            __testAssert(!/Trace|Exception|\\bat [\\w.$]+\\(/.test(text)&&text.length<4000,'Settings show trace-like or unbounded exit content');
            document.getElementById('startupExitDiagnostics').scrollIntoView({block:'start'});return true;
            """,10000);
        captureScreenshot("startup-diagnostics-settings.png");
    }

    // 原“时段滑杆 + 粒度下拉”已由“点一小时柱 + 上/下一小时 + 时间轴/明细切换”取代；要保护的仍是：定位准确、筛选只高亮该应用的实际时长、刷新与展开不丢选择、原始记录不被改写。
    @Test public void usageSummaryScrubberAndApplicationHighlightPreserveNativeHistory() throws Exception {
        openUsageDay("Synthetic MacBook","2026-10-04");
        runJs(USAGE_JS+"""
            window.__usageBefore=await rawSegments('2026-10-04','mac-native-fixture');
            const title=()=>one('.ut-detail-title').textContent,editor='.ut-app[data-app-key="test.synthetic.editor"]';
            __testAssert(usageMode()==='timeline','A fresh view should default to the narrative timeline');
            __testAssert(all('.ut-entries .ut-entry').length===5,'Long gaps expanded into repeated rows or a recorded state disappeared');
            __testAssert(one('.ut-hero-value').textContent==='5 分'&&!document.querySelector('.ut-hero-meta')&&!/开始|最后/.test(one('.ut-summary-main').textContent),'Day summary must show the recorded total without the removed start/last/locked line: '+one('.ut-summary-main').textContent);
            hour(9).click();
            __testAssert(title()==='09:00–10:00 时间轴'&&hour(9).getAttribute('aria-pressed')==='true','Hour column points at the wrong period');
            for(const control of all('.ut-detail-nav button')){const r=control.getBoundingClientRect();__testAssert(!control.hidden&&r.width>=40&&r.height>=40,'Hour step control is too small to touch: '+control.textContent);}
            one('[aria-label="下一小时"]').click();__testAssert(title()==='10:00–11:00 时间轴'&&hour(10).getAttribute('aria-pressed')==='true','Step button failed to reach the adjacent period');
            one('[aria-label="上一小时"]').click();__testAssert(title()==='09:00–10:00 时间轴','Step button failed to return');
            setMode('sessions');
            __testAssert(title()==='09:00–10:00 明细'&&hour(9).getAttribute('aria-pressed')==='true','Changing the view lost the selected time');
            const rows=()=>all('.ut-sessions .ut-session');
            __testAssert(JSON.stringify(rows().map(row=>row.dataset.state))===JSON.stringify(['active','paused','locked','unknown']),'Mixed hour pretends a single state filled the whole period: '+rows().map(row=>row.dataset.state));
            __testAssert(JSON.stringify(rows().map(row=>row.querySelector('.ut-session-time').textContent))===JSON.stringify(['09:00–09:05','09:05–09:10','09:10–09:15','09:15–10:00'])&&one('.ut-count').textContent==='4 段 · 1 小时','Hour drilldown lost the original active/pause intervals');
            one(editor).click();
            const pieces=all('.ut-hour-piece'),piece=hour(9).querySelector('.ut-hour-piece');
            __testAssert(pieces.length===1&&piece&&!piece.classList.contains('is-dim')&&Math.abs(parseFloat(piece.style.height)-300000/3600000*100)<.01,'Application filter did not highlight exactly its active duration');
            __testAssert(one('.ut-count').textContent==='1 段 · 5 分'&&rows().length===1&&rows()[0].dataset.state==='active'&&one('.ut-hero-value').textContent==='5 分','Filtered list or total does not match the application duration');
            __testAssert(!one('.ut-filter-note').hidden&&one('.ut-filter-note').textContent.includes('合成编辑器'),'Timeline does not name the selected application');
            __testAssert(!one('.ut-sessions').querySelector('b'),'Window title became executable HTML');
            window.__usageDetail=one('.ut-detail');window.__usageTitle=title();
            MobileUsageWorkspace.refresh();return true;
            """,15000);
        String retained="!document.querySelector('#mobileUsageContent[aria-busy=true]')&&document.querySelector('#mobileUsageContent .ut-detail-title').textContent===__usageTitle&&document.querySelector('#mobileUsageContent .ut-hour[data-index=\"9\"]').getAttribute('aria-pressed')==='true'&&document.querySelector('#mobileUsageContent .ut-app[data-app-key=\"test.synthetic.editor\"]').getAttribute('aria-pressed')==='true'";
        await("Usage refresh retains selection",retained,15000);
        try {
            setSyntheticWindow(1680,1900,320);
            await("Unfold retains selection",retained,15000);
            runJs(USAGE_JS+"""
                __testAssert(one('.ut-detail')===__usageDetail&&usageMode()==='sessions','Unfold rebuilt the page or lost its view');
                __testAssert(document.documentElement.scrollWidth<=innerWidth+1,'Expanded usage view overflows');
                one('.ut-filter-note button').click();
                __testAssert(one('.ut-filter-note').hidden&&all('.ut-sessions .ut-session').length===4,'Clearing the application filter did not restore the hour');
                one('.ut-detail-head > .ut-chip').click();
                __testAssert(one('.ut-detail-title').textContent==='全天明细'&&one('.ut-count').textContent==='5 段 · 24 小时'&&one('.ut-sessions').textContent.includes('合成窗口标题'),'Detailed original records are unavailable');
                __testAssert(await rawSegments('2026-10-04','mac-native-fixture')===__usageBefore,'Viewing/grouping/filtering modified raw native history');return true;
                """,10000);
            captureScreenshot("usage-summary-scrubber-expanded.png");
        } finally {resetSyntheticWindow();}
    }

    @Test public void continuousAppOverviewIsCompactAndKeepsEveryOriginalWindow() throws Exception {
        runJs("""
            const start=Date.parse('2026-10-02T16:00:00Z');
            const segments=Array.from({length:6},(_,i)=>({id:'compact-native-'+i,deviceId:'mac-native-fixture',start:start+i*300000,end:start+(i+1)*300000,state:'active',appName:'合成浏览器',bundleId:'synthetic.browser',title:'合成标签页 '+i,timeZone:'Asia/Shanghai'}));
            await Capacitor.Plugins.ChronicleUsage.importShard({shard:{version:1,deviceId:'mac-native-fixture',deviceName:'Synthetic MacBook',date:'2026-10-03',timeZone:'Asia/Shanghai',segments}});
            window.__compactHistory=JSON.stringify((await ChronicleUsageMobile.query({date:'2026-10-03',deviceId:'mac-native-fixture'})).segments);
            MobileChronicle.switchPane('usage');return true;
            """,15000);
        openUsageDay("Synthetic MacBook","2026-10-03");
        runJs(USAGE_JS+"""
            const start=Date.parse('2026-10-02T16:00:00Z'),entries=all('.ut-entries .ut-entry'),paragraphs=entries.filter(node=>node.dataset.kind==='activity');
            __testAssert(paragraphs.length===1,'Continuous half-hour app repeated as several timeline paragraphs');
            const paragraph=paragraphs[0],after=entries[entries.indexOf(paragraph)+1];
            __testAssert(Number(paragraph.dataset.start)===start&&Number(after.dataset.start)-start===1800000,'Compacting changed the interval');
            __testAssert(paragraph.querySelector('.ut-entry-time strong').textContent==='00:00'&&paragraph.querySelector('.ut-entry-time span').textContent==='00:30'&&paragraph.querySelector('.ut-entry-duration').textContent==='30 分','Overview range or readable duration missing: '+paragraph.textContent);
            __testAssert(paragraph.querySelector('.ut-entry-parts summary').textContent==='切换记录 6 条','Timeline paragraph does not offer its six original windows');
            setMode('sessions');
            const rows=all('.ut-sessions .ut-session').filter(row=>row.dataset.state==='active');
            __testAssert(rows.length===1,'Continuous half-hour app repeated as six five-minute rows');
            const row=rows[0],time=row.querySelector('.ut-session-time').textContent;
            __testAssert(time==='00:00–00:30','Overview range missing or still repeats seconds: '+time);
            __testAssert(row.querySelector('.ut-session-duration').textContent==='30 分','Readable single duration missing');
            __testAssert(!row.querySelector('.ut-flag')&&!row.querySelector('.ut-session-title').textContent.includes('活跃'),'Pure app row repeats its active state');
            const disclosure=row.querySelector('details.ut-session-parts');
            __testAssert(disclosure.querySelector('summary').textContent==='原始记录 6 条','Original record count missing');
            // 展开时才生成原始记录；这里直接派发 toggle，避免等待浏览器异步触发。
            disclosure.open=true;disclosure.dispatchEvent(new Event('toggle'));
            const parts=[...disclosure.querySelectorAll('ol > li')],pad=value=>String(value).padStart(2,'0');
            __testAssert(parts.length===6,'The six original windows were lost');
            for(let i=0;i<6;i++){
                __testAssert(parts[i].textContent.includes('合成标签页 '+i),'An original title disappeared');
                __testAssert(parts[i].querySelector('.ut-session-time').textContent==='00:'+pad(i*5)+'–00:'+pad(i*5+5)&&parts[i].querySelector('.ut-session-duration').textContent==='5 分','Compaction changed an original five-minute boundary: '+parts[i].textContent);
            }
            const after2=await rawSegments('2026-10-03','mac-native-fixture');
            __testAssert(after2===__compactHistory,'Compaction rewrote native history');return true;
            """,10000);
        captureScreenshot("usage-readable-continuous-application.png");
    }

    // 原“2/6/24 小时缩放 + 画布泳道”已由“全天 / 选中一小时”两级范围和 DOM 时间条取代；应用颜色一致、主题配色、可触控尺寸与原始时段不变仍需保护。
    @Test public void usageFocusZoomAndApplicationColorsKeepExactNativeIntervals() throws Exception {
        try {
            setSyntheticWindow(780,1688,320);
            openUsageDay("Synthetic MacBook","2026-10-04");
            runJs(USAGE_JS+"""
                window.__focusBefore=await rawSegments('2026-10-04','mac-native-fixture');
                const dayStart=Date.parse('2026-10-03T16:00:00Z'),recorded=Date.parse('2026-10-04T01:00:00Z'),editor='.ut-app[data-app-key="test.synthetic.editor"]';
                const ticks=()=>JSON.stringify(all('.ut-strip-ticks span').map(node=>node.textContent));
                __testAssert(one('.ut-detail-title').textContent==='全天时间轴'&&one('.ut-detail-head > .ut-chip').hidden&&one('.ut-strip').hidden,'Phone must start with the readable whole-day view');
                __testAssert(Number(all('.ut-entries .ut-entry')[0].dataset.start)===dayStart,'Whole-day view does not start at the device-local midnight');
                hour(9).click();
                const scope=one('.ut-ribbon-scope'),strip=one('.ut-strip');
                __testAssert(!scope.hidden&&Math.abs(parseFloat(scope.style.left)-37.5)<.01&&Math.abs(parseFloat(scope.style.width)-100/24)<.01,'One-hour view does not frame exactly 09:00–10:00 on the day ribbon');
                __testAssert(!strip.hidden&&strip.getAttribute('aria-label').includes('09:00–10:00')&&ticks()===JSON.stringify(['09:00','09:15','09:30','09:45','10:00']),'One-hour strip does not cover the selected hour');
                __testAssert(one('.ut-detail-title').textContent==='09:00–10:00 时间轴'&&one('.ut-date-main').textContent==='10月4日 周日','Selected hour and day need distinct labels');
                const color=one(editor+' .ut-badge').style.getPropertyValue('--ut-app'),paint=getComputedStyle(one(editor+' .ut-badge')).backgroundColor;
                const lanes=()=>[getComputedStyle(hour(9).querySelector('.ut-hour-piece')).backgroundColor,getComputedStyle(one('.ut-strip-run:not([data-kind])')).backgroundColor,getComputedStyle(one('.ut-ribbon-run:not([data-kind])')).backgroundColor,getComputedStyle(one('.ut-hours .ut-legend .ut-swatch')).backgroundColor];
                __testAssert(/^#[0-9a-f]{6}$/.test(color)&&one(editor+' .ut-app-fill').style.getPropertyValue('--ut-fill')===color&&one('.ut-entry[data-kind=activity]').style.getPropertyValue('--ut-entry')===color,'App color changed between ranking and its timeline paragraph');
                __testAssert(lanes().every(value=>value===paint),'App color changed between ranking and its time lanes: '+paint+' / '+lanes());
                for(const control of [...all('.ut-detail-nav button'),...all('.ut-mode-button'),...all('.ut-device'),...all('.ut-datebar .ut-step'),one('.ut-refresh')]){const r=control.getBoundingClientRect();__testAssert(r.width>=40&&r.height>=40,'Timeline controls need a 40px touch target: '+(control.getAttribute('aria-label')||control.textContent));}
                const luminance=value=>{const [r,g,b]=value.match(/[\\d.]+/g).map(Number);return .2126*r+.7152*g+.0722*b;};
                const rail=()=>getComputedStyle(strip).backgroundColor,ink=()=>getComputedStyle(host).color;
                __testAssert(luminance(rail())>180&&luminance(ink())<90,'Light theme time strip is not painted with its readable theme surface: '+rail()+' / '+ink());
                __testAssert(ChronicleTheme.select('ink'),'Cannot select dark theme for timeline verification');
                __testAssert(luminance(rail())<70&&luminance(ink())>180,'Dark theme time strip does not follow the theme palette: '+rail()+' / '+ink());
                __testAssert(lanes().every(value=>value===paint),'Theme switch changed the application color: '+lanes());
                __testAssert(ChronicleTheme.select('paper'),'Cannot restore light theme after timeline verification');
                one('.ut-detail-head > .ut-chip').click();
                __testAssert(one('.ut-detail-title').textContent==='全天时间轴'&&scope.hidden&&Number(all('.ut-entries .ut-entry')[0].dataset.start)===dayStart,'Full-day view does not start at the exact device-local day');
                setMode('sessions');
                __testAssert(one('.ut-count').textContent==='5 段 · 24 小时'&&ticks()===JSON.stringify(['00:00','06:00','12:00','18:00','24:00']),'Full-day view does not cover exactly the device-local day: '+one('.ut-count').textContent);
                setMode('timeline');
                __testAssert(Number(one('.ut-entries .ut-entry[data-kind=activity]').dataset.start)===recorded&&one('.ut-date-input').value==='2026-10-04','Changing the visible range changed the recorded time');
                one(editor).click();
                const piece=hour(9).querySelector('.ut-hour-piece');
                __testAssert(all('.ut-hour-piece').length===1&&Math.abs(parseFloat(piece.style.height)-300000/3600000*100)<.01&&one('.ut-hero-value').textContent==='5 分','Color filtering changed exact application duration');
                __testAssert(one('.ut-entries').textContent.includes('合成编辑器')&&Number(one('.ut-entries .ut-entry[data-kind=activity]').dataset.start)===recorded,'Filtered application is absent from the timeline');
                __testAssert(document.documentElement.scrollWidth<=innerWidth+1,'Phone timeline causes horizontal overflow');
                __testAssert(await rawSegments('2026-10-04','mac-native-fixture')===__focusBefore,'Range or app color filtering rewrote native intervals');
                hour(9).click();one('.ut-hours').scrollIntoView({block:'start'});return true;
                """,15000);
            captureScreenshot("usage-focus-phone-colors-and-zoom.png");
        } finally {resetSyntheticWindow();}
    }

    @Test public void naturalUsageSessionsAndInstalledIconsKeepExactNativeHistory() throws Exception {
        runJs("""
            const at=value=>Date.parse('2026-10-03T'+value+'+08:00');
            const base={deviceId:'android-icon-fixture',platform:'android',timeZone:'Asia/Shanghai',appName:'Chronicle',bundleId:'com.mycalendar.sync'};
            const segments=[
              {...base,id:'natural-1',start:at('08:02:13'),end:at('08:13:19'),state:'active',title:'合成窗口 <b>一</b>'},
              {...base,id:'natural-2',start:at('08:13:19'),end:at('08:23:41'),state:'active',title:'合成窗口二'},
              {...base,id:'natural-lock',start:at('08:23:41'),end:at('08:24:11'),state:'locked',locked:true,displayState:'off'},
              {...base,id:'natural-3',start:at('08:24:11'),end:at('08:31:20'),state:'active'},
              {...base,id:'natural-other',start:at('08:31:20'),end:at('08:32:00'),state:'active',appName:'已卸载的合成应用',bundleId:'com.chronicle.synthetic.missing'},
              {...base,id:'natural-gap-after',start:at('08:34:00'),end:at('08:40:00'),state:'active'}
            ];
            await Capacitor.Plugins.ChronicleUsage.importShard({shard:{version:1,deviceId:base.deviceId,deviceName:'合成图标设备',platform:'android',date:'2026-10-03',timeZone:base.timeZone,segments}});
            window.__naturalBefore=JSON.stringify((await ChronicleUsageMobile.query({date:'2026-10-03',deviceId:base.deviceId})).segments);
            const result=await ChronicleUsageMobile.icons({platform:'android',apps:[{key:'com.mycalendar.sync',name:'Chronicle'},{key:'com.chronicle.synthetic.missing',name:'Missing'},{key:'/etc/passwd',name:'Invalid'},{key:'com.android.settings',name:'Not in history'}]});
            __testAssert(Object.keys(result.icons).length===1&&result.icons['com.mycalendar.sync']?.startsWith('data:image/png;base64,'),'Installed own app icon was unavailable or unknown/path identity was exposed');
            const image=new Image();image.src=result.icons['com.mycalendar.sync'];await image.decode();__testAssert(image.naturalWidth===64&&image.naturalHeight===64,'Native icon must decode as 64px PNG');
            const foreign=await ChronicleUsageMobile.icons({platform:'darwin',apps:[{key:'com.mycalendar.sync',name:'Chronicle'}]});__testAssert(Object.keys(foreign.icons).length===0,'Cross-platform icon identities must not be guessed');
            MobileChronicle.switchPane('usage');return true;
            """,20000);
        openUsageDay("合成图标设备","2026-10-03");
        await("Actual native icon rendered","Boolean([...document.querySelectorAll('#mobileUsageContent .ut-app[data-app-key=\"com.mycalendar.sync\"] img.ut-app-icon')].find(img=>img.complete&&img.naturalWidth===64))",15000);
        runJs(USAGE_JS+"""
            const at=value=>Date.parse('2026-10-03T'+value+'+08:00'),start=at('08:02:13');
            __testAssert(host.dataset.usagePlatform==='android'&&one('.ut-hero-label').textContent==='亮屏使用'&&usageMode()==='timeline','The narrative timeline of the Android device must be the default');
            const entries=all('.ut-entries .ut-entry'),paragraphs=entries.filter(node=>node.dataset.kind==='activity');
            __testAssert(paragraphs.length===2&&Number(paragraphs[0].dataset.start)===start&&Number(paragraphs[1].dataset.start)===at('08:34:00'),'Timeline paragraphs do not begin at the exact recorded seconds');
            const gap=entries[entries.indexOf(paragraphs[0])+1];
            __testAssert(gap.dataset.kind==='unknown'&&Number(gap.dataset.start)===at('08:32:00')&&gap.querySelector('.ut-entry-duration').textContent==='2 分','The unrecorded two minutes were merged into a usage paragraph');
            __testAssert(paragraphs[0].querySelector('.ut-entry-title').textContent==='Chronicle'&&paragraphs[0].querySelector('.ut-entry-parts summary').textContent==='切换记录 5 条','Timeline paragraph lost its application or its original records');
            setMode('sessions');
            const rows=()=>all('.ut-sessions .ut-session'),actives=()=>rows().filter(row=>row.dataset.state==='active'),time=row=>row.querySelector('.ut-session-time').textContent,total=row=>row.querySelector('.ut-session-duration').textContent;
            __testAssert(actives().length===4,'Lock, other app or missing interval incorrectly merged: '+actives().length);
            const row=actives()[0],lock=rows()[rows().indexOf(row)+1],other=actives()[2];
            __testAssert(time(row)==='08:02–08:23'&&total(row)==='21 分','Natural session split at five-minute boundaries or changed duration: '+row.textContent);
            // 一分钟以上的时段按分钟显示；紧随其后的 30 秒锁屏按秒显示，证明该会话确实结束在 08:23:41 而没有吞掉锁屏。
            __testAssert(lock.dataset.state==='locked'&&time(lock)==='08:23:41–08:24:11'&&total(lock)==='30 秒','Natural session swallowed the lock or lost its exact second boundary: '+lock.textContent);
            __testAssert(time(other)==='08:31:20–08:32:00'&&total(other)==='40 秒'&&other.textContent.includes('已卸载的合成应用'),'Short interval of another app lost its exact seconds: '+other.textContent);
            const details=row.querySelector('details.ut-session-parts');details.open=true;details.dispatchEvent(new Event('toggle'));
            const parts=[...details.querySelectorAll('ol > li')];
            __testAssert(parts.length===2&&parts[1].textContent.includes('合成窗口二')&&!row.querySelector('b')&&row.querySelector('.ut-session-windows').textContent.includes('合成窗口 <b>一</b>'),'Original windows must survive natural grouping without interpreting title HTML');
            const missing=one('.ut-app[data-app-key="com.chronicle.synthetic.missing"]');
            __testAssert(!missing.querySelector('img')&&missing.querySelector('.ut-app-label').textContent==='已卸载的合成应用'&&missing.querySelector('.ut-badge-glyph').textContent.length>0,'Missing icon must retain the name and fallback, without a broken image');
            // 按钟点在全天时间条上定位（08:10），应落到包含它的那一段，并回到时间轴看法。
            const ribbon=one('.ut-ribbon'),r=ribbon.getBoundingClientRect();
            ribbon.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:r.left+(at('08:10:00')-at('00:00:00'))/86400000*r.width,clientY:r.top+r.height/2}));
            __testAssert(!one('.ut-inspect').hidden&&/^08:0\\d/.test(one('.ut-inspect-time').textContent)&&all('.ut-entries .ut-entry.is-flash').length===0,'A ribbon click must explain that stretch in place without jumping: '+one('.ut-inspect-time').textContent);
            one('.ut-inspect-go').click();
            __testAssert(usageMode()==='timeline'&&Number(one('.ut-entries .ut-entry.is-flash').dataset.start)===start,'Time-based positioning lost the enclosing natural session');
            setMode('sessions');
            __testAssert(actives().length===4&&time(actives()[0])==='08:02–08:23','Returning to the detailed view changed interval boundaries');
            __testAssert(await rawSegments('2026-10-03','android-icon-fixture')===__naturalBefore,'Icons or natural grouping rewrote native history');
            one('.ut-apps').scrollIntoView({block:'start'});return true;
            """,15000);
        captureScreenshot("usage-natural-native-icons.png");
    }

    // 原“可拖动的虚线光标”已取消；现在的真实触控是：点柱选小时、手指在时间条上滑动查看所按位置的记录。仍需保证触控只查看、不改选择、不平移页面、不改写历史。
    @Test public void nativeTouchDragsUsageCursorWithoutPanningWindowOrChangingHistory() throws Exception {
        try {
            setSyntheticWindow(780,1688,320);
            scenario.onActivity(activity->webView.requestFocus());
            await("Usage activity has native input focus","document.hasFocus()",10000);
            openUsageDay("Synthetic MacBook","2026-10-04");
            JSONObject tap=runJs(USAGE_JS+"""
                window.__touchHistory=await rawSegments('2026-10-04','mac-native-fixture');
                const fold=one('.ut-hours .ut-fold-toggle');if(fold.getAttribute('aria-expanded')!=='true'){fold.click();await new Promise(resolve=>requestAnimationFrame(resolve));}
                const column=hour(9);column.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                const r=column.getBoundingClientRect();__testAssert(r.top>=0&&r.bottom<=innerHeight,'Hour column is not on screen');return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};
                """,10000);
            float[] at=screenPoint(tap,"x","y");long tapped=SystemClock.uptimeMillis();
            sendFinger(tapped,tapped,android.view.MotionEvent.ACTION_DOWN,at[0],at[1]);sendFinger(tapped,tapped+60,android.view.MotionEvent.ACTION_UP,at[0],at[1]);
            await("Native tap selects the touched hour","document.querySelector('#mobileUsageContent .ut-hour[data-index=\"9\"]').getAttribute('aria-pressed')==='true'&&document.querySelector('#mobileUsageContent .ut-detail-title').textContent==='09:00–10:00 时间轴'&&!document.querySelector('#mobileUsageContent .ut-strip').hidden",10000);
            JSONObject touch=runJs(USAGE_JS+"""
                const strip=one('.ut-strip');strip.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                window.__touchScope=one('.ut-ribbon-scope').getAttribute('style');window.__touchScrollY=document.scrollingElement.scrollTop;window.__touchPaneScroll=document.getElementById('paneUsage').scrollTop;
                const r=strip.getBoundingClientRect();__testAssert(r.top>=0&&r.bottom<=innerHeight&&r.height>=24,'Hour strip is not on screen');
                // 09:02:30 落在 09:00–09:05 的应用记录内；09:40 落在 09:15 之后的未记录时段。
                return{x1:r.left+r.width*2.5/60,x2:r.left+r.width*40/60,y:r.top+r.height/2,width:innerWidth};
                """,10000);
            float[] from=screenPoint(touch,"x1","y"),to=screenPoint(touch,"x2","y");long pressed=SystemClock.uptimeMillis();
            sendFinger(pressed,pressed,android.view.MotionEvent.ACTION_DOWN,from[0],from[1]);
            try{
                awaitUsageTooltip("Touch shows the record under the finger","09:00–09:05","合成编辑器");
                for(int step=1;step<=12;step++){SystemClock.sleep(16);sendFinger(pressed,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_MOVE,from[0]+(to[0]-from[0])*step/12,from[1]);}
                awaitUsageTooltip("Native drag follows the finger to the later record","09:15–10:00","未记录");
            }finally{sendFinger(pressed,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_UP,to[0],to[1]);}
            runJs(USAGE_JS+"""
                __testAssert(hour(9).getAttribute('aria-pressed')==='true'&&all('.ut-hour[aria-pressed=true]').length===1&&one('.ut-detail-title').textContent==='09:00–10:00 时间轴'&&one('.ut-ribbon-scope').getAttribute('style')===__touchScope,'Dragging across the strip moved the selected hour');
                __testAssert(usageMode()==='timeline'&&one('.ut-date-input').value==='2026-10-04'&&one('.ut-filter-note').hidden,'Dragging across the strip changed the view, day or filter');
                __testAssert(document.scrollingElement.scrollLeft===0&&scrollX===0&&document.scrollingElement.scrollTop===__touchScrollY&&document.getElementById('paneUsage').scrollTop===__touchPaneScroll,'Horizontal drag panned or scrolled the page');
                window.__touchTitle=one('.ut-detail-title').textContent;
                MobileUsageWorkspace.refresh();return true;
                """,10000);
            String retained="!document.querySelector('#mobileUsageContent[aria-busy=true]')&&document.querySelector('#mobileUsageContent .ut-detail-title').textContent===__touchTitle&&document.querySelector('#mobileUsageContent .ut-hour[data-index=\"9\"]').getAttribute('aria-pressed')==='true'";
            await("Refresh retains touched hour",retained,10000);
            setSyntheticWindow(1680,1900,320);
            await("Unfold retains touched hour",retained,10000);
            runJs(USAGE_JS+"""
                __testAssert(one('.ut-ribbon-scope').getAttribute('style')===__touchScope&&!one('.ut-strip').hidden&&all('.ut-strip-run').length>=3,'Unfold moved the selected hour or lost its strip');
                __testAssert(await rawSegments('2026-10-04','mac-native-fixture')===__touchHistory,'Touch viewing rewrote native usage history');
                __testAssert(document.documentElement.scrollWidth<=innerWidth+1,'Timeline overflows foldable screen');one('.ut-detail').scrollIntoView({block:'start'});return true;
                """,10000);
            captureScreenshot("usage-native-cursor-expanded.png");
        } finally {resetSyntheticWindow();}
    }

    // 2.46：每 5 分钟点阵与时间条缩放。真实手指：点一个点看那 5 分钟、双指张开放大全天时间条、单指左右拖动；不平移页面、不改写记录。
    @Test public void nativeDotMatrixTapAndTimelineLoupe() throws Exception {
        try {
            setSyntheticWindow(780,1688,320);
            scenario.onActivity(activity->webView.requestFocus());
            await("Usage activity has native input focus","document.hasFocus()",10000);
            openUsageDay("Synthetic MacBook","2026-10-04");
            JSONObject dot=runJs(USAGE_JS+"""
                window.__dotHistory=await rawSegments('2026-10-04','mac-native-fixture');
                const summary=one('.ut-summary'),dots=one('.ut-dots'),hours=one('.ut-hours'),after=(a,b)=>Boolean(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING);
                __testAssert(after(summary,dots)&&after(dots,hours),'Dot matrix is not between the overview and the hourly chart');
                // 0.1.0：手机上概览和使用热力图默认展开，每小时、应用、全天时间轴默认收起。
                const toggle=one('.ut-dots-toggle');__testAssert(window.__usageDefaults==='true,true,false,false,false','Phone must start with the overview and heatmap open and the other three cards folded: '+window.__usageDefaults);
                __testAssert(toggle.getAttribute('aria-expanded')==='true'&&!one('.ut-dot-grid').hidden&&one('.ut-dots-name').textContent==='使用热力图'&&all('.ut-dot-grid > .ut-dot').length===288,'Usage heatmap must start expanded with its dots drawn');
                // 点标题收起：标题旁不再写说明（只有最上面的概览收起时写摘要）；收起后整个卡片都能点开（点卡片右下角）。
                toggle.click();await new Promise(resolve=>requestAnimationFrame(resolve));
                __testAssert(toggle.getAttribute('aria-expanded')==='false'&&one('.ut-dot-grid').hidden&&one('.ut-dots-summary').hidden&&one('.ut-dots-summary').textContent==='','Folded heatmap must not write anything beside its title: '+one('.ut-dots-summary').textContent);
                const card=one('.ut-dots').getBoundingClientRect();one('.ut-dots').dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:card.right-8,clientY:card.bottom-6}));await new Promise(resolve=>requestAnimationFrame(resolve));
                __testAssert(toggle.getAttribute('aria-expanded')==='true','Clicking anywhere on the collapsed card must expand it');
                const cells=all('.ut-dot-grid > .ut-dot');__testAssert(cells.length===288,'Expected 288 five-minute dots, got '+cells.length);
                // 圆点之间只隔 1px，圆点区离卡片两边 10px 以内（四周留白更少），不铺出卡片。
                const gridBox=one('.ut-dot-grid').getBoundingClientRect(),cardBox=one('.ut-dots').getBoundingClientRect(),first=cells[0].getBoundingClientRect(),below=cells[1].getBoundingClientRect(),beside=cells[12].getBoundingClientRect();
                __testAssert(Math.abs(below.top-first.bottom-1)<.4&&Math.abs(beside.left-first.right-1)<.4,'Heatmap dots must sit 1px apart: '+(below.top-first.bottom)+' / '+(beside.left-first.right));
                __testAssert(gridBox.left>=cardBox.left&&gridBox.right<=cardBox.right&&gridBox.left-cardBox.left<=10&&cardBox.right-gridBox.right<=10&&first.width>=12.5,'Heatmap must reach close to the card edges: left '+(gridBox.left-cardBox.left)+', right '+(cardBox.right-gridBox.right)+', dot '+first.width);
                __testAssert(cells[108].dataset.level==='4'&&cells[109].dataset.kind==='unknown'&&cells[110].dataset.level==='0'&&!cells[110].dataset.kind,'Dots do not match the synthetic record: '+[108,109,110].map(i=>cells[i].dataset.level+'/'+(cells[i].dataset.kind||'')).join(' '));
                one('.ut-dot-grid').scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                const r=cells[108].getBoundingClientRect();__testAssert(r.top>=0&&r.bottom<=innerHeight&&r.width>=8,'09:00 dot is not on screen or too small: '+r.width);
                return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};
                """,10000);
            float[] at=screenPoint(dot,"x","y");long tapped=SystemClock.uptimeMillis();
            sendFinger(tapped,tapped,android.view.MotionEvent.ACTION_DOWN,at[0],at[1]);sendFinger(tapped,tapped+60,android.view.MotionEvent.ACTION_UP,at[0],at[1]);
            await("Native tap on a dot reads out those five minutes and selects the hour","document.querySelector('#mobileUsageContent .ut-dots-info-time').textContent==='09:00–09:05'&&document.querySelector('#mobileUsageContent .ut-dots-info-text').textContent==='活跃 5 分'&&document.querySelector('#mobileUsageContent .ut-detail-title').textContent==='09:00–10:00 时间轴'",10000);
            JSONObject bar=runJs(USAGE_JS+"""
                const ribbon=one('.ut-ribbon');ribbon.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                window.__pinchScroll=document.scrollingElement.scrollTop;window.__pinchPane=document.getElementById('paneUsage').scrollTop;
                const r=ribbon.getBoundingClientRect();__testAssert(r.top>=0&&r.bottom<=innerHeight,'Day ribbon is not on screen');
                __testAssert(/点一下查看，按住左右拖动可放大/.test(one('.ut-summary .ut-zoom-note').textContent),'Touch screens must explain tap and press-and-drag');
                __testAssert(one('.ut-loupe').hidden&&one('.ut-inspect').hidden,'Loupe or details shown before touching the ribbon');
                return{a1:r.left+r.width*.45,a2:r.left+r.width*.55,b1:r.left+r.width*.25,b2:r.left+r.width*.75,c:r.left+r.width*.6,d:r.left+r.width*9.02/24,t:r.left+r.width*9.04/24,y:r.top+r.height/2,width:innerWidth};
                """,10000);
            // 2.50.4：手机上双指不再缩放全天时间条（改为按住出现放大镜）。
            float[] a1=screenPoint(bar,"a1","y"),a2=screenPoint(bar,"a2","y"),b1=screenPoint(bar,"b1","y"),b2=screenPoint(bar,"b2","y");long pinched=SystemClock.uptimeMillis();
            int second=1<<android.view.MotionEvent.ACTION_POINTER_INDEX_SHIFT;
            sendFingers(pinched,pinched,android.view.MotionEvent.ACTION_DOWN,new float[][]{a1});
            try{
                sendFingers(pinched,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_POINTER_DOWN|second,new float[][]{a1,a2});
                for(int step=1;step<=12;step++){SystemClock.sleep(16);float f=step/12f;sendFingers(pinched,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_MOVE,new float[][]{{a1[0]+(b1[0]-a1[0])*f,a1[1]},{a2[0]+(b2[0]-a2[0])*f,a2[1]}});}
                sendFingers(pinched,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_POINTER_UP|second,new float[][]{b1,b2});
            }finally{sendFingers(pinched,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_UP,new float[][]{b1});}
            runJs(USAGE_JS+"""
                await new Promise(resolve=>setTimeout(resolve,300));
                __testAssert(!/已放大/.test(one('.ut-summary .ut-zoom-note').textContent)&&!one('.ut-ribbon').classList.contains('is-zoomed'),'Two fingers must no longer zoom the day ribbon');
                if(!one('.ut-inspect').hidden)one('.ut-inspect-close').click();return true;
                """,10000);
            // 真实手指按住约半秒再左右拖：放大镜出现并跟着手指；松手后收起，下面留着手指停下处那一段的说明；页面不滚动。
            float[] c=screenPoint(bar,"c","y"),d=screenPoint(bar,"d","y");SystemClock.sleep(600);long pressed=SystemClock.uptimeMillis();
            sendFinger(pressed,pressed,android.view.MotionEvent.ACTION_DOWN,c[0],c[1]);
            try{
                SystemClock.sleep(550);
                for(int step=1;step<=12;step++){SystemClock.sleep(16);sendFinger(pressed,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_MOVE,c[0]+(d[0]-c[0])*step/12,c[1]);}
                await("Press-and-drag shows the loupe following the finger","!document.querySelector('#mobileUsageContent .ut-loupe').hidden&&/^09:0/.test(document.querySelector('#mobileUsageContent .ut-loupe-label').textContent)",10000);
            }finally{sendFinger(pressed,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_UP,d[0],d[1]);}
            await("Lifting the finger hides the loupe and keeps that moment's details","document.querySelector('#mobileUsageContent .ut-loupe').hidden&&!document.querySelector('#mobileUsageContent .ut-inspect').hidden&&/^09:0/.test(document.querySelector('#mobileUsageContent .ut-inspect-time').textContent)",10000);
            // 轻点：在时间条下面说明附近那一段，不跳走。
            runJs(USAGE_JS+"one('.ut-inspect-close').click();__testAssert(one('.ut-inspect').hidden,'Closing the details failed');return true;",10000);
            float[] t=screenPoint(bar,"t","y");SystemClock.sleep(600);long tapped2=SystemClock.uptimeMillis();
            sendFinger(tapped2,tapped2,android.view.MotionEvent.ACTION_DOWN,t[0],t[1]);sendFinger(tapped2,tapped2+60,android.view.MotionEvent.ACTION_UP,t[0],t[1]);
            await("A tap explains the nearby stretch without jumping","!document.querySelector('#mobileUsageContent .ut-inspect').hidden&&/^0[89]:/.test(document.querySelector('#mobileUsageContent .ut-inspect-time').textContent)&&!document.querySelector('#mobileUsageContent .ut-entry.is-flash')",10000);
            runJs(USAGE_JS+"""
                __testAssert(document.scrollingElement.scrollLeft===0&&scrollX===0&&document.getElementById('paneUsage').scrollTop===window.__pinchPane,'Touching the ribbon scrolled the page');
                __testAssert(one('.ut-detail-title').textContent==='09:00–10:00 时间轴'&&one('.ut-date-input').value==='2026-10-04','Touching the ribbon changed the selected hour or day');
                __testAssert(await rawSegments('2026-10-04','mac-native-fixture')===window.__dotHistory,'Dots or the loupe rewrote native usage history');
                __testAssert(document.documentElement.scrollWidth<=innerWidth+1,'Timeline overflows the screen');
                one('.ut-summary').scrollIntoView({block:'start'});return true;
                """,10000);
            captureScreenshot("usage-native-dots-loupe.png");
        } finally {resetSyntheticWindow();}
    }

    // 2.47：手机上长按日历格、待办弹出底部菜单。真实手指按住不动约 0.7 秒；不选中文字、松手不顺带打开；返回键只关菜单。
    // 0.2.0：点开日记先进阅读页（Markdown 渲染出来），点“编辑”才进编辑器；返回键只关阅读页。真实手指点按。
    // 0.1.0（2026-12-03）：日记页的搜索只搜日记；日历的搜索在日历页（页签行最前面的放大镜）。点结果、点写了内容的格子都先看那一天的展示页，
    // “跳到这一天”才翻过去，“编辑”才升起编辑面板；返回键一层一层关。
    private void tapPoint(JSONObject point) {
        float[] at=screenPoint(point,"x","y");long tapped=SystemClock.uptimeMillis();
        sendFinger(tapped,tapped,android.view.MotionEvent.ACTION_DOWN,at[0],at[1]);sendFinger(tapped,tapped+60,android.view.MotionEvent.ACTION_UP,at[0],at[1]);
    }
    @Test public void diaryAndCalendarOpenReadingViewsFirstAndCalendarSearchLivesOnCalendarPage() throws Exception {
        JSONObject card=runJs("""
            const now=new Date(),key=now.getFullYear()+'-'+(now.getMonth()+1)+'-'+now.getDate();window.__readerKey=key;
            const doc=MobileDiary.getDoc(),details=ChronicleDiaryNative.createDetails({now:now.getTime(),timeZone:'Asia/Shanghai'});details.format='markdown';
            CalendarSyncModel.saveDiaryEntry(doc,{id:'native-reader-md',date:key,title:'合成阅读页日记',content:'## 合成小标题\\n\\n- 第一项\\n- **第二项**',tags:['合成阅读标签'],images:[],details});
            const tables=MobileChronicle.getTables(),tableId=MobileChronicle.getCurrentTableId();__testAssert(Boolean(tables[tableId]),'No current calendar page');
            window.__readerOldCell=tables[tableId].data[key]?JSON.stringify(tables[tableId].data[key]):null;
            tables[tableId].data[key]={text:'合成格子里有阅读页暗号',tags:[]};MobileChronicle.saveTables();window.__readerTable=tableId;
            MobileDiary.persist();MobileChronicle.switchPane('diary');document.querySelector('#mobileRecordToolbar [data-record-kind=all]')?.click();
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            window.__readerDoc=CalendarSyncModel.stableStringify(MobileDiary.getDoc());
            const node=[...document.querySelectorAll('#diaryList .diary-card')].find(item=>item.textContent.includes('合成阅读页日记'));__testAssert(Boolean(node),'Seeded diary card is not listed');
            node.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(resolve));
            const r=node.querySelector('.diary-card-title').getBoundingClientRect();return{x:r.left+Math.min(60,r.width/2),y:r.top+r.height/2,width:innerWidth};
            """,10000);
        tapPoint(card);
        await("Tapping a diary card opens the reading view, not the editor","MobileDiary.isReading()&&!MobileDiary.isEditing()&&document.querySelector('.diary-reader.show .diary-reader-title')?.textContent==='合成阅读页日记'",10000);
        JSONObject edit=runJs("""
            const reader=document.querySelector('.diary-reader.show'),text=reader.querySelector('.diary-reader-text');
            __testAssert(text.querySelector('h2')?.textContent==='合成小标题'&&text.querySelectorAll('li').length===2&&text.querySelector('li strong')?.textContent==='第二项'&&!/##|\\*\\*/.test(text.textContent),'Markdown is not rendered in the reading view: '+text.innerHTML);
            __testAssert(reader.querySelector('.diary-reader-date').textContent===ChronicleDiaryReader.dateLabel(window.__readerKey)&&reader.querySelector('.diary-reader-tag').textContent==='#合成阅读标签','Reading view lost the date or tags');
            const box=reader.getBoundingClientRect();__testAssert(box.width>=innerWidth-1&&box.height>=innerHeight*.9&&document.documentElement.scrollWidth<=innerWidth+1,'Reading view must fill the screen without overflow');
            __testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===window.__readerDoc,'Opening the reading view changed the diary');
            const r=reader.querySelector('.diary-reader-edit').getBoundingClientRect();__testAssert(r.height>=39.5,'Edit button too small: '+r.height);return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};
            """,10000);
        captureScreenshot("diary-reading-view.png");
        // 返回键：只关阅读页，不退出、不进编辑器。
        instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
        await("Back closes only the reading view","!MobileDiary.isReading()&&!MobileDiary.isEditing()&&document.body.dataset.activePane==='diary'&&document.hasFocus()",10000);
        // 再点开，点“编辑”进编辑器；编辑器里取消回到阅读页。
        tapPoint(card);
        await("Second tap reopens the reading view","MobileDiary.isReading()",10000);
        tapPoint(edit);
        await("Tapping 编辑 opens the editor with this entry","MobileDiary.isEditing()&&document.getElementById('diaryTitle').value==='合成阅读页日记'&&document.getElementById('diaryContent').value.startsWith('## 合成小标题')",10000);
        runJs("document.getElementById('diaryCancelBtn').click();__testAssert(!MobileDiary.isEditing()&&MobileDiary.isReading(),'Cancelling the editor must return to the reading view');MobileDiary.closeReader();__testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===window.__readerDoc,'Reading or cancelled editing changed the diary');return true;",10000);
        // 日记页的搜索只搜日记：格子里才有的词不列出来。
        JSONObject magnifier=runJs("""
            const input=document.getElementById('diarySearch');__testAssert(input.placeholder==='搜索日记…','Diary search must only mention the diary: '+input.placeholder);
            input.value='阅读页暗号';input.dispatchEvent(new Event('input',{bubbles:true}));
            for(let i=0;i<60&&document.querySelector('#diaryList .diary-card');i++)await new Promise(resolve=>setTimeout(resolve,50));
            __testAssert(!document.getElementById('diarySearchScope')&&!document.querySelector('.calendar-search-hit')&&!document.querySelector('#diaryList .diary-card'),'Diary search must not list calendar cells');
            input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));
            await MobileChronicle.switchPane('calendar');
            // 先翻到上个月：搜到今天这一格时它不在眼前的月历里，展示页要给出“跳到这一天”。
            document.getElementById('prevMonthBtn').click();await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            window.__readerMonth=document.getElementById('monthTitle').textContent;
            const button=document.getElementById('calendarSearchBtn');__testAssert(Boolean(button)&&document.getElementById('tableTabs').firstElementChild===button&&button.getAttribute('aria-label')==='搜索日历','Calendar search button must lead the page tabs');
            const r=button.getBoundingClientRect();__testAssert(r.width>=39.5&&r.height>=39.5&&button.querySelector('svg').getBoundingClientRect().width>=16,'Calendar search button is too small: '+r.width+'x'+r.height);return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};
            """,10000);
        tapPoint(magnifier);
        await("The magnifier opens the calendar search page with the field focused","Boolean(document.querySelector('.calendar-search-sheet.show'))&&document.activeElement===document.getElementById('calendarSearchInput')",10000);
        JSONObject hit=runJs("""
            const sheet=document.querySelector('.calendar-search-sheet.show'),input=document.getElementById('calendarSearchInput');
            await Promise.all(sheet.getAnimations().map(animation=>animation.finished.catch(()=>{})));
            const box=sheet.getBoundingClientRect();__testAssert(Math.abs(box.left)<1&&box.width>=innerWidth-1,'Calendar search page must fill the width: '+box.left+' '+box.width);
            __testAssert(sheet.querySelector('.calendar-search-note')?.textContent==='在所有页面的日期格子里找：文字和标签都算。','Idle hint is missing');
            input.value='阅读页暗号';input.dispatchEvent(new Event('input',{bubbles:true}));
            for(let i=0;i<60&&!sheet.querySelector('.calendar-search-hit');i++)await new Promise(resolve=>setTimeout(resolve,50));
            const row=sheet.querySelector('.calendar-search-hit');__testAssert(Boolean(row)&&row.querySelector('mark').textContent==='阅读页暗号'&&row.querySelector('.calendar-search-date').textContent===ChronicleCalendarSearch.dateLabel(window.__readerKey),'Calendar hit is wrong: '+sheet.textContent);
            __testAssert(sheet.querySelector('.calendar-search-count').textContent==='日历里找到 1 处','Wrong count: '+sheet.querySelector('.calendar-search-count').textContent);
            // 收起键盘、等页面稳定后再量位置。
            input.blur();await new Promise(resolve=>setTimeout(resolve,700));
            const r=row.getBoundingClientRect();__testAssert(r.height>=40&&r.right<=innerWidth+1&&r.top>=0&&r.bottom<=innerHeight&&document.documentElement.scrollWidth<=innerWidth+1,'Calendar hit is too small, off screen or overflows');return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};
            """,15000);
        captureScreenshot("calendar-search-hits.png");
        tapPoint(hit);
        await("Tapping a hit opens that day's reading view without leaving the month","Boolean(document.querySelector('.calendar-reader.show .diary-reader-text'))&&document.getElementById('monthTitle').textContent===window.__readerMonth&&!document.getElementById('editorMask').classList.contains('show')",10000);
        JSONObject jump=runJs("""
            const reader=document.querySelector('.calendar-reader.show');await Promise.all(reader.getAnimations().map(animation=>animation.finished.catch(()=>{})));
            __testAssert(reader.querySelector('.diary-reader-text').textContent.trim()==='合成格子里有阅读页暗号'&&reader.querySelector('.diary-reader-date').textContent===ChronicleDiaryReader.dateLabel(window.__readerKey)&&reader.querySelector('.diary-reader-heading').textContent==='日历','Day reading view shows the wrong cell: '+reader.textContent);
            const box=reader.getBoundingClientRect();__testAssert(box.width>=innerWidth-1&&box.height>=innerHeight*.9&&document.documentElement.scrollWidth<=innerWidth+1,'Day reading view must fill the screen without overflow');
            __testAssert(Number(getComputedStyle(reader).zIndex)>Number(getComputedStyle(document.querySelector('.calendar-search-sheet')).zIndex)&&Number(getComputedStyle(reader).zIndex)<Number(getComputedStyle(document.getElementById('editorMask')).zIndex),'Day reading view must sit above the search page and below the editor');
            const edit=reader.querySelector('.diary-reader-edit').getBoundingClientRect();__testAssert(edit.height>=39.5,'Edit button too small: '+edit.height);
            const r=reader.querySelector('.calendar-reader-jump').getBoundingClientRect();__testAssert(reader.querySelector('.calendar-reader-jump').textContent==='跳到这一天'&&r.height>=35.5&&r.right<=innerWidth,'Jump button is too small or clipped');return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};
            """,10000);
        captureScreenshot("calendar-day-reading-view.png");
        // 返回键：只关展示页，回到搜索结果。
        instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
        await("Back closes only the day reading view","!document.querySelector('.calendar-reader.show')&&Boolean(document.querySelector('.calendar-search-sheet.show'))&&document.hasFocus()",10000);
        tapPoint(hit);
        await("The hit reopens the day reading view","Boolean(document.querySelector('.calendar-reader.show .calendar-reader-jump'))",10000);
        runJs("const reader=document.querySelector('.calendar-reader.show');await Promise.all(reader.getAnimations().map(animation=>animation.finished.catch(()=>{})));return true;",10000);
        tapPoint(jump);
        await("跳到这一天 closes both layers, turns to that month and outlines the day","!document.querySelector('.calendar-reader.show')&&!document.querySelector('.calendar-search-sheet.show')&&document.body.dataset.activePane==='calendar'&&MobileChronicle.getCurrentTableId()===window.__readerTable&&Boolean([...document.querySelectorAll('#daysGrid .day.review-highlight')].find(node=>node.dataset.date===window.__readerKey))",10000);
        // 点这一格（写了内容）：先看展示页，不直接编辑；点“编辑”才升起编辑面板；返回键先关编辑面板、再关展示页。
        JSONObject cell=runJs("""
            await new Promise(resolve=>setTimeout(resolve,500));
            const node=[...document.querySelectorAll('#daysGrid .day')].find(item=>item.dataset.date===window.__readerKey);__testAssert(Boolean(node),'Today is not in the grid after the jump');
            node.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            const r=node.querySelector('.day-num').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};
            """,10000);
        tapPoint(cell);
        await("Tapping a written cell opens the reading view, not the editor","Boolean(document.querySelector('.calendar-reader.show'))&&!document.getElementById('editorMask').classList.contains('show')&&!document.querySelector('.calendar-reader.show .calendar-reader-jump')",10000);
        JSONObject editDay=runJs("const reader=document.querySelector('.calendar-reader.show');await Promise.all(reader.getAnimations().map(animation=>animation.finished.catch(()=>{})));const r=reader.querySelector('.diary-reader-edit').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};",10000);
        tapPoint(editDay);
        await("编辑 raises the day editor over the reading view","document.getElementById('editorMask').classList.contains('show')&&document.getElementById('editorText').value==='合成格子里有阅读页暗号'&&Boolean(document.querySelector('.calendar-reader.show'))",10000);
        instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
        await("Back closes the day editor first","!document.getElementById('editorMask').classList.contains('show')&&Boolean(document.querySelector('.calendar-reader.show'))",10000);
        instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
        await("Back then closes the day reading view","!document.querySelector('.calendar-reader.show')&&document.body.dataset.activePane==='calendar'&&document.hasFocus()",10000);
        // 空格子（明年的今天，合成数据里没有内容）照旧直接进编辑面板。
        runJs("""
            const [y,m,d]=window.__readerKey.split('-').map(Number),empty=(y+1)+'-'+m+'-'+Math.min(d,28);__testAssert(!MobileChronicle.getTables()[window.__readerTable].data[empty],'Expected an empty cell next year');
            MobileChronicle.openDate(window.__readerTable,empty);await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            [...document.querySelectorAll('#daysGrid .day')].find(item=>item.dataset.date===empty).click();
            __testAssert(document.getElementById('editorMask').classList.contains('show')&&!document.querySelector('.calendar-reader.show')&&document.getElementById('editorText').value==='','An empty cell must open the editor directly');
            document.getElementById('editorCancelBtn').click();MobileChronicle.openDate(window.__readerTable,window.__readerKey);
            const tables=MobileChronicle.getTables();if(window.__readerOldCell)tables[window.__readerTable].data[window.__readerKey]=JSON.parse(window.__readerOldCell);else delete tables[window.__readerTable].data[window.__readerKey];MobileChronicle.saveTables();
            CalendarSyncModel.deleteDiaryEntry(MobileDiary.getDoc(),'native-reader-md');MobileDiary.persist();MobileChronicle.closeCalendarLayers();
            const search=document.getElementById('calendarSearchInput');if(search){search.value='';search.dispatchEvent(new Event('input',{bubbles:true}));}
            return true;
            """,10000);
    }

    @Test public void nativeLongPressOpensItemMenus() throws Exception {
        JSONObject cell=runJs("""
            const now=new Date(),key=now.getFullYear()+'-'+(now.getMonth()+1)+'-'+now.getDate(),table=MobileChronicle.getTables()[MobileChronicle.getCurrentTableId()];__testAssert(Boolean(table),'No current calendar page');
            table.data[key]={text:'合成长按格子文字',color:'green',tags:[]};MobileChronicle.saveTables();MobileChronicle.switchPane('calendar');
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            const node=[...document.querySelectorAll('#daysGrid .day:not(.empty)')].find(item=>item.querySelector('.day-num')?.textContent===String(now.getDate()));
            __testAssert(Boolean(node)&&node.textContent.includes('合成长按格子文字'),'Seeded calendar cell is not rendered');
            node.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(resolve));
            const r=node.getBoundingClientRect();window.__longPressDay=now.getDate();return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};
            """,10000);
        longPress(cell,"x","y");
        await("Long press opens the bottom menu without selecting text or opening the editor","Boolean(document.querySelector('.chronicle-context-menu.is-sheet')&&[...document.querySelectorAll('.is-sheet [role=menuitem]')].map(b=>b.textContent).join('|').startsWith('编辑这一天|')&&String(getSelection()).trim()===''&&!document.getElementById('editorMask').classList.contains('show'))",10000);
        captureScreenshot("long-press-calendar-menu.png");
        JSONObject edit=runJs("const r=[...document.querySelectorAll('.is-sheet [role=menuitem]')].find(b=>b.textContent==='编辑这一天').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};",10000);
        float[] at=screenPoint(edit,"x","y");long tapped=SystemClock.uptimeMillis();
        sendFinger(tapped,tapped,android.view.MotionEvent.ACTION_DOWN,at[0],at[1]);sendFinger(tapped,tapped+60,android.view.MotionEvent.ACTION_UP,at[0],at[1]);
        await("Tapping 编辑这一天 opens that day","document.getElementById('editorMask').classList.contains('show')&&document.getElementById('editorText').value==='合成长按格子文字'&&!document.querySelector('.chronicle-context-menu')",10000);
        runJs("document.getElementById('editorCancelBtn')?.click();if(document.getElementById('editorMask').classList.contains('show'))document.getElementById('editorMask').classList.remove('show');return true;",10000);
        // 返回键：只关菜单，不退出、不打开别的。
        longPress(cell,"x","y");
        await("Second long press opens the menu","Boolean(document.querySelector('.chronicle-context-menu.is-sheet'))",10000);
        instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
        await("Back closes only the menu","!document.querySelector('.chronicle-context-menu')&&!document.getElementById('editorMask').classList.contains('show')&&document.body.dataset.activePane==='calendar'",10000);
        // 待办：长按后标记为已完成。
        JSONObject todo=runJs("""
            const tables=MobileChronicle.getTables(),id=Object.keys(tables).find(key=>!tables[key].archived);tables[id].todos=(tables[id].todos||[]).concat([{id:'native-long-press-todo',text:'合成长按待办',done:false,urgent:false,important:false,createdAt:1}]);MobileChronicle.saveTables();
            MobileChronicle.switchPane('todo');await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            const row=[...document.querySelectorAll('#todoList .todo-item')].find(item=>item.textContent.includes('合成长按待办'));__testAssert(Boolean(row),'Seeded todo is not listed');
            row.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(resolve));const r=row.querySelector('.todo-text').getBoundingClientRect();window.__longPressTable=id;return{x:r.left+Math.min(40,r.width/2),y:r.top+r.height/2,width:innerWidth};
            """,10000);
        longPress(todo,"x","y");
        await("Todo long press shows todo actions","[...document.querySelectorAll('.is-sheet [role=menuitem]')].map(b=>b.textContent).join('|')==='编辑|标记为已完成|标记为紧急|标记为重要|复制文字|删除|取消'&&!document.querySelector('dialog[open]')",10000);
        JSONObject done=runJs("const r=[...document.querySelectorAll('.is-sheet [role=menuitem]')].find(b=>b.textContent==='标记为已完成').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};",10000);
        at=screenPoint(done,"x","y");tapped=SystemClock.uptimeMillis();
        sendFinger(tapped,tapped,android.view.MotionEvent.ACTION_DOWN,at[0],at[1]);sendFinger(tapped,tapped+60,android.view.MotionEvent.ACTION_UP,at[0],at[1]);
        await("Todo marked done from the menu","MobileChronicle.getTables()[window.__longPressTable].todos.find(item=>item.id==='native-long-press-todo')?.done===true",10000);
    }

    /** 真实手指长按：按下后不动 0.7 秒再松手。 */
    private void longPress(JSONObject point,String x,String y) {
        float[] at=screenPoint(point,x,y);long pressed=SystemClock.uptimeMillis();
        sendFinger(pressed,pressed,android.view.MotionEvent.ACTION_DOWN,at[0],at[1]);
        try{SystemClock.sleep(700);}finally{sendFinger(pressed,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_UP,at[0],at[1]);}
    }

    /** 多根手指的触控事件；action 里已带上手指序号（例如第二根按下为 ACTION_POINTER_DOWN 加序号 1）。 */
    private void sendFingers(long downTime,long eventTime,int action,float[][] points) {
        int count=points.length;
        android.view.MotionEvent.PointerProperties[] properties=new android.view.MotionEvent.PointerProperties[count];
        android.view.MotionEvent.PointerCoords[] coords=new android.view.MotionEvent.PointerCoords[count];
        for(int i=0;i<count;i++){properties[i]=new android.view.MotionEvent.PointerProperties();properties[i].id=i;properties[i].toolType=android.view.MotionEvent.TOOL_TYPE_FINGER;coords[i]=new android.view.MotionEvent.PointerCoords();coords[i].x=points[i][0];coords[i].y=points[i][1];coords[i].pressure=1f;coords[i].size=1f;}
        android.view.MotionEvent event=android.view.MotionEvent.obtain(downTime,eventTime,action,count,properties,coords,0,0,1f,1f,0,0,android.view.InputDevice.SOURCE_TOUCHSCREEN,0);
        try{instrumentation.sendPointerSync(event);}finally{event.recycle();}
    }

    // 原“六小时窗口平移”已取消；逐小时前进跨过 06:00 时应连续移动一格，回到全天后主内容仍在。
    @Test public void compactUsageOrderAndContinuousSixHourBoundaryKeepSelectionStable() throws Exception {
        try{
            setSyntheticWindow(780,1688,320);
            openUsageDay("Synthetic MacBook","2026-10-04");
            runJs(USAGE_JS+"""
                const summary=one('.ut-summary'),ribbon=one('.ut-ribbon'),hours=one('.ut-hours'),apps=one('.ut-apps'),detail=one('.ut-detail'),title=()=>one('.ut-detail-title').textContent;
                const follows=(a,b)=>Boolean(a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING)&&a.getBoundingClientRect().bottom<=b.getBoundingClientRect().top+1;
                __testAssert(summary.contains(ribbon)&&follows(summary,hours)&&follows(hours,apps)&&follows(apps,detail),'Overview, hourly chart, applications and timeline are not in reading order');
                __testAssert(ribbon.getBoundingClientRect().height>0&&one('.ut-entries').getBoundingClientRect().height>0,'Default overview or timeline is hidden');
                __testAssert(one('.ut-hours .ut-fold-toggle').getAttribute('aria-expanded')==='false'&&one('.ut-apps .ut-fold-toggle').getAttribute('aria-expanded')==='false'&&one('.ut-hour-columns').getBoundingClientRect().height===0,'Hourly and apps cards must start collapsed');
                // 五张卡片都能收起，标题行同一种写法。手机默认：概览、使用热力图展开，每小时、应用、全天时间轴收起（全天时间轴已由 openUsageDay 展开）。
                __testAssert(all('.ut-card .ut-fold-toggle').length===5&&window.__usageDefaults==='true,true,false,false,false'&&one('.ut-detail .ut-fold-toggle').getAttribute('aria-expanded')==='true','Phone must start with the overview and heatmap open and the other three cards folded: '+window.__usageDefaults);
                // 这一周的柱子：周日到周六固定 7 格（和月历一样周日开头），每格“周几 + 几号”两行，选中恰好一格，未来的日子不能点，两端可以翻周。
                const weekDays=all('.ut-week-day');
                __testAssert(weekDays.length===7&&weekDays.every(day=>day.querySelector('.ut-week-name').textContent.trim()&&/^[0-9]{1,2}([/][0-9]{1,2})?$/.test(day.querySelector('.ut-week-date').textContent.trim())),'Week strip must show seven days labelled with weekday and date');
                __testAssert(all('.ut-week-day[aria-pressed=true]').length===1&&weekDays.filter(day=>day.classList.contains('is-future')).every(day=>day.disabled)&&one('.ut-week-prev')&&one('.ut-week-next'),'Week strip selection, future days or paging are wrong');
                __testAssert(weekDays.map(day=>new Date(day.dataset.date+'T12:00:00').getDay()).join()==='0,1,2,3,4,5,6','Week strip must run Sunday to Saturday');
                one('.ut-hours .ut-fold-toggle').click();await new Promise(resolve=>requestAnimationFrame(resolve));__testAssert(one('.ut-hour-columns').getBoundingClientRect().height>0,'Expanded hourly chart is hidden');
                __testAssert(one('.ut-sessions').hidden&&one('.ut-strip').hidden&&one('.ut-detail-head > .ut-chip').hidden&&one('.ut-ribbon-scope').hidden,'Default view repeats the detailed strip or hour controls');
                const original=await rawSegments('2026-10-04','mac-native-fixture');
                hour(0).click();__testAssert(title()==='00:00–01:00 时间轴'&&one('[aria-label="上一小时"]').disabled&&!one('[aria-label="下一小时"]').disabled,'First hour must not step before the day');
                hour(5).click();
                const scope=one('.ut-ribbon-scope'),left=()=>parseFloat(scope.style.left),width=()=>parseFloat(scope.style.width),before=left();
                __testAssert(title()==='05:00–06:00 时间轴'&&!scope.hidden&&Math.abs(before-500/24)<.01,'Hour before 06:00 is not selected');
                one('[aria-label="下一小时"]').click();
                __testAssert(title()==='06:00–07:00 时间轴'&&hour(6).getAttribute('aria-pressed')==='true'&&all('.ut-hour[aria-pressed=true]').length===1,'Crossing 06:00 did not select the adjacent hour');
                __testAssert(Math.abs(left()-before-100/24)<.01&&Math.abs(width()-100/24)<.01,'Crossing 06:00 jumped instead of moving one hour: '+before+' -> '+left());
                __testAssert(JSON.stringify(all('.ut-strip-ticks span').map(node=>node.textContent))===JSON.stringify(['06:00','06:15','06:30','06:45','07:00']),'Hour strip does not show 06:00–07:00');
                __testAssert(one('.ut-date-input').value==='2026-10-04'&&usageMode()==='timeline'&&one('.ut-device[aria-pressed=true]').title==='Synthetic MacBook','Stepping hours changed the day, view or device');
                one('.ut-detail-head > .ut-chip').click();await new Promise(resolve=>requestAnimationFrame(resolve));
                __testAssert(title()==='全天时间轴'&&scope.hidden&&all('.ut-hour[aria-pressed=true]').length===0&&one('.ut-strip').hidden,'Whole-day action did not clear the selected hour');
                __testAssert(ribbon.getBoundingClientRect().height>0&&one('.ut-entries').getBoundingClientRect().height>0&&all('.ut-entries .ut-entry').length===5,'Returning to the whole day hid the main content');
                __testAssert(await rawSegments('2026-10-04','mac-native-fixture')===original,'Viewing or collapsing altered recorded data');
                __testAssert(document.documentElement.scrollWidth<=innerWidth+1,'Compact layout overflows mobile width');summary.scrollIntoView({block:'start'});return true;
                """,15000);
            captureScreenshot("usage-native-compact-continuous.png");
        }finally{resetSyntheticWindow();}
    }

    /** 时间轴页（shared/usage-view.js，类名前缀 ut-）测试共用的页面内小工具；每段 runJs 自带一份，Activity 重建后也可用。 */
    private static final String USAGE_JS="""
        const host=document.getElementById('mobileUsageContent');
        const one=selector=>{const node=host.querySelector(selector);__testAssert(Boolean(node),'Missing timeline element: '+selector);return node;};
        const all=selector=>[...host.querySelectorAll(selector)];
        const usageMode=()=>one('.ut-mode-button[aria-pressed=true]').dataset.mode;
        const setMode=mode=>{one('.ut-mode-button[data-mode='+mode+']').click();__testAssert(usageMode()===mode,'View mode did not switch to '+mode);};
        const hour=index=>one('.ut-hour[data-index="'+index+'"]');
        const rawSegments=async(date,deviceId)=>JSON.stringify((await ChronicleUsageMobile.query({date,deviceId})).segments);
        """;

    /** 打开时间轴页，按设备全名（按钮的 title）选设备，再选日期，等这一天渲染完成。 */
    private void openUsageDay(String deviceName,String date) throws Exception {
        String idle="Boolean(document.querySelector('#mobileUsageContent .ut-date-input'))&&!document.querySelector('#mobileUsageContent[aria-busy=true]')";
        String device="document.querySelector('#mobileUsageContent .ut-device[aria-pressed=true]')?.title==="+JSONObject.quote(deviceName);
        runJs("await MobileChronicle.switchPane('usage');return true;",10000);
        await("Timeline page ready",idle,15000);
        runJs(USAGE_JS+"const target=all('.ut-device').find(node=>node.title==="+JSONObject.quote(deviceName)+");__testAssert(Boolean(target),'Timeline device missing: '+all('.ut-device').map(node=>node.title));target.click();return true;",10000);
        await("Timeline device selected",idle+"&&"+device,15000);
        runJs(USAGE_JS+"const input=one('.ut-date-input');input.value="+JSONObject.quote(date)+";input.dispatchEvent(new Event('change',{bubbles:true}));return true;",10000);
        await("Timeline day rendered",idle+"&&"+device+"&&document.querySelector('#mobileUsageContent .ut-date-input').value==="+JSONObject.quote(date)+"&&document.querySelectorAll('#mobileUsageContent .ut-hour').length>=23",15000);
        // 0.1.0（2026-12-03）：手机上“使用热力图”默认展开、“全天时间轴”默认收起。这些用例大多要看时间轴里面的内容：
        // 先记下刚打开时五张卡片的状态（window.__usageDefaults，核对默认值的用例会用），再把“全天时间轴”展开。
        runJs(USAGE_JS+"window.__usageDefaults=window.__usageDefaults||all('.ut-card .ut-fold-toggle').map(node=>node.getAttribute('aria-expanded')).join();const fold=one('.ut-detail .ut-fold-toggle');if(fold.getAttribute('aria-expanded')!=='true'){fold.click();await new Promise(resolve=>requestAnimationFrame(resolve));}return true;",10000);
    }

    /** 等时间轴的提示框出现并包含给定文字；超时时把提示框的实际内容写进失败信息。 */
    private void awaitUsageTooltip(String description,String... fragments) throws Exception {
        long deadline=SystemClock.elapsedRealtime()+10000;JSONObject state=null;
        while(SystemClock.elapsedRealtime()<deadline){
            state=runJs("const tip=document.querySelector('.chronicle-usage-tooltip');return{present:Boolean(tip),hidden:tip?tip.hidden:true,text:tip?tip.textContent:''};",5000);
            boolean matched=state.optBoolean("present")&&!state.optBoolean("hidden");
            for(String fragment:fragments)matched=matched&&state.optString("text").contains(fragment);
            if(matched)return;
            SystemClock.sleep(100);
        }
        throw new AssertionError(description+" timed out: "+state);
    }

    /** 发送一次“手指”触控事件。必须标明 TOOL_TYPE_FINGER：简写的 MotionEvent.obtain 工具类型未知，WebView 给出的 pointerType 是空字符串，页面里按 touch 判断的手势不会触发。 */
    private void sendFinger(long downTime,long eventTime,int action,float x,float y) {
        android.view.MotionEvent.PointerProperties properties=new android.view.MotionEvent.PointerProperties();properties.id=0;properties.toolType=android.view.MotionEvent.TOOL_TYPE_FINGER;
        android.view.MotionEvent.PointerCoords coords=new android.view.MotionEvent.PointerCoords();coords.x=x;coords.y=y;coords.pressure=1f;coords.size=1f;
        android.view.MotionEvent event=android.view.MotionEvent.obtain(downTime,eventTime,action,1,new android.view.MotionEvent.PointerProperties[]{properties},new android.view.MotionEvent.PointerCoords[]{coords},0,0,1f,1f,0,0,android.view.InputDevice.SOURCE_TOUCHSCREEN,0);
        try{instrumentation.sendPointerSync(event);}finally{event.recycle();}
    }

    /** 把页面内的 CSS 像素坐标换算成屏幕坐标，供真实触控事件使用。 */
    private float[] screenPoint(JSONObject point,String x,String y) {
        AtomicReference<float[]> screen=new AtomicReference<>();
        scenario.onActivity(activity->{int[] location=new int[2];webView.getLocationOnScreen(location);float scale=webView.getWidth()/(float)point.optDouble("width");screen.set(new float[]{location[0]+(float)point.optDouble(x)*scale,location[1]+(float)point.optDouble(y)*scale});});
        return screen.get();
    }

    private void seedSyntheticUsageCache() throws Exception {
        long start = java.time.Instant.parse("2026-10-04T01:00:00Z").toEpochMilli();
        JSONArray segments = new JSONArray();
        for (int i = 0; i < 3; i++) {
            JSONObject segment = new JSONObject().put("id", "native-usage-" + i).put("deviceId", "mac-native-fixture")
                .put("start", start + i * 300000).put("end", start + (i + 1) * 300000)
                .put("state", i == 0 ? "active" : i == 1 ? "paused" : "locked").put("timeZone", "Asia/Shanghai");
            if (i == 2) segment.put("locked", true).put("displayState", "off").put("systemState", "awake");
            if (i == 0) segment.put("appName", "合成编辑器").put("bundleId", "test.synthetic.editor").put("title", "合成窗口标题 <b>不是 HTML</b>");
            segments.put(segment);
        }
        String name = "day-mac-native-fixture-2026-10-04.json";
        JSONObject shard = new JSONObject().put("version", 1).put("deviceId", "mac-native-fixture").put("deviceName", "Synthetic MacBook")
            .put("date", "2026-10-04").put("timeZone", "Asia/Shanghai").put("segments", segments);
        usageFixture = shard;
    }

    @Test public void diaryMarkdownSaveAndActivityRecreation() throws Exception {
        runJs("""
            document.querySelector('.nav-item[data-pane=diary]').click();
            document.getElementById('diaryNewBtn').click();
            __testInput('#diaryTitle','合成 Markdown 日记');
            __testInput('#diaryContent','# 合成标题\\n**强调内容**\\n\\n记录正文。');
            const markdown=__testReveal(document.getElementById('journalFormat'));markdown.value='markdown';markdown.dispatchEvent(new Event('change',{bubbles:true}));
            __testAssert(markdown.closest('#diaryCommonFields')&&!markdown.closest('details'),'Body format must stay in common metadata');
            // 正文格式现在与“类别”同排；心情改为下拉选择，收在“心情、地点、天气与记录信息”折叠组里。
            const categoryBounds=document.getElementById('diaryCategory').getBoundingClientRect(),formatBounds=markdown.getBoundingClientRect();
            __testAssert(categoryBounds.width>0&&formatBounds.width>0&&Math.abs(categoryBounds.top-formatBounds.top)<2&&categoryBounds.right<=formatBounds.left,'Body format must be beside category');
            const mood=document.getElementById('journalMood'),moodValues=[...mood.options].map(option=>option.value);
            __testAssert(mood.tagName==='SELECT'&&mood.closest('details')?.id==='journalMoreInfo'&&!mood.closest('#diaryCommonFields')&&!document.getElementById('journalMoreInfo').open,'Mood must be a dropdown inside the collapsed information group');
            __testAssert(moodValues[0]===''&&moodValues.includes('😌 平静')&&moodValues.at(-1)===ChronicleMoodPicker.CUSTOM,'Mood dropdown lost its presets or custom choice: '+moodValues);
            const area=document.getElementById('diaryContent');const original=area.value,at=original.indexOf('记录正文');
            area.focus();area.setSelectionRange(at,at+4);document.querySelector('.cmd-button[data-command=italic]').click();
            __testAssert(area.value.includes('*记录正文*'),'Toolbar did not format selected text');
            document.execCommand('undo');__testAssert(area.value===original,'Native WebView undo must restore original text');
            document.execCommand('redo');__testAssert(area.value.includes('*记录正文*'),'Native WebView redo must restore formatting');
            __testAssert(document.querySelectorAll('.chronicle-md-editor').length===1,'Duplicate Markdown workspace');
            document.querySelector('.cmd-button[data-mode=preview]').click();
            __testAssert(document.querySelector('.cmd-preview h1')?.textContent==='合成标题','Markdown heading missing');
            __testAssert(document.querySelector('.cmd-preview strong')?.textContent==='强调内容','Markdown emphasis missing');
            document.querySelector('.cmd-button[data-mode=edit]').click();
            return true;
            """, 10000);
        captureScreenshot("journal-editor.png");
        runJs("document.getElementById('diarySaveBtn').click();return true;", 10000);
        await("Diary persisted in native Preferences", "(async()=>{const r=await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'});return Boolean(r.value && Object.values(JSON.parse(r.value).diary.entries).some(e=>e.title==='合成 Markdown 日记'));})()", 10000);
        scenario.recreate();
        scenario.onActivity(activity -> webView = activity.getBridge().getWebView());
        await("Activity reload", "Boolean(window.MobileDiary?.getDoc()?.diary)", 30000);
        JSONObject result = runJs("""
            const entries=CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc());
            const entry=entries.find(e=>e.title==='合成 Markdown 日记');
            if(!entry)throw new Error('Saved entry missing after Activity recreation');
            MobileDiary.openEditor(entry.id);
            if(document.getElementById('diaryContent').value!=='# 合成标题\\n**强调内容**\\n\\n*记录正文*。')throw new Error('Body changed after reopening');
            if(document.getElementById('journalFormat').value!=='markdown')throw new Error('Markdown format lost');
            document.getElementById('diaryCancelBtn').click();
            MobileChronicle.switchPane('diary');
            return {format:entry.details.format,count:entries.length};
            """, 10000);
        assertEquals("markdown", result.getString("format"));
        assertEquals(1, result.getInt("count"));
        captureScreenshot("journal-list.png");
        runJs("""
            const ensure=(condition,message)=>{if(!condition)throw new Error(message);};
            const stamp=Date.parse('2025-10-01T04:34:56.789Z'),source={version:1,sourceApp:'一本日记',batchId:'native-time-precision',recordId:'old-time',record:{createTime:stamp,recordTime:stamp,updateTime:stamp,device:'合成来源设备',unknown:{preserve:true}},presentation:[],assets:[]};
            const content=ChronicleDiarySource.pack('合成来源正文',source),capsule=ChronicleDiarySource.unpack(content).capsule;
            CalendarSyncModel.saveDiaryEntry(MobileDiary.getDoc(),{id:'native-time-precision',date:'2025-10-1',title:'原始时间',content,details:{occurredAt:stamp,timeZone:'Asia/Shanghai'},tags:[],images:[]});MobileDiary.persist();MobileDiary.openEditor('native-time-precision');
            const time=document.getElementById('journalTime');ensure(time.closest('#diaryCommonFields')&&time.value==='12:34','Original time is not in common fields');
            document.getElementById('diaryTitle').value='仅修改标题';MobileDiary.saveEditor();
            const saved=MobileDiary.getDoc().diary.entries['native-time-precision'];
            ensure(saved.details.occurredAt===stamp,'Untouched common time field lost original seconds/milliseconds');
            ensure(ChronicleDiarySource.unpack(saved.content).capsule===capsule&&ChronicleDiaryNative.visibleBody(saved.content)==='合成来源正文','Layout save rewrote imported source or body');
            return true;
            """,10000);
    }

    @Test public void calendarMetadataBackdropSavePersistsAcrossFoldAndActivityRecreation() throws Exception {
        try {
            setSyntheticWindow(1172,2748,480);
            JSONObject draft=runJs("""
                localStorage.setItem('chronicle.autoContext','false');
                await MobileChronicle.flushLocal();await MobileChronicle.switchPane('calendar');MobileChronicle.switchTable('a');
                // Synthetic UTC clock interpretation; no device setting or location is changed.
                ChronicleDiaryContext.timeZone=()=> 'UTC';
                const now=new Date(),date=now.getFullYear()+'-'+(now.getMonth()+1)+'-'+now.getDate();
                window.__calendarMetaDate=date;window.__calendarMetaBefore=CalendarSyncModel.stableStringify(MobileChronicle.getDoc());
                window.__calendarMetaStart=Date.now();MobileChronicle.openJournalDay(date);
                __testAssert(!document.querySelector('#calendarMetadataHost .calendar-metadata').open,'Calendar metadata should begin collapsed');
                __testAssert(document.querySelector('#calendarMetadataHost .calendar-meta-value').tagName==='OUTPUT','Creation time should be read-only');
                __testInput('#editorText','原生日历信息合成正文');
                __testInput('#calendarMetadataHost [data-meta-field=time]','09:42');
                __testInput('#calendarMetadataHost [data-meta-field=address]','合成地点，不请求真实定位');
                __testInput('#calendarMetadataHost [data-meta-field=condition]','合成晴天');
                __testInput('#calendarMetadataHost [data-meta-field=temperature]','22℃');
                __testInput('#calendarMetadataHost [data-meta-field=latitude]','0');
                __testInput('#calendarMetadataHost [data-meta-field=longitude]','0');
                window.__calendarMetaArea=document.getElementById('editorText');
                window.__calendarMetaAddress=document.querySelector('#calendarMetadataHost [data-meta-field=address]');
                __testAssert(CalendarSyncModel.stableStringify(MobileChronicle.getDoc())===__calendarMetaBefore,'Opening or typing calendar metadata prematurely saved it');
                return {date};
                """,15000);
            for(int[] size:new int[][]{{2200,2480,440},{1172,2748,480}}){
                setSyntheticWindow(size[0],size[1],size[2]);
                runJs("""
                    __testAssert(document.getElementById('editorText')===__calendarMetaArea,'Fold rebuilt calendar text editor');
                    __testAssert(document.querySelector('#calendarMetadataHost [data-meta-field=address]')===__calendarMetaAddress,'Fold rebuilt calendar metadata form');
                    __testAssert(__calendarMetaArea.value==='原生日历信息合成正文'&&__calendarMetaAddress.value==='合成地点，不请求真实定位','Fold changed the unsubmitted calendar draft');
                    __testAssert(CalendarSyncModel.stableStringify(MobileChronicle.getDoc())===__calendarMetaBefore,'Fold submitted calendar metadata');
                    const box=document.querySelector('#calendarMetadataHost .calendar-metadata');
                    __testAssert(box.scrollWidth<=box.clientWidth+1,'Calendar metadata overflows folded editor');return true;
                    """,10000);
            }
            runJs("document.querySelector('#calendarMetadataHost .calendar-metadata').scrollIntoView({block:'center'});return true;",10000);
            hideSyntheticKeyboard();captureScreenshot("calendar-native-metadata-fold.png");
            runJs("document.getElementById('editorMask').dispatchEvent(new MouseEvent('click',{bubbles:true}));return true;",10000);
            await("Backdrop saved native calendar metadata", "(async()=>{if(document.getElementById('editorMask').classList.contains('show'))return false;const raw=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;if(!raw)return false;const doc=JSON.parse(raw),m=CalendarSyncModel.readCellMetadata(doc,'a',__calendarMetaDate);return doc.tables.a.days[__calendarMetaDate]?.text==='原生日历信息合成正文'&&m.details.location.address==='合成地点，不请求真实定位'&&m.details.weather.temperature==='22℃';})()",15000);
            JSONObject stored=runJs("""
                const raw=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value,doc=JSON.parse(raw),metadata=CalendarSyncModel.readCellMetadata(doc,'a',__calendarMetaDate);
                __testAssert(metadata.details.createdAt>=__calendarMetaStart&&metadata.details.createdAt<=Date.now(),'New calendar creation time is missing or invented');
                __testAssert(metadata.details.device.platform==='Android'&&metadata.details.device.name,'Native device was not saved with the cell');
                __testAssert(metadata.details.timeZone==='UTC','New cell ignored the current recording timezone');
                __testAssert(ChronicleDiaryNative.dateTimeParts(metadata.details.occurredAt,metadata.details.timeZone).time==='09:42','Calendar record time was lost');
                __testAssert(metadata.details.location.latitude===0&&metadata.details.location.longitude===0,'Zero coordinates were dropped');
                return {createdAt:metadata.details.createdAt,device:metadata.details.device.name,weather:metadata.details.weather.condition};
                """,10000);
            String key=draft.getString("date");
            JSONObject nativePrefs=new JSONObject(new SyncStore(context).get("syncDoc","{}"));
            assertEquals(stored.getLong("createdAt"),nativePrefs.getJSONObject("calendarMetadata").getJSONObject("a").getJSONObject(key).getJSONObject("details").getLong("createdAt"));
            scenario.recreate();scenario.onActivity(activity->webView=activity.getBridge().getWebView());
            await("Calendar metadata after Activity recreation","Boolean(window.MobileChronicle?.getDoc()?.tables?.a&&window.ChronicleCalendarMetadataUI)",30000);
            JSONObject reopened=runJs("""
                const key=KEY,doc=MobileChronicle.getDoc(),metadata=CalendarSyncModel.readCellMetadata(doc,'a',key);
                MobileChronicle.openJournalDay(key);
                const ensure=(value,message)=>{if(!value)throw Error(message);};
                ensure(document.getElementById('editorText').value==='原生日历信息合成正文','Recreated Activity lost body');
                ensure(metadata.details.timeZone==='UTC','Recreated Activity replaced the saved timezone with a device default');
                for(const[name,value]of Object.entries({time:'09:42',address:'合成地点，不请求真实定位',condition:'合成晴天',temperature:'22℃',latitude:'0',longitude:'0'}))ensure(document.querySelector('#calendarMetadataHost [data-meta-field='+name+']').value===value,'Recreated Activity lost field '+name);
                ensure(!document.querySelector('#calendarMetadataHost .calendar-meta-value').textContent.includes('未记录'),'Creation time disappeared on reopen');
                document.getElementById('editorCancelBtn').click();
                return {createdAt:metadata.details.createdAt,device:metadata.details.device.name,weather:metadata.details.weather.condition};
                """.replace("KEY",JSONObject.quote(key)),15000);
            assertEquals(stored.getLong("createdAt"),reopened.getLong("createdAt"));assertEquals(stored.getString("device"),reopened.getString("device"));assertEquals(stored.getString("weather"),reopened.getString("weather"));
            assertEquals(PackageManager.PERMISSION_DENIED,context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION));
            assertEquals(PackageManager.PERMISSION_DENIED,context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION));
        } finally {hideSyntheticKeyboard();resetSyntheticWindow();}
    }

    @Test public void defaultAutomaticContextUsesNativeDeviceAndPersistsSyntheticEnvironmentForBothEditors() throws Exception {
        runJs("""
            localStorage.removeItem('chronicle.autoContext');
            window.__autoRequests=[];window.__autoStart=Date.now();
            // The app/Preferences/device bridge is real. Coordinates and weather
            // are synthetic: this fixture never requests actual location/network.
            ChronicleDiaryContext.collect=async options=>{
                __autoRequests.push({location:options.includeLocation,date:options.recordDate});
                const device=await options.platform.getDeviceInfo();
                return {device,timeZone:ChronicleDiaryContext.timeZone(),capturedAt:Date.now(),warnings:[],...(options.includeLocation?{location:{address:'合成自动地点',latitude:0,longitude:0,accuracy:10,capturedAt:Date.now()},weather:{condition:'合成多云',temperature:'23.5℃',capturedAt:Date.now(),provider:'Synthetic'}}:{})};
            };
            const now=new Date();window.__autoDate=now.getFullYear()+'-'+(now.getMonth()+1)+'-'+now.getDate();
            await MobileChronicle.switchPane('calendar');MobileChronicle.switchTable('a');MobileChronicle.openJournalDay(__autoDate);
            __testInput('#editorText','自动环境合成日历');return true;
            """,10000);
        await("Unset preference automatically captures calendar context","document.querySelector('#calendarMetadataHost [data-meta-field=temperature]')?.value==='23.5℃'",10000);
        runJs("document.getElementById('editorSaveBtn').click();return true;",10000);
        await("Automatic calendar context persists to native storage","(async()=>{if(document.getElementById('editorMask').classList.contains('show'))return false;const raw=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;return raw&&CalendarSyncModel.readCellMetadata(JSON.parse(raw),'a',__autoDate).details.weather.temperature==='23.5℃';})()",15000);
        runJs("""
            const details=CalendarSyncModel.readCellMetadata(MobileChronicle.getDoc(),'a',__autoDate).details;
            __testAssert(details.createdAt>=__autoStart&&details.occurredAt&&details.recordedAt,'Automatic calendar times missing');
            __testAssert(details.device.platform==='Android'&&details.device.name&&details.device.appVersion===ChronicleAppInfo.version,'Actual native device/version missing');
            __testAssert(details.location.latitude===0&&details.location.longitude===0,'Valid zero coordinates lost');
            await MobileChronicle.switchPane('diary');MobileDiary.openEditor();
            __testInput('#diaryTitle','自动环境合成日记');__testInput('#diaryContent','自动记录不改这段正文。');return true;
            """,10000);
        await("Unset preference automatically captures diary context","document.getElementById('journalTemperature')?.value==='23.5℃'",10000);
        runJs("MobileDiary.saveEditor();return true;",10000);
        await("Automatic diary context persisted","(async()=>{await MobileChronicle.flushLocal();const raw=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;if(!raw)return false;return Object.values(JSON.parse(raw).diary.entries).some(e=>e.title==='自动环境合成日记'&&ChronicleDiaryNative.detailsForEntry(e).weather.temperature==='23.5℃');})()",15000);
        runJs("""
            const entry=Object.values(MobileDiary.getDoc().diary.entries).find(e=>e.title==='自动环境合成日记'),d=ChronicleDiaryNative.detailsForEntry(entry);
            __testAssert(d.recordedAt>=__autoStart&&d.device.platform==='Android'&&d.device.appVersion===ChronicleAppInfo.version,'Diary automatic native device/time missing');
            __testAssert(d.location.address==='合成自动地点'&&ChronicleDiaryNative.visibleBody(entry.content)==='自动记录不改这段正文。','Automatic context changed body or lost address');
            __testAssert(__autoRequests.filter(x=>x.location).length>=2,'Both editors must use default automatic location after permission is available');
            __testAssert(!/AM|PM/.test(ChronicleDiaryContext.formatTimestamp(d.recordedAt,d.timeZone)),'Display should use a consistent Chinese 24-hour time');
            MobileDiary.openEditor();__testInput('#diaryTitle','历史清空时间合成日记');__testInput('#diaryContent','保存明确选择的历史日期。');return true;
            """,10000);
        await("Today draft context arrived before date change","document.getElementById('journalTemperature')?.value==='23.5℃'",10000);
        runJs("""
            __testInput('#journalTime','');__testInput('#diaryDate','2020-01-02');MobileDiary.saveEditor();return true;
            """,10000);
        await("Backdated diary saved","!MobileDiary.isEditing()&&Object.values(MobileDiary.getDoc().diary.entries).some(e=>e.title==='历史清空时间合成日记')",10000);
        runJs("""
            const entry=Object.values(MobileDiary.getDoc().diary.entries).find(e=>e.title==='历史清空时间合成日记'),d=ChronicleDiaryNative.detailsForEntry(entry);
            __testAssert(entry.date==='2020-1-2'&&!d.occurredAt,'Cleared automatic time moved the diary back to today');
            __testAssert(!d.location.address&&!d.weather.temperature,'Automatically collected today context was attached to the chosen historical date');
            window.__capturesBeforeHistoric=__autoRequests.filter(x=>x.location).length;
            MobileChronicle.openJournalDay('2020-1-3');__testInput('#editorText','补记历史合成正文');document.getElementById('editorSaveBtn').click();return true;
            """,10000);
        await("Historical calendar save finished","!document.getElementById('editorMask').classList.contains('show')",10000);
        runJs("""
            const old=CalendarSyncModel.readCellMetadata(MobileChronicle.getDoc(),'a','2020-1-3').details;
            __testAssert(!old.occurredAt&&!old.location.address&&!old.weather.temperature,'Historical occurrence must not be filled with current environment');
            __testAssert(__autoRequests.filter(x=>x.location).length===__capturesBeforeHistoric,'Historical editing requested current location');
            return true;
            """,10000);
        assertEquals(PackageManager.PERMISSION_DENIED,context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION));
        assertEquals(PackageManager.PERMISSION_DENIED,context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION));
    }

    @Test public void quickCalendarSaveSafelyCompletesLateContextAndRespectsDisabledPreference() throws Exception {
        runJs("""
            localStorage.removeItem('chronicle.autoContext');window.__contextResolvers=[];
            ChronicleDiaryContext.collect=async options=>{const device=await options.platform.getDeviceInfo();return new Promise(resolve=>__contextResolvers.push(()=>resolve({device,timeZone:ChronicleDiaryContext.timeZone(),capturedAt:Date.now(),warnings:[],location:{address:'晚到的合成地点',latitude:0,longitude:0,capturedAt:Date.now()},weather:{condition:'合成晴天',temperature:'24℃',capturedAt:Date.now()}})));};
            const now=new Date();window.__lateDate=now.getFullYear()+'-'+(now.getMonth()+1)+'-'+now.getDate();
            await MobileChronicle.switchPane('calendar');MobileChronicle.switchTable('a');MobileChronicle.openJournalDay(__lateDate);__testInput('#editorText','快速保存的合成原文');return true;
            """,10000);
        await("Synthetic late request started","__contextResolvers.length===1",10000);
        runJs("document.getElementById('editorSaveBtn').click();return true;",10000);
        await("Save closes before unresolved location","!document.getElementById('editorMask').classList.contains('show')",10000);
        runJs("""
            window.__lateBody=CalendarSyncModel.stableStringify(MobileChronicle.getDoc().tables.a.days[__lateDate]);
            window.__lateCreated=CalendarSyncModel.readCellMetadata(MobileChronicle.getDoc(),'a',__lateDate).details.createdAt;
            __testAssert(!CalendarSyncModel.readCellMetadata(MobileChronicle.getDoc(),'a',__lateDate).details.location.address,'Test location unexpectedly resolved early');
            __contextResolvers.shift()();return true;
            """,10000);
        await("Late context reached native storage after editor closed","(async()=>{const raw=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;return raw&&CalendarSyncModel.readCellMetadata(JSON.parse(raw),'a',__lateDate).details.weather.temperature==='24℃';})()",15000);
        runJs("""
            const doc=MobileChronicle.getDoc(),details=CalendarSyncModel.readCellMetadata(doc,'a',__lateDate).details;
            __testAssert(CalendarSyncModel.stableStringify(doc.tables.a.days[__lateDate])===__lateBody,'Late metadata rewrote the body or its edit clock');
            __testAssert(details.createdAt===__lateCreated&&details.location.address==='晚到的合成地点','Late metadata lost creation time or address');
            MobileChronicle.switchTable('b');MobileChronicle.openJournalDay(__lateDate);__testInput('#editorText','关闭采集后保留原文');return true;
            """,10000);
        await("Second synthetic request started","__contextResolvers.length===1",10000);
        runJs("document.getElementById('editorSaveBtn').click();return true;",10000);
        await("Second quick save finished","!document.getElementById('editorMask').classList.contains('show')",10000);
        runJs("""
            window.__lateOffBefore=CalendarSyncModel.stableStringify(CalendarSyncModel.readCellMetadata(MobileChronicle.getDoc(),'b',__lateDate));
            localStorage.setItem('chronicle.autoContext','false');__contextResolvers.shift()();
            await new Promise(resolve=>setTimeout(resolve,80));await MobileChronicle.flushLocal();
            const raw=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;
            __testAssert(CalendarSyncModel.stableStringify(CalendarSyncModel.readCellMetadata(JSON.parse(raw),'b',__lateDate))===__lateOffBefore,'Late result wrote after automatic context was disabled');return true;
            """,10000);
        assertEquals(PackageManager.PERMISSION_DENIED,context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION));
    }

    @Test public void oldCalendarMetadataEditKeepsBodyClockAndCancelDoesNotCreateRecords() throws Exception {
        runJs("""
            localStorage.setItem('chronicle.autoContext','false');
            await MobileChronicle.flushLocal();MobileChronicle.switchTable('a');
            MobileChronicle.getTables().a.data['2020-1-2']={text:'旧日历原文应完全保留',color:'blue',tags:['合成旧标记']};MobileChronicle.saveTables();await MobileChronicle.flushLocal();
            const doc=structuredClone(MobileChronicle.getDoc());
            for(let i=0;i<2;i++)CalendarSyncModel.addCellMetadataSource(doc,'a','2020-1-2',{id:'native-source-'+i,origin:'diary',entryId:'synthetic-source-'+i,importedAt:123456789+i,details:{occurredAt:Date.parse('2020-01-02T0'+(8+i)+':04:05.123+08:00'),createdAt:1234000000000+i,recordedAt:1234000000000+i,timeZone:'Asia/Shanghai',location:{address:'合成来源地点 '+i},weather:{condition:i?'小雨':'晴',temperature:'17℃'},device:{name:'合成来源设备 '+i}},facts:{title:'合成当天记录 '+i},snapshot:{id:'synthetic-source-'+i,content:'完整保留的合成记录 '+i,unknown:{preserve:true}}});
            await MobileChronicle.restoreDoc(doc);
            window.__nativeMetaBodyBefore=CalendarSyncModel.stableStringify(MobileChronicle.getDoc().tables.a.days['2020-1-2']);
            window.__nativeMetaSourcesBefore=CalendarSyncModel.stableStringify(CalendarSyncModel.readCellMetadata(MobileChronicle.getDoc(),'a','2020-1-2').sources);
            window.__nativeMetaDocBefore=CalendarSyncModel.stableStringify(MobileChronicle.getDoc());
            window.__nativeMetaPrefsBefore=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;
            MobileChronicle.openJournalDay('2019-1-3');__testInput('#calendarMetadataHost [data-meta-field=address]','取消后不能出现的合成地点');document.getElementById('editorCancelBtn').click();
            __testAssert(CalendarSyncModel.stableStringify(MobileChronicle.getDoc())===__nativeMetaDocBefore,'Cancelled new date created metadata or changed the document');
            __testAssert((await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value===__nativeMetaPrefsBefore,'Cancelled metadata was written to native Preferences');
            MobileChronicle.openJournalDay('2020-1-2');
            __testAssert(document.querySelector('#calendarMetadataHost .calendar-meta-value').textContent==='未记录','Old calendar cell invented its creation time');
            __testAssert(document.querySelectorAll('#calendarMetadataHost .calendar-meta-record').length===2,'Separate source records were collapsed into one');
            __testInput('#calendarMetadataHost [data-meta-field=time]','07:15');__testInput('#calendarMetadataHost [data-meta-field=condition]','合成多云');__testInput('#calendarMetadataHost [data-meta-field=temperature]','17℃');
            document.getElementById('editorSaveBtn').click();return true;
            """,20000);
        await("Metadata-only edit persisted without closing early","(async()=>{if(document.getElementById('editorMask').classList.contains('show'))return false;const raw=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;return Boolean(raw&&CalendarSyncModel.readCellMetadata(JSON.parse(raw),'a','2020-1-2').details.weather.condition==='合成多云');})()",15000);
        runJs("""
            const doc=JSON.parse((await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value),metadata=CalendarSyncModel.readCellMetadata(doc,'a','2020-1-2');
            __testAssert(CalendarSyncModel.stableStringify(doc.tables.a.days['2020-1-2'])===__nativeMetaBodyBefore,'Metadata-only edit changed text, color, tags, or body clock');
            __testAssert(CalendarSyncModel.stableStringify(metadata.sources)===__nativeMetaSourcesBefore,'Metadata save changed imported source details or snapshots');
            __testAssert(metadata.details.createdAt===null&&metadata.details.device.name==='','Old record falsely received current creation time or device');
            __testAssert(ChronicleDiaryNative.dateTimeParts(metadata.details.occurredAt,metadata.details.timeZone).date==='2020-1-2','Historic manual record time used today');
            MobileChronicle.openJournalDay('2020-1-2');__testAssert(document.querySelector('#calendarMetadataHost [data-meta-field=time]').value==='07:15','Saved metadata did not reopen');document.getElementById('editorCancelBtn').click();return true;
            """,10000);
        assertEquals(PackageManager.PERMISSION_DENIED,context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION));
        assertEquals(PackageManager.PERMISSION_DENIED,context.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION));
    }

    @Test public void uncategorizedAndOnThisDayAreNonDestructive() throws Exception {
        runJs("""
            const doc=MobileDiary.getDoc(),today=new Date(),date=year=>year+'-'+(today.getMonth()+1)+'-'+today.getDate();
            doc.diary.categories={active:{name:'合成分类',order:0,updatedAt:1},removed:{deleted:true,updatedAt:2}};
            for(const [id,category,year] of [['named','active',today.getFullYear()-1],['empty','',today.getFullYear()],['missing','missing-category',today.getFullYear()-2],['removed','removed',today.getFullYear()]]){
                CalendarSyncModel.saveDiaryEntry(doc,{id,date:date(year),title:'合成 '+id,content:'合成筛选正文',category,tags:[],images:[]});
            }
            MobileDiary.persist();MobileChronicle.switchPane('diary');
            const before=JSON.stringify(MobileDiary.getDoc());
            __testAssert(document.querySelectorAll('#diaryList .diary-card').length===4,'Synthetic diary count');
            __testClickText('未分类',document.getElementById('diaryCategoryChips'));
            __testAssert(document.querySelectorAll('#diaryList .diary-card').length===3,'Uncategorized must include removed/missing categories');
            __testClickText('未分类',document.getElementById('diaryCategoryChips'));
            __testAssert(document.getElementById('diaryMemoryList').hidden,'On-this-day should initially collapse');
            document.querySelector('.diary-memory-toggle').click();
            __testAssert(!document.getElementById('diaryMemoryList').hidden,'On-this-day expansion failed');
            __testAssert(document.querySelectorAll('#diaryMemoryList .diary-onthisday-item').length===2,'On-this-day year matching');
            document.querySelector('.diary-memory-close').click();
            __testAssert(getComputedStyle(document.getElementById('diaryOnThisDay')).display==='none','On-this-day hide failed');
            document.getElementById('diaryOnThisDayShowBtn').click();
            __testAssert(!document.getElementById('diaryMemoryList').hidden,'On-this-day restore failed');
            __testAssert(JSON.stringify(MobileDiary.getDoc())===before,'Browsing controls modified diary data');
            return true;
            """, 10000);
    }

    @Test public void filesystemOriginalMediaAndBackupRoundTrip() throws Exception {
        JSONObject result = runJs("""
            const fs=Capacitor.Plugins.Filesystem,media=MobileDiary.getMedia();await media.ready();
            const raw=new Uint8Array([0,1,2,127,128,254,255]);
            await fs.writeFile({path:'chronicle-instrumentation-bytes.bin',directory:'DATA',data:CalendarMediaStore.bytesToBase64(raw)});
            const read=await fs.readFile({path:'chronicle-instrumentation-bytes.bin',directory:'DATA'});
            __testAssert(read.data===CalendarMediaStore.bytesToBase64(raw),'Native Filesystem changed raw bytes');
            const canvas=document.createElement('canvas');canvas.width=2;canvas.height=2;canvas.getContext('2d').fillRect(0,0,2,2);
            const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
            const wav=new Uint8Array(48),view=new DataView(wav.buffer),text=(at,s)=>[...s].forEach((c,i)=>wav[at+i]=c.charCodeAt(0));
            text(0,'RIFF');view.setUint32(4,40,true);text(8,'WAVE');text(12,'fmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,8000,true);view.setUint32(28,16000,true);view.setUint16(32,2,true);view.setUint16(34,16,true);text(36,'data');view.setUint32(40,4,true);
            const files=[new File([png],'合成原图.png',{type:'image/png'}),new File([wav],'合成原音频.wav',{type:'audio/wav'})],attachments=[];
            for(const file of files){
                const bytes=new Uint8Array(await file.arrayBuffer()),asset=await media.addAttachment(file);attachments.push(asset);
                __testAssert(await CalendarMediaStore.hashBytes(await media.readFile(asset.original.path))===await CalendarMediaStore.hashBytes(bytes),'Original byte hash mismatch');
                const url=await media.urlForAttachment(asset);__testAssert(url.includes('_capacitor_file_'),'Media bypassed native file serving');
                const response=await fetch(url);__testAssert(response.ok,'Native media file URL unreadable');
                __testAssert(await CalendarMediaStore.hashBytes(new Uint8Array(await response.arrayBuffer()))===await CalendarMediaStore.hashBytes(bytes),'Native WebView serving changed bytes');
            }
            CalendarSyncModel.saveDiaryEntry(MobileDiary.getDoc(),{id:'media-entry',date:'2025-1-2',title:'合成原件备份',content:'合成正文',attachments,images:attachments.filter(a=>a.kind==='image').map(a=>a.id),tags:[]});
            MobileDiary.persist();MobileChronicle.switchPane('review');
            __testAssert(document.getElementById('mobileExplorerHost'),'Review explorer unavailable');
            const api=ChronicleDiaryBackup,bundle=await api.createBundle({doc:MobileChronicle.snapshotDoc(),storageData:{},mediaStore:media});
            const backupBytes=new TextEncoder().encode(JSON.stringify(bundle));
            await fs.writeFile({path:'chronicle-instrumentation-backup.json',directory:'DATA',data:CalendarMediaStore.bytesToBase64(backupBytes)});
            const stored=await fs.readFile({path:'chronicle-instrumentation-backup.json',directory:'DATA'});
            const parsed=await api.validateBundle(new TextDecoder().decode(CalendarMediaStore.base64ToBytes(stored.data)));
            CalendarSyncModel.saveDiaryEntry(MobileDiary.getDoc(),{id:'newer-entry',date:'2025-1-3',title:'恢复前新记录',content:'不可丢失',images:[],tags:[]});MobileDiary.persist();
            for(const asset of attachments)await fs.deleteFile({path:'diary-media/'+asset.original.path,directory:'DATA'});
            const restored=await api.restoreBundle(parsed.bundle,{getCurrentDoc:()=>MobileChronicle.snapshotDoc(),mediaStore:media,writeDoc:doc=>MobileChronicle.restoreDoc(doc)});
            __testAssert(Boolean(MobileDiary.getDoc().diary.entries['newer-entry']),'Backup restore lost newer current data');
            for(const asset of attachments)__testAssert(await CalendarMediaStore.hashBytes(await media.readFile(asset.original.path))===asset.sha256,'Restored original hash mismatch');
            await fs.deleteFile({path:'chronicle-instrumentation-bytes.bin',directory:'DATA'});await fs.deleteFile({path:'chronicle-instrumentation-backup.json',directory:'DATA'});
            return {kinds:attachments.map(a=>a.kind).join(','),files:restored.files,entries:CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).length};
            """, 45000);
        assertEquals("image,audio", result.getString("kinds"));
        assertTrue(result.getInt("files") >= 2);
        assertEquals(2, result.getInt("entries"));
    }

    @Test public void pinLockUsesNativeSecureWindowAndRejectsWrongPin() throws Exception {
        runJs("""
            MobileChronicle.switchPane('diary');
            document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('privacy');
            __testClickText('设置 PIN');return true;
            """, 10000);
        await("PIN configuration", "Boolean(document.querySelector('[aria-label=" + JSONObject.quote("新 PIN（4–12 位数字）") + "]'))", 10000);
        runJs("""
            __testInput('[aria-label="新 PIN（4–12 位数字）"]','2468');__testInput('[aria-label="再次确认"]','2468');
            __testClickText('保存隐私锁');return true;
            """, 10000);
        await("PIN saved", "document.getElementById('journalLockState').textContent.includes('已启用')", 30000);
        scenario.onActivity(activity -> assertTrue("Native FLAG_SECURE must be set",
            (activity.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0));
        runJs("await MobileJournalLock.lock();return true;", 10000);
        assertTrue((Boolean) evaluate("document.documentElement.classList.contains('journal-locked')"));
        runJs("""
            __testInput('[aria-label="解锁 PIN"]','0000');__testClickText('解锁',document.getElementById('journalLockScreen'));return true;
            """, 10000);
        await("Wrong PIN rejection", "document.getElementById('journalLockScreen').textContent.includes('验证失败')", 30000);
        assertTrue((Boolean) evaluate("document.documentElement.classList.contains('journal-locked')"));
        runJs("""
            __testInput('[aria-label="解锁 PIN"]','2468');__testClickText('解锁',document.getElementById('journalLockScreen'));return true;
            """, 10000);
        await("Correct PIN unlock", "!document.documentElement.classList.contains('journal-locked')", 30000);
        runJs("__testClickText('关闭隐私锁');return true;", 10000);
        await("Disable PIN verification", "Boolean(document.querySelector('[aria-label=当前PIN]'))", 10000);
        runJs("__testInput('[aria-label=当前PIN]','2468');__testClickText('验证并关闭');return true;", 10000);
        await("PIN disabled", "document.getElementById('journalLockState').textContent.includes('未启用')", 30000);
        scenario.onActivity(activity -> assertEquals(0, activity.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE));
    }

    @Test public void nativeEventsKeepZeroValuesAndLargeChoiceIds() throws Exception {
        runJs("""
            const doc=MobileDiary.getDoc(),E=ChronicleDiaryEvents;
            E.saveEventType(doc,{id:'native-sleep',eventType:{name:'合成睡眠',kind:'number',unit:'小时'}});
            E.saveEventType(doc,{id:'native-study',eventType:{name:'合成学习',kind:'choice',options:[{id:'9223372036854775807',label:'专注'},{id:'9223372036854775806',label:'一般'}]}});
            MobileDiary.persist();MobileJournalEvents.start('native-sleep');
            __testInput('#mobileEventFields [data-event-field=value]','0');
            __testAssert(document.getElementById('diaryContent').value==='','Event fixture must have no body');
            return true;
            """,10000);
        captureScreenshot("event-editor.png");
        runJs("document.getElementById('diarySaveBtn').click();return true;",10000);
        await("Native zero-value event persisted","(async()=>{const r=await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'});return Object.values(JSON.parse(r.value).diary.entries).some(e=>e.details?.recordKind==='event'&&e.details.event.value===0);})()",10000);
        runJs("""
            const E=ChronicleDiaryEvents,doc=MobileDiary.getDoc();
            __testAssert(E.listEvents(doc).length===1,'Event was lost or type entries leaked');
            const first=E.listEvents(doc)[0];MobileDiary.openEditor(first.id);__testInput('#mobileEventFields [data-event-field=value]','7.5');
            CalendarSyncModel.saveDiaryEntry(doc,{...first,id:first.id,details:{...first.details,device:{name:'合成远端设备',platform:'Android'}}});MobileDiary.persist();
            document.getElementById('diarySaveBtn').click();
            const saved=E.listEvents(MobileDiary.getDoc())[0];__testAssert(saved.details.event.value===7.5&&saved.details.device.name==='合成远端设备','Event editor overwrote a concurrent field');
            MobileJournalEvents.start('native-study');const choice=document.querySelector('#mobileEventFields input[value="9223372036854775807"]');choice.checked=true;choice.dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('diarySaveBtn').click();
            __testAssert(E.listEvents(MobileDiary.getDoc()).some(e=>e.details.event.optionIds?.[0]==='9223372036854775807'),'Large event choice id changed');
            MobileJournalEvents.start('native-sleep');__testInput('#mobileEventFields [data-event-field=value]','-');return true;
            """,10000);
        await("Half-filled event draft","Boolean(JSON.parse(localStorage.getItem('chronicle.draft.event.native-sleep')||'null')?.editing?.details?.event?.rawDraft?.value==='-')",10000);
        runJs("""
            document.getElementById('diaryCancelBtn').click();__testAssert(!localStorage.getItem('chronicle.draft.event.native-sleep'),'Cancel kept an unwanted event draft');
            MobileChronicle.switchPane('diary');__testAssert(document.querySelectorAll('#diaryList .diary-card').length===0,'New user should see diary records only');document.querySelector('#mobileRecordToolbar [data-record-kind=event]').click();__testAssert(document.querySelectorAll('#diaryList .diary-card').length===2,'Unexpected journal card count '+document.querySelectorAll('#diaryList .diary-card').length+' kinds '+JSON.stringify(CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).map(e=>[e.id,e.details?.recordKind])));
            __testAssert(document.getElementById('mobileRecordCounts').textContent==='0 篇日记 · 2 条事件','Diary/event count mixed');
            MobileChronicle.switchPane('review');MobileJournalReview.show('event-stats');return true;
            """,10000);
        captureScreenshot("event-statistics.png");
    }

    @Test public void nativeInlineImageAndSQLiteReadStayLocal() throws Exception {
        runJs("""
            __testAssert(typeof ChronicleDiaryTimestampImport.parseFiles==='function','Timestamp import adapter not loaded');
            const SQL=await ChronicleDiarySQLite.load(),db=new SQL.Database();db.run('CREATE TABLE synthetic (id INTEGER); INSERT INTO synthetic VALUES (9223372036854775807)');
            __testAssert(db.exec('SELECT CAST(id AS TEXT) FROM synthetic')[0].values[0][0]==='9223372036854775807','Native SQLite integer lost precision');db.close();
            MobileChronicle.switchPane('diary');MobileDiary.openEditor(null);
            // 图片直接插在正文光标处（纯文本日记保持纯文本），同时自动加入附件；“附件与工具”不再重复列出。
            __testInput('#diaryContent','图片前\\n图片后');const area=document.getElementById('diaryContent');area.focus();area.setSelectionRange(3,3);
            const canvas=document.createElement('canvas');canvas.width=80;canvas.height=48;const paint=canvas.getContext('2d');paint.fillStyle='#447c6c';paint.fillRect(0,0,80,48);
            const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png')),file=new File([blob],'合成内嵌图.png',{type:'image/png'});await MobileJournalFeatures.addFiles([file,file]);
            __testAssert(document.getElementById('journalAttachmentCount').textContent==='0','Images inserted in the body must not be listed again as attachments');
            __testAssert(!document.getElementById('diaryAttachmentsDetails').open,'Adding media must not force open the attachment group');
            const tokens=area.value.match(/!\\[\\]\\(chronicle-asset:img_[a-f0-9]+\\)/g)||[];
            __testAssert(tokens.length===2&&new Set(tokens).size===1,'Both copies must be inserted into the body');
            __testAssert(area.value.indexOf('图片前')<area.value.indexOf('chronicle-asset:')&&area.value.lastIndexOf('chronicle-asset:')<area.value.indexOf('图片后'),'Inline image inserted at wrong position');
            __testAssert(document.getElementById('journalFormat').value==='plain','A plain diary must stay plain when an image is inserted');
            return true;
            """,45000);
        await("Inline image loaded from native file URL","Boolean(document.querySelector('#diaryFlow .memo-flow-image img')?.naturalWidth===80)",10000);
        captureScreenshot("inline-image.png");
        runJs("document.getElementById('diarySaveBtn').click();return true;",10000);
        await("Saved image shown once in the diary list","Boolean(document.querySelector('#diaryList .diary-card-images img')?.naturalWidth===80&&!document.querySelector('#diaryList .chronicle-inline-asset'))",10000);
    }

    /** 真实手指拖动：按下后分 12 步移到终点再松手（坐标是页面里的 CSS 像素，points 里要带 width）。 */
    private void dragFinger(JSONObject points,String x1,String y1,String x2,String y2) {
        float[] from=screenPoint(points,x1,y1),to=screenPoint(points,x2,y2);long pressed=SystemClock.uptimeMillis();
        sendFinger(pressed,pressed,android.view.MotionEvent.ACTION_DOWN,from[0],from[1]);
        try{for(int step=1;step<=12;step++){SystemClock.sleep(16);sendFinger(pressed,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_MOVE,from[0]+(to[0]-from[0])*step/12,from[1]+(to[1]-from[1])*step/12);}}
        finally{sendFinger(pressed,SystemClock.uptimeMillis(),android.view.MotionEvent.ACTION_UP,to[0],to[1]);}
    }

    // 0.2.0：图片编辑。日记正文的图片上点“编辑图片”→ 整屏编辑器；返回键只关编辑器；真实手指点“向右旋转”、拖下边裁掉一半、点“完成”：
    // 正文里只把这一张换成新图片（宽高互换、方向和裁剪都对），原图文件还在。图片的读写走手机上真实的文件存储。
    @Test public void nativeImageEditorRotatesAndCropsInlineImage() throws Exception {
        runJs("""
            MobileChronicle.switchPane('diary');MobileDiary.openEditor(null);
            __testInput('#diaryContent','图片前\\n图片后');const area=document.getElementById('diaryContent');area.focus();area.setSelectionRange(3,3);
            // 四个象限颜色不同的合成图（80×48）：左上红、右上绿、左下蓝、右下黄。
            const canvas=document.createElement('canvas');canvas.width=80;canvas.height=48;const paint=canvas.getContext('2d');
            [['#ff0000',0,0],['#00ff00',40,0],['#0000ff',0,24],['#ffff00',40,24]].forEach(([color,x,y])=>{paint.fillStyle=color;paint.fillRect(x,y,40,24);});
            const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));await MobileJournalFeatures.addFiles([new File([blob],'合成四色图.png',{type:'image/png'})]);
            for(let i=0;i<120&&document.querySelector('#diaryFlow .memo-flow-image img')?.naturalWidth!==80;i++)await new Promise(resolve=>setTimeout(resolve,50));
            const figure=document.querySelector('#diaryFlow .memo-flow-image');__testAssert(figure?.querySelector('img')?.naturalWidth===80,'Synthetic image did not load in the editor');
            window.__editOldId=/chronicle-asset:(img_[a-f0-9]+)/.exec(area.value)[1];window.__editBody=area.value;
            const labels=[...figure.querySelectorAll('.memo-flow-tool')].map(tool=>tool.getAttribute('aria-label')).join('|');
            __testAssert(labels==='在图片上方加一行|图片上移|图片下移|在图片下方加一行|编辑图片|删除图片','Image toolbar buttons are wrong: '+labels);
            const bar=figure.querySelector('.memo-flow-tools').getBoundingClientRect(),box=figure.getBoundingClientRect();
            __testAssert(bar.left>=box.left-0.5&&bar.right<=box.right+0.5&&bar.right<=innerWidth+0.5,'Image toolbar overflows the image or the screen: '+JSON.stringify([bar.left,bar.right,box.left,box.right,innerWidth]));
            document.activeElement?.blur?.();figure.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            const r=figure.querySelector('.memo-flow-edit').getBoundingClientRect();__testAssert(r.width>=35.5&&r.height>=35.5,'Edit button too small: '+r.width+'x'+r.height);return true;
            """,45000);
        // 键盘收起、页面停稳之后再量按钮的位置，用真实手指去点。
        hideSyntheticKeyboard();SystemClock.sleep(500);
        JSONObject edit=runJs("const figure=document.querySelector('#diaryFlow .memo-flow-image');figure.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const r=figure.querySelector('.memo-flow-edit').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};",10000);
        tapPoint(edit);
        await("Tapping 编辑图片 opens the image editor with the picture loaded","Boolean(document.querySelector('dialog.image-editor[open] .image-editor-view:not([hidden])'))&&document.querySelector('dialog.image-editor').dataset.width==='80'&&document.querySelector('dialog.image-editor').dataset.height==='48'",15000);
        runJs("""
            const editor=document.querySelector('dialog.image-editor'),rect=selector=>editor.querySelector(selector).getBoundingClientRect();
            __testAssert(editor.classList.contains('is-mobile')&&editor.matches(':modal'),'Phone must use the full-screen editor on top of everything');
            const panel=rect('.image-editor-panel'),done=rect('.image-editor-done'),cancel=rect('.image-editor-cancel'),stage=rect('.image-editor-stage'),view=rect('.image-editor-view'),handle=rect('.image-editor-handle[data-handle=se]');
            __testAssert(panel.width>=innerWidth-1&&panel.height>=innerHeight-1&&document.documentElement.scrollWidth<=innerWidth+1,'Image editor must fill the screen without overflow');
            __testAssert(done.top>=stage.bottom-1&&done.bottom<=innerHeight+1&&cancel.bottom<=innerHeight+1&&done.height>=43.5&&cancel.height>=43.5,'Done / Cancel must sit below the picture, inside the screen, and be large enough');
            __testAssert(handle.width>=39.5&&handle.height>=39.5&&view.left>=24&&view.right<=innerWidth-24,'Crop handles must be easy to hit and away from the screen edges');
            return true;
            """,10000);
        captureScreenshot("image-editor.png");
        // 返回键：只关图片编辑；日记编辑器还开着，正文没变。
        instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
        await("Back closes only the image editor","!document.querySelector('dialog.image-editor')&&MobileDiary.isEditing()&&document.getElementById('diaryContent').value===window.__editBody",10000);
        SystemClock.sleep(500);
        JSONObject reopen=runJs("const figure=document.querySelector('#diaryFlow .memo-flow-image');figure.scrollIntoView({block:'center'});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));const r=figure.querySelector('.memo-flow-edit').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};",10000);
        tapPoint(reopen);
        await("Second tap reopens the image editor","Boolean(document.querySelector('dialog.image-editor[open] .image-editor-view:not([hidden])'))",15000);
        JSONObject rotate=runJs("const r=document.querySelector('dialog.image-editor .image-editor-actions .image-editor-tool:nth-child(2)').getBoundingClientRect();__testAssert(r.height>=43.5,'Rotate button too small: '+r.height);return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};",10000);
        tapPoint(rotate);
        await("A real tap on 向右旋转 turns the picture","document.querySelector('dialog.image-editor')?.dataset.width==='48'&&document.querySelector('dialog.image-editor')?.dataset.height==='80'&&document.querySelector('dialog.image-editor')?.dataset.turns==='1'",10000);
        // 手指按住下边中间的拖柄往上拖半个框高：只留上半部分。
        JSONObject drag=runJs("""
            window.__editPointers=[];document.addEventListener('pointerdown',event=>window.__editPointers.push(event.pointerType),{capture:true,once:true});
            const editor=document.querySelector('dialog.image-editor'),crop=editor.querySelector('.image-editor-crop').getBoundingClientRect(),h=editor.querySelector('.image-editor-handle[data-handle=s]').getBoundingClientRect();
            return{x:h.left+h.width/2,y:h.top+h.height/2,x2:h.left+h.width/2,y2:h.top+h.height/2-crop.height/2,width:innerWidth};
            """,10000);
        dragFinger(drag,"x","y","x2","y2");
        await("Dragging the bottom handle with a real finger crops the picture","window.__editPointers.join()==='touch'&&document.querySelector('dialog.image-editor')?.dataset.width==='48'&&Math.abs(Number(document.querySelector('dialog.image-editor')?.dataset.height)-40)<=3&&!document.querySelector('.image-editor-crop').classList.contains('is-dragging')",10000);
        captureScreenshot("image-editor-cropped.png");
        JSONObject done=runJs("const r=document.querySelector('dialog.image-editor .image-editor-done').getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth};",10000);
        tapPoint(done);
        await("Done saves the edited picture into the diary body","!document.querySelector('dialog.image-editor')&&!document.getElementById('diaryContent').value.includes(window.__editOldId)&&document.querySelector('#diaryFlow .memo-flow-image img')?.naturalWidth===48",20000);
        runJs("""
            const area=document.getElementById('diaryContent'),id=/chronicle-asset:(img_[a-f0-9]+)/.exec(area.value)[1],media=MobileDiary.getMedia();
            __testAssert(id!==window.__editOldId&&area.value==='图片前\\n![](chronicle-asset:'+id+')\\n图片后','Only this image token may change: '+area.value);
            __testAssert(Boolean(await media.readFile(media.fileName(window.__editOldId))),'The original image file must be kept');
            const bytes=await media.readFile(media.fileName(id)),bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
            __testAssert(bytes[0]===0x89&&bitmap.width===48&&Math.abs(bitmap.height-40)<=3,'Edited image has the wrong format or size: '+bitmap.width+'x'+bitmap.height);
            const c=document.createElement('canvas');c.width=bitmap.width;c.height=bitmap.height;const g=c.getContext('2d');g.drawImage(bitmap,0,0);
            const at=(fx,fy)=>[...g.getImageData(Math.floor(bitmap.width*fx),Math.floor(bitmap.height*fy),1,1).data].slice(0,3),left=at(.25,.5),right=at(.75,.5);
            // 向右转之后，原来的左下（蓝）到了左上、左上（红）到了右上；裁掉下半部分后只剩这两块。
            __testAssert(left[2]>200&&left[0]<60&&left[1]<60&&right[0]>200&&right[1]<60&&right[2]<60,'Rotated and cropped pixels are wrong: '+left+' / '+right);
            document.getElementById('diaryCancelBtn').click();__testAssert(!MobileDiary.isEditing(),'Cancel must close the diary editor');return true;
            """,20000);
    }

    @Test public void nativeOldDiaryImagesConvertAndPersist() throws Exception {
        // 旧写法日记（为插图改成 Markdown、图片只挂在附件里）换成正文插图；写进原生数据库，旧版本进编辑历史，再跑不再改。
        runJs("""
            const canvas=document.createElement('canvas');canvas.width=64;canvas.height=40;const paint=canvas.getContext('2d');paint.fillStyle='#7c4466';paint.fillRect(0,0,64,40);
            const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png')),asset=await MobileDiary.getMedia().addImage(new File([blob],'合成旧图.png',{type:'image/png'}));
            const doc=MobileDiary.getDoc(),token='![](chronicle-asset:'+asset.id+')',image={id:asset.id,kind:'image',mime:'image/png',name:'合成旧图.png',size:blob.size};
            CalendarSyncModel.saveDiaryEntry(doc,{id:'native-old-md',date:'2025-10-1',title:'合成旧Markdown插图',content:'合成首战\\n\\n'+token+'\\n\\n',images:[asset.id],attachments:[image],tags:[],details:{...ChronicleDiaryNative.createDetails({now:Date.parse('2025-10-01T09:00:00+08:00')}),format:'markdown'}});
            CalendarSyncModel.saveDiaryEntry(doc,{id:'native-old-loose',date:'2025-10-1',title:'合成旧附件图片',content:'合成导入正文',images:[asset.id],attachments:[image],tags:[],details:ChronicleDiaryNative.createDetails({now:Date.parse('2025-10-01T10:00:00+08:00')})});
            MobileDiary.persist();
            __testAssert(MobileDiary.convertOldImages()===2,'Old-style diaries were not converted');
            __testAssert(MobileDiary.convertOldImages()===0,'Conversion must not repeat');
            window.__oldImageToken=token;return true;
            """,30000);
        await("Converted diaries persisted in the native database", "(async()=>{const r=await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'});if(!r.value)return false;const doc=JSON.parse(r.value),N=ChronicleDiaryNative,M=CalendarSyncModel,t=window.__oldImageToken;const md=doc.diary.entries['native-old-md'],loose=doc.diary.entries['native-old-loose'];return Boolean(md&&loose&&N.visibleBody(md.content)==='合成首战\\n'+t&&N.detailsForEntry(md).format==='plain'&&N.visibleBody(loose.content)==='合成导入正文\\n'+t&&M.listDiaryRevisions(doc,'native-old-md').length===1&&M.listDiaryRevisions(doc,'native-old-loose').length===1);})()", 15000);
        runJs("MobileChronicle.switchPane('diary');MobileDiary.openEditor('native-old-md');return true;",10000);
        await("Converted diary opens as plain text with the image in the body","Boolean(document.querySelector('#diaryFlow .memo-flow-image img')?.naturalWidth===64&&document.getElementById('journalFormat').value==='plain'&&document.querySelectorAll('#diaryImages .diary-image-box').length===0)",10000);
        runJs("document.getElementById('diaryCancelBtn').click();return true;",10000);
    }

    @Test public void todoScopeControlsDisplayAndCreationSafely() throws Exception {
        runJs("""
            MobileChronicle.switchPane('todo');
            __testAssert(document.getElementById('todoTableFilter').value==='a','Default todo scope must be current calendar');
            __testAssert(document.querySelectorAll('#todoList .todo-source').length===0 && document.getElementById('todoTargetLabel').hidden,'Single calendar repeated its source/target');
            __testInput('#todoInput','合成范围切换草稿');__testInput('#todoDueDate','2026-10-07');__testInput('#todoTableFilter','b');
            __testAssert(MobileChronicle.getCurrentTableId()==='b','Specific todo calendar did not change current calendar');
            __testAssert(document.getElementById('todoInput').value==='合成范围切换草稿'&&document.getElementById('todoDueDate').value==='2026-10-07','Scope change discarded input');
            return true;
            """,10000);
        captureScreenshot("todo-single-calendar.png");
        runJs("""
            __testInput('#todoTableFilter','');__testAssert(MobileChronicle.getCurrentTableId()==='b','All-calendar scope changed current calendar');
            __testAssert(!document.getElementById('todoTargetLabel').hidden&&document.getElementById('todoTargetTable').value==='b','All-calendar target did not default to current');
            __testAssert(document.querySelectorAll('#todoList .todo-source').length===2,'All-calendar rows lost source labels');
            MobileChronicle.switchTable('a');__testAssert(document.getElementById('todoTargetTable').value==='b','All-calendar draft target followed a different global calendar');MobileChronicle.switchTable('b');
            __testInput('#todoTargetTable','a');__testAssert(MobileChronicle.getCurrentTableId()==='b','Creation target changed global calendar');return true;
            """,10000);
        captureScreenshot("todo-all-calendars.png");
        runJs("""
            document.getElementById('todoAddBtn').click();
            __testAssert(MobileChronicle.getTables().a.todoData['2026-10-7'][0].text==='合成范围切换草稿','Todo was written to wrong calendar');
            __testInput('#todoInput','合成失效目标草稿');MobileChronicle.getTables().a.archived=true;MobileChronicle.saveTables();
            __testAssert(document.getElementById('todoAddBtn').disabled&&document.getElementById('todoInput').value==='合成失效目标草稿','Archived destination did not preserve and block draft');
            document.getElementById('todoInput').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
            __testAssert(!MobileChronicle.getTables().b.todoData['2026-10-7'],'Enter silently retargeted an invalid draft');
            __testInput('#todoTargetTable','b');document.getElementById('todoAddBtn').click();
            __testAssert(MobileChronicle.getTables().b.todoData['2026-10-7'][0].text==='合成失效目标草稿','Explicit retarget did not save draft');
            return true;
            """,10000);
    }

    @Test public void unifiedSettingsMenuPreservesUnsavedSyncInputs() throws Exception {
        runJs("window.__expectedPackageVersion="+JSONObject.quote(BuildConfig.VERSION_NAME)+";return true;",10000);
        runJs("""
            const device=await Capacitor.Plugins.JournalContext.getDevice();
            __testAssert(device.appVersion===window.__expectedPackageVersion,'Native device version differs from the installed package');
            MobileChronicle.switchPane('diary');
            __testAssert(!document.querySelector('#paneDiary .journal-local-settings'),'Journal still has a separate settings surface');
            MobileChronicle.switchPane('review');
            __testAssert(!document.querySelector('#mobileReviewContent #journalDataTools'),'Backup controls remain duplicated in review');
            window.__settingsBefore=(await Capacitor.Plugins.CalendarWidget.readSyncState()).syncConfig;
            document.getElementById('settingsBtn').click();
            const tabs=[...document.querySelectorAll('#settingsMenuTabs [role=tab]')];
            __testAssert(tabs.length===6,'Expected exactly six unified settings sections');
            for(const section of ['general','appearance','record','privacy','data','sync']){
                const tab=tabs.find(node=>node.dataset.settingsSection===section);
                __testAssert(Boolean(tab),'Missing settings tab '+section);tab.click();
                __testAssert(MobileSettingsMenu.currentSection()===section,'Wrong settings section selected');
                __testAssert(document.querySelectorAll('#settingsMenuTabs [aria-selected=true]').length===1,'Multiple settings tabs selected');
                for(const panel of document.querySelectorAll('[data-settings-panel]'))__testAssert(panel.hidden===(panel.dataset.settingsPanel!==section),'Section visibility mismatch '+section);
                const panel=document.getElementById('settingsPanel-'+section).getBoundingClientRect(),sheet=document.getElementById('settingsSheet').getBoundingClientRect();
                __testAssert(panel.left-sheet.left>=18&&sheet.right-panel.right>=18,'Settings gutter is too narrow: '+section);
                __testAssert(document.getElementById('settingsHost').scrollTop===0,'Switching sections must reveal first field: '+section);
                document.getElementById('settingsHost').scrollTop=9999;
            }
            __testAssert(document.getElementById('cfgEnabled').checked===false,'Synthetic sync must stay disabled');
            __testInput('#cfgFolder','合成未保存目录');__testInput('#cfgSyncPreset','custom');__testInput('#cfgInterval','45');
            for(const section of ['appearance','record','privacy','data','general','sync'])MobileSettingsMenu.showSection(section);
            __testAssert(document.getElementById('cfgFolder').value==='合成未保存目录'&&document.getElementById('cfgInterval').value==='45'&&document.getElementById('cfgSyncPreset').value==='custom','Section switches lost unsaved sync form');
            document.getElementById('settingsCloseBtn').click();
            __testAssert(!document.getElementById('settingsMask').classList.contains('show'),'Settings did not close');
            document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('sync');
            __testAssert(document.getElementById('cfgFolder').value==='合成未保存目录'&&document.getElementById('cfgInterval').value==='45','Close/reopen discarded unsaved sync input');
            const remote=structuredClone(MobileChronicle.snapshotDoc());CalendarSyncModel.saveDiaryEntry(remote,{id:'menu-remote-synthetic',date:'2026-10-2',title:'合成菜单刷新',content:'菜单打开期间的合成同步记录'});MobileChronicle.restoreDoc(remote);
            __testAssert(document.getElementById('cfgFolder').value==='合成未保存目录'&&document.getElementById('cfgInterval').value==='45','Incoming document update discarded unsaved sync input');
            __testAssert((await Capacitor.Plugins.CalendarWidget.readSyncState()).syncConfig===window.__settingsBefore,'Unsubmitted settings were written to native Preferences');
            return true;
            """,15000);
        captureScreenshot("settings-sync-unsaved.png");
        runJs("""
            MobileSettingsMenu.showSection('data');
            const tools=document.getElementById('journalDataTools');
            __testAssert(document.querySelectorAll('#journalDataTools').length===1&&tools.closest('[data-settings-panel]')?.dataset.settingsPanel==='data','Backup tools must exist once, in the Data section');
            const backups=[...document.querySelectorAll('button')].filter(button=>button.textContent.trim()==='完整备份（含原件）');
            __testAssert(backups.length===1&&tools.contains(backups[0]),'Complete-backup action is duplicated or outside Data');
            return true;
            """,10000);
        captureScreenshot("settings-data.png");
        runJs("""
            document.getElementById('settingsCloseBtn').click();MobileChronicle.switchPane('diary');MobileChronicle.switchPane('review');
            document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('data');
            __testAssert(document.querySelectorAll('#journalDataTools').length===1,'Workspace navigation duplicated Data controls');
            document.getElementById('settingsCloseBtn').click();
            __testAssert((await Capacitor.Plugins.CalendarWidget.readSyncState()).syncConfig===window.__settingsBefore,'Closing the unified menu saved unsubmitted sync configuration');
            return true;
            """,10000);
    }

    @Test public void compactSyncOverviewKeepsDiagnosticsSecondaryAndRetainsUnsavedConnection() throws Exception {
        runJs("""
            window.__compactSyncConfig=(await Capacitor.Plugins.CalendarWidget.readSyncState()).syncConfig;
            document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('sync');
            await ChronicleSyncOverview.refresh();
            const overview=document.getElementById('syncOverview'),folds=['syncConnectionFold','syncTrafficFold','syncDiagnosticsFold'];
            __testAssert(overview.getBoundingClientRect().height>100,'Sync overview is not visible');
            for(const id of folds)__testAssert(!document.getElementById(id).open,'Advanced sync fields should start collapsed: '+id);
            __testAssert(document.getElementById('syncConnectionFold').contains(document.getElementById('cfgUser')),'Connection editor is outside secondary settings');
            __testAssert(document.getElementById('syncTrafficFold').contains(document.getElementById('syncTrafficPanel')),'Historic quota is outside secondary details');
            __testAssert(!overview.textContent.includes('四舍五入')&&!overview.textContent.includes('800 MB'),'Overview exposes diagnostic or budget prose');
            __testAssert(document.documentElement.scrollWidth<=innerWidth+1,'Sync overview overflows phone width');
            document.getElementById('syncAllNow').click();
            __testAssert(document.getElementById('syncConnectionFold').open,'Unconfigured sync action must open connection settings');
            __testInput('#cfgFolder','合成未提交连接');document.getElementById('syncConnectionFold').open=false;
            await ChronicleSyncOverview.refresh();
            __testAssert(document.getElementById('cfgFolder').value==='合成未提交连接','Auto refresh overwrote unsubmitted connection input');
            __testAssert((await Capacitor.Plugins.CalendarWidget.readSyncState()).syncConfig===__compactSyncConfig,'Viewing status saved unsubmitted connection settings');
            return true;
            """,15000);
        captureScreenshot("settings-sync-compact.png");
        runJs("""
            const fold=document.getElementById('syncTrafficFold'),panel=document.getElementById('syncTrafficPanel'),quotaBox=document.querySelector('#syncOverview [data-sync-quota]').parentElement;
            // 这个测试的服务器是本机回环地址，不是坚果云：坚果云的额度、清零时间和“流量与额度”分页都不显示。
            __testAssert(fold.hidden&&quotaBox.hidden&&document.querySelector('#syncOverview .sync-overview-label').textContent==='累计上传（本机）','Nutstore quota shown for a non-Nutstore server');
            // 以下检查坚果云时的显示：只换显示用的服务器地址，不保存设置、不联网。
            const savedConfig=JSON.parse(__compactSyncConfig);ChronicleTrafficSettings.configure({...savedConfig,baseUrl:'https://dav.jianguoyun.com/dav'});await ChronicleTrafficSettings.render();
            __testAssert(!fold.hidden&&!quotaBox.hidden,'Nutstore quota hidden while syncing to Nutstore');fold.open=true;
            // 套餐与清零周期写死在 shared/sync-plan.js（免费版：上传 1 GB、下载 3 GB、每月 3 日 0:00 清零），不再让用户手填。
            const plain=node=>node.textContent.replace(/\\s/g,' ');
            __testAssert(panel.querySelector('[data-traffic-plan]').textContent===ChronicleSyncPlan.PLAN.name&&ChronicleSyncPlan.PLAN.name==='免费版','Fixed plan is not shown');
            __testAssert(plain(panel.querySelector('[data-traffic-quota]'))==='每月上传 1 GB · 下载 3 GB · 每月 3 日 0:00 清零','Fixed quota and reset rule are not shown: '+plain(panel.querySelector('[data-traffic-quota]')));
            __testAssert(!panel.querySelector('[data-traffic-plan-input],[data-traffic-plan-confirmed],[data-traffic-reset-input],[data-traffic-upload-limit-input],[data-traffic-download-limit-input]'),'Plan, limits and reset date must not be hand-entered any more');
            const record=panel.querySelector('details.traffic-record');
            __testAssert(record&&!record.open&&panel.querySelectorAll('input,select,textarea').length===2&&record.querySelector('[data-traffic-upload-used-input]')&&record.querySelector('[data-traffic-download-used-input]'),'Only the two optional web readings may remain, collapsed by default');
            const overview=document.getElementById('syncOverview'),range=ChronicleSyncPlan.cycle(Date.now());
            __testAssert(overview.querySelector('[data-sync-quota]').textContent===ChronicleSyncPlan.countdown(Date.now())&&overview.querySelector('[data-sync-quota]').textContent.length>1&&overview.querySelector('[data-sync-quota]').nextElementSibling.textContent===ChronicleSyncPlan.monthDay(range.end)+' 0:00 清零','Overview does not show the built-in reset countdown');
            fold.open=false;document.getElementById('syncDiagnosticsFold').open=true;
            __testAssert(document.querySelectorAll('.sync-module-row').length===3,'Detailed status must include each sync source');
            ChronicleTrafficSettings.configure(savedConfig);
            __testAssert((await Capacitor.Plugins.CalendarWidget.readSyncState()).syncConfig===__compactSyncConfig,'Checking the Nutstore display changed saved settings');
            document.getElementById('settingsCloseBtn').click();return true;
            """,10000);
    }

    @Test public void paginatedJournalAndActualWebWorkerReconciliation() throws Exception {
        JSONObject result=runJs("""
            const model=CalendarSyncModel,doc=MobileDiary.getDoc();
            for(let i=0;i<130;i++)model.saveDiaryEntry(doc,{id:'native-page-'+i,date:'2026-10-2',title:'合成分页-'+String(i).padStart(3,'0'),content:'原生分页合成正文 '+i,images:[],tags:[]});
            MobileDiary.persist();MobileChronicle.switchPane('diary');
            const host=document.getElementById('diaryList'),count=()=>host.querySelectorAll('.diary-card').length;
            __testAssert(count()===40,'First page must render 40 records');
            __testAssert(document.getElementById('mobileRecordCounts').textContent.includes('130 篇日记'),'Count is limited to the rendered page');
            window.__nativePaginationNeedle=model.listDiaryEntries(MobileDiary.getDoc()).at(-1).title;
            __testAssert(![...host.querySelectorAll('.diary-card')].some(card=>card.textContent.includes(window.__nativePaginationNeedle)),'Search fixture must start outside the rendered page');
            await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            __testAssert(host.scrollHeight>host.clientHeight,'Pagination fixture must really scroll');host.scrollTop=120;const before=host.scrollTop;
            __testAssert(before>0,'Scroll preservation test needs a nonzero position');
            document.getElementById('diaryLoadMoreBtn').click();
            __testAssert(count()===80,'Load more must add 40 records');
            __testAssert(Math.abs(host.scrollTop-before)<1,'Load more reset the existing scroll position');
            __testAssert(typeof Worker==='function'&&typeof CalendarSyncWorker?.create==='function','Native WebView lacks the real Web Worker runtime');
            const local=structuredClone(await MobileChronicle.flushLocal()),remote=model.createEmptyDoc();
            const expectedTables=model.normalizeDoc(local).tables,expectedTableIds=Object.keys(expectedTables).sort();
            __testAssert(expectedTableIds.length>0,'Worker fixture must materialize legacy calendar state before reconciliation');
            model.saveDiaryEntry(remote,{id:'native-worker-incoming',date:'2026-10-2',title:'Worker 合成新记录',content:'由真正 Web Worker 合并，原记录必须保留',images:[],tags:[]});
            const worker=CalendarSyncWorker.create({idleMs:60000});let merged;
            try{
                const job=worker.reconcile({localDocs:[local],remoteDocs:[remote],remoteNames:['device-synthetic-peer.json'],deviceId:'isolated-android-instrumentation',purgeTombstones:false});
                __testAssert(worker.isRunning()&&worker.pending()===1,'Reconciliation fell back to the main thread');
                merged=await job;
                __testAssert(worker.isRunning()&&worker.pending()===0,'Worker response did not resolve its pending request');
                __testAssert(model.listDiaryEntries(merged.doc).length===131&&merged.doc.diary.entries['native-worker-incoming'],'Worker merge lost local or remote records');
                __testAssert(JSON.stringify(Object.keys(merged.doc.tables).sort())===JSON.stringify(expectedTableIds),'Worker merge changed the materialized calendar IDs');
                for(const id of expectedTableIds)__testAssert(model.stableStringify(merged.doc.tables[id])===model.stableStringify(expectedTables[id]),'Worker merge changed complete canonical table data: '+id);
                __testAssert(/^[a-f0-9]{64}$/.test(merged.fingerprint)&&merged.sectionFingerprints.diary&&merged.remoteFingerprints['device-synthetic-peer.json'],'Worker SHA-256 reconciliation result incomplete');
                __testAssert(JSON.parse(merged.serializedDoc).diary.entries['native-worker-incoming']&&JSON.parse(merged.payload).deviceId==='isolated-android-instrumentation','Worker serialization/payload mismatch');
            }finally{worker.dispose();}
            __testAssert(!worker.isRunning()&&worker.pending()===0,'Worker did not release resources on dispose');
            const anchor=[...host.querySelectorAll('.diary-card')].find(card=>card.getBoundingClientRect().bottom>host.getBoundingClientRect().top);
            const anchorId=anchor?.dataset.entryId,anchorTop=anchor?.getBoundingClientRect().top;
            __testAssert(Boolean(anchorId),'Incoming merge needs a visible journal anchor');
            MobileChronicle.restoreDoc(merged.doc);
            __testAssert(count()===80,'Incoming merge reset the expanded page limit');
            const restoredAnchor=host.querySelector('[data-entry-id="'+anchorId+'"]');
            __testAssert(restoredAnchor&&Math.abs(restoredAnchor.getBoundingClientRect().top-anchorTop)<1,'Incoming merge moved the journal the user was reading');
            __testAssert(document.getElementById('mobileRecordCounts').textContent.includes('131 篇日记'),'Incoming merge did not update the full record count');
            __testInput('#diarySearch',window.__nativePaginationNeedle);
            return {records:model.listDiaryEntries(MobileDiary.getDoc()).length,scroll:before};
            """,45000);
        assertEquals(131,result.getInt("records"));
        assertTrue(result.getDouble("scroll")>0);
        await("Search across unloaded records","document.querySelectorAll('#diaryList .diary-card').length===1&&document.getElementById('diaryList').textContent.includes(window.__nativePaginationNeedle)",10000);
        runJs("__testInput('#diarySearch','');return true;",10000);
        await("Search reset restores first page","document.querySelectorAll('#diaryList .diary-card').length===40&&document.getElementById('diaryList').scrollTop===0",10000);
        runJs("""
            const config=JSON.parse((await Capacitor.Plugins.CalendarWidget.readSyncState()).syncConfig);
            __testAssert(config.enabled===false&&config.username===''&&config.password==='','Worker test must not enable external synchronization');
            return true;
            """,10000);
    }

    @Test public void incrementalWorkerUploadsOnlyChangedRecordsAndRestoresAfterCompaction() throws Exception {
        JSONObject result=runJs("""
            const M=CalendarSyncModel,clone=v=>structuredClone(v),base=M.docFromLegacy({t:{name:'Synthetic archive',data:{'2026-10-8':{text:'Original',color:'blue',tags:[]}},todos:[],todoData:{}}},[],100);
            for(let i=0;i<250;i++)M.saveDiaryEntry(base,{id:'incremental-'+i,date:'2026-10-8',title:'Synthetic '+i,content:'x'.repeat(2000)});
            M.saveDiaryCategory(base,{id:'retired',name:'Delete barrier'});
            M.addCellMetadataSource(base,'t','2026-10-8',{sourceApp:'synthetic',sourceId:'original',importedAt:100,snapshot:{body:'Source archive must survive'}});
            const initial=M.normalizeDoc(base),original=JSON.stringify({doc:initial}),files=new Map([['device-legacy.json',{content:original,etag:'1',etagRaw:'"1"'}]]),uploads=[];
            let version=1,doc=clone(initial),revision=0,failPut=false;
            const dav={ensureFolder:async()=>{},list:async()=>[...files].map(([name,f])=>({name,etag:f.etag,etagRaw:f.etagRaw,size:new TextEncoder().encode(f.content).byteLength})),
                get:async(name,etag)=>{const f=files.get(name);return !f?{status:404}:f.etag===etag?{status:304,etag:f.etag,etagRaw:f.etagRaw}:{status:200,...f};},
                put:async(name,content,options)=>{if(failPut)throw new Error('Synthetic offline');__testAssert(options?.ifNoneMatch==='*','Immutable upload must be conditional');if(files.has(name)){const error=new Error('exists');error.status=412;throw error;}const etag=String(++version);files.set(name,{content,etag,etagRaw:'"'+etag+'"'});uploads.push({name,bytes:new TextEncoder().encode(content).byteLength});return {etag};},
                remove:async(name,options)=>{const f=files.get(name);if(!f)return true;__testAssert(options?.ifMatch===f.etagRaw,'Cleanup needs verified ETag');return files.delete(name);}};
            const worker=CalendarSyncWorker.create({idleMs:60000}),engines=[];
            function engine(id){const instance=CalendarSyncEngine.create({incremental:true,compactionThreshold:2,deviceId:id,webdav:dav,activeInterval:60000,idleInterval:60000,pushDebounceMs:60000,
                loadLocalDoc:()=>doc,getLocalRevision:()=>revision,applyLocalState:async meta=>{doc=meta.doc;await Capacitor.Plugins.CalendarWidget.writeSyncDocument({value:meta.serializedDoc});},
                reconcileAsync:r=>worker.reconcile(r),foldCloudAsync:r=>worker.foldCloud(r),verifyPublicationAsync:r=>worker.verifyPublication(r),checkpointAsync:r=>worker.checkpoint(r)});engines.push(instance);return instance;}
            try{
                const local=engine('native-delta');await local.start();__testAssert(local.status().state==='ok'&&uploads.length===0,'Known cloud must not be copied to a fresh device file');
                doc=clone(doc);doc.tables.t.days['2026-10-8']={...doc.tables.t.days['2026-10-8'],text:'Changed locally',updatedAt:M.nextTimestamp()};revision++;failPut=true;local.notifyLocalChange();await local.syncNow();
                __testAssert(local.status().state==='error'&&uploads.length===0&&local.status().lastTransfer===null,'Failed upload cannot acknowledge success');
                __testAssert(doc.tables.t.days['2026-10-8'].text==='Changed locally','Offline local edit lost');failPut=false;await local.syncNow();
                __testAssert(local.status().state==='ok'&&uploads.length===1&&uploads[0].bytes<1024,'One day edit resent the archive');
                __testAssert(CalendarSyncTransfer.describe(local.status().lastTransfer).includes('增量上传'),'Confirmed transfer UI missing');
                doc=clone(doc);doc.tables.t.days['2026-10-8']={deleted:true,updatedAt:M.nextTimestamp()};doc.diary.categories.retired={deleted:true,updatedAt:M.nextTimestamp()};revision++;local.notifyLocalChange();await local.syncNow();
                __testAssert(local.status().state==='ok','Second incremental sync failed');
                __testAssert([...files.keys()].some(name=>name.includes('-checkpoint-'))&&!([...files.keys()].some(name=>name.includes('-change-'))),'Covered change logs were not replaced by a verified checkpoint');
                __testAssert(files.get('device-legacy.json').content===original,'Legacy full backup was overwritten');
                const expected=M.stableStringify(doc),putsBefore=uploads.length;local.stop();doc=M.createEmptyDoc();revision++;
                const fresh=engine('native-cold');await fresh.start();
                __testAssert(fresh.status().state==='ok'&&M.stableStringify(doc)===expected,'Cold restore after compaction lost data');
                __testAssert(doc.tables.t.days['2026-10-8'].deleted&&doc.diary.categories.retired.deleted,'Old legacy backup resurrected deleted records');
                __testAssert(doc.calendarMetadata.t['2026-10-8'].sources[0].snapshot.body==='Source archive must survive','Original metadata Source lost');
                __testAssert(uploads.length===putsBefore,'Receiving another device data created a redundant echo upload');
                return {firstUploadBytes:uploads[0].bytes,archiveBytes:new TextEncoder().encode(original).byteLength,remainingFiles:files.size};
            }finally{for(const item of engines)item.stop();worker.dispose();}
            """,60000);
        assertTrue(result.getInt("firstUploadBytes")<1024);
        assertTrue(result.getInt("archiveBytes")>500000);
        assertEquals(2,result.getInt("remainingFiles"));
    }

    @Test public void documentsAreStoredAsRecordsAndSavingAnEntryWritesOnlyItsRow() throws Exception {
        // 夹具写在旧位置（偏好设置）：启动时原生层搬进数据库，界面随后在后台按规则拆成一条记录一行。
        await("Old-location fixture re-split into records", """
            (async()=>{const bridge=Capacitor.Plugins.CalendarWidget;for(const key of ['syncDoc','legacyData']){const info=await bridge.readRecords({key});if(!info.exists||JSON.parse(info.value).layout!==ChronicleRecordStore.LAYOUT_VERSION)return false;}return true;})()
            """, 15000);
        JSONObject result = runJs("""
            const bridge=Capacitor.Plugins.CalendarWidget,rowsOf=async key=>{const info=await bridge.readRecords({key});return JSON.parse(info.value);};
            for(const key of ['syncDoc','legacyData']){
                const info=await bridge.readRecords({key,pathOnly:true});
                __testAssert(info.exists===true&&typeof info.path==='string'&&info.value===undefined&&info.generation>0,'Path lookup returned content for '+key);
                const response=await fetch(Capacitor.convertFileSrc(info.path),{cache:'no-store'});
                __testAssert(response.ok,'WebView could not read the export file '+key);
                const direct=JSON.parse(await response.text()),full=await rowsOf(key);
                __testAssert(JSON.stringify(direct)===JSON.stringify(full)&&direct.generation===info.generation,'Export file differs from the plugin value for '+key);
                const whole=await bridge.readDocument({key});
                __testAssert(JSON.stringify(ChronicleRecordStore.fromDump(direct).value)===JSON.stringify(JSON.parse(whole.value)),'Native reassembly differs from the page for '+key);
                __testAssert((await Capacitor.Plugins.Preferences.get({key})).value==null,'Document was left in preferences: '+key);
            }
            __testAssert(!document.body.classList.contains('doc-loading'),'Startup lock was left on');
            __testAssert(Object.keys(MobileChronicle.getTables()).includes('a'),'Fixture stored in the old location did not load');
            // 存 30 篇日记，再只改其中一篇：库里只有那一行变，写入序号前进一次。
            const doc=MobileDiary.getDoc();for(let i=0;i<30;i++)CalendarSyncModel.saveDiaryEntry(doc,{id:'record-'+i,date:'2026-9-'+(1+i%28),content:'合成记录 '+i+' '+'x'.repeat(400)});
            MobileDiary.persist();await MobileChronicle.flushLocal();
            const before=await rowsOf('syncDoc');
            CalendarSyncModel.saveDiaryEntry(doc,{...doc.diary.entries['record-7'],id:'record-7',content:'只改这一篇'});
            MobileDiary.persist();await MobileChronicle.flushLocal();
            const after=await rowsOf('syncDoc'),old=new Map(before.records.map(([path,value])=>[JSON.stringify(path),JSON.stringify(value)]));
            const changed=after.records.filter(([path,value])=>old.get(JSON.stringify(path))!==JSON.stringify(value)).map(([path])=>path.join('/'));
            __testAssert(after.records.length===before.records.length&&changed.length===1&&changed[0]==='diary/entries/record-7','Unexpected rows changed: '+JSON.stringify(changed));
            __testAssert(JSON.stringify(after.root)===JSON.stringify(before.root)&&after.generation>before.generation,'Root or generation unexpected');
            __testAssert(after.records.map(([path])=>path.join('/')).join()===before.records.map(([path])=>path.join('/')).join(),'Row order changed');
            // 后台在界面不知情时写过库（这里用整份写入模拟）：界面下一次保存先被拒绝，重新读取后再写，库里最终与界面的文档一致。
            await bridge.writeSyncDocument({value:JSON.stringify({version:2,tables:{},diary:{entries:{'background-only':{content:'written behind the page',updatedAt:1}}}})});
            CalendarSyncModel.saveDiaryEntry(doc,{id:'after-stale',date:'2026-9-9',content:'后台写入之后保存'});
            MobileDiary.persist();await MobileChronicle.flushLocal();
            const final=JSON.parse((await bridge.readDocument({key:'syncDoc'})).value);
            __testAssert(final.diary.entries['after-stale']?.content==='后台写入之后保存'&&final.diary.entries['record-7']?.content==='只改这一篇'&&!('background-only' in final.diary.entries),'Stale write was not recovered as a full replacement');
            __testAssert(CalendarSyncModel.stableStringify(CalendarSyncModel.normalizeDoc(final))===CalendarSyncModel.stableStringify(CalendarSyncModel.normalizeDoc(JSON.parse(JSON.stringify(MobileDiary.getDoc())))),'Stored document differs from the page document');
            return {rows:after.records.length};
            """,30000);
        assertTrue(result.getInt("rows") >= 30);
        assertTrue(DocumentFixture.onDisk(context,"legacyData").contains("合成甲表"));
        assertEquals("旧位置的夹具留作备份文件", true, DocumentFiles.backup(context.getFilesDir(),"legacyData").isFile());
        assertFalse(context.getSharedPreferences("CapacitorStorage",Context.MODE_PRIVATE).contains("legacyData"));
    }

    @Test public void runtimeMigrationAtomicBatchAndBridgeDiskAcknowledgement() throws Exception {
        runJs("""
            await MobileChronicle.flushLocal();
            const canonical=CalendarSyncModel.stableStringify(MobileChronicle.snapshotDoc());
            await Capacitor.Plugins.CalendarWidget.writeSyncDocument({value:canonical});
            await Capacitor.Plugins.CalendarWidget.readSyncState();
            return true;
            """,10000);
        SharedPreferences main=context.getSharedPreferences("CapacitorStorage",Context.MODE_PRIVATE);
        SharedPreferences runtime=context.getSharedPreferences("chronicle_sync_runtime",Context.MODE_PRIVATE);
        String configBefore=new SyncStore(context).get("syncConfig");
        String legacyChanges="[{\"kind\":\"synthetic-legacy\",\"revision\":7}]";
        String pendingChanges="[{\"kind\":\"synthetic-pending\",\"revision\":8}]";
        StringBuilder padding=new StringBuilder(262144);
        for(int i=0;i<262144;i++)padding.append('x');
        assertFalse("Large documents live in files, not in preferences",main.contains("syncDoc"));
        assertFalse(main.contains("legacyData"));
        JSONObject canonical=new JSONObject(DocumentFixture.onDisk(context,"syncDoc"));
        canonical.put("instrumentationPadding",padding.toString());
        String largeDocument=canonical.toString();
        assertTrue(new SyncStore(context).commitValue("syncDoc",largeDocument));
        assertTrue(main.edit()
            .putString("syncConfig",configBefore)
            .putString("outside-runtime-synthetic","main-sentinel")
            .putString("pendingSyncTimestamp","700").putString("pendingLegacyChanges",legacyChanges)
            .putString("widgetRenderDay","2099-01-02").commit());
        assertTrue(runtime.edit().clear()
            .putString("outside-runtime-synthetic","runtime-sentinel").commit());

        SyncStore migrated=new SyncStore(context);
        assertTrue("Runtime migration marker missing",runtime.getBoolean("_migrated",false));
        assertEquals("700",migrated.get("pendingSyncTimestamp"));
        assertEquals(legacyChanges,migrated.get("pendingLegacyChanges"));
        assertEquals("2099-01-02",migrated.get("widgetRenderDay"));
        assertEquals("700",runtime.getString("pendingSyncTimestamp",null));
        assertEquals(legacyChanges,runtime.getString("pendingLegacyChanges",null));
        assertEquals("2099-01-02",readPreferenceStringOnDisk("chronicle_sync_runtime","widgetRenderDay"));
        assertFalse("Large canonical document must not migrate into runtime preferences",runtime.contains("syncDoc"));
        assertEquals(largeDocument,DocumentFixture.onDisk(context,"syncDoc"));
        assertFalse(main.contains("syncDoc"));
        assertTrue(runtime.edit().remove("widgetRenderDay").commit());
        assertEquals("After one-time migration, a missing small key must not re-read the legacy store","missing",
            new SyncStore(context).get("widgetRenderDay","missing"));

        JSONObject batch=new JSONObject().put("pendingSyncTimestamp","800").put("pendingLegacyChanges",pendingChanges);
        assertTrue("Atomic pending state disk commit failed",migrated.commitRuntimeValues(batch));
        SyncStore reopened=new SyncStore(context);
        assertEquals("800",reopened.get("pendingSyncTimestamp"));
        assertEquals(pendingChanges,reopened.get("pendingLegacyChanges"));
        assertEquals("800",readPreferenceStringOnDisk("chronicle_sync_runtime","pendingSyncTimestamp"));
        assertEquals(pendingChanges,readPreferenceStringOnDisk("chronicle_sync_runtime","pendingLegacyChanges"));
        assertEquals(largeDocument,DocumentFixture.onDisk(context,"syncDoc"));

        boolean rejected=false;
        try{
            migrated.commitRuntimeValues(new JSONObject().put("pendingSyncTimestamp","900").put("syncDoc","must-not-write")
                .put("outside-runtime-synthetic","must-not-write"));
        }catch(IllegalArgumentException expected){rejected=true;}
        assertTrue("Batch containing non-runtime keys must reject",rejected);
        assertEquals("Invalid batch partially updated the pending clock","800",new SyncStore(context).get("pendingSyncTimestamp"));
        assertEquals(pendingChanges,new SyncStore(context).get("pendingLegacyChanges"));
        assertEquals(largeDocument,DocumentFixture.onDisk(context,"syncDoc"));
        assertFalse(main.contains("syncDoc"));
        assertEquals("main-sentinel",main.getString("outside-runtime-synthetic",null));
        assertEquals("runtime-sentinel",runtime.getString("outside-runtime-synthetic",null));

        assertTrue(migrated.commitRuntimeValues(new JSONObject().put("pendingSyncTimestamp","0").put("pendingLegacyChanges","[]")));
        SyncStore cleared=new SyncStore(context);
        assertEquals("0",cleared.get("pendingSyncTimestamp"));
        assertEquals("[]",cleared.get("pendingLegacyChanges"));
        assertEquals("Cleared runtime state resurrected legacy pending data","0",readPreferenceStringOnDisk("chronicle_sync_runtime","pendingSyncTimestamp"));
        assertEquals("[]",readPreferenceStringOnDisk("chronicle_sync_runtime","pendingLegacyChanges"));

        runJs("""
            const bridge=Capacitor.Plugins.CalendarWidget;
            const changes=JSON.stringify([{kind:'synthetic-bridge',revision:10}]);
            await bridge.writeSyncStateBatch({values:{pendingSyncTimestamp:'1000',pendingLegacyChanges:changes}});
            const state=await bridge.readSyncState();
            __testAssert(state.pendingSyncTimestamp==='1000'&&state.pendingLegacyChanges===changes,'Bridge batch did not round trip the paired pending state');
            const config=JSON.parse(state.syncConfig);__testAssert(config.enabled===false&&config.username===''&&config.password==='','Bridge batch changed isolated sync configuration');
            return true;
            """,10000);
        assertEquals("1000",readPreferenceStringOnDisk("chronicle_sync_runtime","pendingSyncTimestamp"));
        assertEquals("[{\"kind\":\"synthetic-bridge\",\"revision\":10}]",readPreferenceStringOnDisk("chronicle_sync_runtime","pendingLegacyChanges"));
        assertEquals("Bridge runtime batch changed the large document",largeDocument,DocumentFixture.onDisk(context,"syncDoc"));

        JSONObject written=runJs("""
            const bridge=Capacitor.Plugins.CalendarWidget;
            const document=JSON.stringify({...MobileChronicle.snapshotDoc(),instrumentationDiskAck:'synthetic-native-disk-ack'});
            await bridge.writeSyncDocument({value:document});
            const stored=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;
            __testAssert(stored===document,'Canonical document bridge acknowledged a different value');
            await bridge.writeSyncStateBatch({values:{pendingSyncTimestamp:'0',pendingLegacyChanges:'[]'}});
            return {document};
            """,10000);
        assertEquals("Document bridge resolved before its value reached disk",written.getString("document"),DocumentFixture.onDisk(context,"syncDoc"));
        assertEquals(written.getString("document"),new SyncStore(context).get("syncDoc"));
        assertEquals("0",readPreferenceStringOnDisk("chronicle_sync_runtime","pendingSyncTimestamp"));
        assertEquals("[]",readPreferenceStringOnDisk("chronicle_sync_runtime","pendingLegacyChanges"));
        assertEquals(configBefore,new SyncStore(context).get("syncConfig"));
        assertEquals("main-sentinel",readPreferenceStringOnDisk("CapacitorStorage","outside-runtime-synthetic"));
        assertEquals("runtime-sentinel",readPreferenceStringOnDisk("chronicle_sync_runtime","outside-runtime-synthetic"));
    }

    /** Read only this guarded emulator fixture's committed preference XML, not its in-memory cache. */
    private String readPreferenceStringOnDisk(String name,String key) throws Exception {
        File file=new File(context.getApplicationInfo().dataDir,"shared_prefs/"+name+".xml");
        assertTrue("Expected committed preferences file "+name,file.isFile());
        try(FileInputStream input=new FileInputStream(file)){
            XmlPullParser parser=Xml.newPullParser();parser.setInput(input,"UTF-8");
            for(int event=parser.getEventType();event!=XmlPullParser.END_DOCUMENT;event=parser.next()){
                if(event==XmlPullParser.START_TAG&&"string".equals(parser.getName())&&key.equals(parser.getAttributeValue(null,"name")))return parser.nextText();
            }
        }
        return null;
    }


    @Test public void contentFirstEditorSurvivesFoldedUnfoldedAndLandscapeWindows() throws Exception {
        try {
            java.lang.reflect.Method background=CalendarWidgetProvider.class.getDeclaredMethod("backgroundFor",String.class);background.setAccessible(true);
            assertEquals(R.drawable.cell_orange,((Integer)background.invoke(null,"orange")).intValue());
            assertEquals(R.drawable.cell_pink,((Integer)background.invoke(null,"pink")).intValue());
            assertEquals(R.drawable.cell_gray,((Integer)background.invoke(null,"gray")).intValue());
            setSyntheticWindow(1172,2748,480);
            runJs("""
                CalendarSyncModel.saveDiaryCategory(MobileDiary.getDoc(),{id:'native-fold-category',name:'合成分类'});MobileDiary.persist();MobileChronicle.switchPane('diary');MobileDiary.openEditor();
                for(const id of ['journalDisplayFields','diaryAttachmentsDetails','journalMoreInfo'])__testAssert(document.getElementById(id)?.tagName==='DETAILS'&&!document.getElementById(id).open,'Secondary editor group must default to collapsed: '+id);
                __testAssert(document.getElementById('journalEditorTools').tagName==='DIV'&&document.getElementById('journalEditorTools').closest('details')===document.getElementById('diaryAttachmentsDetails'),'Editor tools must be inside the shared attachment group');
                __testAssert(document.querySelector('#diaryAttachmentsDetails>summary').textContent.includes('附件与工具'),'Combined attachment/tool group title missing');
                __testInput('#diaryTitle','Fold 草稿标题');__testInput('#diaryContent','首段尚未保存\\n第二段正文');__testInput('#diaryDate','2026-10-03');__testInput('#journalTime','12:34');__testInput('#diaryNewTag','合成标签草稿');__testInput('#diaryCategory','native-fold-category');__testInput('#journalMood','😌 平静');__testInput('#journalAddress','合成地点');
                __testAssert(document.getElementById('journalMood').value==='😌 平静','Mood dropdown did not accept its preset');
                __testReveal(document.getElementById('journalFormat')).value='markdown';
                window.__foldFields=Object.fromEntries(['diaryTitle','diaryContent','diaryDate','journalTime','diaryNewTag','diaryCategory','journalMood','journalAddress','journalFormat','journalPinned','journalHidden'].map(id=>[id,document.getElementById(id)]));
                window.__foldValues=Object.fromEntries(Object.entries(__foldFields).map(([id,node])=>[id,node.type==='checkbox'?node.checked:node.value]));
                for(const id of ['journalPinned','journalHidden']){
                    const field=__testReveal(document.getElementById(id)),box=field.getBoundingClientRect(),label=field.closest('label').querySelector('span').getBoundingClientRect();
                    __testAssert(field.closest('details')?.id==='journalDisplayFields'&&document.getElementById('journalDisplayFields').open,'Display checkbox tested outside its expanded group: '+id);
                    __testAssert(Math.abs(box.width-18)<1&&Math.abs(box.height-18)<1,'Metadata checkbox must be 18px: '+id);
                    __testAssert(Math.abs((box.top+box.bottom-label.top-label.bottom)/2)<3&&Math.max(box.left-label.right,label.left-box.right,0)<=12,'Checkbox is detached from its label: '+id);
                }
                for(const id of ['journalDisplayFields','diaryAttachmentsDetails','journalMoreInfo']){const group=document.getElementById(id);group.open=false;group.open=true;group.open=false;}
                for(const [id,node]of Object.entries(__foldFields))__testAssert(document.getElementById(id)===node&&(node.type==='checkbox'?node.checked:node.value)===__foldValues[id],'Expanding groups rebuilt or cleared a field: '+id);
                window.__foldArea=document.getElementById('diaryContent');__foldArea.focus();__foldArea.setSelectionRange(2,7);
                window.__foldDocument=CalendarSyncModel.stableStringify(MobileDiary.getDoc());
                const title=document.getElementById('diaryTitle'),body=__foldArea,common=document.getElementById('diaryCommonFields'),fields=document.getElementById('journalNativeFields');
                __testAssert(parseFloat(getComputedStyle(title).fontSize)>=26&&parseFloat(getComputedStyle(title).fontSize)>parseFloat(getComputedStyle(body).fontSize)*1.4&&Number(getComputedStyle(title).fontWeight)>=700,'Title is not prominent above the smaller Android writing size');
                __testAssert(title.getBoundingClientRect().bottom<=body.getBoundingClientRect().top&&body.getBoundingClientRect().bottom<=common.getBoundingClientRect().top&&common.getBoundingClientRect().bottom<=fields.getBoundingClientRect().top,'Body, common fields, and secondary metadata are out of order');
                window.__assertCommonGeometry=()=>{
                    const date=document.getElementById('diaryDate'),time=document.getElementById('journalTime'),a=date.getBoundingClientRect(),b=time.getBoundingClientRect();
                    __testAssert(date.closest('#diaryCommonFields')===common&&time.closest('#diaryCommonFields')===common,'Date/time escaped common fields');
                    __testAssert(a.width>0&&b.width>0&&Math.abs(a.top-b.top)<4&&a.right<=b.left,'Date and time must share the first common row');
                    // 常用信息现在是：日期、记录时间、类别、正文格式（窄屏两行、宽屏一行），心情收进折叠的“心情、地点、天气与记录信息”。
                    const category=document.getElementById('diaryCategory'),format=document.getElementById('journalFormat'),c=category.getBoundingClientRect(),d=format.getBoundingClientRect(),tags=document.querySelector('.diary-common-tags').getBoundingClientRect();
                    __testAssert(category.closest('#diaryCommonFields')===common&&format.closest('#diaryCommonFields')===common&&!format.closest('details'),'Category/format escaped common fields');
                    __testAssert(c.width>0&&d.width>0&&Math.abs(c.top-d.top)<4&&c.right<=d.left,'Category and body format must share a common row');
                    __testAssert(c.top>=Math.max(a.bottom,b.bottom)||(Math.abs(c.top-a.top)<4&&b.right<=c.left),'Category and body format must follow date and time: '+JSON.stringify([a.top,b.right,c.left,c.top]));
                    __testAssert(tags.top>=Math.max(a.bottom,b.bottom,c.bottom,d.bottom),'Tags must follow the date/time and category/format fields');
                    const mood=document.getElementById('journalMood'),more=document.getElementById('journalMoreInfo');
                    __testAssert(mood.tagName==='SELECT'&&mood.closest('details')===more&&!mood.closest('#diaryCommonFields')&&more.getBoundingClientRect().top>=common.getBoundingClientRect().bottom,'Mood must stay inside the information group below the common fields');
                };__assertCommonGeometry();
                __testAssert(JSON.stringify([...document.querySelectorAll('#colorRow .color-dot')].map(button=>button.dataset.color))===JSON.stringify(['','green','blue','yellow','red','purple','orange','pink','gray']),'Calendar palette order changed');
                return true;
                """,15000);
            hideSyntheticKeyboard();
            runJs("document.getElementById('diaryCommonFields').scrollIntoView({block:'start'});return true;",10000);
            captureScreenshot("writing-common-fields.png");
            runJs("""
                for(const id of ['journalDisplayFields','diaryAttachmentsDetails','journalMoreInfo'])document.getElementById(id).open=true;
                const media=document.getElementById('journalMediaActions'),tools=document.getElementById('journalEditorTools');
                __testAssert(!document.getElementById('diaryPickImageBtn')&&media.querySelectorAll('button').length>=3,'File, recording and video controls share the first media row; images are inserted from the body row');
                __testAssert([...media.querySelectorAll('button')].some(button=>button.textContent==='添加文件'),'Attachment controls did not move into the combined group');
                __testAssert(media.getBoundingClientRect().bottom<=tools.getBoundingClientRect().top,'Editing tools must follow the media actions');
                __testAssert(getComputedStyle(media).display==='flex'&&getComputedStyle(media).flexWrap==='wrap'&&media.scrollWidth<=media.clientWidth+1,'Narrow media row must wrap without overflow');
                const buttons=[...media.querySelectorAll('button'),...tools.querySelectorAll('button')],first=buttons[0],baseline=getComputedStyle(first),height=first.getBoundingClientRect().height;
                for(const button of buttons){const style=getComputedStyle(button);__testAssert(Math.abs(button.getBoundingClientRect().height-height)<1,'Media and editing buttons have different heights');for(const key of ['paddingTop','paddingRight','paddingBottom','paddingLeft','fontSize','fontFamily','fontWeight','lineHeight'])__testAssert(style[key]===baseline[key],'Media and editing buttons differ in '+key);}
                __testAssert(document.getElementById('journalAttachmentCount').textContent==='0','New editor attachment count is not empty');
                document.getElementById('journalDisplayFields').scrollIntoView({block:'start'});return true;
                """,10000);
            captureScreenshot("writing-expanded-groups.png");
            runJs("document.getElementById('diaryAttachmentsDetails').scrollIntoView({block:'start'});return true;",10000);
            captureScreenshot("writing-attachments-and-tools.png");
            runJs("""
                for(const id of ['journalDisplayFields','diaryAttachmentsDetails','journalMoreInfo'])document.getElementById(id).open=false;
                document.querySelector('#diaryEditor .full-sheet-body').scrollTop=0;return true;
                """,10000);
            int[][] sizes={{1172,2748,480},{2200,2480,440},{2480,2200,440},{2748,1172,480},{1172,2748,480}};
            String[] names={"writing-cover.png","writing-unfolded.png","writing-inner-landscape.png","writing-cover-landscape.png","writing-folded-again.png"};
            for(int i=0;i<sizes.length;i++){
                setSyntheticWindow(sizes[i][0],sizes[i][1],sizes[i][2]);
                runJs("""
                    __testAssert(MobileDiary.isEditing()&&document.getElementById('diaryContent')===window.__foldArea,'Fold recreated or closed the editor');
                    for(const [id,node]of Object.entries(__foldFields))__testAssert(document.getElementById(id)===node&&(node.type==='checkbox'?node.checked:node.value)===__foldValues[id],'Fold lost a common/collapsed field: '+id);__assertCommonGeometry();
                    __testAssert(__foldArea.value==='首段尚未保存\\n第二段正文'&&__foldArea.selectionStart===2&&__foldArea.selectionEnd===7,'Fold lost text or selection');
                    __testAssert(document.getElementById('diaryTitle').value==='Fold 草稿标题'&&document.getElementById('journalMood').value==='😌 平静'&&document.getElementById('journalAddress').value==='合成地点'&&document.getElementById('journalFormat').value==='markdown','Fold lost detail fields');
                    __testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===window.__foldDocument,'Fold auto-saved the draft');
                    __testAssert(document.documentElement.scrollWidth<=innerWidth,'Fold caused horizontal overflow');
                    const button=document.getElementById('diarySaveBtn').getBoundingClientRect();__testAssert(button.top>=0&&button.bottom<=innerHeight,'Save action outside available viewport');
                    return true;
                    """,15000);
                captureScreenshot(names[i]);
            }
            runJs("""
                document.getElementById('diaryCancelBtn').click();const doc=MobileDiary.getDoc();
                for(let i=0;i<2;i++)CalendarSyncModel.saveDiaryEntry(doc,{id:'card-border-'+i,date:'2026-10-2',title:'合成卡片 '+i,content:'独立的卡片边框和间距',mood:'平静',details:{pinnedAt:i===0?Date.now():0}});
                MobileDiary.persist();const cards=[...document.querySelectorAll('#diaryList .diary-card')];
                __testAssert(cards.length===2,'Card fixture missing');const rects=cards.map(el=>el.getBoundingClientRect());
                __testAssert(cards.every(el=>{const s=getComputedStyle(el);return [s.borderTopWidth,s.borderRightWidth,s.borderBottomWidth,s.borderLeftWidth].every(v=>parseFloat(v)>=1)&&parseFloat(s.borderRadius)>=10;}),'Cards need all four borders and rounded corners');
                // 2026-11 收紧间距：卡片之间留 8px（原为 14px），仍然四边分离。
                __testAssert(rects[1].top-rects[0].bottom>=6,'Cards have no separation');
                const pinned=document.querySelector('#diaryList .diary-card.is-pinned');__testAssert(pinned&&pinned.querySelectorAll('.diary-pin-badge').length===1&&pinned.querySelector('.diary-pin-badge svg'),'Pinned header badge missing');__testAssert(parseFloat(getComputedStyle(pinned).borderLeftWidth)===3,'Pinned edge should be 3px');__testAssert(!pinned.querySelector('.diary-card-mood').textContent.includes('置顶'),'Duplicate pinned metadata');
                const filters=document.getElementById('diaryTagChips').getBoundingClientRect(),tools=document.getElementById('mobileRecordToolbar').getBoundingClientRect();__testAssert(filters.bottom<=tools.top,'Record controls must follow filters');return true;
                """,10000);
            captureScreenshot("journal-separated-cards.png");
            runJs("""
                const beforeTheme=CalendarSyncModel.stableStringify(MobileDiary.getDoc());
                document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('appearance');
                const choice=document.querySelector('[data-theme-choice="ink"]');__testAssert(choice,'Global night theme choice missing');choice.click();
                __testAssert(document.documentElement.dataset.appTheme==='ink'&&document.documentElement.dataset.themeMode==='dark','Global night theme did not apply');
                __testAssert(localStorage.getItem('chronicleTheme')==='ink','Global night theme was not persisted');
                document.getElementById('settingsCloseBtn').click();
                __testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===beforeTheme,'Night theme modified diary records');
                return true;
                """,10000);
            captureScreenshot("journal-pinned-night.png");
        } finally { hideSyntheticKeyboard();resetSyntheticWindow(); }
    }

    @Test public void actualImeAndHardwareTabKeepWritingAvailable() throws Exception {
        String priorImeSetting=runSyntheticDisplayCommand("settings get secure show_ime_with_hard_keyboard").trim();
        try {
            runSyntheticDisplayCommand("settings put secure show_ime_with_hard_keyboard 1");
            setSyntheticWindow(1172,2748,480);
            scenario.onActivity(activity->webView.requestFocus());
            await("Writing activity has native input focus","document.hasFocus()",10000);
            runJs("""
                MobileChronicle.switchPane('diary');MobileDiary.openEditor();__testInput('#diaryTitle','键盘合成记录');__testInput('#diaryContent','Alpha\\nBeta');
                const body=document.getElementById('diaryContent');body.focus();body.setSelectionRange(0,0);window.__imeDoc=CalendarSyncModel.stableStringify(MobileDiary.getDoc());
                window.__beforeImeHeight=visualViewport.height;return true;
                """,10000);
            instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_TAB);
            await("Hardware Tab indentation","document.getElementById('diaryContent').value.startsWith('    Alpha')",10000);
            long when=SystemClock.uptimeMillis();
            instrumentation.sendKeySync(new android.view.KeyEvent(when,when,android.view.KeyEvent.ACTION_DOWN,android.view.KeyEvent.KEYCODE_TAB,0,android.view.KeyEvent.META_SHIFT_ON));
            instrumentation.sendKeySync(new android.view.KeyEvent(when,when,android.view.KeyEvent.ACTION_UP,android.view.KeyEvent.KEYCODE_TAB,0,android.view.KeyEvent.META_SHIFT_ON));
            await("Hardware Shift Tab indentation","document.getElementById('diaryContent').value==='Alpha\\nBeta'",10000);
            JSONObject touch=runJs("const r=document.getElementById('diaryContent').getBoundingClientRect();return{x:r.left+24,y:r.top+24,width:innerWidth};",10000);
            AtomicReference<float[]> screenTouch=new AtomicReference<>();scenario.onActivity(activity->{int[] position=new int[2];webView.getLocationOnScreen(position);float scale=webView.getWidth()/(float)touch.optDouble("width");screenTouch.set(new float[]{position[0]+(float)touch.optDouble("x")*scale,position[1]+(float)touch.optDouble("y")*scale});});
            float[] point=screenTouch.get();long pressed=SystemClock.uptimeMillis();
            instrumentation.sendPointerSync(android.view.MotionEvent.obtain(pressed,pressed,android.view.MotionEvent.ACTION_DOWN,point[0],point[1],0));
            instrumentation.sendPointerSync(android.view.MotionEvent.obtain(pressed,pressed+60,android.view.MotionEvent.ACTION_UP,point[0],point[1],0));
            scenario.onActivity(activity->{webView.requestFocus();((android.view.inputmethod.InputMethodManager)activity.getSystemService(Context.INPUT_METHOD_SERVICE)).showSoftInput(webView,android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);if(webView.getWindowInsetsController()!=null)webView.getWindowInsetsController().show(android.view.WindowInsets.Type.ime());});
            long deadline=SystemClock.elapsedRealtime()+10000;boolean visible=false;
            while(SystemClock.elapsedRealtime()<deadline){AtomicReference<Boolean> shown=new AtomicReference<>(false);instrumentation.runOnMainSync(()->{android.view.WindowInsets insets=webView.getRootWindowInsets();shown.set(insets!=null&&insets.isVisible(android.view.WindowInsets.Type.ime()));});if(shown.get()){visible=true;break;}SystemClock.sleep(100);}
            if(!visible)captureScreenshot("journal-ime-probe.png");
            assertTrue("Actual Android IME did not become visible",visible);
            await("IME resizes the writing viewport","visualViewport.height<window.__beforeImeHeight-100",10000);
            awaitImeLayout("Diary editor settles above real IME","diarySaveBtn","diaryEditor");
            runJs("""
                const save=document.getElementById('diarySaveBtn').getBoundingClientRect(),editor=document.getElementById('diaryEditor').getBoundingClientRect(),viewport=visualViewport;
                __testAssert(save.top>=viewport.offsetTop-1&&save.bottom<=viewport.offsetTop+viewport.height+1,'Save button covered by IME');
                __testAssert(editor.height<=viewport.height+1,'Editor extends behind keyboard');
                const body=document.getElementById('diaryContent').getBoundingClientRect();__testAssert(body.top<save.bottom+140&&body.bottom>save.bottom+100,'Writing area not available with keyboard');
                __testAssert(MobileDiary.isEditing()&&CalendarSyncModel.stableStringify(MobileDiary.getDoc())===window.__imeDoc,'Keyboard interaction auto-saved or closed diary');return true;
                """,10000);
            captureScreenshot("journal-real-ime.png");
        } finally { hideSyntheticKeyboard();resetSyntheticWindow();runSyntheticDisplayCommand(priorImeSetting.equals("null")?"settings delete secure show_ime_with_hard_keyboard":"settings put secure show_ime_with_hard_keyboard "+priorImeSetting); }
    }


    @Test public void taskEditorKeepsLongNotesAndDateInNativeStorage()throws Exception{
        runJs("""
            MobileChronicle.switchPane('todo');window.__taskOther=JSON.stringify(MobileChronicle.getTables().b);
            document.querySelector('#todoList .task-edit-button').click();
            window.__taskLong='08:30\\nFull examination address\\n'+Array.from({length:24},(_,i)=>'Supplement '+i).join('\\n');
            __testInput('#taskEditorTitle','Synthetic exam');__testInput('#taskEditorNotes',__taskLong);__testInput('#taskEditorDate','2026-11-14');document.getElementById('taskEditorSave').click();return true;
            """,10000);
        await("Task editor saves before closing","!document.getElementById('taskEditorDialog').open",15000);
        runJs("""
            await MobileChronicle.flushLocal();const raw=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'legacyData'})).value,stored=JSON.parse(raw).tables.a.todoData['2026-11-14'][0];
            __testAssert(stored.id==='same-id'&&stored.text==='Synthetic exam'&&stored.notes===__taskLong,'Native task save truncated or duplicated content');
            __testAssert(JSON.stringify(MobileChronicle.getTables().b)===__taskOther,'Editing a task touched another calendar');
            const doc=JSON.parse((await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value);__testAssert(doc.tables.a.dayTodos['2026-11-14']['same-id'].notes===__taskLong,'Canonical sync record lost notes');
            document.querySelector('#todoList .task-edit-button').click();__testAssert(document.getElementById('taskEditorNotes').value===__taskLong,'Reopened task lost text');return true;
            """,15000);
        captureScreenshot("task-editor-native.png");
    }
    @Test public void taskEditorRemainsUsableWithActualAndroidKeyboard()throws Exception{
        String priorImeSetting=runSyntheticDisplayCommand("settings get secure show_ime_with_hard_keyboard").trim();
        try{
            runSyntheticDisplayCommand("settings put secure show_ime_with_hard_keyboard 1");setSyntheticWindow(1172,2748,480);
            runJs("document.activeElement?.blur();return true;",10000);hideSyntheticKeyboard();
            long hiddenDeadline=SystemClock.elapsedRealtime()+10000;boolean hidden=false;
            while(SystemClock.elapsedRealtime()<hiddenDeadline){AtomicReference<Boolean> showing=new AtomicReference<>(true);instrumentation.runOnMainSync(()->{android.view.WindowInsets insets=webView.getRootWindowInsets();showing.set(insets!=null&&insets.isVisible(android.view.WindowInsets.Type.ime()));});if(!showing.get()){hidden=true;break;}SystemClock.sleep(100);}
            assertTrue("Previous fixture left IME visible",hidden);scenario.onActivity(activity->webView.requestFocus());await("Task window input focus","document.hasFocus()",10000);
            runJs("window.__taskImeHeight=visualViewport.height;MobileChronicle.switchPane('todo');document.querySelector('#todoList .task-edit-button').click();document.getElementById('taskEditorNotes').focus();return true;",10000);
            JSONObject touch=runJs("const r=document.getElementById('taskEditorNotes').getBoundingClientRect();return{x:r.left+24,y:r.top+24,width:innerWidth};",10000);
            AtomicReference<float[]> screenTouch=new AtomicReference<>();scenario.onActivity(activity->{int[] position=new int[2];webView.getLocationOnScreen(position);float scale=webView.getWidth()/(float)touch.optDouble("width");screenTouch.set(new float[]{position[0]+(float)touch.optDouble("x")*scale,position[1]+(float)touch.optDouble("y")*scale});});
            float[] point=screenTouch.get();long pressed=SystemClock.uptimeMillis();instrumentation.sendPointerSync(android.view.MotionEvent.obtain(pressed,pressed,android.view.MotionEvent.ACTION_DOWN,point[0],point[1],0));instrumentation.sendPointerSync(android.view.MotionEvent.obtain(pressed,pressed+60,android.view.MotionEvent.ACTION_UP,point[0],point[1],0));
            scenario.onActivity(activity->{webView.requestFocus();((android.view.inputmethod.InputMethodManager)activity.getSystemService(Context.INPUT_METHOD_SERVICE)).showSoftInput(webView,android.view.inputmethod.InputMethodManager.SHOW_IMPLICIT);if(webView.getWindowInsetsController()!=null)webView.getWindowInsetsController().show(android.view.WindowInsets.Type.ime());});
            await("Actual IME resizes task editor","visualViewport.height<window.__taskImeHeight-100",10000);
            awaitImeLayout("Task editor settles above real IME","taskEditorSave","taskEditorDialog");
            runJs("""
                const save=document.getElementById('taskEditorSave').getBoundingClientRect(),dialog=document.getElementById('taskEditorDialog').getBoundingClientRect(),viewport=visualViewport;
                __testAssert(save.top>=viewport.offsetTop-1&&save.bottom<=viewport.offsetTop+viewport.height+1,'Task save button covered by real IME');
                __testAssert(dialog.height<=viewport.height+1,'Task editor behind keyboard');__testInput('#taskEditorNotes','Typed with IME\\nComplete address remains here');return true;
                """,10000);
            captureScreenshot("task-editor-real-ime.png");hideSyntheticKeyboard();runJs("document.getElementById('taskEditorSave').click();return true;",10000);await("Task save after keyboard","!document.getElementById('taskEditorDialog').open",15000);
        }finally{hideSyntheticKeyboard();resetSyntheticWindow();runSyntheticDisplayCommand(priorImeSetting.equals("null")?"settings delete secure show_ime_with_hard_keyboard":"settings put secure show_ime_with_hard_keyboard "+priorImeSetting);}
    }


    @Test public void nativeUsageDeferredReasonStaysVisibleAfterFailedSyncRpc()throws Exception{
        androidx.work.WorkManager.getInstance(context).cancelAllWork().getResult().get(5,TimeUnit.SECONDS);
        runJs("""
            document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('sync');ChronicleTrafficSettings.configure({enabled:true,username:'synthetic-fixture',baseUrl:'https://synthetic.invalid/dav'});
            const original=ChronicleUsageMobile.syncNow,calendarGet=MobileChronicle.getSyncStatus,calendarSync=MobileChronicle.syncNow,memoGet=ChronicleMemoAdapter.status,memoSync=ChronicleMemoAdapter.syncNow;
            MobileChronicle.getSyncStatus=()=>({state:'ok',lastSyncAt:Date.now()});MobileChronicle.syncNow=async()=>false;ChronicleMemoAdapter.status=async()=>({sync:{status:'ok',lastSyncedAt:Date.now()}});ChronicleMemoAdapter.syncNow=async()=>({status:'ok',lastSyncedAt:Date.now()});
            ChronicleUsageMobile.syncNow=async()=>{await Capacitor.Plugins.ChronicleUsage.setSyncState({state:{status:{status:'deferred',pending:true,at:Date.now(),lastSyncedAt:Date.now()-60000,retryAt:Date.now()+120000,reason:'rate-limit',httpStatus:429,message:'合成同步请求较多，稍后自动继续'}}});throw Error('Synthetic bridge rejection');};
            try{await ChronicleSyncOverview.syncAll();document.getElementById('syncDiagnosticsFold').open=true;
                const row=document.querySelector('[data-sync-module=usage]'),title=document.querySelector('[data-sync-title]').textContent;
                __testAssert(row.dataset.state==='deferred'&&row.textContent.includes('合成同步请求较多')&&!row.textContent.includes('本次同步未完成'),'RPC error hid native reason: '+JSON.stringify({title,state:row.dataset.state,text:row.textContent}));
                // 延后同步的标题现为“稍后自动同步”，原生给出的原因显示在标题下方的说明里。
                const note=document.querySelector('[data-sync-note]').textContent;
                __testAssert(navigator.onLine===false?title==='离线，等待网络':(title==='稍后自动同步'&&note.includes('合成同步请求较多')),'Native request throttle was reported incorrectly: '+title+' / '+note);
                __testAssert(document.getElementById('syncOverview').dataset.state==='pending'||navigator.onLine===false,'Deferred sync must be shown as pending, not as an error or as synchronized');
            }finally{ChronicleUsageMobile.syncNow=original;MobileChronicle.getSyncStatus=calendarGet;MobileChronicle.syncNow=calendarSync;ChronicleMemoAdapter.status=memoGet;ChronicleMemoAdapter.syncNow=memoSync;}return true;
            """,15000);
        captureScreenshot("sync-deferred-native.png");
    }

    private String runSyntheticDisplayCommand(String command) throws Exception {
        // This test class verifies an isolated emulator before launching any test.
        try(java.io.InputStream input=new android.os.ParcelFileDescriptor.AutoCloseInputStream(instrumentation.getUiAutomation().executeShellCommand(command));java.io.ByteArrayOutputStream output=new java.io.ByteArrayOutputStream()) { byte[] buffer=new byte[512];int count;while((count=input.read(buffer))!=-1)output.write(buffer,0,count);return output.toString("UTF-8"); }
    }
    private void setSyntheticWindow(int width,int height,int density) throws Exception {
        runSyntheticDisplayCommand("wm size "+width+"x"+height);runSyntheticDisplayCommand("wm density "+density);
        final int expected=Math.round(width*160f/density);
        await("Actual Android window size "+width+"x"+height,"Math.abs(innerWidth-"+expected+")<12",15000);
        await("Visual viewport follows window","Math.abs(parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--journal-visible-height'))-visualViewport.height)<2",10000);
    }
    private void hideSyntheticKeyboard(){if(scenario!=null)scenario.onActivity(activity->((android.view.inputmethod.InputMethodManager)activity.getSystemService(Context.INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(webView.getWindowToken(),0));}
    private void resetSyntheticWindow() throws Exception {runSyntheticDisplayCommand("wm size reset");runSyntheticDisplayCommand("wm density reset");instrumentation.waitForIdleSync();SystemClock.sleep(300);}

    @Test public void sourceEntryOnlyTagsAppearInFiltersAndEditorWithoutMutatingOriginals() throws Exception {
        runJs("""
            const doc=structuredClone(await MobileChronicle.flushLocal());
            const content='合成来源正文',details={compat:{timestamp:{sourceApp:'时间戳日记',table:'Note',record:{tags:['时间戳合成标签','跨端合成标签'],unknown:{preserve:true}}}}};
            CalendarSyncModel.saveDiaryEntry(doc,{id:'native-entry-only-tags',date:'2026-10-2',title:'条目标签来源篇',content,details,tags:['时间戳合成标签','跨端合成标签']});
            CalendarSyncModel.saveDiaryEntry(doc,{id:'native-plain-tag-control',date:'2026-10-2',title:'无标签对照篇',content:'合成对照正文',tags:[]});
            delete doc.diary.tags['时间戳合成标签'];delete doc.diary.tags['跨端合成标签'];await MobileChronicle.restoreDoc(doc);MobileChronicle.switchPane('diary');
            window.__tagDocBefore=CalendarSyncModel.stableStringify(MobileDiary.getDoc());window.__tagSource=MobileDiary.getDoc().diary.entries['native-entry-only-tags'].content;
            const filters=document.getElementById('diaryTagChips');
            __testAssert([...filters.querySelectorAll('button')].some(b=>b.textContent==='#时间戳合成标签')&&[...filters.querySelectorAll('button')].some(b=>b.textContent==='#跨端合成标签'),'Entry-only tags missing from sidebar');
            __testClickText('#时间戳合成标签',filters);__testAssert(document.querySelectorAll('#diaryList .diary-card').length===1&&document.getElementById('diaryList').textContent.includes('条目标签来源篇'),'Recovered tag filtering failed');
            return true;
            """,15000);
        captureScreenshot("journal-source-tag-filter.png");
        runJs("""
            __testClickText('#时间戳合成标签',document.getElementById('diaryTagChips'));__testAssert(document.querySelectorAll('#diaryList .diary-card').length===2,'Tag filter failed to clear');
            MobileDiary.openEditor();const candidates=document.getElementById('diaryEditorTags');
            __testAssert([...candidates.querySelectorAll('button')].some(b=>b.textContent==='#时间戳合成标签'&&!b.classList.contains('active')),'Entry-only tag missing from new-entry candidates');
            __testClickText('#时间戳合成标签',candidates);__testAssert([...candidates.querySelectorAll('button')].some(b=>b.textContent==='#时间戳合成标签'&&b.classList.contains('active')),'Tag candidate did not select');
            document.getElementById('diaryCancelBtn').click();__testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===window.__tagDocBefore,'Browsing or cancelling tag changes mutated source data');
            MobileDiary.openEditor('native-entry-only-tags');__testAssert(document.querySelectorAll('#diaryEditorTags .active').length===2,'Original selected tags lost');document.getElementById('diaryCancelBtn').click();
            __testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===window.__tagDocBefore,'Opening source tags rewrote records');
            MobileDiary.openEditor();__testInput('#diaryTitle','原生使用来源标签');__testInput('#diaryContent','合成显式保存');__testClickText('#时间戳合成标签',document.getElementById('diaryEditorTags'));document.getElementById('diarySaveBtn').click();
            __testAssert(CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).find(entry=>entry.title==='原生使用来源标签').tags.includes('时间戳合成标签'),'Explicit save lost recovered tag');
            __testAssert(MobileDiary.getDoc().diary.entries['native-entry-only-tags'].content===window.__tagSource,'Original import capsule changed');
            __testAssert(!Object.prototype.hasOwnProperty.call(MobileDiary.getDoc().diary.tags,'跨端合成标签'),'Deletion fixture must remain entry-only');
            const unaffected=entry=>{const value=structuredClone(entry);delete value.tags;delete value.updatedAt;return CalendarSyncModel.stableStringify(value);};const original=unaffected(MobileDiary.getDoc().diary.entries['native-entry-only-tags']);
            const confirmation=window.confirm;let confirmed=false;window.confirm=message=>{confirmed=message.includes('跨端合成标签');return true;};
            try{const button=[...document.querySelectorAll('#diaryTagChips button')].find(node=>node.textContent==='#跨端合成标签');__testAssert(button,'Implicit tag missing before deletion');button.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,750));}finally{window.confirm=confirmation;}
            __testAssert(confirmed&&MobileDiary.getDoc().diary.tags['跨端合成标签']?.deleted,'Explicit deletion did not create tag tombstone');
            __testAssert(![...document.querySelectorAll('#diaryTagChips button')].some(node=>node.textContent==='#跨端合成标签'),'Deleted tag still visible');
            __testAssert(JSON.stringify(MobileDiary.getDoc().diary.entries['native-entry-only-tags'].tags)===JSON.stringify(['时间戳合成标签']),'Deletion touched another tag');
            __testAssert(unaffected(MobileDiary.getDoc().diary.entries['native-entry-only-tags'])===original,'Tag deletion changed other source fields');return true;
            """,15000);
    }

    @Test public void dateEditorJournalLinksStayBidirectionalAndUnlinkTrashesOnlyJournal() throws Exception {
        runJs("""
            const table=MobileChronicle.getTables().a;table.data['2026-10-2']={text:'合成日期格正文',color:'red',tags:['合成格标签']};MobileChronicle.saveTables();await MobileChronicle.flushLocal();
            const doc=MobileDiary.getDoc();CalendarSyncModel.saveDiaryEntry(doc,{id:'native-day-visible',date:'2026-10-2',title:'当天已有日记',content:'可见的合成正文'});CalendarSyncModel.saveDiaryEntry(doc,{id:'native-day-hidden',date:'2026-10-2',title:'不能显示的隐藏篇',content:'合成隐藏正文',details:{hidden:true}});MobileDiary.persist();MobileChronicle.openJournalDay('2026-10-2');
            __testAssert(document.querySelectorAll('#editorJournalEntries .calendar-journal-entry').length===1,'Day editor must exclude hidden entries');
            __testAssert(!document.getElementById('editorJournalEntries').textContent.includes('隐藏篇'),'Hidden title leaked into day editor');
            document.getElementById('editorLinkJournal').checked=true;document.getElementById('editorSaveBtn').click();return true;
            """,15000);
        await("Linked calendar note saved","!document.getElementById('editorMask').classList.contains('show')&&Boolean(ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2'))",15000);
        runJs("""
            const link=ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2');window.__nativeLinkedId=link.id;__testAssert(ChronicleDiaryNative.visibleBody(link.content)==='合成日期格正文','Calendar body was not copied exactly');
            MobileChronicle.openJournalDay('2026-10-2');__testAssert(document.querySelectorAll('#editorJournalEntries .calendar-journal-entry').length===2,'New link missing from same-day entries');
            const open=document.querySelector('#editorJournalEntries [data-entry-id="'+link.id+'"]');__testAssert(open,'Linked entry action missing');open.click();
            // 0.2.0：点开日记先进阅读页，点“编辑”才进编辑器；保存后回到阅读页。
            __testAssert(MobileDiary.isReading()&&!MobileDiary.isEditing()&&document.querySelector('.diary-reader.show .diary-reader-title, .diary-reader.show .diary-reader-text'),'Linked entry must open the reading view first');
            document.querySelector('.diary-reader.show .diary-reader-edit').click();__testAssert(MobileDiary.isEditing(),'Edit button did not open editor');
            __testInput('#diaryContent','日记反向更新的正文');document.getElementById('diarySaveBtn').click();
            __testAssert(!MobileDiary.isEditing()&&MobileDiary.isReading()&&document.querySelector('.diary-reader.show .diary-reader-text').textContent.trim()==='日记反向更新的正文','Saving must return to the reading view with the new text');MobileDiary.closeReader();
            const cell=MobileChronicle.getTables().a.data['2026-10-2'];__testAssert(cell.text==='日记反向更新的正文'&&cell.color==='red'&&cell.tags[0]==='合成格标签','Journal projection changed calendar metadata or failed');
            __testAssert(document.getElementById('editorText').value===cell.text,'Unmodified underlying calendar editor did not refresh');return true;
            """,15000);
        captureScreenshot("calendar-journal-day-entries.png");
        runJs("""
            document.getElementById('editorLinkJournal').checked=false;__testInput('#editorText','取消关联后仅修改格文字');document.getElementById('editorSaveBtn').click();return true;
            """,10000);
        await("Unlinked calendar note saved","!document.getElementById('editorMask').classList.contains('show')",15000);
        runJs("""
            __testAssert(!ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2026-10-2'),'Unchecking failed to unlink');
            const removed=MobileDiary.getDoc().diary.entries[window.__nativeLinkedId];
            __testAssert(removed.details.trashedAt>0&&ChronicleDiaryNative.visibleBody(removed.content)==='日记反向更新的正文','Unlink must preserve the original body in the recycle bin');
            __testAssert(!CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).some(e=>e.id===window.__nativeLinkedId),'Unlinked diary still appears in normal entries');
            __testAssert(MobileChronicle.getTables().a.data['2026-10-2'].text==='取消关联后仅修改格文字','Unlink lost calendar body');
            const saved=JSON.parse((await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value);__testAssert(saved.diary.entries[window.__nativeLinkedId].details.trashedAt>0,'Unlink trash state did not reach native persistence');
            MobileChronicle.openJournalDay('2026-10-2');document.documentElement.classList.add('journal-locked');document.dispatchEvent(new CustomEvent('chronicle-journal-lock-change'));
            __testAssert(document.querySelectorAll('#editorJournalEntries .calendar-journal-entry').length===0,'Privacy lock did not clear journal entry titles');MobileDiary.openEditor(window.__nativeLinkedId);__testAssert(!MobileDiary.isEditing(),'Privacy lock allowed an entry to open');document.documentElement.classList.remove('journal-locked');document.dispatchEvent(new CustomEvent('chronicle-journal-lock-change'));return true;
            """,15000);
    }

    @Test public void journalEditorUnlinkPersistsTrashWithoutProjectingItsUnsavedBodyToCalendar() throws Exception {
        runJs("""
            const table=MobileChronicle.getTables().a;table.data['2020-1-2']={text:'必须保留的日历原文',color:'purple',tags:['保留格标签']};MobileChronicle.saveTables();await MobileChronicle.flushLocal();
            const doc=structuredClone(MobileChronicle.getDoc());window.__unlinkId=ChronicleCalendarJournal.setLinked(doc,{tableId:'a',dateKey:'2020-1-2',enabled:true}).id;
            CalendarSyncModel.saveDiaryEntry(doc,{id:'independent-same-day',date:'2020-1-2',title:'普通日记',content:'不能连带删除'});await MobileChronicle.restoreDoc(doc);
            window.__unlinkCalendarBefore=CalendarSyncModel.stableStringify(MobileChronicle.getDoc().tables.a.days['2020-1-2']);
            await MobileChronicle.switchPane('diary');MobileDiary.openEditor(__unlinkId);__testInput('#diaryContent','解除时还没保存的新日记正文');
            const button=document.getElementById('journalUnlinkCalendar');__testAssert(button&&!button.hidden,'Linked journal editor has no unlink action');__testReveal(button).click();return true;
            """,15000);
        await("Journal editor unlink reaches native storage", "(async()=>{const raw=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;return !MobileDiary.isEditing()&&Boolean(raw&&JSON.parse(raw).diary.entries[window.__unlinkId]?.details.trashedAt);})()",15000);
        runJs("""
            const doc=JSON.parse((await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value),entry=doc.diary.entries[__unlinkId];
            __testAssert(CalendarSyncModel.stableStringify(doc.tables.a.days['2020-1-2'])===__unlinkCalendarBefore,'Unlink changed original calendar text, tags, color or timestamp');
            __testAssert(ChronicleDiaryNative.visibleBody(entry.content)==='解除时还没保存的新日记正文','Unlink lost the edited draft instead of retaining it in trash');
            __testAssert(!entry.details.calendarLink.active&&!ChronicleCalendarJournal.getLink(doc,'a','2020-1-2'),'Unlink left an active calendar association');
            __testAssert(!doc.diary.entries['independent-same-day'].details?.trashedAt,'Unlink deleted an ordinary same-day journal');
            CalendarSyncModel.restoreDiaryEntry(doc,__unlinkId);await MobileChronicle.restoreDoc(doc);
            __testAssert(!ChronicleCalendarJournal.getLink(MobileChronicle.getDoc(),'a','2020-1-2'),'Ordinary recycle-bin restore silently relinked the diary');
            __testAssert(CalendarSyncModel.stableStringify(MobileChronicle.getDoc().tables.a.days['2020-1-2'])===__unlinkCalendarBefore,'Recycle-bin restore changed the calendar');return true;
            """,15000);
    }

    @Test public void diaryMiniCalendarCountsAndLocatesDaysWithoutLosingLinkedOriginOrFoldedLayout() throws Exception {
        runJs("""
            const doc=structuredClone(MobileChronicle.getDoc());doc.tables.a.days['2020-1-2']={text:'来自日历的合成记录',color:'blue',tags:[],updatedAt:100};
            window.__navLinkedId=ChronicleCalendarJournal.setLinked(doc,{tableId:'a',dateKey:'2020-1-2',enabled:true}).id;
            for(const[id,date,details]of [['ordinary-jan','2020-1-2',{}],['visible-dec','2019-12-31',{}],['pinned-past','2010-1-1',{pinned:true}],['hidden-jan','2020-1-2',{hidden:true}],['trashed-jan','2020-1-2',{trashedAt:1000}]])CalendarSyncModel.saveDiaryEntry(doc,{id,date,title:'合成 '+id,content:'日期定位合成正文',details});
            await MobileChronicle.restoreDoc(doc);await MobileChronicle.switchPane('diary');
            const fold=document.querySelector('#diaryDateNavigation .diary-date-fold');__testAssert(fold&&!fold.open,'Phone mini calendar must start folded');fold.open=true;
            const month=document.querySelector('#diaryDateNavigation input[type=month]');month.value='2020-01';month.dispatchEvent(new Event('change',{bubbles:true}));
            const day=document.querySelector('#diaryDateNavigation button[data-date="2020-1-2"]');__testAssert(day?.dataset.count==='2','Mini calendar count includes hidden/trash or omits linked journal');day.click();
            __testAssert(!fold.open,'Choosing a phone date should collapse the mini calendar');
            __testAssert(document.querySelector('#diaryList .is-date-target[data-date="2020-1-2"]'),'Selected date was not located');
            const card=document.querySelector('#diaryList [data-entry-id="'+__navLinkedId+'"]');__testAssert(card?.querySelector('.diary-calendar-origin'),'Linked journal has no visible calendar origin badge');
            __testAssert(document.querySelector('#diaryList .diary-card')?.dataset.date!=='2010-1-1','Pinned item obstructed chronological date navigation');
            document.querySelector('#diaryDateNavigation [aria-label="查看后一天"]').click();__testAssert(document.querySelector('#diaryList .diary-date-position').textContent.includes('没有'),'Empty date was not explained');
            document.querySelector('#diaryDateNavigation [aria-label="查看前一天"]').click();return true;
            """,15000);
        captureScreenshot("diary-mini-calendar-native.png");
        scenario.recreate();scenario.onActivity(activity -> webView = activity.getBridge().getWebView());
        await("Diary navigator reload", "Boolean(window.MobileDiary?.getDoc()?.diary&&document.querySelector('#diaryDateNavigation .diary-date-fold'))",30000);
        runJs("""
            const __testAssert=(condition,message)=>{if(!condition)throw new Error(message);};
            __testAssert(Boolean(MobileDiary.getDoc().diary.entries[window.__navLinkedId||'calendar-journal_a_2020-1-2']),'Activity reload lost linked journal');
            const doc=MobileDiary.getDoc();__testAssert(CalendarSyncModel.listDiaryEntries(doc).filter(e=>e.date==='2020-1-2').length===2,'Date navigation mutated persisted records');return true;
            """,10000);
    }

    @Test public void offlineEmojiPickerPreservesCaretUndoDraftAndComposition() throws Exception {
        runJs("""
            MobileChronicle.switchPane('diary');MobileDiary.openEditor();__testInput('#diaryContent','前后 [捂脸]');const area=document.getElementById('diaryContent');area.focus();area.setSelectionRange(1,1);
            area.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));__testReveal(document.getElementById('journalEmojiButton')).click();__testAssert(!document.querySelector('.chronicle-emoji-picker'),'Picker interrupted composition');area.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
            __testReveal(document.getElementById('journalEmojiButton')).click();const emoji=document.querySelector('.chronicle-emoji-picker button[aria-label="捂脸 🤦"]');__testAssert(emoji,'Offline facepalm choice missing');__testAssert(!emoji.querySelector('img'),'Standard Unicode choice must remain text');emoji.click();
            __testAssert(area.value==='前🤦后 [捂脸]'&&area.selectionStart===3&&area.selectionEnd===3,'Emoji changed text outside selection or lost caret');document.execCommand('undo');__testAssert(area.value==='前后 [捂脸]','Emoji native undo failed');
            __testReveal(document.getElementById('journalEmojiButton')).click();document.querySelector('.chronicle-emoji-picker button[aria-label="捂脸 🤦"]').click();await new Promise(resolve=>setTimeout(resolve,300));__testAssert(localStorage.getItem('chronicle.draft.new')?.includes('🤦'),'Emoji did not reach local draft');return true;
            """,15000);
        runJs("__testReveal(document.getElementById('journalEmojiButton')).click();return true;",10000);
        captureScreenshot("journal-offline-emoji.png");
        runJs("""
            __testAssert(!document.querySelector('.chronicle-emoji-picker img'),'Unicode picker must not contain custom PNG expressions');
            __testReveal(document.getElementById('journalEmojiButton')).click();
            const area=document.getElementById('diaryContent');
            for(const [unicode,label]of [['🤦‍♂️','男士捂脸'],['🤦‍♀️','女士捂脸'],['🤭','捂嘴笑'],['🙈','捂眼']]){
                const before=area.value;area.focus({preventScroll:true});area.setSelectionRange(before.length,before.length);__testReveal(document.getElementById('journalEmojiButton')).click();
                const choice=[...document.querySelectorAll('.chronicle-emoji-picker button')].find(button=>button.getAttribute('aria-label')===label+' '+unicode);
                __testAssert(choice&&choice.textContent===unicode&&!choice.querySelector('img'),'Missing actual Unicode option: '+label);choice.click();
                __testAssert(area.value===before+unicode&&area.selectionStart===area.value.length&&area.selectionEnd===area.value.length,'Unicode sequence insertion changed surrounding text or caret: '+label);
            }
            await new Promise(resolve=>setTimeout(resolve,300));__testAssert(JSON.parse(localStorage.getItem('chronicle.draft.new')).body===area.value,'New Unicode sequences were not preserved in the local draft');
            // 正文下方的“表情”与“附件与工具”里的是同一个面板，同样在光标处插入。
            const inline=document.getElementById('diaryInlineEmoji'),beforeInline=area.value;
            __testAssert(inline&&inline.closest('#diaryIndentTools')&&[...document.querySelectorAll('#diaryIndentTools button')].map(button=>button.textContent).join(',')==='缩进,减少缩进,表情,图片,拍照','Inline editing bar lost its indent, emoji or image actions');
            area.focus({preventScroll:true});area.setSelectionRange(beforeInline.length,beforeInline.length);inline.click();
            const inlineChoice=document.querySelector('.chronicle-emoji-picker button[aria-label="捂脸 🤦"]');__testAssert(inlineChoice,'Inline emoji action did not open the offline picker');inlineChoice.click();
            __testAssert(area.value===beforeInline+'🤦'&&area.selectionStart===area.value.length,'Inline emoji changed surrounding text or caret');
            __testInput('#diaryContent',area.value+' [Facepalm]');window.__nativeFacepalmText=area.value;
            // 纯文本“预览”已取消（保存后列表与打开即排版效果，见下方的保存后核对）；编辑时不再出现临时阅读视图。
            __testAssert(![...document.querySelectorAll('#journalEditorTools button')].some(button=>button.textContent.trim()==='预览')&&!document.getElementById('journalReadingView')&&!area.hidden,'Removed plain-text preview surface came back');
            const markdown=__testReveal(document.getElementById('journalFormat'));__testAssert(markdown.value==='plain','New diary must start as plain text');markdown.value='markdown';markdown.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('.cmd-button[data-mode=preview]').click();
            __testAssert(document.querySelectorAll('.cmd-preview img').length===0,'Markdown reading must not convert expression tokens to images');
            __testAssert(document.querySelector('.cmd-preview').textContent.includes(window.__nativeFacepalmText)&&area.value===window.__nativeFacepalmText,'Markdown reading changed Unicode or literal tokens');document.querySelector('.cmd-preview').scrollIntoView({block:'start'});return true;
            """,15000);
        captureScreenshot("journal-unicode-emoji-reading.png");
        runJs("""
            document.getElementById('diaryCancelBtn').click();__testAssert(!document.querySelector('.chronicle-emoji-picker'),'Picker survived editor close');__testAssert(CalendarSyncModel.listDiaryEntries(MobileDiary.getDoc()).length===0,'Cancelling emoji draft wrote a diary');
            // 纯文本阅读：保存后的列表卡片与重新打开的正文都不把表情文字换成图片，也不改动 Unicode。
            const text=window.__nativeFacepalmText;__testAssert(text.length<140&&text.includes('[捂脸]')&&text.includes('[Facepalm]')&&text.includes('🤦‍♀️'),'Plain reading fixture lost its tokens');
            CalendarSyncModel.saveDiaryEntry(MobileDiary.getDoc(),{id:'native-plain-emoji',date:'2026-10-2',title:'合成表情阅读',content:text,details:{format:'plain'}});MobileDiary.persist();
            const stored=MobileDiary.getDoc().diary.entries['native-plain-emoji'].content;__testAssert(ChronicleDiaryNative.visibleBody(stored)===text,'Saving the plain diary changed its body');
            const preview=[...document.querySelectorAll('#diaryList .diary-card')].find(card=>card.textContent.includes('合成表情阅读'))?.querySelector('.diary-card-preview');
            __testAssert(preview&&preview.querySelectorAll('img').length===0,'Plain reading must not convert expression tokens to images');
            __testAssert(preview.textContent.includes(text),'Plain reading changed Unicode or literal expression tokens: '+preview.textContent);
            MobileDiary.openEditor('native-plain-emoji');
            __testAssert(document.getElementById('diaryContent').value===text&&document.getElementById('journalFormat').value==='plain'&&!document.querySelector('#diaryEditor .cmd-preview img'),'Reopening the plain diary changed its body or format');
            document.getElementById('diaryCancelBtn').click();__testAssert(MobileDiary.getDoc().diary.entries['native-plain-emoji'].content===stored,'Reading the plain diary rewrote it');return true;
            """,10000);
    }

    @Test public void nativeMemoWritesPersistAcrossActivityRecreationAndKeepJournalIndependent() throws Exception {
        JSONObject result=runJs("""
            const before=CalendarSyncModel.stableStringify(MobileDiary.getDoc());
            await MobileChronicle.switchPane('memos');await MobileMemoWorkspace.newNote();
            const title='原生合成备忘录 '+Date.now();
            __testInput('.memo-title',title);__testInput('.memo-body','合成正文，需要保留完整文字和格式。');
            __testInput('[aria-label="备忘录分类"]','合成分类');__testInput('[aria-label="备忘录标签"]','原生测试，独立数据');
            __testInput('[aria-label="备忘录正文格式"]','markdown');
            const area=document.querySelector('.memo-body');area.focus();area.setSelectionRange(0,4);
            document.querySelector('.memo-body-area [data-command=bold]').click();
            __testAssert(area.value.startsWith('**合成正文**'),'Memo Markdown toolbar did not edit textarea');
            const toolbar=document.querySelector('.memo-body-area .cmd-toolbar').getBoundingClientRect(),rect=area.getBoundingClientRect();
            __testAssert(Math.abs(toolbar.bottom-rect.top)<3,'Memo Markdown toolbar is detached from body');
            __testAssert(await MobileMemoWorkspace.beforeLeave(),'Memo save did not acknowledge durable write');
            const item=(await ChronicleMemoAdapter.list({includeDeleted:true})).find(note=>note.title===title);
            __testAssert(item&&item.format==='markdown'&&item.category==='合成分类'&&item.tags.length===2,'Memo metadata not persisted');
            __testAssert(!(await ChronicleMemoAdapter.getDraft(item.id)),'Acknowledged memo kept a stale draft');
            __testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===before,'Memo editing changed journal/calendar data');
            const names=(await Capacitor.Plugins.Filesystem.readdir({path:'chronicle-memos-v1',directory:'DATA'})).files.map(file=>file.name);
            __testAssert(names.some(name=>name.startsWith('note-'+item.id+'.')),'Memo did not use its independent native storage');
            return {id:item.id,body:item.body,title:item.title};
            """,30000);
        captureScreenshot("memo-native-editor.png");
        String id=result.getString("id"),body=result.getString("body");
        scenario.recreate();scenario.onActivity(activity->webView=activity.getBridge().getWebView());
        await("Memo bridge after Activity recreation","Boolean(window.MobileChronicle&&window.ChronicleMemoAdapter)",30000);
        JSONObject restored=runJs("const note=await ChronicleMemoAdapter.get("+JSONObject.quote(id)+");if(!note)throw Error('Memo missing after reopen');return {body:note.body,format:note.format,tags:note.tags};",15000);
        assertEquals(body,restored.getString("body"));assertEquals("markdown",restored.getString("format"));assertEquals(2,restored.getJSONArray("tags").length());
    }

    @Test public void nativeMemoFoldKeepsTextSelectionAndSaveFailureBlocksLeaving() throws Exception {
        try {
            setSyntheticWindow(1172,2748,480);
            runJs("""
                await MobileChronicle.switchPane('memos');await MobileMemoWorkspace.newNote();
                __testInput('.memo-title','折叠屏合成备忘录');__testInput('.memo-body','第一段尚在编辑，折叠和展开不能重建输入。');
                __testInput('[aria-label="备忘录正文格式"]','markdown');
                __testAssert(await MobileMemoWorkspace.beforeLeave(),'Initial memo save failed');
                window.__memoArea=document.querySelector('.memo-body');__memoArea.focus();__memoArea.setSelectionRange(2,7);window.__memoValue=__memoArea.value;
                return true;
                """,20000);
            int[][] sizes={{2200,2480,440},{2480,2200,440},{1172,2748,480}};
            for(int[] size:sizes){setSyntheticWindow(size[0],size[1],size[2]);runJs("""
                __testAssert(document.querySelector('.memo-body')===__memoArea,'Fold recreated memo textarea');
                __testAssert(__memoArea.value===__memoValue&&__memoArea.selectionStart===2&&__memoArea.selectionEnd===7,'Fold lost memo input or selection');
                __testAssert(document.documentElement.scrollWidth<=innerWidth,'Memo folded layout overflows viewport');
                __testAssert(__memoArea.getBoundingClientRect().width>220,'Memo body is squeezed by another workspace');
                return true;
                """,10000);}
            captureScreenshot("memo-native-folded.png");
            runJs("""
                const original=ChronicleMemoAdapter.save;ChronicleMemoAdapter.save=async()=>{throw Error('Synthetic disk failure');};
                __testInput('.memo-body','失败时仍保留的备忘录正文');
                __testAssert(!await MobileMemoWorkspace.beforeLeave(),'Disk failure falsely acknowledged save');
                await MobileChronicle.switchPane('diary');
                __testAssert(document.body.dataset.activePane==='memos'&&__memoArea.value==='失败时仍保留的备忘录正文','Navigation discarded unacknowledged memo');
                __testAssert((await ChronicleMemoAdapter.listDrafts()).some(draft=>draft.body==='失败时仍保留的备忘录正文'),'Failed save did not preserve native durable draft');
                ChronicleMemoAdapter.save=original;__testAssert(await MobileMemoWorkspace.beforeLeave(),'Retry failed to save retained input');
                await MobileChronicle.switchPane('diary');__testAssert(document.body.dataset.activePane==='diary','Successful retry did not allow navigation');return true;
                """,30000);
        } finally { hideSyntheticKeyboard();resetSyntheticWindow(); }
    }

    // 备忘录先看后改：新建直接进编辑（手机窄屏是整屏页）；点卡片先进阅读页（Markdown 渲染出来）；“编辑”“完成”来回；返回键逐层返回，页面带退场动画关掉。
    @Test public void nativeMemoOpensReaderFirstOnAFullPageAndBackKeyUnwindsIt() throws Exception {
        try {
            setSyntheticWindow(1172,2748,480);
            runJs("""
                await MobileChronicle.switchPane('memos');await MobileMemoWorkspace.newNote();
                __testAssert(MobileMemoWorkspace.mode()==='editor','New memo must open straight in the editor');
                // 整屏页从右侧推进来：等进场动画播完再量位置。
                const page=document.querySelector('.memo-page');await Promise.all(page.getAnimations().map(animation=>animation.finished.catch(()=>{})));const box=page.getBoundingClientRect();
                __testAssert(page.classList.contains('show')&&Math.abs(box.left)<1&&Math.abs(box.width-innerWidth)<1&&box.height>=innerHeight-1,'Memo page does not cover the screen: '+[box.left,box.top,box.width,box.height,innerWidth,innerHeight].join());
                __testAssert(document.querySelector('#mobileMemoContent .memo-list')&&!document.querySelector('#mobileMemoContent .memo-body'),'Memo list must stay in its pane while the page holds the editor');
                __testInput('.memo-title','原生先看后改备忘录');__testInput('.memo-body','# 小标题\\n\\n- 第一项\\n- 第二项');__testInput('[aria-label="备忘录正文格式"]','markdown');
                page.querySelector('.memo-done-button').click();
                for(let i=0;i<120&&MobileMemoWorkspace.mode()!=='list';i++)await new Promise(resolve=>setTimeout(resolve,50));
                __testAssert(MobileMemoWorkspace.mode()==='list'&&!page.classList.contains('show'),'Done on a new memo must save and return to the list');
                const saved=(await ChronicleMemoAdapter.list()).find(note=>note.title==='原生先看后改备忘录');
                __testAssert(saved&&saved.format==='markdown'&&saved.body.includes('第二项'),'Done did not save the memo');
                const card=[...document.querySelectorAll('#mobileMemoContent .memo-note-card')].find(item=>item.textContent.includes('原生先看后改备忘录'));
                __testAssert(card,'Saved memo is missing from the list');card.click();
                for(let i=0;i<120&&MobileMemoWorkspace.mode()!=='reader';i++)await new Promise(resolve=>setTimeout(resolve,50));
                __testAssert(MobileMemoWorkspace.mode()==='reader'&&page.classList.contains('show')&&!page.classList.contains('is-leaving'),'Tapping a memo must open the reader first');
                const reading=page.querySelector('.memo-reading');
                __testAssert(!reading.hidden&&reading.querySelector('.diary-reader-title').textContent.trim()==='原生先看后改备忘录'&&reading.querySelectorAll('.diary-reader-text li').length===2&&reading.querySelector('.diary-reader-text :is(h1,h2,h3)'),'Reader did not render the Markdown memo');
                __testAssert(page.querySelector('.memo-title').hidden&&page.querySelector('.memo-body-area').hidden&&page.querySelector('.memo-metadata').hidden,'Editing fields are visible in the reader');
                const edit=page.querySelector('.memo-edit-button').getBoundingClientRect();
                __testAssert(edit.height>=39.5&&page.querySelector('.memo-done-button').hidden,'Reader header must offer Edit only');
                page.querySelector('.memo-edit-button').click();
                __testAssert(MobileMemoWorkspace.mode()==='editor'&&!page.querySelector('.memo-body-area').hidden&&reading.hidden,'Edit did not switch to the editor');
                const area=page.querySelector('.memo-body');area.focus();await new Promise(resolve=>setTimeout(resolve,120));
                const tools=page.querySelector('.writing-tools');
                __testAssert(tools.classList.contains('is-active')&&[...tools.querySelectorAll('button')].map(button=>button.textContent).join(',')==='缩进,减少缩进,表情,图片,拍照','Memo writing tools must match the diary bar');
                area.blur();return true;
                """,40000);
            captureScreenshot("memo-native-page-editor.png");
            hideSyntheticKeyboard();instrumentation.waitForIdleSync();
            instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
            await("Back from the memo editor returns to the reader","window.MobileMemoWorkspace.mode()==='reader'",10000);
            captureScreenshot("memo-native-page-reader.png");
            instrumentation.sendKeyDownUpSync(android.view.KeyEvent.KEYCODE_BACK);
            await("Back from the memo reader returns to the list","window.MobileMemoWorkspace.mode()==='list'&&!document.querySelector('.memo-page').classList.contains('show')",10000);
            await("The closed memo page finishes its exit animation","!document.querySelector('.memo-page').classList.contains('is-leaving')&&getComputedStyle(document.querySelector('.memo-page')).display==='none'",5000);
            runJs("__testAssert(document.body.dataset.activePane==='memos','Back left the memo workspace');return true;",5000);
        } finally { hideSyntheticKeyboard();resetSyntheticWindow(); }
    }

    // 左右滑动切换页面：真实手指在日历页向左滑到日记、再向右滑回日历；竖着滑不切换；整屏页开着时不切换。
    @Test public void nativeHorizontalSwipeSwitchesBetweenNeighbouringPanes() throws Exception {
        try {
            setSyntheticWindow(1172,2748,480);
            JSONObject swipe=runJs("""
                await MobileChronicle.switchPane('calendar');
                // 月历先回到本月（别的用例可能翻到过别的月份）：日历页上往后滑，只有眼前是本月时才换到日记，否则是翻到下一个月。
                const today=new Date();MobileChronicle.openDate(MobileChronicle.getCurrentTableId(),today.getFullYear()+'-'+(today.getMonth()+1)+'-'+today.getDate());
                await new Promise(resolve=>setTimeout(resolve,400));
                __testAssert(document.querySelector('#daysGrid .day.today'),'The calendar did not return to the current month');
                __testAssert(window.MobilePaneSwipe&&MobilePaneSwipe.neighbour(-1)==='diary','Swipe navigation is not installed');
                return {right:innerWidth*0.78,left:innerWidth*0.22,y:innerHeight*0.55,top:innerHeight*0.3,width:innerWidth};
                """,15000);
            dragFinger(swipe,"right","y","left","y");
            await("Swiping left on the calendar opens the diary","document.body.dataset.activePane==='diary'",8000);
            await("The swipe marker clears after the page settles","!document.body.classList.contains('pane-swiping')",5000);
            dragFinger(swipe,"left","y","right","y");
            await("Swiping right returns to the calendar","document.body.dataset.activePane==='calendar'",8000);
            dragFinger(swipe,"right","y","right","top");
            SystemClock.sleep(500);
            runJs("__testAssert(document.body.dataset.activePane==='calendar','A vertical drag must not switch pages');const pane=document.querySelector('.pane.visible');__testAssert(!pane.style.transform,'Pane kept a leftover transform: '+pane.style.transform);return true;",5000);
            // 日历页上左右滑先翻月：往右滑是上一个月（仍在日历页）；上一个月还没到本月，往左滑翻回本月；到了本月再往左滑才换到日记（上面已经验证过）。
            runJs("await new Promise(resolve=>setTimeout(resolve,300));window.__monthBefore=document.getElementById('monthTitle').textContent;__testAssert(!MobilePaneSwipe.sliding(),'A slide is still running before the month swipe');return true;",5000);
            dragFinger(swipe,"left","y","right","y");
            await("Swiping right on the calendar shows the previous month","document.getElementById('monthTitle').textContent!==window.__monthBefore&&!MobilePaneSwipe.sliding()",8000);
            runJs("""
                const now=new Date(),previous=new Date(now.getFullYear(),now.getMonth()-1,1),first=document.querySelector('#daysGrid .day[data-date]').dataset.date,grid=document.getElementById('daysGrid'),pane=document.getElementById('paneCalendar');
                __testAssert(document.body.dataset.activePane==='calendar','The month swipe must stay on the calendar: '+document.body.dataset.activePane);
                __testAssert(first===previous.getFullYear()+'-'+(previous.getMonth()+1)+'-1','The grid must show the previous month, got '+first);
                __testAssert(!document.querySelector('.calendar-month-peer, .pane-swipe-peer'),'The temporary month grid was left behind');
                __testAssert(!grid.style.transform&&!grid.style.willChange&&pane.scrollLeft===0&&grid.getBoundingClientRect().left>=0,'The month grid did not settle back in place: '+grid.getAttribute('style')+' scrollLeft '+pane.scrollLeft);
                __testAssert(!document.documentElement.classList.contains('pane-sliding')&&!document.body.classList.contains('pane-swiping'),'Slide markers were left behind');
                return true;
                """,8000);
            dragFinger(swipe,"right","y","left","y");
            await("Swiping left from an earlier month returns to this month without leaving the calendar","document.getElementById('monthTitle').textContent===window.__monthBefore&&!MobilePaneSwipe.sliding()",8000);
            runJs("__testAssert(document.body.dataset.activePane==='calendar','Swiping left from an earlier month must turn the month, not the page');__testAssert(!document.querySelector('.calendar-month-peer, .pane-swipe-peer')&&!document.getElementById('daysGrid').style.transform,'Month slide left temporary state behind');return true;",5000);
            // 整屏页（新建备忘录的编辑页）开着时，在上面横滑不换页。
            runJs("await MobileChronicle.switchPane('memos');await MobileMemoWorkspace.newNote();__testAssert(document.querySelector('.memo-page').classList.contains('show'),'Memo page did not open');return true;",15000);
            dragFinger(swipe,"right","y","left","y");
            SystemClock.sleep(500);
            runJs("__testAssert(document.body.dataset.activePane==='memos'&&MobileMemoWorkspace.mode()==='editor','Swiping over a full page must not switch panes');await MobileMemoWorkspace.back();return true;",10000);
        } finally { hideSyntheticKeyboard();resetSyntheticWindow(); }
    }

    // 弹层关闭有退场动画：关闭的状态立即生效，画面多留一小会儿且点不到，之后彻底隐藏；退场途中再打开会立刻取消退场。页面切换记下方向。
    @Test public void nativeSheetsLeaveWithAnExitAnimationWithoutDelayingState() throws Exception {
        JSONObject result=runJs("""
            await MobileChronicle.switchPane('calendar');
            const mask=document.getElementById('editorMask'),frame=()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
            const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
            MobileChronicle.openJournalDay('2021-3-3');await frame();
            __testAssert(mask.classList.contains('show'),'Day editor did not open');
            document.getElementById('editorCancelBtn').click();
            __testAssert(!mask.classList.contains('show'),'Closing must take effect immediately');
            await frame();
            const leaving=mask.classList.contains('is-leaving');
            if(!reduced){
                __testAssert(leaving&&getComputedStyle(mask).display!=='none'&&getComputedStyle(mask).pointerEvents==='none'&&mask.getAttribute('aria-hidden')==='true','Closed sheet must stay painted but inert while it leaves');
                MobileChronicle.openJournalDay('2021-3-3');await frame();
                __testAssert(mask.classList.contains('show')&&!mask.classList.contains('is-leaving')&&getComputedStyle(mask).pointerEvents!=='none','Reopening during the exit must cancel it');
                document.getElementById('editorCancelBtn').click();
            }
            for(let i=0;i<80&&mask.classList.contains('is-leaving');i++)await new Promise(resolve=>setTimeout(resolve,50));
            __testAssert(!mask.classList.contains('show')&&!mask.classList.contains('is-leaving')&&getComputedStyle(mask).display==='none'&&mask.getAttribute('aria-hidden')!=='true','Exit animation left the sheet behind');
            await MobileChronicle.switchPane('diary');const forward=document.body.dataset.motionDirection;
            await MobileChronicle.switchPane('calendar');const back=document.body.dataset.motionDirection;
            __testAssert(forward==='forward'&&back==='back','Pane switches must record their direction: '+forward+','+back);
            return {reduced,leaving};
            """,30000);
        if(!result.getBoolean("reduced"))assertTrue("Exit animation never ran on the device WebView",result.getBoolean("leaving"));
    }

    @Test public void globalThemesPersistAcrossRecreationAndPreserveMemoFold() throws Exception {
        try {
            setSyntheticWindow(1172,2748,480);
            JSONObject saved=runJs("""
                const before=CalendarSyncModel.stableStringify(MobileDiary.getDoc());
                await MobileChronicle.switchPane('memos');await MobileMemoWorkspace.newNote();
                __testInput('.memo-title','主题切换合成备忘录');
                __testInput('.memo-body','切换主题和展开屏幕时保留这段文字。');
                __testAssert(await MobileMemoWorkspace.beforeLeave(),'Memo was not durably saved');
                window.__themeMemoArea=document.querySelector('.memo-body');
                __themeMemoArea.focus();__themeMemoArea.setSelectionRange(2,8);window.__themeMemoBody=__themeMemoArea.value;
                document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('appearance');
                const choices=[...document.querySelectorAll('[data-theme-choice]')];
                __testAssert(choices.length===8,'Eight global theme choices missing');
                for(const id of ['paper','sage','porcelain','rose','sand','ink','mist','dusk']){
                    document.querySelector('[data-theme-choice="'+id+'"]').click();
                    __testAssert(document.documentElement.dataset.appTheme===id,'Theme did not apply immediately');
                    __testAssert(localStorage.getItem('chronicleTheme')===id,'Theme preference not saved');
                    __testAssert(__themeMemoArea===document.querySelector('.memo-body')&&__themeMemoArea.value===__themeMemoBody,'Theme rebuilt or changed memo text');
                }
                __testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===before,'Theme changed journal data');
                document.getElementById('settingsCloseBtn').click();
                const item=(await ChronicleMemoAdapter.list()).find(note=>note.title==='主题切换合成备忘录');
                return {id:item.id,body:item.body};
                """,30000);
            for(int[] size:new int[][]{{2200,2480,440},{2480,2200,440},{1172,2748,480}}){
                setSyntheticWindow(size[0],size[1],size[2]);
                runJs("""
                    __testAssert(document.documentElement.dataset.appTheme==='dusk','Fold reset theme');
                    __testAssert(document.querySelector('.memo-body')===__themeMemoArea&&__themeMemoArea.value===__themeMemoBody,'Fold replaced memo');
                    __testAssert(document.documentElement.scrollWidth<=innerWidth,'Theme caused fold overflow');
                    return true;
                    """,10000);
            }
            hideSyntheticKeyboard();
            assertSystemNavigationSafe("original memo theme-and-fold writing sequence");
            captureScreenshot("theme-native-dusk-memo.png");
            scenario.recreate();scenario.onActivity(activity->webView=activity.getBridge().getWebView());
            await("Restored appearance","Boolean(window.ChronicleTheme&&window.ChronicleMemoAdapter)&&document.documentElement.dataset.appTheme==='dusk'",30000);
            JSONObject result=runJs("const note=await ChronicleMemoAdapter.get("+JSONObject.quote(saved.getString("id"))+");return {body:note.body,theme:document.documentElement.dataset.appTheme,mode:document.documentElement.dataset.themeMode};",15000);
            assertEquals(saved.getString("body"),result.getString("body"));assertEquals("dusk",result.getString("theme"));assertEquals("dark",result.getString("mode"));
        } finally {hideSyntheticKeyboard();resetSyntheticWindow();}
    }

    @Test public void diaryFiltersStayReachableAndMemoriesRemainOutsideThePanelAcrossFolds() throws Exception {
        try {
            runJs("""
                localStorage.setItem('chronicle.autoContext','false');
                const doc=MobileDiary.getDoc(),today=MobileDiary.todayKey(),parts=today.split('-').map(Number);
                doc.diary.categories={filterWork:{name:'工作',order:0,updatedAt:1},filterStudy:{name:'学习与生活',order:1,updatedAt:1}};
                const tags=['游戏','电影','acgn随想','句子','阅读','其它','电视剧','galgame/日系文字冒险游戏','动画观后感','比较重要吧','笔记'];
                CalendarSyncModel.saveDiaryEntry(doc,{id:'filter-memory',date:(parts[0]-1)+'-'+parts[1]+'-'+parts[2],title:'那年今日的合成日记',content:'合成回忆第一段正文。\\n第二段摘要始终与日记列表在一起。',category:'filterWork',tags,images:[]});
                CalendarSyncModel.saveDiaryEntry(doc,{id:'filter-today',date:today,title:'今天的合成日记',content:'列表正文保持可读。',tags:[],images:[]});
                MobileDiary.persist();await MobileChronicle.flushLocal();MobileChronicle.switchPane('diary');
                localStorage.setItem('diaryOnThisDayState','collapsed');MobileDiary.render();
                window.__filterDocument=CalendarSyncModel.stableStringify(doc);
                __testAssert(getComputedStyle(document.body).fontSize==='14px','Android interface type should be compact');
                __testAssert(ChronicleFonts.get().diary===15&&ChronicleFonts.get().editor===17,'Android reading/writing profile missing');
                return true;
                """,15000);
            int[][] sizes={{1172,2748,480},{2200,2480,440},{2748,1172,480}};
            for(int i=0;i<sizes.length;i++) {
                setSyntheticWindow(sizes[i][0],sizes[i][1],sizes[i][2]);
                runJs("""
                    const fold=document.getElementById('diaryFilters');fold.open=true;
                    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                    const panel=fold.querySelector('.diary-filter-panel'),rect=panel.getBoundingClientRect(),body=panel.querySelector('.diary-filter-body');
                    __testAssert(rect.left>=0&&rect.right<=innerWidth+1&&rect.bottom<=innerHeight,'Filter panel extends beyond the viewport');
                    __testAssert(body.scrollWidth<=body.clientWidth+1,'Filter tags overflow sideways');
                    __testAssert(!fold.contains(document.getElementById('diaryOnThisDay')),'Memory content must remain outside filters');
                    const header=panel.querySelector('.diary-filter-header').getBoundingClientRect().top;
                    const toggle=document.getElementById('diaryOnThisDayShowBtn');toggle.scrollIntoView({block:'nearest'});
                    const r=toggle.getBoundingClientRect();__testAssert(r.width===36&&r.height===22,'Memory switch was inflated by input styles');
                    __testAssert(panel.querySelector('.diary-filter-header').getBoundingClientRect().top===header,'Filter actions must remain visible while scrolling');
                    document.getElementById('diaryFiltersDone').click();
                    __testAssert(!fold.open&&document.activeElement.id==='diaryFilterSummary','Done must close the filter and return focus');
                    fold.open=true;body.scrollTop=0;return true;
                    """,10000);
                captureScreenshot("diary-compact-filters-"+i+".png");
                runJs("document.getElementById('diaryFiltersDone').click();return true;",10000);
            }
            runJs("""
                document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('appearance');document.querySelector('[data-theme-choice="ink"]').click();document.getElementById('settingsCloseBtn').click();
                document.getElementById('diaryFilters').open=true;
                const toggle=document.getElementById('diaryOnThisDayShowBtn');toggle.checked=false;toggle.dispatchEvent(new Event('change',{bubbles:true}));
                __testAssert(getComputedStyle(document.getElementById('diaryOnThisDay')).display==='none','Memory off failed');
                toggle.checked=true;toggle.dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('diaryFiltersDone').click();
                __testAssert(document.querySelector('.diary-memory-preview')?.textContent.includes('合成回忆第一段正文'),'Memory preview was lost');
                __testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===__filterDocument,'Filters changed record data');return true;
                """,10000);
            setSyntheticWindow(1172,2748,480);captureScreenshot("diary-compact-memory-night.png");
        } finally {hideSyntheticKeyboard();resetSyntheticWindow();}
    }

    @Test public void independentFontSizesPersistAcrossRecreationAndDoNotChangeRecords() throws Exception {
        try {
            setSyntheticWindow(1172,2748,480);
            JSONObject before=runJs("""
                const doc=CalendarSyncModel.stableStringify(MobileDiary.getDoc());
                const native=(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value;
                document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('appearance');
                __testAssert(document.querySelectorAll('[data-font-setting]').length===7,'Seven independent size controls missing');
                __testAssert(ChronicleFonts.get().editor===17,'Android compact writing default should be 17px');
                for(const [key,value] of Object.entries({calendar:20,diary:21,memos:22,tasks:23,usage:24,review:25,editor:26}))__testInput('[data-font-setting="'+key+'"]',String(value));
                __testAssert(CalendarSyncModel.stableStringify(MobileDiary.getDoc())===doc,'Font preference changed diary document');
                __testAssert((await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value===native,'Font preference wrote syncDoc');
                document.getElementById('settingsCloseBtn').click();
                MobileChronicle.switchPane('diary');MobileDiary.openEditor();
                __testInput('#diaryContent','字号切换与折叠时保留的合成正文');
                __testAssert(getComputedStyle(document.getElementById('diaryContent')).fontSize==='26px','Writing size not applied');
                __testAssert(parseFloat(getComputedStyle(document.getElementById('diaryTitle')).fontSize)>26,'Title should remain larger');
                return {doc,native};
                """,15000);
            for(int[] size:new int[][]{{2200,2480,440},{1172,2748,480}}){
                setSyntheticWindow(size[0],size[1],size[2]);
                runJs("""
                    __testAssert(document.getElementById('diaryContent').value==='字号切换与折叠时保留的合成正文','Fold lost writing');
                    __testAssert(getComputedStyle(document.getElementById('diaryContent')).fontSize==='26px','Fold reset writing size');
                    document.getElementById('settingsBtn').click();MobileSettingsMenu.showSection('appearance');
                    const panel=document.querySelector('.chronicle-font-settings');
                    __testAssert(panel.scrollWidth<=panel.clientWidth+1,'Font settings overflow cover screen');
                    document.getElementById('settingsCloseBtn').click();return true;
                    """,10000);
            }
            runJs("document.getElementById('diaryCancelBtn').click();return true;",10000);
            hideSyntheticKeyboard();scenario.recreate();scenario.onActivity(activity->webView=activity.getBridge().getWebView());
            // 2.41.0 起大文档从文件异步读入：重建后要等日记文档装载完成再比较，否则偶尔读到 null。
            await("Restored local fonts","Boolean(window.ChronicleFonts&&window.MobileDiary?.getDoc()?.diary)&&ChronicleFonts.get().editor===26",30000);
            JSONObject restored=runJs("return {fonts:ChronicleFonts.get(),doc:CalendarSyncModel.stableStringify(MobileDiary.getDoc()),native:(await Capacitor.Plugins.CalendarWidget.readDocument({key:'syncDoc'})).value};",10000);
            assertEquals(21,restored.getJSONObject("fonts").getInt("diary"));assertEquals(25,restored.getJSONObject("fonts").getInt("review"));
            assertEquals(before.getString("doc"),restored.getString("doc"));assertEquals(before.opt("native"),restored.opt("native"));
        } finally {hideSyntheticKeyboard();resetSyntheticWindow();}
    }

    @Test public void themeSystemNavigationInsetsStaySafeAcrossFoldAndRotation() throws Exception {
        try {
            hideSyntheticKeyboard();
            runJs("""
                await MobileChronicle.switchPane('memos');await MobileMemoWorkspace.newNote();
                __testInput('.memo-title','系统导航安全区合成写作');
                __testInput('.memo-body','折叠和切换主题后，正文与系统导航都必须保持可用。');
                __testAssert(await MobileMemoWorkspace.beforeLeave(),'Synthetic memo save failed');
                window.__insetsWritingArea=document.querySelector('.memo-body');
                window.__insetsWritingBody=__insetsWritingArea.value;
                __insetsWritingArea.focus();__insetsWritingArea.setSelectionRange(2,8);return true;
                """,20000);
            int[][] sizes={{1080,2400,420},{1172,2748,480},{2200,2480,440},{2480,2200,440},{1172,2748,480}};
            for(int[] size:sizes){
                setSyntheticWindow(size[0],size[1],size[2]);
                for(String theme:new String[]{"paper","dusk"}){
                    runJs("ChronicleTheme.select("+JSONObject.quote(theme)+");__testAssert(document.querySelector('.memo-body')===__insetsWritingArea&&__insetsWritingArea.value===__insetsWritingBody,'Theme or fold replaced writing input');__insetsWritingArea.focus();__insetsWritingArea.setSelectionRange(2,8);return true;",10000);
                    hideSyntheticKeyboard();
                    assertSystemNavigationSafe("theme="+theme+" dimensions="+size[0]+"x"+size[1]);
                }
            }
            captureScreenshot("theme-system-navbar-safe.png");
        } finally {hideSyntheticKeyboard();resetSyntheticWindow();}
    }

    private void assertSystemNavigationSafe(String stage) throws Exception {
        JSONObject geometry=stableSystemNavigationGeometry();
        JSONObject css=runJs("const rect=document.querySelector('.bottom-nav').getBoundingClientRect();return {width:innerWidth,height:innerHeight,left:rect.left,right:rect.right,bottom:rect.bottom,top:rect.top,safe:getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom')};",10000);
        double scale=geometry.getDouble("webWidth")/css.getDouble("width");
        double bottom=geometry.getDouble("webY")+css.getDouble("bottom")*scale;
        double left=geometry.getDouble("webX")+css.getDouble("left")*scale;
        double right=geometry.getDouble("webX")+css.getDouble("right")*scale;
        double safeBottom=geometry.getDouble("windowBottom")-geometry.getDouble("navBottom");
        double safeLeft=geometry.getDouble("windowLeft")+geometry.getDouble("navLeft");
        double safeRight=geometry.getDouble("windowRight")-geometry.getDouble("navRight");
        String detail=" "+stage+" native="+geometry+" css="+css;
        assertTrue("Fixture must expose actual system navigation insets"+detail,geometry.getInt("navBottom")+geometry.getInt("navLeft")+geometry.getInt("navRight")>0);
        assertTrue("App navigation overlaps Android bottom navigation"+detail,bottom<=safeBottom+2);
        assertTrue("App navigation overlaps Android side navigation"+detail,left>=safeLeft-2&&right<=safeRight+2);
    }

    private JSONObject stableSystemNavigationGeometry() throws Exception {
        long deadline=SystemClock.elapsedRealtime()+7000;JSONObject previous=null,last=null;int stable=0;
        while(SystemClock.elapsedRealtime()<deadline){
            instrumentation.waitForIdleSync();
            AtomicReference<JSONObject> result=new AtomicReference<>();
            scenario.onActivity(activity->{
                try {
                    android.view.Window window=activity.getWindow();android.view.View decor=window.getDecorView();
                    androidx.core.view.WindowInsetsCompat insets=androidx.core.view.ViewCompat.getRootWindowInsets(decor);
                    androidx.core.graphics.Insets nav=insets==null?androidx.core.graphics.Insets.NONE:insets.getInsets(androidx.core.view.WindowInsetsCompat.Type.navigationBars());
                    android.graphics.Rect bounds;
                    if(Build.VERSION.SDK_INT>=30)bounds=activity.getWindowManager().getCurrentWindowMetrics().getBounds();
                    else {android.util.DisplayMetrics metrics=new android.util.DisplayMetrics();activity.getWindowManager().getDefaultDisplay().getRealMetrics(metrics);bounds=new android.graphics.Rect(0,0,metrics.widthPixels,metrics.heightPixels);}
                    int[] at=new int[2];webView.getLocationOnScreen(at);
                    result.set(new JSONObject().put("windowLeft",bounds.left).put("windowRight",bounds.right).put("windowBottom",bounds.bottom)
                        .put("webX",at[0]).put("webY",at[1]).put("webWidth",webView.getWidth()).put("webHeight",webView.getHeight())
                        .put("navBottom",nav.bottom).put("navLeft",nav.left).put("navRight",nav.right)
                        .put("flags",window.getAttributes().flags).put("systemUi",decor.getSystemUiVisibility())
                        .put("imeVisible",insets!=null&&insets.isVisible(androidx.core.view.WindowInsetsCompat.Type.ime())));
                }catch(Exception error){throw new RuntimeException(error);}
            });
            last=result.get();
            // IME/density transitions can briefly report a stable zero-inset
            // frame. Wait for the actual system bar before testing overlap.
            boolean navigationReady=last!=null&&last.optInt("navBottom")+last.optInt("navLeft")+last.optInt("navRight")>0;
            if(navigationReady&&!last.optBoolean("imeVisible")&&previous!=null&&last.toString().equals(previous.toString()))stable++;else stable=0;
            if(stable>=3)return last;
            previous=last;SystemClock.sleep(160);
        }
        throw new AssertionError("Android navigation insets did not stabilize: "+last);
    }

    private void captureScreenshot(String name) throws Exception {
        runJs("""
            const bounded=(promise,label)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Capture barrier: '+label)),3000);Promise.resolve(promise).then(value=>{clearTimeout(timer);resolve(value);},error=>{clearTimeout(timer);reject(error);});});
            if(document.fonts)await bounded(document.fonts.ready,'fonts '+document.fonts.status);
            // Hidden/collapsed and offscreen content may have a suspended
            // animation timeline. Only visible pixels matter to this capture.
            const finite=(document.getAnimations?.()||[]).filter(animation=>{
                const target=animation.effect?.target,r=target?.getBoundingClientRect?.();
                if(target?.closest?.('details:not([open]),[hidden]'))return false;
                return animation.playState==='running'&&Number.isFinite(animation.effect?.getComputedTiming().endTime)&&r&&r.width>0&&r.height>0&&r.bottom>0&&r.top<innerHeight&&r.right>0&&r.left<innerWidth;
            });
            await bounded(Promise.allSettled(finite.map(animation=>animation.finished)),'animations '+finite.map(animation=>String(animation.effect?.target?.className)+' / '+animation.playState+' / '+animation.currentTime+' / '+animation.effect?.getComputedTiming().endTime).join('; '));
            await bounded(new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))),'animation frame');
            return true;
            """, 10000);
        if (name.equals("journal-editor.png")) {
            assertTrue("Editor must still be open for its screenshot", (Boolean) evaluate("MobileDiary.isEditing() && document.getElementById('diaryEditor').getBoundingClientRect().height>0"));
        }
        CountDownLatch rendered = new CountDownLatch(1);
        instrumentation.runOnMainSync(() -> webView.postVisualStateCallback(System.nanoTime(), new WebView.VisualStateCallback() {
            @Override public void onComplete(long requestId) { webView.invalidate(); rendered.countDown(); }
        }));
        assertTrue("WebView visual state did not commit", rendered.await(10, TimeUnit.SECONDS));
        instrumentation.waitForIdleSync();
        SystemClock.sleep(100); // Allow the frame scheduled by the visual-state callback to reach the compositor.
        Bitmap bitmap = instrumentation.getUiAutomation().takeScreenshot();
        assertNotNull("Instrumentation screenshot unavailable", bitmap);
        File directory = new File(context.getExternalFilesDir(null), "screenshots");
        assertTrue(directory.isDirectory() || directory.mkdirs());
        try (FileOutputStream output = new FileOutputStream(new File(directory, name))) {
            assertTrue(bitmap.compress(Bitmap.CompressFormat.PNG, 100, output));
        } finally { bitmap.recycle(); }
    }

    /** Only the system permission-controller's explicit DENY buttons are eligible. */
    private void denyPermissionRequest(String expression, String label) throws Exception {
        AccessibilityServiceInfo service = instrumentation.getUiAutomation().getServiceInfo();
        service.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
        instrumentation.getUiAutomation().setServiceInfo(service);
        evaluate("(window.__permissionProbe={done:false},Promise.resolve(" + expression + ").then(value=>window.__permissionProbe={done:true,value},error=>window.__permissionProbe={done:true,error:String(error)}),true)");
        long deadline = SystemClock.elapsedRealtime() + 20000;
        boolean deniedDialog = false;
        while (SystemClock.elapsedRealtime() < deadline) {
            JSONObject result = (JSONObject) evaluate("window.__permissionProbe");
            if (result.optBoolean("done")) {
                assertFalse(label + " bridge rejected instead of returning status", result.has("error"));
                assertEquals(label + " must return denied", "denied", result.getJSONObject("value").getString("status"));
                System.out.println("Permission denial " + label + ": " + (deniedDialog ? "system dialog denied" : "OS already denied without dialog"));
                return;
            }
            AccessibilityNodeInfo root = instrumentation.getUiAutomation().getRootInActiveWindow();
            if (root != null) {
                String controller = String.valueOf(root.getPackageName());
                if (controller.equals("com.android.permissioncontroller") || controller.equals("com.google.android.permissioncontroller")) {
                    for (String id : new String[]{"permission_deny_button", "permission_deny_and_dont_ask_again_button"}) {
                        List<AccessibilityNodeInfo> nodes;
                        try{nodes=root.findAccessibilityNodeInfosByViewId(controller + ":id/" + id);}catch(RuntimeException staleTree){continue;}
                        if(nodes==null)continue;
                        for (AccessibilityNodeInfo node : nodes) {
                            if (node.isVisibleToUser() && node.isEnabled() && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                                deniedDialog = true;
                                break;
                            }
                        }
                        if (deniedDialog) break;
                    }
                }
            }
            SystemClock.sleep(100);
        }
        throw new AssertionError(label + " permission denial timed out without granting any permission");
    }

    /** Async JS executes in the actual app WebView, retaining real Capacitor bridges. */
    private JSONObject runJs(String body, long timeoutMs) throws Exception {
        String token = "test" + System.nanoTime();
        evaluate("(window.__instrumentationResults=window.__instrumentationResults||{},window.__instrumentationResults['" + token + "']={done:false},"
            + "Promise.resolve().then(async()=>{" + body + "}).then(value=>window.__instrumentationResults['" + token + "']={done:true,ok:true,value:value===undefined?null:value},"
            + "error=>window.__instrumentationResults['" + token + "']={done:true,ok:false,error:String(error&&error.stack||error)}),true)");
        long deadline = SystemClock.elapsedRealtime() + timeoutMs;
        while (SystemClock.elapsedRealtime() < deadline) {
            Object value = evaluate("window.__instrumentationResults['" + token + "']");
            if (value instanceof JSONObject && ((JSONObject) value).optBoolean("done")) {
                JSONObject result = (JSONObject) value;
                assertTrue("WebView integration assertion: " + result.optString("error"), result.optBoolean("ok"));
                Object payload = result.opt("value");
                return payload instanceof JSONObject ? (JSONObject) payload : new JSONObject().put("value", payload);
            }
            SystemClock.sleep(75);
        }
        throw new AssertionError("WebView async operation timed out after " + timeoutMs + " ms");
    }

    /** A real keyboard animates in and the page follows on the next frame; check layout only once the viewport has stopped moving. A layout that never adapts still times out. */
    private void awaitImeLayout(String description, String saveId, String containerId) throws Exception {
        await(description, "new Promise(done=>{const before=visualViewport.height;requestAnimationFrame(()=>requestAnimationFrame(()=>{const v=visualViewport,s=document.getElementById('" + saveId + "').getBoundingClientRect(),c=document.getElementById('" + containerId + "').getBoundingClientRect();done(Math.abs(v.height-before)<1&&s.top>=v.offsetTop-1&&s.bottom<=v.offsetTop+v.height+1&&c.height<=v.height+1);}));})", 10000);
    }
    private void await(String description, String expression, long timeoutMs) throws Exception {
        long deadline = SystemClock.elapsedRealtime() + timeoutMs;
        while (SystemClock.elapsedRealtime() < deadline) {
            // Conditions can include real asynchronous Capacitor Preferences reads.
            JSONObject result = runJs("return {ready:Boolean(await (" + expression + "))};", Math.min(timeoutMs, 5000));
            if (result.optBoolean("ready")) return;
            SystemClock.sleep(100);
        }
        throw new AssertionError(description + " timed out after " + timeoutMs + " ms");
    }

    private Object evaluate(String expression) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        AtomicReference<String> result = new AtomicReference<>();
        instrumentation.runOnMainSync(() -> webView.evaluateJavascript(
            "(()=>{try{return JSON.stringify({ok:true,value:(" + expression + ")});}catch(error){return JSON.stringify({ok:false,error:String(error&&error.stack||error)});}})()",
            value -> { result.set(value); done.countDown(); }));
        assertTrue("WebView evaluation callback timed out", done.await(10, TimeUnit.SECONDS));
        Object decoded = new JSONTokener(result.get()).nextValue();
        assertTrue("WebView returned no JSON result", decoded instanceof String);
        JSONObject envelope = new JSONObject((String) decoded);
        assertTrue("WebView expression failed: " + envelope.optString("error"), envelope.optBoolean("ok"));
        return envelope.opt("value");
    }
}
