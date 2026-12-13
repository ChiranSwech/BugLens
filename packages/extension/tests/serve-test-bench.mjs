import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4173);
const benchHtml = fs.readFileSync(path.join(__dirname, 'test-bench.html'), 'utf8');

const iframeHtml = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /><style>
  body { margin: 0; padding: 10px; font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; }
  label { display: block; font-size: 12px; color: #94a3b8; margin-bottom: 4px; }
  input { width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 5px; border: 1px solid #334155; background: #1e293b; color: #fff; margin-bottom: 8px; }
  button { background: #3b82f6; color: #fff; border: none; border-radius: 5px; padding: 6px 12px; font-weight: 600; cursor: pointer; }
</style></head>
<body>
  <label for="card-num">Card number (inside #pay-frame)</label>
  <input id="card-num" placeholder="4242 4242 4242 4242" />
  <button type="button" data-testid="iframe-pay-btn" onclick="document.getElementById('card-num').dataset.paid='1'">Pay Now</button>
</body>
</html>`;

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/' || urlPath === '/test-bench.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(benchHtml);
    return;
  }
  if (urlPath === '/iframe-pay.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(iframeHtml);
    return;
  }
  if (urlPath === '/api/checkout' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Payment gateway timeout', received: body ? JSON.parse(body) : null }));
    });
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(port, '127.0.0.1', () => {
  console.log(`BugLens local test bench listening at http://127.0.0.1:${port}/test-bench.html`);
});
