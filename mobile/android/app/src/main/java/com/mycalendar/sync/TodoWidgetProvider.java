package com.mycalendar.sync;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.view.View;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 桌面小组件：待办清单。
 * 支持直接在桌面上勾选完成——勾选先记在本地，随后由后台任务写到云端，
 * 写的是一个独立的 device-xxx-widget.json，不会和 App 自己的文件打架。
 */
public class TodoWidgetProvider extends AppWidgetProvider {

    public static final String ACTION_TOGGLE = "com.mycalendar.sync.ACTION_TOGGLE_TODO";
    public static final String ACTION_REFRESH = "com.mycalendar.sync.ACTION_REFRESH_TODO";
    public static final String EXTRA_TODO_ID = "todoId";
    public static final String EXTRA_TODO_DATE = "todoDate";
    public static final String EXTRA_TABLE_ID = "tableId";

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        for (int widgetId : widgetIds) {
            manager.updateAppWidget(widgetId, buildViews(context, widgetId));
        }
        manager.notifyAppWidgetViewDataChanged(widgetIds, R.id.todo_widget_list);
        SyncWorker.scheduleIfNeeded(context);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        String action = intent.getAction();

        if (ACTION_TOGGLE.equals(action)) {
            String id = intent.getStringExtra(EXTRA_TODO_ID);
            String date = intent.getStringExtra(EXTRA_TODO_DATE);String tableId=intent.getStringExtra(EXTRA_TABLE_ID);
            if (id != null && !id.isEmpty()) {
                // 小组件上只做「勾选为完成」，取消完成回 App 里操作
                WidgetSync.queueToggle(context,id,date,true,tableId);
                removeFromSnapshot(context,id,date,tableId);
                refreshAll(context);
                SyncWorker.runOnce(context);
            }
        } else if (ACTION_REFRESH.equals(action)) {
            SyncWorker.runOnce(context);
            refreshAll(context);
        }
    }

    @Override
    public void onEnabled(Context context) {
        SyncWorker.scheduleIfNeeded(context);
    }

    /** 勾选后先从本地快照里去掉，界面立刻有反馈，不用等联网 */
    private static void removeFromSnapshot(Context context,String todoId,String date,String tableId) {
        try {
            SyncStore store = new SyncStore(context);
            JSONObject data = store.getJson(SyncStore.KEY_WIDGET_DATA);
            if(data==null||tableId==null)return;
            JSONArray todos = data.optJSONArray("todos");
            if (todos == null) return;

            JSONArray next = new JSONArray();
            for (int i = 0; i < todos.length(); i++) {
                JSONObject item = todos.optJSONObject(i);
                if (item != null && todoId.equals(item.optString("id", ""))&&(date==null?"":date).equals(item.optString("d", ""))&&tableId.equals(item.optString("p",data.optString("tableId")))) continue;
                next.put(item);
            }
            data.put("todos", next);
            store.set(SyncStore.KEY_WIDGET_DATA, data.toString());
        } catch (Exception ignored) { }
    }

    public static void refreshAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, TodoWidgetProvider.class));
        if (ids == null || ids.length == 0) return;
        for (int id : ids) {
            manager.updateAppWidget(id, buildViews(context, id));
        }
        manager.notifyAppWidgetViewDataChanged(ids, R.id.todo_widget_list);
    }

    private static RemoteViews buildViews(Context context, int widgetId) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_todo);

        SyncStore store = new SyncStore(context);
        JSONObject data = store.getJson(SyncStore.KEY_WIDGET_DATA);
        JSONArray todos = data != null ? data.optJSONArray("todos") : null;
        int count = todos != null ? todos.length() : 0;

        // 待办小组件汇总整个表格，标题写表格名；旧快照没有 bookName 时用页面名。
        // 文字跟随应用里选的界面语言；空列表的提示也由这里写，不用布局里按系统语言取的默认字。
        boolean english = UiText.english(context);
        String tableName = data != null ? data.optString("bookName", data.optString("tableName", "")) : "";
        views.setTextViewText(R.id.todo_widget_title,
                UiText.t(english, "待办") + (count > 0 ? " " + count : "") + (tableName.isEmpty() ? "" : " · " + tableName));
        views.setTextViewText(R.id.todo_widget_empty, UiText.t(english, "暂无待办"));

        Intent serviceIntent = new Intent(context, TodoWidgetService.class);
        serviceIntent.putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId);
        serviceIntent.setData(android.net.Uri.parse(serviceIntent.toUri(Intent.URI_INTENT_SCHEME)));
        views.setRemoteAdapter(R.id.todo_widget_list, serviceIntent);
        views.setEmptyView(R.id.todo_widget_list, R.id.todo_widget_empty);

        views.setViewVisibility(R.id.todo_widget_list, count > 0 ? View.VISIBLE : View.GONE);
        views.setViewVisibility(R.id.todo_widget_empty, count > 0 ? View.GONE : View.VISIBLE);

        views.setOnClickPendingIntent(R.id.todo_widget_title, CalendarWidgetProvider.openAppIntent(context));
        views.setOnClickPendingIntent(R.id.todo_widget_add, CalendarWidgetProvider.openAppIntent(context));

        Intent refresh = new Intent(context, TodoWidgetProvider.class);
        refresh.setAction(ACTION_REFRESH);
        views.setOnClickPendingIntent(R.id.todo_widget_refresh,
                PendingIntent.getBroadcast(context, 2, refresh,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE));

        // 列表项的点击统一走这个模板，具体 id 由每一项填充
        Intent toggle = new Intent(context, TodoWidgetProvider.class);
        toggle.setAction(ACTION_TOGGLE);
        views.setPendingIntentTemplate(R.id.todo_widget_list,
                PendingIntent.getBroadcast(context, 3, toggle,
                        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE));

        return views;
    }
}
