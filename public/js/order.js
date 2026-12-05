/* ============================================================
   Окно «Оформить подписку»: юзернейм → заявка в админку → Telegram с готовым сообщением.
   Настройки (владелец, тарифы, текст сообщения) — в js/config.js.
   ============================================================ */
(function () {
  'use strict';
  var cfg = window.APP_CONFIG || {}, plans = cfg.PLANS || {};
  var box = document.getElementById('order'), form = document.getElementById('order-form');
  if (!box || !form) return;
  var cur = null, lastFocus = null;
  var $ = function (id) { return document.getElementById(id); };
  var say = function (t, c) { var m = $('ord-msg'); m.textContent = t || ''; m.className = 'form-msg ' + (c || ''); };

  function open(key, trigger) {
    var p = plans[key]; if (!p) return false;
    cur = key; lastFocus = trigger || null;
    $('ord-name').textContent = p.name; $('ord-price').textContent = p.price; say('');
    box.hidden = false; document.body.style.overflow = 'hidden';
    setTimeout(function () { $('ord-user').focus(); }, 30);
    return true;
  }
  function close() { box.hidden = true; document.body.style.overflow = ''; if (lastFocus && lastFocus.focus) lastFocus.focus(); }

  function tgUrl(user) {
    var p = plans[cur], text = (cfg.ORDER_MESSAGE || 'Привет! Хочу оформить подписку: {plan}, {price}.{user}')
      .replace('{plan}', p.name).replace('{price}', p.price).replace('{user}', user ? ' Мой Telegram: ' + user : '');
    var who = String(cfg.CONTACT_USERNAME || '').replace(/^@/, '');
    if (!who) return cfg.DEFAULT_LINK || '#';
    var u = 'https://t.me/' + encodeURIComponent(who) + '?text=' + encodeURIComponent(text);
    return window.KB && KB.decorate ? KB.decorate(u, 'ord') : u;
  }
  function go(url) {
    var w = null; try { w = window.open(url, '_blank'); if (w) w.opener = null; } catch (e) {}
    if (!w) location.href = url; /* если браузер заблокировал новую вкладку */
    close();
  }
  function saveLead(user) {
    try {
      var body = Object.assign({ name: user, contact: user, source: 'plan:' + cur }, window.KB ? KB.leadFields() : {});
      fetch((cfg.API_URL || '/api') + '?action=lead', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json', 'X-KB': '1' }, body: JSON.stringify(body) }).catch(function () {});
      if (window.KB) KB.track('lead_submit', { plan: cur, target: 'order' });
    } catch (e) {}
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var raw = $('ord-user').value.trim().replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '');
    if (!/^[A-Za-z0-9_]{5,32}$/.test(raw)) return say('Юзернейм Telegram: от 5 символов, латинские буквы, цифры и _ (например, @ivan_barber).', 'err');
    if (!$('ord-agree').checked) return say('Нужно согласие на обработку данных.', 'err');
    saveLead('@' + raw);
    go(tgUrl('@' + raw));
  });
  $('ord-skip').addEventListener('click', function () { go(tgUrl('')); });
  box.addEventListener('click', function (e) { if (e.target.closest('[data-close]')) close(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !box.hidden) close(); });

  /* Кнопки тарифов: открываем окно вместо прямого перехода (аналитика на кнопке продолжает работать) */
  document.addEventListener('click', function (e) {
    var a = e.target.closest ? e.target.closest('a[data-plan]') : null;
    if (!a || !plans[a.getAttribute('data-plan')]) return;
    if (e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    open(a.getAttribute('data-plan'), a);
  });
})();
