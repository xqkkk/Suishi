package com.mycalendar.sync;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class BuiltinAccountGuardTest {
    @Test public void androidStudioEmulatorsNeverUseBuiltinAccount() {
        assertTrue(BuiltinAccountGuard.isEmulator("google/sdk_gphone64_arm64/emu64a:14/UE1A.230829.036.A1/11228894:userdebug/dev-keys",
            "ranchu", "sdk_gphone64_arm64", "sdk_gphone64_arm64", "Google"));
        assertTrue(BuiltinAccountGuard.isEmulator("generic/sdk/generic:5.1/LMY48X/1:eng/test-keys", "goldfish", "sdk", "Android SDK built for x86", "unknown"));
        assertTrue(BuiltinAccountGuard.isEmulator("google/sdk_gphone_x86_64/emulator64_x86_64_arm64:13/TE1A/1:user/release-keys", "ranchu", "sdk_gphone_x86_64", "sdk_gphone_x86_64", "Google"));
        // QA 原生测试所用 Chronicle_QA_API34（android-34/default/arm64-v8a，kernel-ranchu）
        assertTrue(BuiltinAccountGuard.isEmulator("Android/sdk_phone64_arm64/emu64a:14/USE2.240516.002/11865026:userdebug/test-keys", "ranchu", "sdk_phone64_arm64", "sdk_phone64_arm64", "unknown"));
    }

    @Test public void physicalPhonesUseBuiltinAccount() {
        assertFalse(BuiltinAccountGuard.isEmulator("vivo/PD2470/PD2470:15/AP3A.240905.015.A2/compiler10101:user/release-keys", "qcom", "PD2470", "V2470A", "vivo"));
        assertFalse(BuiltinAccountGuard.isEmulator("google/husky/husky:14/AP2A.240805.005/12025142:user/release-keys", "husky", "husky", "Pixel 8 Pro", "Google"));
    }

    @Test public void missingBuildValuesNeverUseBuiltinAccount() {
        assertTrue(BuiltinAccountGuard.isEmulator(null, null, null, null, null));
        assertTrue(BuiltinAccountGuard.isEmulator("", "", "PD2470", "V2470A", "vivo"));
    }
}
