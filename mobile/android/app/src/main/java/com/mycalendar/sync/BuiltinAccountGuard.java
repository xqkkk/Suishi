package com.mycalendar.sync;

import android.os.Build;

import java.util.Locale;

/**
 * 内置坚果云账号只在 Android 真机上启用。
 * 模拟器（包括 QA 原生测试所用的模拟器）一律不用，避免测试数据写入真实云端。
 */
final class BuiltinAccountGuard {
    private BuiltinAccountGuard() {}

    static boolean allowed() {
        return !isEmulator(Build.FINGERPRINT, Build.HARDWARE, Build.PRODUCT, Build.MODEL, Build.MANUFACTURER);
    }

    static boolean isEmulator(String fingerprint, String hardware, String product, String model, String manufacturer) {
        String f = lower(fingerprint), h = lower(hardware), p = lower(product), m = lower(model), v = lower(manufacturer);
        if (f.isEmpty() && h.isEmpty()) return true; // 设备信息缺失时按非真机处理
        return h.contains("ranchu") || h.contains("goldfish")
            || f.startsWith("generic") || f.contains("emulator") || f.contains("/sdk_") || f.contains(":sdk_")
            || p.startsWith("sdk") || p.contains("_sdk") || p.contains("emulator")
            || m.contains("emulator") || m.contains("android sdk built for") || v.contains("genymotion");
    }

    private static String lower(String value) {
        return value == null ? "" : value.toLowerCase(Locale.ROOT);
    }
}
