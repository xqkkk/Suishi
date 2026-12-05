package com.mycalendar.sync;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class WidgetTextTest {
    @Test public void imageMarksInLinkedCellsShowAsAPlaceholder() {
        assertEquals("首战托福\n[图片]\n回家", WidgetText.cell("首战托福\n![](chronicle-asset:img_0123456789abcdef)\n回家"));
        assertEquals("[图片]和[图片]", WidgetText.cell("![说明\\]文字](chronicle-asset:img_a)和![](chronicle-asset:img_b)"));
        // 不是图片写法的原样保留：普通链接、坏掉的编号、空文字。
        assertEquals("[链接](https://example.invalid) ![](chronicle-asset:../x)", WidgetText.cell("[链接](https://example.invalid) ![](chronicle-asset:../x)"));
        assertEquals("", WidgetText.cell(null));
        assertEquals("普通文字", WidgetText.cell("普通文字"));
    }
}
