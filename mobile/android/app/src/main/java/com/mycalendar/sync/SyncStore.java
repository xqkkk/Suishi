package com.mycalendar.sync;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

/**
 * 读写 Capacitor Preferences 使用的 SharedPreferences。
 *
 * 这样桌面小组件和后台任务能直接拿到 App 内保存的同步数据，
 * 不需要再造一套存储，也不用把数据在两处复制。
 */
public class SyncStore {

    /** Capacitor Preferences 插件默认使用的存储名 */
    private static final String PREFS_NAME = "CapacitorStorage";

    public static final String KEY_WIDGET_DATA = "widgetData";
    public static final String KEY_SYNC_DOC = "syncDoc";
    public static final String KEY_SYNC_CONFIG = "syncConfig";
    public static final String KEY_DEVICE_ID = "deviceId";
    public static final String KEY_CURRENT_TABLE = "currentTableId";
    /** 小组件上勾选但还没上传的操作 */
    public static final String KEY_PENDING_ACTIONS = "widgetPendingActions";

    private final Context context;
    private SharedPreferences prefs;
    private final SharedPreferences runtime;
    public static final String[] RUNTIME_KEYS={"syncConfig","deviceId","currentTableId","currentPage","todoFilter","todoSort","upcomingFeatureEnabled","overdueFeatureEnabled","widgetData","widgetPendingActions","pendingSyncTimestamp","pendingLegacyChanges","widgetRenderDay"};
    public static boolean isRuntimeKey(String key){for(String item:RUNTIME_KEYS)if(item.equals(key))return true;return false;}
    private SharedPreferences main(){if(prefs==null)prefs=context.getSharedPreferences(PREFS_NAME,Context.MODE_PRIVATE);return prefs;}


    public SyncStore(Context context) {
        this.context=context.getApplicationContext();
        this.runtime=context.getSharedPreferences("chronicle_sync_runtime",Context.MODE_PRIVATE);
        if(!runtime.getBoolean("_migrated",false)){
            SharedPreferences.Editor edit=runtime.edit();for(String key:RUNTIME_KEYS)if(!runtime.contains(key)){String value=main().getString(key,null);if(value!=null)edit.putString(key,value);}
            edit.putBoolean("_migrated",true).commit();
        }
    }

    public String get(String key) {
        return get(key,null);
    }

    public String get(String key, String fallback) {
        if(DocumentFiles.handles(key)){String value=readDocument(key);return value!=null?value:fallback;}
        if(isRuntimeKey(key)){
            return runtime.getString(key,fallback);
        }
        return main().getString(key,fallback);
    }

    public void set(String key, String value) {
        if(DocumentFiles.handles(key)){writeDocument(key,value);return;}
        SharedPreferences target=isRuntimeKey(key)?runtime:main();
        if(value.equals(target.getString(key,null)))return;
        target.edit().putString(key,value).apply();
    }

    /** Critical canonical and pending-clock writes acknowledge actual disk commit. */
    public boolean commitValue(String key,String value){if(DocumentFiles.handles(key))return writeDocument(key,value);SharedPreferences target=isRuntimeKey(key)?runtime:main();return value.equals(target.getString(key,null))||target.edit().putString(key,value).commit();}

    /**
     * 大文档（同步文档、日历界面数据）按记录存在 SQLite 里（见 DocumentDb）：一行根 + 每条记录一行。
     * 更早的版本把它们放在 Capacitor 的 SharedPreferences（2.40 及以前）或独立文件（2.41）里：第一次用到时整份搬进数据库，
     * 读回核对一致后才让旧的那份退役——文件改名留作备份（<键>.before-db.json），偏好设置里的那份先写出备份文件再删除。
     * 搬不成就继续用旧的那份，下次再试；任何时候都不会出现“两边都没有”。
     */
    private String readDocument(String key){
        DocumentDb db=DocumentDb.get(context);
        if(!db.exists(key))importLegacyDocument(key,db);else retireLegacyDocument(key);
        if(!db.exists(key))return legacyDocument(key);
        return wholeDocument(key,db);
    }
    /** 旧版本留下的整份文档文本（文件优先，其次偏好设置）；没有返回 null，读不出来抛异常——不能把“读失败”当成“没有数据”。 */
    public String legacyDocument(String key){
        try{String value=DocumentFiles.read(context.getFilesDir(),key);if(value!=null)return value;}
        catch(java.io.IOException error){throw new IllegalStateException("本机文档暂时读不出来，原文件已保留",error);}
        return main().getString(key,null);
    }
    private void importLegacyDocument(String key,DocumentDb db){
        String legacy;try{legacy=legacyDocument(key);}catch(RuntimeException error){return;}
        if(legacy==null)return;
        try{
            db.writeWhole(key,legacy);
            // 读回核对：库里这一行必须与旧数据一字不差，否则撤掉，继续用旧的。
            if(!legacy.equals(db.rootText(key))){db.remove(key);return;}
        }catch(RuntimeException|OutOfMemoryError error){try{db.remove(key);}catch(RuntimeException ignored){}return;}
        retireLegacyDocument(key);
    }
    /** 数据库里已经有这份文档时，让旧的那份退役：先留好备份，再从原位置拿走。留不成备份就先不动，下次再试。 */
    private void retireLegacyDocument(String key){
        java.io.File dir=context.getFilesDir();
        try{
            if(DocumentFiles.exists(dir,key)&&!DocumentFiles.retire(dir,key))return;
            if(main().contains(key)){String value=main().getString(key,null);if(value!=null&&!DocumentFiles.writeBackup(dir,key,value))return;main().edit().remove(key).commit();}
        }catch(RuntimeException error){/* 旧数据留在原处，下次再试 */}
    }
    // 后台同步一轮里会取两次整份文档；序号没变时直接用上次还原的结果。
    private static final Object WHOLE_LOCK=new Object();
    private static String wholeKey;private static long wholeGeneration;private static java.lang.ref.SoftReference<String> wholeText;
    private static String wholeDocument(String key,DocumentDb db){
        synchronized(WHOLE_LOCK){
            long generation=db.generation(key);String cached=wholeText==null?null:wholeText.get();
            if(cached!=null&&key.equals(wholeKey)&&generation==wholeGeneration)return cached;
            String text;try{text=db.wholeText(key);}catch(org.json.JSONException error){throw new IllegalStateException("本机文档暂时读不出来，原数据已保留",error);}
            if(text!=null&&db.generation(key)==generation){wholeKey=key;wholeGeneration=generation;wholeText=new java.lang.ref.SoftReference<>(text);}
            return text;
        }
    }
    /** 整份写入（旧接口、测试用）：文档作为一行根存进去，界面下次保存时再按记录拆开。 */
    private boolean writeDocument(String key,String value){
        if(value==null)return false;
        try{
            DocumentDb db=DocumentDb.get(context);
            // 库里还没有、旧位置有数据时先完成搬迁（留好备份），再写新的。
            if(!db.exists(key))importLegacyDocument(key,db);
            if(db.exists(key)&&value.equals(wholeDocument(key,db)))return true;
            db.writeWhole(key,value);retireLegacyDocument(key);return true;
        }catch(RuntimeException|OutOfMemoryError error){return false;}
    }
    /** 界面读取前调用：旧数据在这里搬进数据库。返回这份文档当前的写入序号，0 表示库里没有。 */
    public long prepareDocument(String key){
        DocumentDb db=DocumentDb.get(context);
        if(!db.exists(key))importLegacyDocument(key,db);else retireLegacyDocument(key);
        return db.generation(key);
    }
    /** 把这份文档的全部行导出成缓存目录里的一个文件，界面直接读它；库里没有时返回 null。 */
    public java.io.File documentDump(String key) throws java.io.IOException{return DocumentDb.get(context).dumpFile(key,context.getCacheDir());}
    public String documentDumpText(String key) throws java.io.IOException{java.io.StringWriter out=new java.io.StringWriter();return DocumentDb.get(context).dump(key,out)==0?null:out.toString();}
    /** 界面按记录写入。序号对不上（后台在这期间写过）时抛 StaleException，库不变。 */
    public long writeDocumentRecords(String key,long base,int layout,String root,java.util.List<String[]> upserts,java.util.List<String> deletes) throws DocumentDb.StaleException{
        long generation=DocumentDb.get(context).writeRecords(key,base,layout,root,upserts,deletes);
        retireLegacyDocument(key);return generation;
    }

    public boolean commitRuntimeValues(JSONObject values) throws Exception {
        SharedPreferences.Editor edit=runtime.edit();java.util.Iterator<String> keys=values.keys();boolean changed=false;
        while(keys.hasNext()){String key=keys.next();if(!isRuntimeKey(key))throw new IllegalArgumentException("Unsupported runtime key");String value=values.getString(key);if(!value.equals(runtime.getString(key,null))){edit.putString(key,value);changed=true;}}
        return !changed||edit.commit();
    }

    public JSONObject getJson(String key) {
        String raw = get(key);
        if (raw == null || raw.isEmpty()) return null;
        try {
            return new JSONObject(raw);
        } catch (Exception e) {
            return null;
        }
    }

    /** 同步配置：App 没写过时回退到随包发布的默认值 */
    public SyncConfig readConfig() {
        SyncConfig config = new SyncConfig();
        JSONObject json = getJson(KEY_SYNC_CONFIG);
        if (json != null) {
            config.enabled = json.optBoolean("enabled", true);
            config.baseUrl = json.optString("baseUrl", config.baseUrl);
            config.folder = json.optString("folder", config.folder);
            config.username = json.optString("username", "");
            config.password = json.optString("password", "");
        }
        return config;
    }

    public String readDeviceId() {
        String id = get(KEY_DEVICE_ID);
        if (id == null || id.isEmpty()) {
            id = "phone-widget";
        }
        return id;
    }

    public static class SyncConfig {
        public boolean enabled = true;
        public String baseUrl = "https://dav.jianguoyun.com/dav";
        public String folder = "CalendarSync";
        public String username = "";
        public String password = "";

        public boolean isUsable() {
            return enabled && username != null && !username.isEmpty()
                    && password != null && !password.isEmpty();
        }
    }
}
