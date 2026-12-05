package com.mycalendar.sync;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.util.concurrent.TimeUnit;

/**
 * 后台同步：App 没打开时也定时把云端内容拉下来刷新小组件。
 *
 * 系统对周期任务的最小间隔是 15 分钟，所以小组件不是秒级更新；
 * 需要马上看到最新内容时，点小组件上的 ↻ 会立刻触发一次。
 */
public class SyncWorker extends Worker {

    private static final String PERIODIC_NAME = "calendar-widget-sync";

    public SyncWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        SyncStore store=new SyncStore(context);String before=store.get(SyncStore.KEY_WIDGET_DATA,"");
        if(WebDavRequestGate.foregroundRecentlyActive()){try{if(new org.json.JSONArray(store.get(SyncStore.KEY_PENDING_ACTIONS,"[]")).length()==0)return Result.success();}catch(Exception ignored){}}
        boolean ok = WidgetSync.refreshFromCloud(context);
        String day=WidgetSync.todayKey();
        if(!before.equals(store.get(SyncStore.KEY_WIDGET_DATA,""))||!day.equals(store.get("widgetRenderDay",""))){CalendarWidgetProvider.refreshAll(context);TodoWidgetProvider.refreshAll(context);store.set("widgetRenderDay",day);}

        // 拉取失败通常是暂时没网，交给 WorkManager 退避重试
        return ok ? Result.success() : Result.retry();
    }

    /** 注册周期任务；重复调用不会产生多个任务 */
    public static void scheduleIfNeeded(Context context) {
        Constraints constraints = new Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build();

        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(
                SyncWorker.class, 15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build();

        WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                PERIODIC_NAME, ExistingPeriodicWorkPolicy.KEEP, request);
    }

    /** 立刻跑一次（小组件上点刷新、或勾选完待办要尽快上传时用） */
    public static void runOnce(Context context) {
        Constraints constraints = new Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build();

        OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(SyncWorker.class)
                .setConstraints(constraints)
                .build();

        WorkManager.getInstance(context).enqueueUniqueWork("calendar-widget-sync-now",ExistingWorkPolicy.KEEP,request);
    }
}
