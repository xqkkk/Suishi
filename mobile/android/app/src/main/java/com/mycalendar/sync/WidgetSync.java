package com.mycalendar.sync;

import android.content.Context;
import android.util.Log;
import android.util.AtomicFile;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.UUID;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Calendar;
import java.util.Collections;
import java.util.Comparator;
import java.util.Iterator;
import java.util.List;

/**
 * 桌面小组件的数据来源。
 *
 * App 没打开时由 WorkManager 定时调用：拉取各设备文件 -> 合并 -> 生成小组件快照。
 * 在小组件上勾选待办时，只把「改动过的那几条」写进一个独立的
 * device-<id>-widget.json，因此永远不会和 App 自己的文件互相覆盖。
 */
public class WidgetSync {

    private static final String TAG = "WidgetSync";
    private static final Object REFRESH_LOCK=new Object(),PENDING_LOCK=new Object();
    private static final class DiskCache implements WidgetSyncSupport.Cache {
        final File directory;DiskCache(Context context,String namespace){directory=new File(context.getCacheDir(),"chronicle-widget-"+namespace);directory.mkdirs();}
        File file(String key){return new File(directory,key+".json");}
        public boolean exists(String key){return file(key).isFile();}
        public String read(String key)throws Exception{if(!exists(key))return null;return WidgetSyncSupport.readText(new AtomicFile(file(key)).openRead(),file(key).length());}
        public void write(String key,String value)throws Exception{if(value.equals(read(key)))return;AtomicFile atomic=new AtomicFile(file(key));FileOutputStream stream=null;try{stream=atomic.startWrite();stream.write(value.getBytes(StandardCharsets.UTF_8));atomic.finishWrite(stream);}catch(Exception|OutOfMemoryError failure){if(stream!=null)atomic.failWrite(stream);throw failure;}}
        public void writeDocument(String key,JSONObject value)throws Exception{AtomicFile atomic=new AtomicFile(file(key));FileOutputStream stream=null;try{stream=atomic.startWrite();Writer writer=new BufferedWriter(new OutputStreamWriter(stream,StandardCharsets.UTF_8));DocMerge.writeDocument(writer,value);writer.flush();atomic.finishWrite(stream);}catch(Exception|OutOfMemoryError failure){if(stream!=null)atomic.failWrite(stream);throw failure;}}
    }


    /** 拉取云端并刷新小组件快照，返回是否成功 */
    public static boolean refreshFromCloud(Context context) {
        synchronized(REFRESH_LOCK){return refreshCaptured(context);}
    }
    private static boolean refreshCaptured(Context context) {
        SyncStore store=new SyncStore(context);SyncStore.SyncConfig config=store.readConfig();if(!config.isUsable())return true;
        // JS has saved a newer legacy edit which its background merge has not
        // materialized yet. Preserve the immediate widget snapshot until then.
        try{if(Long.parseLong(store.get("pendingSyncTimestamp","0"))>0)return true;}catch(NumberFormatException ignored){}
        try{
            WebDavClient client=new WebDavClient(context,config.baseUrl,config.folder,config.username,config.password);
            DiskCache cache=new DiskCache(context,WidgetSyncSupport.hash(config.baseUrl+"\n"+config.folder+"\n"+config.username));
            JSONObject state=DocMerge.unwrap(cache.read("state"));if(state==null)state=new JSONObject();JSONObject prior=state.optJSONObject("files");if(prior==null)prior=new JSONObject();
            List<WebDavClient.Entry> entries=client.list();String local=store.get(SyncStore.KEY_SYNC_DOC,"");JSONArray captured; synchronized(PENDING_LOCK){captured=readPending(store);}
            String input=WidgetSyncSupport.hash("cjn-snapshot-v1\n"+DocMerge.canonical(WidgetSyncSupport.catalog(entries))+"\n"+WidgetSyncSupport.hash(local)+"\n"+captured+"\n"+store.get(SyncStore.KEY_CURRENT_TABLE,"")+"\n"+todayKey());
            if(input.equals(state.optString("input"))&&WidgetSyncSupport.reusable(entries,prior,cache)&&cache.exists("merged")&&store.get(SyncStore.KEY_WIDGET_DATA)!=null)return true;
            JSONObject manifest=WidgetSyncSupport.updateCache(entries,prior,cache,client::get);
            JSONObject merged=WidgetSyncSupport.mergeDocuments(manifest,cache,local);
            WidgetSyncSupport.Actions actions=WidgetSyncSupport.apply(merged,captured);
            if(actions.patch.getJSONObject("tables").length()>0){String name="device-"+store.readDeviceId()+"-widget.json";
                JSONObject old=DocMerge.unwrap(cache.read(WidgetSyncSupport.fileKey(name)));JSONObject own=WidgetSyncSupport.accumulate(old,actions.patch);
                JSONObject payload=new JSONObject().put("version",2).put("deviceId",store.readDeviceId()+"-widget").put("writtenAt",System.currentTimeMillis()).put("doc",own);
                String wire=DocMerge.canonical(payload);client.put(name,wire);cache.write(WidgetSyncSupport.fileKey(name),wire);
            }
            if(!actions.accepted.isEmpty())synchronized(PENDING_LOCK){store.commitValue(SyncStore.KEY_PENDING_ACTIONS,WidgetSyncSupport.acknowledge(readPending(store),actions.accepted).toString());}
            cache.writeDocument("merged",merged);
            // A foreground edit or newer widget action may have arrived during I/O.
            // Keep its immediate snapshot; the next probe incorporates it safely.
            boolean localUnchanged=local.equals(store.get(SyncStore.KEY_SYNC_DOC,""))&&"0".equals(store.get("pendingSyncTimestamp","0"));
            if(localUnchanged&&readPending(store).length()==0)writeSnapshot(context,store,merged);cache.write("state",new JSONObject().put("files",manifest).put("input",input).toString());return true;
        }catch(OutOfMemoryError pressure){return false;}
        catch(Exception error){Log.w(TAG,"刷新小组件数据失败："+error.getMessage());return false;}
    }
    static String todayKey(){Calendar now=Calendar.getInstance();return now.get(Calendar.YEAR)+"-"+(now.get(Calendar.MONTH)+1)+"-"+now.get(Calendar.DAY_OF_MONTH);}

    private static JSONArray readPending(SyncStore store) {
        try {
            String raw = store.get(SyncStore.KEY_PENDING_ACTIONS, "[]");
            return new JSONArray(raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    /** 记录一次小组件上的勾选，等下一次同步时上传 */
    public static void queueToggle(Context context,String todoId,String date,boolean done){queueToggle(context,todoId,date,done,"");}
    public static void queueToggle(Context context,String todoId,String date,boolean done,String tableId){
        synchronized(PENDING_LOCK){SyncStore store=new SyncStore(context);try{JSONArray pending=readPending(store);pending.put(new JSONObject().put("opId",UUID.randomUUID().toString()).put("tableId",tableId==null?"":tableId).put("id",todoId).put("date",date==null?"":date).put("done",done).put("at",System.currentTimeMillis()));store.commitValue(SyncStore.KEY_PENDING_ACTIONS,pending.toString());}catch(Exception error){Log.w(TAG,"记录小组件操作失败",error);}}
    }

    /**
     * 把待上传的勾选应用到合并结果上，同时生成一个只含改动条目的补丁文档。
     * 补丁只包含改过的那几条，合并时是并集，所以不会影响别人的数据。
     */
    private static String pickTableId(JSONObject merged, SyncStore store) {
        JSONObject tables = merged.optJSONObject("tables");
        if (tables == null || tables.length() == 0) return null;

        String preferred = store.get(SyncStore.KEY_CURRENT_TABLE);
        if (preferred != null && tables.has(preferred)
                && !DocMerge.isDeleted(tables.optJSONObject(preferred))
                && !DocMerge.isArchived(tables.optJSONObject(preferred))) {
            return preferred;
        }

        // 按 order 取第一张没被删除的表
        String best = null;
        int bestOrder = Integer.MAX_VALUE;
        Iterator<String> keys = tables.keys();
        while (keys.hasNext()) {
            String id = keys.next();
            JSONObject table = tables.optJSONObject(id);
            if (DocMerge.isDeleted(table) || DocMerge.isArchived(table)) continue;
            int order = table.optInt("order", 0);
            if (best == null || order < bestOrder) {
                best = id;
                bestOrder = order;
            }
        }
        return best;
    }

    /** 从合并结果生成小组件用的精简快照，格式与 App 里 exportWidgetData 一致 */
    private static void writeSnapshot(Context context, SyncStore store, JSONObject merged) {
        try {
            String tableId = pickTableId(merged, store);
            if (tableId == null) {
                JSONObject empty=new JSONObject();Calendar now=Calendar.getInstance();empty.put("updatedAt",System.currentTimeMillis());empty.put("tableId", "");empty.put("tableName", "");empty.put("year",now.get(Calendar.YEAR));empty.put("month",now.get(Calendar.MONTH)+1);empty.put("days",new JSONObject());empty.put("todos",new JSONArray());if(!WidgetSyncSupport.sameSnapshot(store.getJson(SyncStore.KEY_WIDGET_DATA),empty))store.set(SyncStore.KEY_WIDGET_DATA,empty.toString());return;
            }
            JSONObject table = merged.getJSONObject("tables").getJSONObject(tableId);

            Calendar now = Calendar.getInstance();
            int year = now.get(Calendar.YEAR);
            int month = now.get(Calendar.MONTH) + 1;
            int total = now.getActualMaximum(Calendar.DAY_OF_MONTH);

            JSONObject days = new JSONObject();
            JSONObject sourceDays = table.optJSONObject("days");
            JSONObject sourceDayTodos = table.optJSONObject("dayTodos");
            java.util.Map<String,String> journalTexts=WidgetSyncSupport.calendarTextsForSnapshot(merged,tableId);

            for (int day = 1; day <= total; day++) {
                String key = year + "-" + month + "-" + day;   // 与桌面端一致，不补零
                JSONObject cell = WidgetSyncSupport.findCalendarCell(sourceDays,key);
                JSONObject todosOfDay = sourceDayTodos == null ? null : sourceDayTodos.optJSONObject(key);

                String color = "";
                String text = "";
                if (cell != null && !DocMerge.isDeleted(cell)) {
                    color = cell.optString("color", "");
                    text = cell.optString("text", "");
                }
                if(journalTexts.containsKey(key))text=journalTexts.get(key);
                int pendingCount = 0;
                if (todosOfDay != null) {
                    Iterator<String> ids = todosOfDay.keys();
                    while (ids.hasNext()) {
                        JSONObject todo = todosOfDay.optJSONObject(ids.next());
                        if (todo != null && !DocMerge.isDeleted(todo) && !todo.optBoolean("done", false)) {
                            pendingCount++;
                        }
                    }
                }

                if (!color.isEmpty() || !text.isEmpty() || pendingCount > 0) {
                    JSONObject entry = new JSONObject();
                    entry.put("c", color);
                    entry.put("t", text);
                    entry.put("n", pendingCount);
                    days.put(String.valueOf(day), entry);
                }
            }

            // 待办小组件汇总当前表格（同一 book 的全部未归档页面）的待办，每条带上所在页面 p。
            JSONArray todos = collectPendingTodos(merged.getJSONObject("tables"), tableId);

            JSONObject snapshot = new JSONObject();
            snapshot.put("updatedAt", System.currentTimeMillis());
            snapshot.put("tableId",tableId);
            snapshot.put("tableName", table.optString("name", ""));
            snapshot.put("bookName", bookName(table));
            snapshot.put("year", year);
            snapshot.put("month", month);
            snapshot.put("days", days);
            snapshot.put("todos", todos);

            if(!WidgetSyncSupport.sameSnapshot(store.getJson(SyncStore.KEY_WIDGET_DATA),snapshot))store.set(SyncStore.KEY_WIDGET_DATA,snapshot.toString());
        } catch (Exception e) {
            Log.w(TAG, "写入小组件快照失败", e);
        }
    }

    /** 表格名：页面写了 book 时取 book.name，否则就是页面名（与 shared/calendar-books.js 一致）。 */
    static String bookName(JSONObject table) {
        JSONObject book = table == null ? null : table.optJSONObject("book");
        String name = book != null && book.opt("id") instanceof String && !book.optString("id", "").isEmpty() ? book.optString("name", "").trim() : "";
        return name.isEmpty() ? (table == null ? "" : table.optString("name", "")) : name;
    }

    static JSONArray collectPendingTodos(JSONObject tables, String currentId) throws Exception {
        List<JSONObject> items = new ArrayList<>();
        String book = DocMerge.bookId(tables.optJSONObject(currentId), currentId);
        Iterator<String> pages = tables.keys();
        while (pages.hasNext()) {
            String pageId = pages.next();
            JSONObject page = tables.optJSONObject(pageId);
            if (page == null || DocMerge.isDeleted(page) || DocMerge.isArchived(page)) continue;
            if (!pageId.equals(currentId) && !book.equals(DocMerge.bookId(page, pageId))) continue;
            collectPagePendingTodos(page, pageId, items);
        }
        return sortedWidgetTodos(items);
    }

    private static void collectPagePendingTodos(JSONObject table, String pageId, List<JSONObject> items) throws Exception {
        JSONObject plain = table.optJSONObject("todos");
        if (plain != null) {
            Iterator<String> ids = plain.keys();
            while (ids.hasNext()) {
                String id = ids.next();
                JSONObject todo = plain.optJSONObject(id);
                if (todo == null || DocMerge.isDeleted(todo) || todo.optBoolean("done", false)) continue;
                items.add(toWidgetItem(id, todo, "").put("p", pageId));
            }
        }

        JSONObject dated = table.optJSONObject("dayTodos");
        if (dated != null) {
            Iterator<String> dates = dated.keys();
            while (dates.hasNext()) {
                String date = dates.next();
                JSONObject bucket = dated.optJSONObject(date);
                if (bucket == null) continue;
                Iterator<String> ids = bucket.keys();
                while (ids.hasNext()) {
                    String id = ids.next();
                    JSONObject todo = bucket.optJSONObject(id);
                    if (todo == null || DocMerge.isDeleted(todo) || todo.optBoolean("done", false)) continue;
                    items.add(toWidgetItem(id, todo, date).put("p", pageId));
                }
            }
        }
    }

    private static JSONArray sortedWidgetTodos(List<JSONObject> items) {

        // 与 App 里「按截止时间」一致：先按截止日期，同一天内紧急/重要的靠前，
        // 没有日期的垫底。小组件空间有限，把最该做的放最上面。
        Collections.sort(items, new Comparator<JSONObject>() {
            @Override
            public int compare(JSONObject a, JSONObject b) {
                long ta = a.optLong("_time", Long.MAX_VALUE);
                long tb = b.optLong("_time", Long.MAX_VALUE);
                if (ta != tb) return Long.compare(ta, tb);

                int wa = (a.optBoolean("u", false) ? 2 : 0) + (a.optBoolean("i", false) ? 1 : 0);
                int wb = (b.optBoolean("u", false) ? 2 : 0) + (b.optBoolean("i", false) ? 1 : 0);
                if (wa != wb) return wb - wa;

                return Integer.compare(a.optInt("_order", 0), b.optInt("_order", 0));
            }
        });

        JSONArray result = new JSONArray();
        for (int i = 0; i < items.size() && i < 50; i++) {
            JSONObject item = items.get(i);
            item.remove("_order");
            item.remove("_time");
            result.put(item);
        }
        return result;
    }

    /** 转成小组件用的精简结构：u=紧急，i=重要 */
    private static JSONObject toWidgetItem(String id, JSONObject todo, String date) throws Exception {
        JSONObject item = new JSONObject();
        item.put("id", id);
        item.put("t", todo.optString("text", ""));
        item.put("d", date);
        item.put("u", todo.optBoolean("urgent", false));
        item.put("i", todo.optBoolean("important", false));
        item.put("_order", todo.optInt("order", 0));
        item.put("_time", date.isEmpty() ? Long.MAX_VALUE : parseDateKey(date));
        return item;
    }

    private static long parseDateKey(String key) {
        try {
            String[] parts = key.split("-");
            Calendar cal = Calendar.getInstance();
            cal.clear();
            cal.set(Integer.parseInt(parts[0]), Integer.parseInt(parts[1]) - 1, Integer.parseInt(parts[2]));
            return cal.getTimeInMillis();
        } catch (Exception e) {
            return Long.MAX_VALUE;
        }
    }
}
