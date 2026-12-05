package com.mycalendar.sync;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.widget.RemoteViews;

import org.json.JSONObject;

import java.util.Calendar;

/**
 * 桌面小组件：当月日历。
 * 直接读 App 写下的快照，App 没开时由 SyncWorker 定时刷新，
 * 所以不用点进 App 也能看到最新内容。
 */
public class CalendarWidgetProvider extends AppWidgetProvider {

    public static final String ACTION_REFRESH = "com.mycalendar.sync.ACTION_REFRESH_CALENDAR";
    /** 表头七格，周日开头。 */
    private static final int[] WEEKDAY_IDS = {R.id.widget_weekday_sun, R.id.widget_weekday_mon, R.id.widget_weekday_tue,
            R.id.widget_weekday_wed, R.id.widget_weekday_thu, R.id.widget_weekday_fri, R.id.widget_weekday_sat};

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] widgetIds) {
        for (int widgetId : widgetIds) {
            manager.updateAppWidget(widgetId, buildViews(context));
        }
        SyncWorker.scheduleIfNeeded(context);
    }

    @Override
    public void onReceive(Context context, Intent intent) {
        super.onReceive(context, intent);
        if (ACTION_REFRESH.equals(intent.getAction())) {
            // 手动点刷新：立刻拉一次云端
            SyncWorker.runOnce(context);
            refreshAll(context);
        }
    }

    @Override
    public void onEnabled(Context context) {
        SyncWorker.scheduleIfNeeded(context);
    }

    /** 供 App 与后台任务调用，重绘所有日历小组件 */
    public static void refreshAll(Context context) {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        int[] ids = manager.getAppWidgetIds(new ComponentName(context, CalendarWidgetProvider.class));
        if (ids == null || ids.length == 0) return;
        RemoteViews views = buildViews(context);
        for (int id : ids) {
            manager.updateAppWidget(id, views);
        }
    }

    private static RemoteViews buildViews(Context context) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_calendar);
        views.removeAllViews(R.id.widget_weeks);

        SyncStore store = new SyncStore(context);
        JSONObject data = store.getJson(SyncStore.KEY_WIDGET_DATA);

        Calendar now = Calendar.getInstance();
        int year = data != null ? data.optInt("year", now.get(Calendar.YEAR)) : now.get(Calendar.YEAR);
        int month = data != null ? data.optInt("month", now.get(Calendar.MONTH) + 1) : now.get(Calendar.MONTH) + 1;
        String tableName = data != null ? data.optString("tableName", "") : "";
        JSONObject days = data != null ? data.optJSONObject("days") : null;

        // 标题与表头跟随应用里选的界面语言（不是系统语言）
        boolean english = UiText.english(context);
        String title = UiText.monthTitle(english, year, month);
        if (tableName != null && !tableName.isEmpty()) title += " · " + tableName;
        views.setTextViewText(R.id.widget_title, title);
        for (int column = 0; column < WEEKDAY_IDS.length; column++) {
            views.setTextViewText(WEEKDAY_IDS[column], UiText.weekday(english, column));
        }

        // 点标题打开 App，点 ↻ 立即同步
        views.setOnClickPendingIntent(R.id.widget_title, openAppIntent(context));
        views.setOnClickPendingIntent(R.id.widget_refresh, refreshIntent(context));

        Calendar first = Calendar.getInstance();
        first.clear();
        first.set(year, month - 1, 1);
        // 周日为一周起点，与桌面端、手机端的月历一致：1 号前空出的格数（周日 0 格 … 周六 6 格）
        int leading = first.get(Calendar.DAY_OF_WEEK) - Calendar.SUNDAY;
        int total = first.getActualMaximum(Calendar.DAY_OF_MONTH);

        boolean isCurrentMonth = now.get(Calendar.YEAR) == year && now.get(Calendar.MONTH) + 1 == month;
        int todayNumber = isCurrentMonth ? now.get(Calendar.DAY_OF_MONTH) : -1;

        int totalCells = leading + total;
        int weeks = (int) Math.ceil(totalCells / 7.0);
        String imageText = UiText.t(english, WidgetText.IMAGE_PLACEHOLDER);

        for (int week = 0; week < weeks; week++) {
            RemoteViews row = new RemoteViews(context.getPackageName(), R.layout.widget_week_row);
            for (int slot = 0; slot < 7; slot++) {
                int index = week * 7 + slot;
                int day = index - leading + 1;
                RemoteViews cell = new RemoteViews(context.getPackageName(), R.layout.widget_day_cell);

                if (day < 1 || day > total) {
                    cell.setTextViewText(R.id.cell_day, "");
                    cell.setTextViewText(R.id.cell_text, "");
                    cell.setInt(R.id.cell_root, "setBackgroundResource", R.drawable.cell_none);
                } else {
                    cell.setTextViewText(R.id.cell_day, String.valueOf(day));

                    JSONObject info = days != null ? days.optJSONObject(String.valueOf(day)) : null;
                    String color = info != null ? info.optString("c", "") : "";
                    String text = WidgetText.cell(info != null ? info.optString("t", "") : "", imageText);
                    int pending = info != null ? info.optInt("n", 0) : 0;

                    if (pending > 0) {
                        text = (text.isEmpty() ? "" : text + " ") + "•" + pending;
                    }
                    cell.setTextViewText(R.id.cell_text, text);

                    int background = backgroundFor(color);
                    if (day == todayNumber && background == R.drawable.cell_none) {
                        background = R.drawable.cell_today;
                    } else if (background == R.drawable.cell_none && (slot == 0 || slot == 6)) {
                        // 周日开头：第一列周日、最后一列周六，没标颜色时加一点浅底。
                        background = R.drawable.cell_weekend;
                    }
                    cell.setInt(R.id.cell_root, "setBackgroundResource", background);

                    if (day == todayNumber) {
                        cell.setTextColor(R.id.cell_day, Color.parseColor("#2F6FE0"));
                    }
                }
                row.addView(R.id.week_row, cell);
            }
            views.addView(R.id.widget_weeks, row);
        }

        return views;
    }

    private static int backgroundFor(String color) {
        if (color == null) return R.drawable.cell_none;
        switch (color) {
            case "green": return R.drawable.cell_green;
            case "red": return R.drawable.cell_red;
            case "yellow": return R.drawable.cell_yellow;
            case "blue": return R.drawable.cell_blue;
            case "purple": return R.drawable.cell_purple;
            case "orange": return R.drawable.cell_orange;
            case "pink": return R.drawable.cell_pink;
            case "gray": return R.drawable.cell_gray;
            default: return R.drawable.cell_none;
        }
    }

    static PendingIntent openAppIntent(Context context) {
        Intent intent = new Intent(context, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(context, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private static PendingIntent refreshIntent(Context context) {
        Intent intent = new Intent(context, CalendarWidgetProvider.class);
        intent.setAction(ACTION_REFRESH);
        return PendingIntent.getBroadcast(context, 1, intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }
}
