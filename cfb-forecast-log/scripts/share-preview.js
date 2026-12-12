// Local preview of data/share (the static copy `npm run share` builds), the way Cloudflare Pages serves it:
// /cbb -> cbb.html, /tracker -> tracker.html. 127.0.0.1 only. `node scripts/share-preview.js`, then http://localhost:3312
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', 'data', 'share');
const TYPES = { '.html': 'text/html', '.json': 'application/json', '.txt': 'text/plain' };

http
  .createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    const rel = path.normalize(p === '/' ? '/index.html' : p).replace(/^(\.\.[/\\])+/, '');
    let file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT)) return res.writeHead(403).end();
    if (!fs.existsSync(file) && fs.existsSync(`${file}.html`)) file += '.html';
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    res.writeHead(200, { 'content-type': `${TYPES[path.extname(file)] ?? 'application/octet-stream'}; charset=utf-8`, 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  })
  .listen(Number(process.env.PORT ?? 3312), '127.0.0.1', () => console.log('share preview: http://localhost:3312'));
