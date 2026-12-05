/**
 * 调试工具：通过 CDP 在运行中的页面里执行表达式。
 * 用法：node tools/cdp-eval.js <脚本文件> [调试端口]
 */
const http = require('http');
const fs = require('fs');
const WebSocket = require('ws');

const expression = fs.readFileSync(process.argv[2], 'utf8');
const port = process.argv[3] || 9333;

http.get(`http://127.0.0.1:${port}/json/list`, (res) => {
  let body = '';
  res.on('data', (chunk) => (body += chunk));
  res.on('end', () => {
    const page = JSON.parse(body).find((t) => t.type === 'page');
    if (!page) { console.error('没找到运行中的页面'); process.exit(1); }
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    ws.on('open', () => {
      ws.send(JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression, returnByValue: true, awaitPromise: true }
      }));
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data);
      if (msg.id !== 1) return;
      if (msg.result && msg.result.exceptionDetails) {
        console.log('EXCEPTION:', JSON.stringify(msg.result.exceptionDetails, null, 2));
      } else {
        console.log(JSON.stringify(msg.result.result.value, null, 2));
      }
      ws.close();
      process.exit(0);
    });
  });
}).on('error', (e) => { console.error('连不上调试端口：' + e.message); process.exit(1); });
