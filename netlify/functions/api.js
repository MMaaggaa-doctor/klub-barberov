/*
 * Серверная часть сайта «Клуб Барберов» для Netlify + Supabase.
 * Один файл, без внешних библиотек. Адрес на сайте: /api (см. netlify.toml).
 *
 * Протокол полностью совпадает с beget-later/api.php, поэтому при переезде на Beget
 * страницы сайта менять не нужно: достаточно в public/js/config.js указать API_URL: './api.php'.
 *
 * Публичные действия:  status, event, lead
 * Вход:                login, logout (работают, только если ADMIN_OPEN=false)
 * Для администратора:  stats, partners, leads, payments, change_password (заглушка)
 *
 * Переменные окружения (Netlify → Site configuration → Environment variables):
 *   SUPABASE_URL                 адрес проекта Supabase, https://xxxx.supabase.co
 *   SUPABASE_SERVICE_ROLE_KEY    секретный ключ service_role (только здесь, никогда в коде сайта)
 *   ADMIN_OPEN                   true (по умолчанию) — админка открыта без пароля; false — нужен вход
 *   ADMIN_EMAIL, ADMIN_PASSWORD  логин и пароль, когда ADMIN_OPEN=false
 *   ADMIN_TOKEN_SECRET           длинная случайная строка для подписи входа (когда ADMIN_OPEN=false)
 */
'use strict';
const crypto = require('crypto');

const TZ = 'Europe/Moscow';
const SESSION_TTL = 12 * 3600; // секунд

/* ---------- настройки ---------- */
function env(k, d) { const v = process.env[k]; return v === undefined || v === '' ? d : v; }
function adminOpen() { return String(env('ADMIN_OPEN', 'true')).trim().toLowerCase() !== 'false'; }
function localDb() { return String(env('LOCAL_DB', '')).trim() === '1'; }
function supa() {
  const url = String(env('SUPABASE_URL', '')).trim().replace(/\/+$/, '');
  const key = String(env('SUPABASE_SERVICE_ROLE_KEY', '')).trim();
  return url && key ? { url, key } : null;
}
function dbConfigured() { return localDb() || !!supa(); }

/* ---------- ответы ---------- */
class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra || {}; }
}
const fail = (status, message, extra) => { throw new HttpError(status, message, extra); };

/* ---------- простые вспомогательные ---------- */
function clean(v, n) {
  if (v === null || v === undefined || typeof v === 'object') return '';
  return String(v).trim().slice(0, n === undefined ? 255 : n);
}
const cleanOrNull = (v, n) => { const s = clean(v, n); return s === '' ? null : s; };
const validSlug = (s) => /^[a-z0-9_-]{2,40}$/.test(s);
function sinceIso(days) {
  if (days === null || days === undefined || days === 'all' || days === '') return null;
  const d = parseInt(days, 10);
  return d > 0 ? new Date(Date.now() - d * 864e5).toISOString() : null;
}
function moscowDay(iso) {
  return new Date(iso).toLocaleDateString('sv-SE', { timeZone: TZ });
}
const srcOf = (r) => (r.ref || '') || String(r.utm_source || '').toLowerCase() || 'direct';

/* ---------- ограничение частоты (на один экземпляр функции) ---------- */
const hits = new Map();
function rateOk(bucket, max, windowSec) {
  const now = Date.now(), arr = (hits.get(bucket) || []).filter((t) => now - t < windowSec * 1000);
  hits.set(bucket, arr);
  return arr.length < max;
}
function rateAdd(bucket) {
  const arr = hits.get(bucket) || []; arr.push(Date.now()); hits.set(bucket, arr);
  if (hits.size > 5000) hits.clear();
}

/* =====================================================================
   БАЗА ДАННЫХ
   Интерфейс: select / insert / update / remove. Два драйвера:
   Supabase (рабочий) и локальный в памяти/файле (LOCAL_DB=1, только для проверки на своём компьютере).
   ===================================================================== */
function supabaseDriver(cfg) {
  async function rest(method, table, query, body, prefer) {
    const headers = { apikey: cfg.key, Authorization: 'Bearer ' + cfg.key };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (prefer) headers.Prefer = prefer;
    let res;
    try {
      res = await fetch(cfg.url + '/rest/v1/' + table + (query ? '?' + query : ''), {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new HttpError(502, 'Не удалось связаться с Supabase. Проверьте SUPABASE_URL.', { code: 'supabase_unreachable' });
    }
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (e) { /* не JSON */ }
    if (!res.ok) {
      const code = json && json.code;
      if (code === '23505') throw new HttpError(409, 'Такая метка уже есть. Выберите другую.', { code: '23505' });
      if (res.status === 401 || res.status === 403) throw new HttpError(500, 'Supabase отклонил ключ. Проверьте SUPABASE_SERVICE_ROLE_KEY (нужен ключ service_role).', { code: 'supabase_key' });
      if (code === 'PGRST205' || code === '42P01') throw new HttpError(500, 'В Supabase нет таблиц. Выполните supabase/schema.sql в SQL Editor.', { code: 'supabase_schema' });
      throw new HttpError(500, 'Ошибка базы данных: ' + ((json && json.message) || res.status), { code: code || 'db' });
    }
    return json;
  }
  const qs = (o) => {
    const p = [];
    if (o.columns) p.push('select=' + encodeURIComponent(o.columns));
    (o.filters || []).forEach(([c, op, v]) => p.push(encodeURIComponent(c) + '=' + op + '.' + encodeURIComponent(v)));
    if (o.order) p.push('order=' + o.order);
    if (o.limit) p.push('limit=' + o.limit);
    if (o.offset) p.push('offset=' + o.offset);
    return p.join('&');
  };
  return {
    select: (table, o) => rest('GET', table, qs(Object.assign({ columns: '*' }, o))),
    insert: (table, rows, returning) => rest('POST', table, '', rows, returning ? 'return=representation' : 'return=minimal'),
    update: (table, filters, patch) => rest('PATCH', table, qs({ filters }), patch, 'return=minimal'),
    remove: (table, filters) => rest('DELETE', table, qs({ filters }), undefined, 'return=minimal'),
  };
}

function localDriver() {
  const fs = require('fs');
  const file = env('LOCAL_DB_FILE', '');
  let data = { _id: {}, partners: [], leads: [], payments: [], events: [] };
  if (file) { try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { /* новый файл */ } }
  const save = () => { if (file) fs.writeFileSync(file, JSON.stringify(data)); };
  const match = (r, filters) => (filters || []).every(([c, op, v]) => {
    const x = r[c];
    if (op === 'eq') return String(x) === String(v);
    if (op === 'gte') return x !== null && x !== undefined && String(x) >= String(v);
    return true;
  });
  const sortBy = (rows, order) => {
    if (!order) return rows;
    const keys = order.split(',').map((s) => s.split('.'));
    return rows.sort((a, b) => {
      for (const [c, dir] of keys) {
        if (a[c] === b[c]) continue;
        const r = a[c] > b[c] ? 1 : -1;
        return dir === 'desc' ? -r : r;
      }
      return 0;
    });
  };
  return {
    async select(table, o) {
      o = o || {};
      let rows = data[table].filter((r) => match(r, o.filters)).map((r) => Object.assign({}, r));
      rows = sortBy(rows, o.order).slice(o.offset || 0, (o.offset || 0) + (o.limit || 1e9));
      return rows;
    },
    async insert(table, rows, returning) {
      const out = [];
      const list = Array.isArray(rows) ? rows : [rows];
      if (table === 'partners') {
        const seen = new Set(data.partners.map((p) => p.slug));
        for (const r of list) { if (seen.has(r.slug)) throw new HttpError(409, 'Такая метка уже есть. Выберите другую.', { code: '23505' }); seen.add(r.slug); }
      }
      for (const r of list) {
        data._id[table] = (data._id[table] || 0) + 1;
        const row = Object.assign({ id: data._id[table], created_at: new Date().toISOString() }, r);
        if (table === 'partners' && row.active === undefined) row.active = true;
        data[table].push(row); out.push(row);
      }
      save();
      return returning ? out : null;
    },
    async update(table, filters, patch) { data[table].filter((r) => match(r, filters)).forEach((r) => Object.assign(r, patch)); save(); },
    async remove(table, filters) { data[table] = data[table].filter((r) => !match(r, filters)); save(); },
  };
}

let _db = null;
function db() {
  if (_db) return _db;
  if (localDb()) { _db = localDriver(); return _db; }
  const cfg = supa();
  if (!cfg) fail(500, 'Supabase не подключён: добавьте SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY в переменные окружения Netlify и сделайте новый деплой.', { code: 'not_configured' });
  _db = supabaseDriver(cfg);
  return _db;
}

/* Постраничная выборка (Supabase отдаёт не больше 1000 строк за запрос) */
async function selectAll(table, columns, filters) {
  const out = [];
  for (let off = 0; off < 200000; off += 1000) {
    const page = await db().select(table, { columns, filters, order: 'id.asc', limit: 1000, offset: off });
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}

/* =====================================================================
   ВХОД АДМИНИСТРАТОРА (нужен только при ADMIN_OPEN=false)
   ===================================================================== */
function secret() {
  const s = env('ADMIN_TOKEN_SECRET', '');
  if (s) return s;
  const c = supa();
  return 'kb|' + (c ? c.key : '') + '|' + env('ADMIN_PASSWORD', '');
}
const sign = (p) => crypto.createHmac('sha256', secret()).update(p).digest('base64url');
function makeToken() {
  const p = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + SESSION_TTL })).toString('base64url');
  return p + '.' + sign(p);
}
function tokenValid(t) {
  if (!t || t.indexOf('.') < 1) return false;
  const [p, s] = t.split('.');
  const good = sign(p);
  if (s.length !== good.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(good))) return false;
  try { return JSON.parse(Buffer.from(p, 'base64url').toString()).exp > Date.now() / 1000; } catch (e) { return false; }
}
function cookieOf(event, name) {
  const raw = (event.headers && (event.headers.cookie || event.headers.Cookie)) || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}
const isAdmin = (event) => adminOpen() || tokenValid(cookieOf(event, 'kbadm'));
function requireAdmin(event) { if (!isAdmin(event)) fail(401, 'Требуется вход администратора'); }
function safeEq(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

/* =====================================================================
   СТАТИСТИКА
   ===================================================================== */
async function funnelRows(days) {
  const since = sinceIso(days);
  const evF = since ? [['created_at', 'gte', since]] : [];
  const [events, leads, pays] = await Promise.all([
    selectAll('events', 'id,event,visitor_id,ref,utm_source', evF),
    selectAll('leads', 'id,ref,utm_source', since ? [['created_at', 'gte', since]] : []),
    selectAll('payments', 'id,source,amount', since ? [['paid_at', 'gte', moscowDay(since)]] : []),
  ]);
  const map = new Map();
  const blank = (src) => ({ src, visits: 0, visitors: 0, clickers: 0, payclickers: 0, leads: 0, buyers: 0, revenue: 0, _v: new Set(), _c: new Set(), _p: new Set() });
  const get = (src) => { if (!map.has(src)) map.set(src, blank(src)); return map.get(src); };
  const CLICK = new Set(['join_click', 'plan_select', 'pay_click', 'free_review_click']);
  for (const e of events) {
    const x = get(srcOf(e));
    if (e.event === 'pageview') { x.visits++; x._v.add(e.visitor_id); }
    if (CLICK.has(e.event)) x._c.add(e.visitor_id);
    if (e.event === 'pay_click') x._p.add(e.visitor_id);
  }
  for (const l of leads) get(srcOf(l)).leads++;
  for (const p of pays) { const x = get(String(p.source || '').toLowerCase() || 'direct'); x.buyers++; x.revenue += Number(p.amount) || 0; }
  const rows = [...map.values()].map((x) => ({
    src: x.src, visits: x.visits, visitors: x._v.size, clickers: x._c.size, payclickers: x._p.size,
    leads: x.leads, buyers: x.buyers, revenue: x.revenue,
  }));
  rows.sort((a, b) => (b.visitors - a.visitors) || a.src.localeCompare(b.src));
  return rows;
}
async function partnerStatsRows(days) {
  const funnel = new Map((await funnelRows(days)).map((r) => [r.src, r]));
  const partners = await db().select('partners', { columns: 'slug', order: 'id.asc' });
  return partners.map((p) => {
    const f = funnel.get(p.slug);
    return { slug: p.slug, visits: f ? f.visits : 0, visitors: f ? f.visitors : 0, clickers: f ? f.clickers : 0, leads: f ? f.leads : 0, buyers: f ? f.buyers : 0, revenue: f ? f.revenue : 0 };
  });
}
async function partnerDailyRows(days) {
  const since = sinceIso(days === null || days === undefined ? 30 : days);
  const events = await selectAll('events', 'id,event,ref,utm_source,created_at', since ? [['created_at', 'gte', since]] : []);
  const acc = new Map();
  for (const e of events) {
    if (e.event !== 'pageview') continue;
    const slug = (e.ref || '') || String(e.utm_source || '').toLowerCase();
    if (!slug) continue;
    const k = slug + '|' + moscowDay(e.created_at);
    acc.set(k, (acc.get(k) || 0) + 1);
  }
  return [...acc.entries()].map(([k, v]) => { const i = k.indexOf('|'); return { slug: k.slice(0, i), day: k.slice(i + 1), visits: v }; });
}

/* =====================================================================
   ОБРАБОТЧИК
   ===================================================================== */
function parseBody(event) {
  if (!event.body) return {};
  let raw = event.body;
  if (event.isBase64Encoded) raw = Buffer.from(raw, 'base64').toString('utf8');
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
}

async function route(event, ctx) {
  const method = String(event.httpMethod || 'GET').toUpperCase();
  const q = event.queryStringParameters || {};
  const action = String(q.action || '');
  const h = {}; Object.keys(event.headers || {}).forEach((k) => { h[k.toLowerCase()] = event.headers[k]; });
  const ip = String(h['x-nf-client-connection-ip'] || (h['x-forwarded-for'] || '').split(',')[0] || '0').trim();
  const b = parseBody(event);
  const lim = (name, max, win) => rateOk(name + ':' + ip, max, win);
  const add = (name) => rateAdd(name + ':' + ip);

  /* защита запросов, меняющих данные: заголовок X-KB и тот же сайт в Origin */
  if (method !== 'GET' && method !== 'HEAD') {
    if (h['x-kb'] !== '1') fail(403, 'Запрос отклонён.');
    if (h.origin) {
      let oh = ''; try { oh = new URL(h.origin).hostname; } catch (e) { /* пусто */ }
      const host = String(h.host || '').replace(/:\d+$/, '');
      if (!oh || oh.toLowerCase() !== host.toLowerCase()) fail(403, 'Запрос отклонён.');
    }
  }

  /* ---------- публичные ---------- */
  if (action === 'status') {
    const out = { ok: true, first: false, logged: isAdmin(event), open: adminOpen(), db: true };
    if (!dbConfigured()) { out.db = false; out.db_error = 'Supabase не подключён: добавьте SUPABASE_URL и SUPABASE_SERVICE_ROLE_KEY в Netlify (Environment variables) и сделайте новый деплой.'; }
    else if (out.logged) {
      try { await db().select('events', { columns: 'id', limit: 1 }); await db().select('partners', { columns: 'id', limit: 1 }); await db().select('leads', { columns: 'id', limit: 1 }); await db().select('payments', { columns: 'id', limit: 1 }); }
      catch (e) { out.db = false; out.db_error = e.message; }
    }
    return [200, out];
  }

  if (action === 'event' && method === 'POST') {
    const allowed = ['pageview', 'join_click', 'plan_select', 'pay_click', 'free_review_click', 'lead_submit', 'view_pricing', 'view_cases', 'cta_click'];
    const ev = clean(b.event, 40);
    if (!allowed.includes(ev)) return [200, { ok: true }];
    if (!dbConfigured()) return [200, { ok: true }];
    if (!lim('ev', 400, 600)) return [200, { ok: true }];
    const visitor = clean(b.visitor_id, 80);
    if (visitor.length < 8) return [200, { ok: true }];
    let ref = clean(b.ref, 40).toLowerCase();
    if (ref) {
      if (!validSlug(ref)) ref = '';
      else {
        const rows = await db().select('partners', { columns: 'active', filters: [['slug', 'eq', ref]], limit: 1 });
        if (!rows.length || rows[0].active !== true) return [200, { ok: true }]; // неизвестная или отключённая ссылка не считается
      }
    }
    let plan = clean(b.plan, 30); if (!['month', 'year', 'trial'].includes(plan)) plan = '';
    const meta = b.meta && typeof b.meta === 'object' && b.meta.target ? { target: clean(b.meta.target, 80) } : null;
    await db().insert('events', {
      visitor_id: visitor, session_id: cleanOrNull(b.session_id, 80), event: ev, plan: plan || null, click_id: cleanOrNull(b.click_id, 40),
      ref: ref || null, utm_source: cleanOrNull(b.utm_source, 80), utm_medium: cleanOrNull(b.utm_medium, 80), utm_campaign: cleanOrNull(b.utm_campaign, 80),
      utm_content: cleanOrNull(b.utm_content, 80), utm_term: cleanOrNull(b.utm_term, 80), path: cleanOrNull(b.path, 200), referrer: cleanOrNull(b.referrer, 200), meta,
    });
    add('ev');
    return [200, { ok: true }];
  }

  if (action === 'lead' && method === 'POST') {
    const name = clean(b.name, 120), contact = clean(b.contact, 190);
    if (name.length < 2 || contact.length < 5) fail(400, 'Проверьте имя и контакт.');
    if (!lim('lead', 5, 600)) fail(429, 'Слишком много заявок подряд. Попробуйте позже.');
    let ref = clean(b.ref, 40).toLowerCase(); if (ref && !validSlug(ref)) ref = '';
    await db().insert('leads', {
      name, contact, source: cleanOrNull(b.source, 200), visitor_id: cleanOrNull(b.visitor_id, 80), ref: ref || null,
      utm_source: cleanOrNull(b.utm_source, 80), utm_medium: cleanOrNull(b.utm_medium, 80), utm_campaign: cleanOrNull(b.utm_campaign, 80),
      utm_content: cleanOrNull(b.utm_content, 80), utm_term: cleanOrNull(b.utm_term, 80),
    });
    add('lead');
    return [200, { ok: true }];
  }

  /* ---------- вход ---------- */
  if (action === 'login' && method === 'POST') {
    if (adminOpen()) return [200, { ok: true }];
    const email = clean(b.email, 190).toLowerCase(), pass = typeof b.password === 'string' ? b.password : '';
    if (!lim('login', 8, 900)) fail(429, 'Слишком много попыток входа. Подождите 15 минут.');
    const wantEmail = String(env('ADMIN_EMAIL', '')).trim().toLowerCase(), wantPass = String(env('ADMIN_PASSWORD', ''));
    if (!wantEmail || !wantPass) fail(500, 'Не заданы ADMIN_EMAIL и ADMIN_PASSWORD в переменных окружения Netlify.');
    if (!(safeEq(email, wantEmail) && safeEq(pass, wantPass))) { add('login'); await new Promise((r) => setTimeout(r, 300)); fail(401, 'Неверная почта или пароль.'); }
    const secure = String(h['x-forwarded-proto'] || 'https') === 'https';
    return [200, { ok: true }, { 'Set-Cookie': 'kbadm=' + makeToken() + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + SESSION_TTL + (secure ? '; Secure' : '') }];
  }
  if (action === 'register' && method === 'POST') fail(403, 'Регистрация закрыта. Логин и пароль задаются в переменных окружения Netlify.');
  if (action === 'logout' && method === 'POST') return [200, { ok: true }, { 'Set-Cookie': 'kbadm=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' }];

  /* ---------- только для администратора ---------- */
  requireAdmin(event);

  if (action === 'change_password' && method === 'POST') fail(400, 'Пароль меняется в переменной ADMIN_PASSWORD в настройках Netlify.');

  if (action === 'stats') {
    const name = String(q.name || '');
    const days = Object.prototype.hasOwnProperty.call(b, 'p_days') ? b.p_days : 30;
    if (name === 'is_admin') return [200, true];
    if (name === 'partner_stats') return [200, await partnerStatsRows(days)];
    if (name === 'funnel_by_source') return [200, await funnelRows(days)];
    if (name === 'partner_daily') return [200, await partnerDailyRows(days)];
    fail(404, 'Неизвестный отчёт.');
  }

  if (action === 'partners') {
    if (method === 'GET') {
      const rows = await db().select('partners', { columns: 'id,name,slug,active,created_at', order: 'id.desc' });
      return [200, rows.map((r) => ({ id: Number(r.id), name: r.name, slug: r.slug, active: r.active === true, created_at: r.created_at }))];
    }
    if (method === 'POST') {
      const items = Array.isArray(b) ? b : [b];
      if (items.length < 1 || items.length > 100) fail(400, 'Укажите от 1 до 100 партнёров.');
      const rows = items.map((it) => {
        const name = clean(it && it.name, 80), slug = clean(it && it.slug, 40).toLowerCase();
        if (!name || !validSlug(slug)) fail(400, 'Проверьте имя и метку: метка — от 2 до 40 латинских букв, цифр, дефисов.');
        return { name, slug, active: true };
      });
      const made = await db().insert('partners', rows, true);
      return [201, made.map((r) => ({ id: Number(r.id), name: r.name, slug: r.slug, active: true }))];
    }
    const id = parseInt(q.id, 10) || 0;
    if (id <= 0) fail(400, 'Не указан партнёр.');
    if (method === 'PATCH') { await db().update('partners', [['id', 'eq', id]], { active: !!b.active }); return [200, { ok: true }]; }
    if (method === 'DELETE') { await db().remove('partners', [['id', 'eq', id]]); return [200, { ok: true }]; }
    fail(405, 'Метод не поддерживается.');
  }

  if (action === 'leads') {
    if (method === 'GET') {
      const filters = []; const t = q.since ? Date.parse(q.since) : NaN;
      if (!isNaN(t)) filters.push(['created_at', 'gte', new Date(t).toISOString()]);
      const limit = Math.max(1, Math.min(1000, parseInt(q.limit, 10) || 300));
      return [200, await db().select('leads', { filters, order: 'id.desc', limit })];
    }
    if (method === 'DELETE') {
      const id = parseInt(q.id, 10) || 0; if (id <= 0) fail(400, 'Не указана заявка.');
      await db().remove('leads', [['id', 'eq', id]]); return [200, { ok: true }];
    }
    fail(405, 'Метод не поддерживается.');
  }

  if (action === 'payments') {
    if (method === 'GET') {
      const filters = []; if (q.since && /^\d{4}-\d{2}-\d{2}/.test(q.since)) filters.push(['paid_at', 'gte', String(q.since).slice(0, 10)]);
      const limit = Math.max(1, Math.min(1000, parseInt(q.limit, 10) || 300));
      const rows = await db().select('payments', { columns: 'id,source,plan,amount,comment,paid_at,lead_id', filters, order: 'paid_at.desc,id.desc', limit });
      return [200, rows.map((r) => Object.assign({}, r, { id: Number(r.id), amount: Number(r.amount), lead_id: r.lead_id === null || r.lead_id === undefined ? null : Number(r.lead_id) }))];
    }
    if (method === 'POST') {
      const amount = (b.amount !== undefined && b.amount !== '' && isFinite(Number(b.amount))) ? Number(b.amount) : -1;
      if (amount < 0 || amount > 1e7) fail(400, 'Проверьте сумму.');
      let plan = clean(b.plan || 'other', 30); if (!['month', 'year', 'trial', 'other'].includes(plan)) plan = 'other';
      const source = clean(b.source, 80).toLowerCase();
      if (source && !/^[a-z0-9_-]{1,80}$/.test(source)) fail(400, 'Источник: только латинские буквы, цифры, дефис.');
      let paid = clean(b.paid_at, 10) || moscowDay(new Date().toISOString());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(paid)) fail(400, 'Проверьте дату оплаты.');
      const leadId = parseInt(b.lead_id, 10) > 0 ? parseInt(b.lead_id, 10) : null;
      const made = await db().insert('payments', { source: source || null, plan, amount, comment: cleanOrNull(b.comment, 300), paid_at: paid, lead_id: leadId }, true);
      return [201, { ok: true, id: made && made[0] ? Number(made[0].id) : null }];
    }
    if (method === 'DELETE') {
      const id = parseInt(q.id, 10) || 0; if (id <= 0) fail(400, 'Не указана оплата.');
      await db().remove('payments', [['id', 'eq', id]]); return [200, { ok: true }];
    }
    fail(405, 'Метод не поддерживается.');
  }

  fail(404, 'Неизвестное действие.');
}

exports.handler = async function (event, context) {
  const base = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  try {
    const [status, data, extraHeaders] = await route(event, context);
    return { statusCode: status, headers: Object.assign({}, base, extraHeaders || {}), body: JSON.stringify(data) };
  } catch (e) {
    if (e instanceof HttpError) return { statusCode: e.status, headers: base, body: JSON.stringify(Object.assign({ error: e.message }, e.extra)) };
    console.error('[kb-api]', e && e.stack || e);
    return { statusCode: 500, headers: base, body: JSON.stringify({ error: 'Ошибка сервера. Попробуйте позже.' }) };
  }
};
exports._internals = { supabaseDriver };
