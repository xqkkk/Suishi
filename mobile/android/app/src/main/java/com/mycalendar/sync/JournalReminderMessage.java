package com.mycalendar.sync;

/** Local notification copy. No journal content is read or sent anywhere. */
final class JournalReminderMessage {
    static final String DEFAULT = "留一点时间，记录今天。";
    static final int MAX_CHARACTERS = 200;
    private JournalReminderMessage() { }
    static String normalize(String text) {
        String value=text==null ? "" : text.trim();
        int count=value.codePointCount(0,value.length());
        return count>MAX_CHARACTERS ? value.substring(0,value.offsetByCodePoints(0,MAX_CHARACTERS)) : value;
    }
    static String content(boolean custom,String text) {
        return content(custom,text,DEFAULT);
    }
    /** fallback：没用自定义文案时显示的默认文案（按界面语言给出）。 */
    static String content(boolean custom,String text,String fallback) {
        String value=normalize(text);
        return custom&&!value.isEmpty() ? value : fallback;
    }
}
