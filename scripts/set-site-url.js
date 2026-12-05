/* Запускается Netlify при каждой сборке: подставляет настоящий адрес сайта
   вместо YOUR-SITE.netlify.app (canonical, превью ссылки, sitemap, robots).
   Берёт адрес из SITE_URL (если задали свой домен) или из URL, который Netlify подставляет сам. */
const fs = require('fs'), path = require('path');
const url = String(process.env.SITE_URL || process.env.URL || '').trim().replace(/\/+$/, '');
if (!/^https?:\/\//.test(url)) { console.log('[set-site-url] адрес не определён, пропускаю'); process.exit(0); }
const host = url.replace(/^https?:\/\//, '');
let n = 0;
(function walk(dir) {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) { if (f.name !== 'assets') walk(p); continue; }
    if (!/\.(html|xml|txt)$/.test(f.name)) continue;
    const s = fs.readFileSync(p, 'utf8');
    if (!s.includes('YOUR-SITE.netlify.app')) continue;
    fs.writeFileSync(p, s.split('https://YOUR-SITE.netlify.app').join(url).split('YOUR-SITE.netlify.app').join(host)); n++;
  }
})(path.join(__dirname, '..', 'public'));
console.log('[set-site-url] адрес сайта ' + url + ', обновлено файлов: ' + n);
