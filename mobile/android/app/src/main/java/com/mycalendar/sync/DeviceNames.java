package com.mycalendar.sync;

import android.content.Context;
import android.os.Build;
import android.provider.Settings;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

/**
 * 设备显示名：优先用厂商给的市场名（如 vivo X Fold5），而不是内部型号（V2436A）。
 * 只读取系统公开的型号属性和“关于手机”里的设备名称，不读取任何账号或个人信息。
 */
public final class DeviceNames {
    private DeviceNames() {}

    /** 各厂商存放市场名的系统属性，按常见程度排列。 */
    static final String[] MARKET_NAME_PROPERTIES = {
        "ro.vivo.market.name", "ro.product.marketname", "ro.product.vendor.marketname", "ro.product.odm.marketname",
        "ro.oppo.market.name", "ro.vendor.oplus.market.name", "ro.config.marketing_name", "ro.product.model.display"
    };
    private static volatile String cached;

    public static String display(Context context) {
        String value = cached;
        if (value != null) return value;
        String[] candidates = new String[MARKET_NAME_PROPERTIES.length + 1];
        for (int i = 0; i < MARKET_NAME_PROPERTIES.length; i++) candidates[i] = property(MARKET_NAME_PROPERTIES[i]);
        // “关于手机”里的设备名称，默认就是市场名；用户改过名字时排在系统属性之后。
        try { candidates[MARKET_NAME_PROPERTIES.length] = Settings.Global.getString(context.getContentResolver(), Settings.Global.DEVICE_NAME); } catch (RuntimeException ignored) {}
        value = choose(Build.MANUFACTURER, Build.MODEL, candidates);
        cached = value;
        return value;
    }

    /** 取第一个像样的市场名；没有就用“厂商 + 型号”。市场名不带厂商时补上厂商（X Fold5 → vivo X Fold5）。 */
    static String choose(String manufacturer, String model, String... candidates) {
        String maker = clean(manufacturer), fallbackModel = clean(model);
        for (String candidate : candidates) {
            String name = clean(candidate);
            if (name.isEmpty() || name.length() > 60 || name.equalsIgnoreCase("unknown") || name.equalsIgnoreCase(fallbackModel)) continue;
            if (!maker.isEmpty() && !name.toLowerCase(Locale.ROOT).startsWith(maker.toLowerCase(Locale.ROOT))) name = maker.toLowerCase(Locale.ROOT).equals("vivo") ? "vivo " + name : maker + " " + name;
            return name;
        }
        if (fallbackModel.isEmpty()) return maker.isEmpty() ? "Android" : maker;
        return maker.isEmpty() || fallbackModel.toLowerCase(Locale.ROOT).startsWith(maker.toLowerCase(Locale.ROOT)) ? fallbackModel : maker + " " + fallbackModel;
    }

    private static String clean(String value) { return value == null ? "" : value.replaceAll("[\\p{Cntrl}]", "").trim(); }

    private static String property(String key) {
        try {
            Class<?> type = Class.forName("android.os.SystemProperties");
            Method get = type.getMethod("get", String.class);
            Object value = get.invoke(null, key);
            if (value instanceof String && !((String) value).trim().isEmpty()) return (String) value;
        } catch (Throwable ignored) {}
        Process process = null;
        try {
            process = new ProcessBuilder("getprop", key).redirectErrorStream(true).start();
            if (!process.waitFor(500, TimeUnit.MILLISECONDS)) return "";
            try (BufferedReader reader = new BufferedReader(new InputStreamReader(process.getInputStream(), StandardCharsets.UTF_8))) {
                String line = reader.readLine();
                return line == null ? "" : line;
            }
        } catch (Exception ignored) {
            return "";
        } finally {
            if (process != null) process.destroy();
        }
    }
}
