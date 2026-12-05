package com.mycalendar.sync;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.NetworkType;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.OneTimeWorkRequest;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/** OS-scheduled recovery and batch sync. No foreground service, wakelock or polling loop. */
public final class UsageSyncWorker extends Worker {
    static final String RETRY_NAME="chronicle-usage-retry";
    static final String PERIODIC_NAME="chronicle-usage-periodic", ONCE_NAME="chronicle-usage-once";
    public UsageSyncWorker(@NonNull Context context,@NonNull WorkerParameters parameters){super(context,parameters);}
    @NonNull @Override public Result doWork(){
        try{
            Context context=getApplicationContext();context.getSharedPreferences("chronicle_usage_schedule",Context.MODE_PRIVATE).edit().remove("nextRetryAt").apply();
            if(!networkAvailable(context)){
                AndroidUsageStore store=AndroidUsageStore.get(context);store.collect();
                if(store.getSettings().optBoolean("syncEnabled",true)&&new SyncStore(context).readConfig().isUsable()){
                    JSONObject state=store.getSyncState(),waiting=SyncRequestBudget.outcome(new SyncRequestBudget.Pause(System.currentTimeMillis()+60000,"network-offline",0),state.optJSONObject("status"));waiting.put("offline",true);state.put("status",waiting);store.setSyncState(state);scheduleRetry(context,waiting.getLong("retryAt"));
                }
                return Result.success();
            }
            JSONObject result=UsageCloudSync.sync(context,null,null);
            // A bounded batch leaves any backlog for the next durable 15-minute run.
            return Result.success();
        }catch(Exception error){
            // No network details, package names, titles or credentials are written to logs.
            return isStopped()?Result.success():Result.retry();
        }
    }
    private static boolean networkAvailable(Context context){
        try{
            android.net.ConnectivityManager manager=(android.net.ConnectivityManager)context.getSystemService(Context.CONNECTIVITY_SERVICE);
            android.net.NetworkInfo active=manager==null?null:manager.getActiveNetworkInfo();
            return active!=null&&active.isConnected();
        }catch(SecurityException unavailable){return false;}
    }
    public static void scheduleIfNeeded(Context context){
        try{
            JSONObject settings=AndroidUsageStore.get(context).getSettings();
            if(!settings.optBoolean("enabled",true)&&!settings.optBoolean("syncEnabled",true)){cancel(context);return;}
            // Collection must work offline too. Network errors leave local files untouched.
            PeriodicWorkRequest request=new PeriodicWorkRequest.Builder(UsageSyncWorker.class,15,TimeUnit.MINUTES)
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL,30,TimeUnit.SECONDS).build();
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC_NAME,ExistingPeriodicWorkPolicy.KEEP,request);
        }catch(Exception ignored){/* Foreground collection remains available if scheduling is unavailable. */}
    }
    public static void runOnce(Context context){
        OneTimeWorkRequest request=new OneTimeWorkRequest.Builder(UsageSyncWorker.class)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL,30,TimeUnit.SECONDS).build();
        WorkManager.getInstance(context).enqueueUniqueWork(ONCE_NAME,ExistingWorkPolicy.KEEP,request);
    }
    public static void resumeIfDue(Context context){
        try{if(!AndroidUsageStore.get(context).getSettings().optBoolean("syncEnabled",true)||!new SyncStore(context).readConfig().isUsable())return;long now=System.currentTimeMillis();JSONObject status=AndroidUsageStore.get(context).getSyncState().optJSONObject("status");if(status==null)status=new JSONObject();if(status.has("automaticRetry")&&!status.optBoolean("automaticRetry"))return;long retry=status.optLong("retryAt");if(retry>now)return;boolean due=status.optLong("lastSyncedAt")==0||now-status.optLong("lastSyncedAt")>=300000||retry>0;
            android.content.SharedPreferences prefs=context.getSharedPreferences("chronicle_usage_schedule",Context.MODE_PRIVATE);long last=prefs.getLong("lastForegroundRequest",0);if(due&&now-last>=30000){prefs.edit().putLong("lastForegroundRequest",now).apply();runOnce(context);}
        }catch(Exception ignored){}
    }
    public static void scheduleRetry(Context context,long retryAt){
        try{if(!AndroidUsageStore.get(context).getSettings().optBoolean("syncEnabled",true)||!new SyncStore(context).readConfig().isUsable())return;
            long at=Math.max(System.currentTimeMillis()+30000,retryAt);android.content.SharedPreferences prefs=context.getSharedPreferences("chronicle_usage_schedule",Context.MODE_PRIVATE);long prior=prefs.getLong("nextRetryAt",0);if(prior>System.currentTimeMillis()&&Math.abs(prior-at)<5000)return;
            prefs.edit().putLong("nextRetryAt",at).apply();OneTimeWorkRequest request=new OneTimeWorkRequest.Builder(UsageSyncWorker.class).setConstraints(new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).setInitialDelay(at-System.currentTimeMillis(),TimeUnit.MILLISECONDS).build();WorkManager.getInstance(context).enqueueUniqueWork(RETRY_NAME,ExistingWorkPolicy.REPLACE,request);
        }catch(Exception ignored){}
    }
    public static void cancel(Context context){WorkManager manager=WorkManager.getInstance(context);manager.cancelUniqueWork(PERIODIC_NAME);manager.cancelUniqueWork(ONCE_NAME);manager.cancelUniqueWork(RETRY_NAME);}
}
