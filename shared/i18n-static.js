/* 把页面里写死的中文（按钮、标题、提示）换成当前语言。放在 body 里第一个应用脚本之前：此时静态页面已解析、动态内容还没渲染。 */
(function (root) {
    'use strict';
    const I18n = root && root.ChronicleI18n;
    if (I18n && root.document && root.document.body) I18n.translateDom(root.document.body);
    if (I18n && root.document && root.document.title) root.document.title = I18n.t(root.document.title.trim());
})(typeof globalThis !== 'undefined' ? globalThis : this);
