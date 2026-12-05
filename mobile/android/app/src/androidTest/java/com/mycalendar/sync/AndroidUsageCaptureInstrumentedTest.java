package com.mycalendar.sync;
import static org.junit.Assert.*;
import android.app.Instrumentation;
import android.content.Context;
import android.content.ContextWrapper;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.io.File;
import java.io.FileInputStream;
import java.util.Locale;
import java.util.UUID;

/** OS event collection on a guarded disposable emulator; no user's local/cloud data. */
@RunWith(AndroidJUnit4.class)
public class AndroidUsageCaptureInstrumentedTest {
    private Instrumentation instrumentation;private Context context;private AndroidUsageStore store;private File fixture;
    @Before public void setup()throws Exception{
        instrumentation=InstrumentationRegistry.getInstrumentation();assertEquals("true",InstrumentationRegistry.getArguments().getString("chronicleIsolatedEmulator"));
        String device=(Build.FINGERPRINT+" "+Build.MODEL+" "+Build.HARDWARE).toLowerCase(Locale.ROOT);assertTrue("Never run on physical phones",device.contains("emulator")||device.contains("sdk_gphone")||device.contains("ranchu"));
        Context target=instrumentation.getTargetContext();fixture=new File(target.getCacheDir(),"usage-capture-fixture-"+UUID.randomUUID());assertTrue(fixture.mkdirs());
        context=new ContextWrapper(target){@Override public File getFilesDir(){return fixture;}@Override public Context getApplicationContext(){return this;}};
        resetSingleton();shell("input keyevent 224");shell("wm dismiss-keyguard");shell("input keyevent 3");SystemClock.sleep(2500);shell("appops set "+context.getPackageName()+" GET_USAGE_STATS deny");
        store=AndroidUsageStore.get(context);store.setSettings(new JSONObject().put("syncEnabled",false));
    }
    @After public void cleanup()throws Exception{shell("input keyevent 224");shell("wm dismiss-keyguard");shell("appops set "+context.getPackageName()+" GET_USAGE_STATS deny");resetSingleton();remove(fixture);}
    private void resetSingleton()throws Exception{java.lang.reflect.Field field=AndroidUsageStore.class.getDeclaredField("singleton");field.setAccessible(true);field.set(null,null);}
    private void remove(File file){if(file==null)return;File[] children=file.listFiles();if(children!=null)for(File child:children)remove(child);file.delete();}
    private void shell(String command)throws Exception{try(ParcelFileDescriptor descriptor=instrumentation.getUiAutomation().executeShellCommand(command);FileInputStream input=new FileInputStream(descriptor.getFileDescriptor())){byte[] data=new byte[1024];while(input.read(data)!=-1){}}}
    private void grant()throws Exception{shell("appops set "+context.getPackageName()+" GET_USAGE_STATS allow");assertTrue(store.hasPermission());store.collect();}
    private JSONArray allSegments()throws Exception{JSONArray rows=new JSONArray(),days=store.listDays();for(int i=0;i<days.length();i++){JSONObject day=days.getJSONObject(i);JSONArray content=store.getShard(day.getString("deviceId"),day.getString("date")).getJSONArray("segments");for(int j=0;j<content.length();j++)rows.put(content.getJSONObject(j));}return rows;}
    @Test public void legacyReaderBackupRecoversWithoutLosingCorruptPrimary()throws Exception{
        resetSingleton();File folder=new File(fixture,"chronicle-usage-v1");String date="2026-10-04",id="mac-fixture";
        JSONObject shard=new JSONObject().put("version",1).put("deviceId",id).put("deviceName","Synthetic Mac").put("date",date).put("timeZone","UTC").put("platform","darwin").put("segments",new JSONArray().put(new JSONObject().put("id","s1").put("deviceId",id).put("start",1791072000000L).put("end",1791072001000L).put("state","active").put("appName","Synthetic Editor").put("timeZone","UTC").put("platform","darwin")));
        JSONObject index=new JSONObject().put("version",1).put("days",new JSONObject()).put("sync",new JSONObject());
        writeFixture(new File(folder,"index.json"),"broken-index");writeFixture(new File(folder,"index.json.backup"),index.toString());
        String name=AndroidUsageStore.filename(id,date);writeFixture(new File(folder,name),"broken-day");writeFixture(new File(folder,name+".backup"),shard.toString());
        store=AndroidUsageStore.get(context);JSONObject restored=store.getShard(id,date);assertEquals(1,restored.getJSONArray("segments").length());assertEquals("darwin",restored.getJSONArray("segments").getJSONObject(0).getString("platform"));
        boolean badIndex=false,badDay=false;for(File file:folder.listFiles()){badIndex|=file.getName().startsWith("index.json.invalid-");badDay|=file.getName().startsWith(name+".invalid-");}assertTrue(badIndex);assertTrue(badDay);
    }
    private void writeFixture(File file,String text)throws Exception{try(java.io.FileOutputStream output=new java.io.FileOutputStream(file)){output.write(text.getBytes(java.nio.charset.StandardCharsets.UTF_8));}}
    @Test public void permissionGateAndExactSystemAppEvents()throws Exception{
        assertEquals("denied",store.status().getString("permission"));store.collect();assertEquals(0,store.listDays().length());
        grant();long started=store.status().getLong("startedAt");shell("am start -W -a android.settings.SETTINGS");
        store.collect(); // Immediate query must respect the safety watermark.
        SystemClock.sleep(3500);store.collect();shell("input keyevent 3");SystemClock.sleep(3000);store.collect();
        JSONArray segments=allSegments();boolean settingsSeen=false;for(int i=0;i<segments.length();i++){JSONObject s=segments.getJSONObject(i);assertTrue("No pre-consent history",s.getLong("start")>=started);if(s.optString("bundleId").equals("com.android.settings")&&s.optString("state").equals("active")){settingsSeen=true;assertTrue(s.getLong("end")>s.getLong("start"));}}
        assertTrue("Real OS foreground app event reconstructed",settingsSeen);
        int countBefore=segments.length();store.collect();JSONArray repeated=allSegments();assertEquals("Repeated collection extends rather than duplicating intervals",countBefore,repeated.length());java.util.Set<String> ids=new java.util.HashSet<>();for(int i=0;i<repeated.length();i++)assertTrue(ids.add(repeated.getJSONObject(i).getString("id")));
    }
    @Test public void actualNonInteractiveAndWakeEventsRetainState()throws Exception{
        grant();shell("am start -W -a android.settings.SETTINGS");SystemClock.sleep(2500);store.collect();
        shell("input keyevent 223");SystemClock.sleep(3500);store.collect();shell("input keyevent 224");shell("wm dismiss-keyguard");SystemClock.sleep(3500);store.collect();
        boolean off=false,on=false;JSONArray segments=allSegments();for(int i=0;i<segments.length();i++){JSONObject s=segments.getJSONObject(i);off|=s.optString("displayState").equals("off");on|=s.optString("displayState").equals("on");assertNotEquals("Android screen off must not be labelled system sleep","sleep",s.optString("state"));}
        assertTrue("System non-interactive state recorded",off);assertTrue("System interactive/wake state recorded",on);
    }
    @Test public void revokePauseAndPrivacyDoNotBackfillForbiddenPackages()throws Exception{
        grant();SystemClock.sleep(2300);store.collect();shell("appops set "+context.getPackageName()+" GET_USAGE_STATS deny");SystemClock.sleep(100);store.collect();assertEquals("permission-required",store.status().getString("captureState"));
        grant();store.setSettings(new JSONObject().put("recordApplications",false));long optedAt=System.currentTimeMillis();shell("am start -W -a android.settings.SETTINGS");SystemClock.sleep(3000);store.collect();
        JSONArray rows=allSegments();for(int i=0;i<rows.length();i++){JSONObject s=rows.getJSONObject(i);if(s.getLong("start")>=optedAt){assertFalse(s.has("appName"));assertFalse(s.has("bundleId"));}}
        JSONObject capture;try(FileInputStream input=new FileInputStream(new File(fixture,"chronicle-usage-v1/capture.json"))){byte[] bytes=new byte[(int)input.getChannel().size()];assertEquals(bytes.length,input.read(bytes));capture=new JSONObject(new String(bytes,java.nio.charset.StandardCharsets.UTF_8));}assertEquals(0,capture.getJSONObject("checkpoint").getJSONObject("apps").length());
        store.setSettings(new JSONObject().put("enabled",false));assertEquals("paused",store.status().getString("captureState"));SystemClock.sleep(100);store.collect();assertFalse(store.getSettings().getBoolean("syncEnabled"));
    }
}
