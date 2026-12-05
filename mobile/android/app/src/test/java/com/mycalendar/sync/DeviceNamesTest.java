package com.mycalendar.sync;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class DeviceNamesTest {
    @Test public void prefersMarketNameOverInternalModel() {
        assertEquals("vivo X Fold5", DeviceNames.choose("vivo", "V2436A", "vivo X Fold5", null));
        assertEquals("vivo X Fold5", DeviceNames.choose("vivo", "V2436A", "", "X Fold5"));
        assertEquals("Xiaomi 14", DeviceNames.choose("Xiaomi", "23127PN0CC", null, "Xiaomi 14"));
        assertEquals("HUAWEI Mate 60", DeviceNames.choose("HUAWEI", "BRA-AL00", "Mate 60"));
    }

    @Test public void fallsBackToMakerAndModelWhenNoMarketNameExists() {
        assertEquals("vivo V2436A", DeviceNames.choose("vivo", "V2436A", "", "unknown", "V2436A", null));
        assertEquals("Pixel 9", DeviceNames.choose("Google", "Pixel 9", (String) null).replace("Google ", ""));
        assertEquals("samsung SM-S9280", DeviceNames.choose("samsung", "SM-S9280"));
        assertEquals("Android", DeviceNames.choose(null, null));
    }

    @Test public void ignoresControlCharactersAndAbsurdValues() {
        assertEquals("vivo X Fold5", DeviceNames.choose("vivo", "V2436A", "x".repeat(80), "vivo X Fold5\n"));
    }
}
