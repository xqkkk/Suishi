package com.mycalendar.sync;
import org.junit.Test;
import static org.junit.Assert.*;
public class JournalReminderMessageTest {
    @Test public void defaultAndDisabledCustomUseGenericCopy() {
        assertEquals(JournalReminderMessage.DEFAULT,JournalReminderMessage.content(false,"私有自定义"));
        assertEquals(JournalReminderMessage.DEFAULT,JournalReminderMessage.content(true,"  "));
        assertEquals(JournalReminderMessage.DEFAULT,JournalReminderMessage.content(true,null));
    }
    @Test public void customCopyRemainsPlainTextAndPreservesNewlines() {
        assertEquals("写下今天\n<b>三件事</b>",JournalReminderMessage.content(true,"  写下今天\n<b>三件事</b>  "));
    }
    @Test public void limitsAtUnicodeCodePointBoundary() {
        String value="😀".repeat(205),result=JournalReminderMessage.normalize(value);
        assertEquals(200,result.codePointCount(0,result.length()));assertEquals("😀".repeat(200),result);
    }
}
