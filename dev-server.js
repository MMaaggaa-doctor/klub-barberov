/* Локальная проверка (необязательно): node dev-server.js → http://localhost:8888
   Данные хранятся в файле .localdb.json, Supabase не нужен. На Netlify не используется. */
process.env.LOCAL_DB = process.env.LOCAL_DB || '1';
process.env.LOCAL_DB_FILE = process.env.LOCAL_DB_FILE || require('path').join(__dirname, '.localdb.json');
const http = require('http'), fs = require('fs'), path = require('path');
const { handler } = require('./netlify/functions/api.js');
const root = path.join(__dirname, 'public');
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.jpg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain' };
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api') {
    const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', async () => {
      const r = await handler({ httpMethod: req.method, headers: req.headers, queryStringParameters: Object.fromEntries(u.searchParams), body: Buffer.concat(chunks).toString() });
      res.writeHead(r.statusCode, r.headers); res.end(r.body);
    }); return;
  }
  let f = path.join(root, decodeURIComponent(u.pathname)); if (u.pathname.endsWith('/')) f = path.join(f, 'index.html');
  if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('404'); }
  res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
}).listen(+process.env.PORT || 8888, () => console.log('http://localhost:' + (process.env.PORT || 8888)));
