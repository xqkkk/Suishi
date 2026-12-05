package com.mycalendar.sync;

import android.appwidget.AppWidgetManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.view.View;
import android.widget.RemoteViews;
import android.widget.RemoteViewsService;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 待办小组件的列表数据源。用集合式小组件才能滚动，
 * 并且每一项都能单独响应点击。
 */
public class TodoWidgetService extends RemoteViewsService {

    @Override
    public RemoteViewsFactory onGetViewFactory(Intent intent) {
        return new TodoFactory(getApplicationContext());
    }

    static class TodoFactory implements RemoteViewsFactory {

        private final Context context;
        private JSONArray items = new JSONArray();
        private String tableId="";
        /** 换语言时 Provider 会通知列表重新载入，这里随之重新读取。 */
        private boolean english;

        TodoFactory(Context context) {
            this.context = context;
        }

        @Override
        public void onCreate() {
            reload();
        }

        @Override
        public void onDataSetChanged() {
            reload();
        }

        private void reload() {
            SyncStore store = new SyncStore(context);
            JSONObject data = store.getJson(SyncStore.KEY_WIDGET_DATA);
            JSONArray todos = data != null ? data.optJSONArray("todos") : null;
            items = todos != null ? todos : new JSONArray();tableId=data==null?"":data.optString("tableId","");
            english = UiText.english(context);
        }

        @Override
        public void onDestroy() {
            items = new JSONArray();
        }

        @Override
        public int getCount() {
            return items.length();
        }

        @Override
        public RemoteViews getViewAt(int position) {
            RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_todo_item);
            JSONObject item = items.optJSONObject(position);
            if (item == null) return views;

            String id = item.optString("id", "");
            String text = item.optString("t", "");
            String date = item.optString("d", "");
            boolean urgent = item.optBoolean("u", false);
            boolean important = item.optBoolean("i", false);

            views.setTextViewText(R.id.todo_item_text, text);

            // 紧急优先显示；只标了重要就显示「重要」
            if (urgent || important) {
                views.setTextViewText(R.id.todo_item_flag, UiText.t(english, urgent ? "紧急" : "重要"));
                views.setTextColor(R.id.todo_item_flag,
                        urgent ? Color.parseColor("#D64545") : Color.parseColor("#C07A1E"));
                views.setViewVisibility(R.id.todo_item_flag, View.VISIBLE);
            } else {
                views.setViewVisibility(R.id.todo_item_flag, View.GONE);
            }

            if (date != null && !date.isEmpty()) {
                String[] parts = date.split("-");
                if (parts.length >= 3) {
                    views.setTextViewText(R.id.todo_item_date, parts[1] + "/" + parts[2]);
                    views.setViewVisibility(R.id.todo_item_date, View.VISIBLE);
                }
            } else {
                views.setViewVisibility(R.id.todo_item_date, View.GONE);
            }

            // 点一下即标记完成，具体 id 通过填充 Intent 传给 Provider
            Intent fill = new Intent();
            fill.putExtra(TodoWidgetProvider.EXTRA_TODO_ID, id);
            fill.putExtra(TodoWidgetProvider.EXTRA_TODO_DATE, date);
            // 待办来自当前表格的哪一页：新快照每条带 p，旧快照沿用整张快照的 tableId。
            fill.putExtra(TodoWidgetProvider.EXTRA_TABLE_ID,item.optString("p",tableId));
            views.setOnClickFillInIntent(R.id.todo_item_root, fill);

            return views;
        }

        @Override
        public RemoteViews getLoadingView() {
            return null;
        }

        @Override
        public int getViewTypeCount() {
            return 1;
        }

        @Override
        public long getItemId(int position) {
            JSONObject item = items.optJSONObject(position);
            return item != null ? item.optString("id", String.valueOf(position)).hashCode() : position;
        }

        @Override
        public boolean hasStableIds() {
            return true;
        }
    }
}
