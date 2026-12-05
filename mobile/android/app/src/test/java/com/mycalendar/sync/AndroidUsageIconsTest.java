package com.mycalendar.sync;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import java.util.concurrent.atomic.AtomicInteger;
import static org.junit.Assert.*;

/** Policy/cache tests inject a loader; actual 64px decoding belongs to instrumentation. */
public class AndroidUsageIconsTest {
    private JSONObject rows(int from,int to)throws Exception{
        JSONArray rows=new JSONArray();for(int i=from;i<to;i++)rows.put(new JSONObject().put("platform","android").put("bundleId","test.app"+i));return new JSONObject().put("segments",rows);
    }
    private JSONObject request(int from,int to)throws Exception{
        JSONArray apps=new JSONArray();for(int i=from;i<to;i++)apps.put(new JSONObject().put("key","test.app"+i));return new JSONObject().put("platform","android").put("apps",apps);
    }
    @Test public void unknownForeignAndPathsNeverReachPackageManager()throws Exception{
        AtomicInteger loads=new AtomicInteger();AndroidUsageIcons icons=new AndroidUsageIcons(key->{loads.incrementAndGet();return "";},()->0);
        icons.remember(rows(0,1));JSONObject value=request(0,1);value.getJSONArray("apps").put(new JSONObject().put("key","/private/secret")).put(new JSONObject().put("key","https://host/icon")).put(new JSONObject().put("key","not.recorded"));
        assertEquals(0,icons.icons(new JSONObject().put("platform","darwin").put("apps",value.getJSONArray("apps"))).getJSONObject("icons").length());assertEquals(0,loads.get());
        assertEquals(0,icons.icons(value).getJSONObject("icons").length());assertEquals(1,loads.get());
        assertFalse(AndroidUsageIcons.validKey("../../private"));assertFalse(AndroidUsageIcons.validKey("com.example/icon"));assertFalse(AndroidUsageIcons.validKey("com.example\n"));
    }
    @Test public void missesAreCachedAndExpireWithoutChangingUsageRows()throws Exception{
        AtomicInteger loads=new AtomicInteger();long[] now={0};AndroidUsageIcons icons=new AndroidUsageIcons(key->{loads.incrementAndGet();throw new Exception("synthetic missing package");},()->now[0]);JSONObject original=rows(0,1);String before=original.toString();icons.remember(original);
        icons.icons(request(0,1));icons.icons(request(0,1));assertEquals(1,loads.get());assertEquals(before,original.toString());now[0]=300000;icons.icons(request(0,1));assertEquals(2,loads.get());
    }
    @Test public void batchAndBothCachesAreBounded()throws Exception{
        AtomicInteger loads=new AtomicInteger();AndroidUsageIcons icons=new AndroidUsageIcons(key->{loads.incrementAndGet();return "";},()->0);icons.remember(rows(0,800));assertEquals(512,icons.knownSize());icons.icons(request(288,500));assertEquals(64,loads.get());
        for(int i=288;i<800;i+=64)icons.icons(request(i,Math.min(800,i+64)));assertEquals(256,icons.cacheSize());icons.close();assertEquals(0,icons.cacheSize());assertEquals(0,icons.knownSize());assertEquals(0,icons.icons(request(0,1)).getJSONObject("icons").length());
    }
    @Test public void loaderCannotReturnNetworkOrNonPngData()throws Exception{
        AndroidUsageIcons icons=new AndroidUsageIcons(key->"https://host/icon.png",()->0);icons.remember(rows(0,1));assertEquals(0,icons.icons(request(0,1)).getJSONObject("icons").length());
    }
    @Test public void destructionDoesNotWaitForLoadingOrAcceptLateCacheFill()throws Exception{
        java.util.concurrent.CountDownLatch started=new java.util.concurrent.CountDownLatch(1),release=new java.util.concurrent.CountDownLatch(1);
        AndroidUsageIcons icons=new AndroidUsageIcons(key->{started.countDown();release.await();return "data:image/png;base64,c3ludGhldGlj";},()->0);icons.remember(rows(0,1));
        java.util.concurrent.ExecutorService workers=java.util.concurrent.Executors.newFixedThreadPool(2);
        try{
            java.util.concurrent.Future<JSONObject> result=workers.submit(()->icons.icons(request(0,1)));assertTrue(started.await(1,java.util.concurrent.TimeUnit.SECONDS));
            // A separate main-like close must finish even while icon I/O waits.
            workers.submit(()->icons.close()).get(1,java.util.concurrent.TimeUnit.SECONDS);assertEquals(0,icons.cacheSize());release.countDown();assertEquals(0,result.get(1,java.util.concurrent.TimeUnit.SECONDS).getJSONObject("icons").length());assertEquals(0,icons.cacheSize());
        }finally{release.countDown();workers.shutdownNow();}
    }
}
