package com.mycalendar.sync;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;

/** Demand-only installed icon lookup; images stay in bounded process memory. */
final class AndroidUsageIcons {
    static final int MAX_BATCH=64, MAX_CACHE=256, MAX_KNOWN=512, SIZE=64;
    private static final long MISS_TTL=300000;
    interface Loader { String load(String key)throws Exception; }
    interface Clock { long now(); }
    private static final class Entry { final String data; final long at; Entry(String data,long at){this.data=data;this.at=at;} }
    private final LinkedHashMap<String,Boolean> known=new LinkedHashMap<>(16,0.75f,true);
    private final LinkedHashMap<String,Entry> cache=new LinkedHashMap<>(16,0.75f,true);
    private final Loader loader;
    private final Clock clock;
    private boolean closed;
    AndroidUsageIcons(Context context){this(key->read(context,key),System::currentTimeMillis);}
    AndroidUsageIcons(Loader loader,Clock clock){this.loader=loader;this.clock=clock;}
    static boolean validKey(String key){return key!=null&&key.length()<=256&&key.matches("[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z_][A-Za-z0-9_]*)+");}
    private static <T> void trim(LinkedHashMap<String,T> map,int limit){while(map.size()>limit){Iterator<String> keys=map.keySet().iterator();keys.next();keys.remove();}}
    void remember(JSONObject value){
        JSONArray rows=value.optJSONArray("segments");if(rows==null)return;
        for(int i=0;i<rows.length();i++){
            JSONObject row=rows.optJSONObject(i);if(row==null)continue;
            String platform=row.optString("platform",row.optString("deviceId").startsWith("android-")?"android":"");
            String key=row.optString("bundleId");
            if(platform.equals("android")&&validKey(key)){synchronized(this){if(closed)return;known.put(key,true);trim(known,MAX_KNOWN);}}
        }
    }
    JSONObject icons(JSONObject request)throws Exception{
        JSONObject icons=new JSONObject(),result=new JSONObject().put("icons",icons);
        if(request==null||!request.optString("platform").equals("android"))return result;
        JSONArray apps=request.optJSONArray("apps");if(apps==null)return result;
        for(int i=0;i<Math.min(apps.length(),MAX_BATCH);i++){
            JSONObject app=apps.optJSONObject(i);if(app==null)continue;String key=app.optString("key");
            if(!validKey(key)||icons.has(key))continue;
            Entry entry;
            synchronized(this){if(closed)return new JSONObject().put("icons",new JSONObject());if(!known.containsKey(key))continue;entry=cache.get(key);}
            if(entry==null||(entry.data.isEmpty()&&clock.now()-entry.at>=MISS_TTL)){
                // Package resources and PNG compression can be slow. Never hold
                // the cache lock while loading: query and destruction stay fast.
                String data="";try{String loaded=loader.load(key);if(loaded!=null&&loaded.startsWith("data:image/png;base64,")&&loaded.length()<=90000)data=loaded;}catch(Exception ignored){}
                entry=new Entry(data,clock.now());
                synchronized(this){if(closed)return new JSONObject().put("icons",new JSONObject());cache.put(key,entry);trim(cache,MAX_CACHE);}
            }
            if(!entry.data.isEmpty())icons.put(key,entry.data);
        }
        synchronized(this){return closed?new JSONObject().put("icons",new JSONObject()):result;}
    }
    synchronized int cacheSize(){return cache.size();}
    synchronized int knownSize(){return known.size();}
    synchronized void close(){closed=true;cache.clear();known.clear();}
    private static String read(Context context,String key)throws Exception{
        // Existing MAIN/LAUNCHER package visibility is sufficient for launcher
        // apps. Hidden, removed or otherwise inaccessible packages are misses.
        android.content.pm.PackageManager manager=context.getPackageManager();
        Drawable drawable=manager.getApplicationIcon(key);
        if(android.os.Build.VERSION.SDK_INT>=30&&manager.isDefaultApplicationIcon(drawable))return "";
        Bitmap bitmap=Bitmap.createBitmap(SIZE,SIZE,Bitmap.Config.ARGB_8888);
        try{
            drawable.setBounds(0,0,SIZE,SIZE);drawable.draw(new Canvas(bitmap));
            ByteArrayOutputStream bytes=new ByteArrayOutputStream();
            if(!bitmap.compress(Bitmap.CompressFormat.PNG,100,bytes)||bytes.size()>65536)return "";
            return "data:image/png;base64,"+Base64.encodeToString(bytes.toByteArray(),Base64.NO_WRAP);
        }finally{bitmap.recycle();}
    }
}
