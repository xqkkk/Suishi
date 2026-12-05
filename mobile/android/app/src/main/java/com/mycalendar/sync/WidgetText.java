package com.mycalendar.sync;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 小组件格子里显示的文字：关联了日记的格子可能带着日记正文里插入的图片写法，显示成“[图片]”（原文不改）。 */
final class WidgetText {
    private static final Pattern IMAGE = Pattern.compile("!\\[(?:[^\\]\\\\\\n]|\\\\.)*\\]\\(chronicle-asset:[A-Za-z0-9][A-Za-z0-9_-]{0,180}\\)");
    /** 中文界面的图片占位；英文界面由调用方换成 UiText 里的译文。 */
    static final String IMAGE_PLACEHOLDER = "[图片]";

    private WidgetText() {}

    static String cell(String raw) { return cell(raw, IMAGE_PLACEHOLDER); }

    static String cell(String raw, String placeholder) {
        if (raw == null || raw.isEmpty() || !raw.contains("chronicle-asset:")) return raw == null ? "" : raw;
        return IMAGE.matcher(raw).replaceAll(Matcher.quoteReplacement(placeholder));
    }
}
