package com.mycalendar.sync;

import com.getcapacitor.Plugin;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 让网页端在数据变化后立刻刷新桌面小组件，
 * 不用等 15 分钟的后台周期任务。
 */
@CapacitorPlugin(name = "CalendarWidget")
public class CalendarWidgetPlugin extends Plugin {

    @PluginMethod public void readTrafficReport(PluginCall call){
        try{call.resolve(new JSObject().put("report",UiText.localizeField(getContext(),NativeTrafficStore.read(getContext(),call.getString("endpoint"),call.getString("username")),"trackingError")));}catch(Exception|OutOfMemoryError error){call.reject(UiText.t(getContext(),"无法读取本机流量统计"));}
    }
    @PluginMethod public void calibrateTraffic(PluginCall call){
        try{JSObject account=call.getObject("account");if(account==null)throw new IllegalArgumentException();call.resolve(new JSObject().put("report",UiText.localizeField(getContext(),NativeTrafficStore.calibrate(getContext(),call.getString("endpoint"),call.getString("username"),account),"trackingError")));}catch(Exception|OutOfMemoryError error){call.reject(UiText.t(getContext(),"流量校准未保存，请检查输入"));}
    }

    /**
     * 网页端每次启动和切换语言时告诉原生层界面语言（'zh' / 'en'）：桌面小组件、日记提醒与系统解锁框随之换语言。
     * 没设置过按中文。和上次保存的一样时不重绘，换了语言（或第一次保存）才重绘两个小组件、改通知渠道名。
     */
    @PluginMethod public void setLanguage(PluginCall call){
        String language=call.getString("language");
        if(!UiText.supported(language)){call.reject("Unsupported language");return;}
        boolean changed;
        try{changed=UiText.save(getContext(),language);}catch(RuntimeException error){call.reject("Language could not be saved");return;}
        if(changed){
            try{CalendarWidgetProvider.refreshAll(getContext());}catch(RuntimeException ignored){/* 下次刷新时再按新语言画 */}
            try{TodoWidgetProvider.refreshAll(getContext());}catch(RuntimeException ignored){/* 同上 */}
            try{JournalReminderReceiver.updateChannelName(getContext());}catch(RuntimeException ignored){/* 下次提醒时再改 */}
        }
        call.resolve(new JSObject().put("language",language).put("changed",changed));
    }

    /** Only this package's exit metadata; never reads trace streams or app content. */
    @PluginMethod public void readStartupDiagnostics(PluginCall call) {
        JSObject result=new JSObject();org.json.JSONArray exits=new org.json.JSONArray();
        result.put("supported",android.os.Build.VERSION.SDK_INT>=30);result.put("available",android.os.Build.VERSION.SDK_INT>=30);result.put("apiLevel",android.os.Build.VERSION.SDK_INT);
        if(android.os.Build.VERSION.SDK_INT>=30)try{
            android.app.ActivityManager manager=(android.app.ActivityManager)getContext().getSystemService(android.content.Context.ACTIVITY_SERVICE);
            if(manager==null)result.put("available",false);else for(android.app.ApplicationExitInfo info:manager.getHistoricalProcessExitReasons(getContext().getPackageName(),0,5)){
                if(exits.length()>=5)break;
                JSObject value=new JSObject();value.put("reason",info.getReason());value.put("timestamp",info.getTimestamp());value.put("pssKiB",info.getPss());value.put("rssKiB",info.getRss());
                // 系统附带的简短说明（如 "remove task"、"too many cached"）与退出时的前后台状态，便于判断是否异常；不读取任何跟踪数据。
                String description=info.getDescription();value.put("description",description==null?"":description.length()>160?description.substring(0,160):description);value.put("importance",info.getImportance());value.put("processName",info.getProcessName());value.put("pid",info.getPid());exits.put(value);
            }
        }catch(RuntimeException ignored){result.put("available",false);}
        result.put("exits",exits);call.resolve(result);
    }

    @PluginMethod
    public void refresh(PluginCall call) {
        CalendarWidgetProvider.refreshAll(getContext());
        TodoWidgetProvider.refreshAll(getContext());
        call.resolve();
    }

    /** Small runtime state stays outside the multi-megabyte document preferences. */
    @PluginMethod public void readSyncState(PluginCall call){
        SyncStore store=new SyncStore(getContext());JSObject result=new JSObject();
        for(String key:SyncStore.RUNTIME_KEYS)result.put(key,store.get(key));call.resolve(result);
    }
    @PluginMethod public void writeSyncState(PluginCall call){
        String key=call.getString("key"),value=call.getString("value");if(key==null||value==null||!SyncStore.isRuntimeKey(key)){call.reject("Unsupported runtime key");return;}
        if(!new SyncStore(getContext()).commitValue(key,value)){call.reject("Runtime state could not be saved");return;}call.resolve();
    }
    @PluginMethod public void writeSyncStateBatch(PluginCall call){
        JSObject values=call.getObject("values");if(values==null){call.reject("Missing runtime values");return;}
        try{if(!new SyncStore(getContext()).commitRuntimeValues(values)){call.reject("Runtime state could not be saved");return;}call.resolve();}catch(Exception error){call.reject("Unsupported runtime values",error);}
    }
    /**
     * 大文档（syncDoc、legacyData）按记录读写。界面读取时拿到全部行：
     * 导出文件的位置（pathOnly，界面直接读文件），或导出内容本身（value）。格式见 DocumentDb.dump。
     */
    @PluginMethod public void readRecords(PluginCall call){
        String key=call.getString("key");if(key==null||!DocumentFiles.handles(key)){call.reject("Unsupported document key");return;}
        try{
            SyncStore store=new SyncStore(getContext());boolean pathOnly=Boolean.TRUE.equals(call.getBoolean("pathOnly",false));JSObject result=new JSObject();
            long generation=store.prepareDocument(key);
            if(generation==0){
                // 库里没有：全新安装，或旧数据这次没能搬进数据库（极少见）。后一种情形把旧数据整份交给界面，界面第一次保存时建库。
                String legacy=store.legacyDocument(key);result.put("generation",0);
                if(legacy==null)result.put("exists",false);
                else{result.put("exists",true);result.put("value","{\"generation\":0,\"layout\":0,\"root\":"+legacy+",\"records\":[]}");}
                call.resolve(result);return;
            }
            result.put("exists",true);result.put("generation",generation);
            if(pathOnly){java.io.File file=null;try{file=store.documentDump(key);}catch(java.io.IOException error){/* 改由下面直接传内容 */}
                if(file!=null){result.put("path",file.getAbsolutePath());call.resolve(result);return;}}
            String dump=store.documentDumpText(key);if(dump==null){call.reject("Document could not be read");return;}
            result.put("value",dump);call.resolve(result);
        }catch(RuntimeException|java.io.IOException|OutOfMemoryError error){call.reject("Document could not be read");}
    }
    /** 界面算好的改动：根（没变就不传）、要写的行、要删的行，在一个事务里生效。序号对不上时以 STALE 拒绝，库不变。 */
    @PluginMethod public void writeRecords(PluginCall call){
        String key=call.getString("key");if(key==null||!DocumentFiles.handles(key)){call.reject("Unsupported document key");return;}
        try{
            JSObject data=call.getData();long base=data.optLong("baseGeneration",-1);if(base<0){call.reject("Missing generation");return;}
            org.json.JSONArray upserts=data.optJSONArray("upserts"),deletes=data.optJSONArray("deletes");
            java.util.List<String[]> rows=new java.util.ArrayList<>();java.util.List<String> removed=new java.util.ArrayList<>();
            if(upserts!=null)for(int index=0;index<upserts.length();index++){org.json.JSONArray item=upserts.getJSONArray(index);rows.add(new String[]{item.getString(0),item.getString(1)});}
            if(deletes!=null)for(int index=0;index<deletes.length();index++)removed.add(deletes.getString(index));
            long generation=new SyncStore(getContext()).writeDocumentRecords(key,base,data.optInt("layout",0),call.getString("root"),rows,removed);
            call.resolve(new JSObject().put("generation",generation));
        }catch(DocumentDb.StaleException stale){call.reject("Document changed since it was read","STALE");}
        catch(org.json.JSONException|RuntimeException|OutOfMemoryError error){call.reject("Document could not be saved");}
    }
    /** 旧接口：整份读出（由各行还原）。界面已改用 readRecords，这里留给测试和工具。 */
    @PluginMethod public void readDocument(PluginCall call){
        String key=call.getString("key");if(key==null||!DocumentFiles.handles(key)){call.reject("Unsupported document key");return;}
        try{String value=new SyncStore(getContext()).get(key);JSObject result=new JSObject();result.put("exists",value!=null);if(value!=null)result.put("value",value);call.resolve(result);}
        catch(RuntimeException|OutOfMemoryError error){call.reject("Document could not be read");}
    }
    @PluginMethod public void writeDocument(PluginCall call){
        String key=call.getString("key"),value=call.getString("value");if(key==null||value==null||!DocumentFiles.handles(key)){call.reject("Unsupported document");return;}
        try{if(!new SyncStore(getContext()).commitValue(key,value)){call.reject("Document could not be saved");return;}call.resolve();}
        catch(RuntimeException|OutOfMemoryError error){call.reject("Document could not be saved");}
    }
    @PluginMethod public void writeSyncDocument(PluginCall call){
        String value=call.getString("value");if(value==null){call.reject("Missing document");return;}
        if(!new SyncStore(getContext()).commitValue(SyncStore.KEY_SYNC_DOC,value)){call.reject("Document could not be saved");return;}call.resolve();
    }

    /** 内置坚果云账号只在真机启用；模拟器与原生测试保持原有配置。 */
    @PluginMethod public void builtinAccountPolicy(PluginCall call){
        call.resolve(new JSObject().put("allowed",BuiltinAccountGuard.allowed()));
    }

    /** 供设置界面手动触发一次后台同步 */
    @PluginMethod
    public void syncNow(PluginCall call) {
        SyncWorker.runOnce(getContext());
        call.resolve();
    }
}
