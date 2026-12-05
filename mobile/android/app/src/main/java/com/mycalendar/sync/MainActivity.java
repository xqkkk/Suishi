package com.mycalendar.sync;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(CalendarWidgetPlugin.class);
        registerPlugin(JournalContextPlugin.class);
        registerPlugin(ChronicleWebDavPlugin.class);
        registerPlugin(AndroidUsagePlugin.class);
        super.onCreate(savedInstanceState);
        if (getSharedPreferences("chronicle_native", MODE_PRIVATE).getBoolean("privacy_lock", false)) {
            getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_SECURE);
        }
        JournalReminderReceiver.schedule(this);
        // 保证装了小组件的用户即使很少打开 App，也有后台任务在刷新数据
        SyncWorker.scheduleIfNeeded(this);
    }

    @Override
    protected void onNewIntent(android.content.Intent intent) {
        super.onNewIntent(intent);setIntent(intent);
    }

    @Override
    public void onPause() {
        super.onPause();
        // 离开 App 时把最新内容推给小组件
        CalendarWidgetProvider.refreshAll(this);
        TodoWidgetProvider.refreshAll(this);
    }
}
