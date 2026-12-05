package com.mycalendar.sync;

import android.app.AlarmManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import androidx.core.app.NotificationCompat;
import java.util.Calendar;

/** One local daily reminder; no server push or location collection. */
public class JournalReminderReceiver extends BroadcastReceiver {
    private static final String ACTION = "com.mycalendar.sync.JOURNAL_REMINDER";
    private static final String CHANNEL_ID = "journal", CHANNEL_NAME = "日记提醒";
    /** 换界面语言后改通知渠道名（系统设置里显示的名字）；还没建过渠道时不新建，等第一次提醒时再建。 */
    static void updateChannelName(Context context) {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager notifications = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (notifications == null || notifications.getNotificationChannel(CHANNEL_ID) == null) return;
        // 已有渠道再建一次只会改名字，用户调过的重要程度、声音等设置不变。
        notifications.createNotificationChannel(new NotificationChannel(CHANNEL_ID, UiText.t(context, CHANNEL_NAME), NotificationManager.IMPORTANCE_DEFAULT));
    }
    public static void schedule(Context context) {
        SharedPreferences prefs = context.getSharedPreferences("chronicle_native", Context.MODE_PRIVATE);
        AlarmManager alarms = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        PendingIntent pending = PendingIntent.getBroadcast(context, 2041, new Intent(context, JournalReminderReceiver.class).setAction(ACTION), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        alarms.cancel(pending);
        if (!prefs.getBoolean("reminder_enabled", false)) return;
        Calendar next = Calendar.getInstance(); next.set(Calendar.HOUR_OF_DAY, prefs.getInt("reminder_hour", 21));
        next.set(Calendar.MINUTE, prefs.getInt("reminder_minute", 0)); next.set(Calendar.SECOND, 0); next.set(Calendar.MILLISECOND, 0);
        if (next.getTimeInMillis() <= System.currentTimeMillis()) next.add(Calendar.DAY_OF_YEAR, 1);
        if (Build.VERSION.SDK_INT >= 23) alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, next.getTimeInMillis(), pending);
        else alarms.set(AlarmManager.RTC_WAKEUP, next.getTimeInMillis(), pending);
    }
    @Override public void onReceive(Context context, Intent intent) {
        if (!context.getSharedPreferences("chronicle_native", Context.MODE_PRIVATE).getBoolean("reminder_enabled", false)) return;
        if (ACTION.equals(intent.getAction())) {
            NotificationManager notifications = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            boolean english = UiText.english(context);
            if (Build.VERSION.SDK_INT >= 26) notifications.createNotificationChannel(new NotificationChannel(CHANNEL_ID, UiText.t(english, CHANNEL_NAME), NotificationManager.IMPORTANCE_DEFAULT));
            PendingIntent open = PendingIntent.getActivity(context, 2042, new Intent(context, MainActivity.class).putExtra("openJournal", true), PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            SharedPreferences prefs=context.getSharedPreferences("chronicle_native", Context.MODE_PRIVATE);
            // 自定义文案是用户自己写的，原样显示；默认文案按界面语言。
            String message=JournalReminderMessage.content(prefs.getBoolean("reminder_custom",false),prefs.getString("reminder_message",""),UiText.t(english,JournalReminderMessage.DEFAULT));
            try { notifications.notify(2041, new NotificationCompat.Builder(context, CHANNEL_ID).setSmallIcon(R.drawable.ic_stat_chronicle)
                .setContentTitle(UiText.t(english, "岁时")).setContentText(message).setStyle(new NotificationCompat.BigTextStyle().bigText(message))
                .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
                .setContentIntent(open).setAutoCancel(true).build()); } catch (SecurityException ignored) { }
        }
        schedule(context);
    }
}
