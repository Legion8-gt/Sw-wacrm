/*
 * Website live-chat widget for the CRM inbox.
 *
 *   <script src="https://YOUR-CRM/chat-widget.js" data-key="wk_..." async></script>
 *
 * No dependencies. Renders inside a Shadow DOM so the host site's CSS
 * can't break it (and it can't break the host site). Messages go to the
 * CRM inbox; replies from agents or the AI come back by polling.
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script) {
    var all = document.querySelectorAll('script[data-key]');
    script = all[all.length - 1];
  }
  if (!script) return;
  var key = script.getAttribute('data-key');
  if (!key || window['__crmChat_' + key]) return;
  window['__crmChat_' + key] = true;

  var base = new URL(script.src, location.href).origin;
  var api = base + '/api/channels/web/' + encodeURIComponent(key) + '/messages';
  var storeKey = 'crm_chat_' + key;

  function load() {
    try { return JSON.parse(localStorage.getItem(storeKey) || '{}'); } catch { return {}; }
  }
  function save(s) {
    try { localStorage.setItem(storeKey, JSON.stringify(s)); } catch { /* private mode */ }
  }
  function randomId() {
    var a = new Uint8Array(24);
    (window.crypto || window.msCrypto).getRandomValues(a);
    var s = '';
    for (var i = 0; i < a.length; i++) s += ('0' + a[i].toString(16)).slice(-2);
    return 'v_' + s;
  }

  var state = load();
  if (!state.visitor) { state.visitor = randomId(); save(state); }

  var utm = {};
  try {
    var qp = new URLSearchParams(location.search);
    ['utm_source', 'utm_medium', 'utm_campaign'].forEach(function (k) {
      if (qp.get(k)) utm[k] = qp.get(k);
    });
    if (Object.keys(utm).length) { state.utm = utm; save(state); }
  } catch { /* old browser */ }

  var config = null;
  var messages = [];     // server messages, by id
  var pending = [];      // optimistic, not yet echoed by the server
  var lastAt = null;
  var open = false;
  var unread = 0;
  var timer = null;

  var host = document.createElement('div');
  host.style.all = 'initial';
  var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;

  function esc(t) {
    return String(t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function render() {
    if (!config) return;
    var side = config.position === 'left' ? 'left:20px;' : 'right:20px;';
    var c = config.color;
    var needForm = !state.introduced && (config.ask_name || config.ask_phone || config.ask_email);
    var list = messages.concat(pending);
    var bubbles = '<div class="m a">' + esc(config.greeting) + '</div>' +
      list.map(function (m) {
        return '<div class="m ' + (m.from === 'me' ? 'u' : 'a') + (m.pending ? ' p' : '') + '">' + esc(m.text) + '</div>';
      }).join('');

    var form = needForm
      ? '<form class="f">' +
          (config.ask_name ? '<input name="name" placeholder="Nama" required maxlength="120">' : '') +
          (config.ask_phone ? '<input name="phone" placeholder="No. WhatsApp" inputmode="tel" maxlength="30">' : '') +
          (config.ask_email ? '<input name="email" type="email" placeholder="Email" maxlength="200">' : '') +
          '<button type="submit">Mulai chat</button></form>'
      : '<form class="c"><textarea name="t" rows="1" placeholder="Tulis pesan…" maxlength="4000"></textarea><button type="submit" aria-label="Kirim">➤</button></form>';

    root.innerHTML =
      '<style>' +
      ':host{all:initial}' +
      '*{box-sizing:border-box;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}' +
      '.b{position:fixed;bottom:20px;' + side + 'width:56px;height:56px;border-radius:50%;border:0;background:' + c + ';color:#fff;font-size:26px;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.2);z-index:2147483000}' +
      '.n{position:absolute;top:-2px;right:-2px;background:#ef4444;color:#fff;border-radius:10px;font-size:11px;padding:2px 6px}' +
      '.w{position:fixed;bottom:88px;' + side + 'width:340px;max-width:calc(100vw - 32px);height:480px;max-height:calc(100vh - 120px);background:#fff;border-radius:16px;box-shadow:0 12px 40px rgba(0,0,0,.18);display:flex;flex-direction:column;overflow:hidden;z-index:2147483000}' +
      '.h{background:' + c + ';color:#fff;padding:14px 16px;font-weight:600;font-size:15px;display:flex;justify-content:space-between;align-items:center}' +
      '.h button{background:none;border:0;color:#fff;font-size:20px;cursor:pointer}' +
      '.l{flex:1;overflow-y:auto;padding:12px;background:#faf7f5;display:flex;flex-direction:column;gap:6px}' +
      '.m{max-width:80%;padding:8px 12px;border-radius:14px;font-size:14px;line-height:1.4;white-space:pre-wrap;word-wrap:break-word;color:#1f2937}' +
      '.a{background:#fff;border:1px solid #eee;align-self:flex-start}' +
      '.u{background:' + c + ';color:#fff;align-self:flex-end}' +
      '.p{opacity:.6}' +
      '.f{padding:12px;display:flex;flex-direction:column;gap:8px;border-top:1px solid #eee}' +
      '.f input{padding:10px;border:1px solid #ddd;border-radius:8px;font-size:14px}' +
      '.f button,.c button{background:' + c + ';color:#fff;border:0;border-radius:8px;padding:10px;font-size:14px;cursor:pointer}' +
      '.c{display:flex;gap:8px;padding:10px;border-top:1px solid #eee}' +
      '.c textarea{flex:1;resize:none;border:1px solid #ddd;border-radius:8px;padding:9px;font-size:14px;max-height:100px}' +
      '.c button{width:42px;padding:0}' +
      '</style>' +
      (open
        ? '<div class="w" role="dialog" aria-label="' + esc(config.title) + '"><div class="h"><span>' + esc(config.title) + '</span><button class="x" aria-label="Tutup">×</button></div><div class="l">' + bubbles + '</div>' + form + '</div>'
        : '') +
      '<button class="b" aria-label="' + esc(config.title) + '">' + (open ? '×' : '💬') +
      (!open && unread ? '<span class="n">' + unread + '</span>' : '') + '</button>';

    root.querySelector('.b').onclick = toggle;
    if (!open) return;
    root.querySelector('.x').onclick = toggle;
    var l = root.querySelector('.l');
    l.scrollTop = l.scrollHeight;
    var f = root.querySelector('form');
    if (needForm) {
      f.onsubmit = function (e) {
        e.preventDefault();
        var fd = new FormData(f);
        state.name = (fd.get('name') || '').toString().trim() || null;
        state.phone = (fd.get('phone') || '').toString().trim() || null;
        state.email = (fd.get('email') || '').toString().trim() || null;
        state.introduced = true;
        save(state);
        render();
      };
    } else {
      var ta = f.querySelector('textarea');
      ta.focus();
      ta.onkeydown = function (e) {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          if (f.requestSubmit) f.requestSubmit(); else f.onsubmit(e);
        }
      };
      f.onsubmit = function (e) {
        if (e && e.preventDefault) e.preventDefault();
        var t = ta.value.trim();
        if (!t) return;
        ta.value = '';
        send(t);
      };
    }
  }

  function toggle() {
    open = !open;
    if (open) unread = 0;
    render();
    schedule(0);
  }

  function send(text) {
    pending.push({ from: 'me', text: text, pending: true });
    render();
    fetch(api, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        visitor: state.visitor,
        text: text,
        name: state.name || null,
        phone: state.phone || null,
        email: state.email || null,
        page_url: location.href,
        referrer: document.referrer || null,
        utm: state.utm || {}
      })
    }).then(function () { schedule(1500); }).catch(function () { schedule(4000); });
  }

  function poll() {
    var u = api + '?visitor=' + encodeURIComponent(state.visitor) + (lastAt ? '&after=' + encodeURIComponent(lastAt) : '');
    return fetch(u).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d) return;
      var first = !config;
      config = d.config;
      var incoming = 0;
      (d.messages || []).forEach(function (m) {
        if (messages.some(function (x) { return x.id === m.id; })) return;
        messages.push(m);
        lastAt = m.at;
        if (m.from === 'me') {
          var i = pending.findIndex(function (p) { return p.text === m.text; });
          if (i >= 0) pending.splice(i, 1);
        } else if (!first) {
          incoming++;
        }
      });
      if (!open) unread += incoming;
      if (first) document.body.appendChild(host);
      render();
    }).catch(function () { /* offline; try again later */ });
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(function () {
      poll().then(function () { schedule(open || pending.length ? 4000 : 20000); });
    }, ms);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { schedule(0); });
  } else {
    schedule(0);
  }
})();
