/* ============================================================
   H@rts — i18n.js
   Language and display currency for the whole site.

   LANGUAGE  English (the HTML source) or French. Picked from the
             visitor's saved choice, else the first of the browser's
             languages that we support, else English. French strings
             live in /i18n/fr.js, keyed by the English text itself, so
             each line of that file shows both versions side by side.
             A string with no French entry simply stays in English.
             Switching language reloads the page: the homepage splits
             its hero titles into letters once, at load.

   CURRENCY  Prices are set in USD. Other currencies are display-only
             and approximate, converted with rates from
             /api/services?only=rates (refreshed daily, server-side).
             The shop charges in USD. Picked from the saved choice, else
             the country Vercel saw (cookie hc_cc, set in
             middleware.js), else the device time zone, else the
             region in the browser language, else USD. No permission
             prompt is ever shown.

   Load order: /i18n/fr.js, then this file, then anything that
   calls window.HartsI18n (site-chrome.js, shop.js, app.js).
   Pages whose body carries data-i18n-page are fully translated;
   on other pages only the header and footer are, and a short note
   says the page is in English.
   ============================================================ */
(function () {
  'use strict';

  var LANGS = { en: 'English', fr: 'Français' };
  var CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'XAF', 'XOF', 'NGN', 'GHS', 'KES', 'ZAR',
                    'MAD', 'EGP', 'AED', 'INR', 'CNY', 'JPY', 'AUD', 'CHF', 'BRL'];

  var CC_CUR = {
    US: 'USD', GB: 'GBP', CA: 'CAD', AU: 'AUD', CH: 'CHF', IN: 'INR', CN: 'CNY', JP: 'JPY',
    BR: 'BRL', NG: 'NGN', GH: 'GHS', KE: 'KES', ZA: 'ZAR', MA: 'MAD', EG: 'EGP', AE: 'AED',
    CM: 'XAF', GA: 'XAF', CG: 'XAF', TD: 'XAF', CF: 'XAF', GQ: 'XAF',
    SN: 'XOF', CI: 'XOF', BJ: 'XOF', BF: 'XOF', ML: 'XOF', NE: 'XOF', TG: 'XOF', GW: 'XOF'
  };
  'AT BE CY DE EE ES FI FR GR HR IE IT LT LU LV MT NL PT SI SK AD MC SM VA ME XK'
    .split(' ').forEach(function (c) { CC_CUR[c] = 'EUR'; });

  // Time zone → country, for the common cases only. Anything not listed
  // falls through to the browser-language region, then USD.
  var TZ_CC = {
    'Africa/Douala': 'CM', 'Africa/Libreville': 'GA', 'Africa/Brazzaville': 'CG',
    'Africa/Ndjamena': 'TD', 'Africa/Bangui': 'CF', 'Africa/Malabo': 'GQ',
    'Africa/Lagos': 'NG', 'Africa/Accra': 'GH', 'Africa/Nairobi': 'KE',
    'Africa/Johannesburg': 'ZA', 'Africa/Casablanca': 'MA', 'Africa/Cairo': 'EG',
    'Africa/Dakar': 'SN', 'Africa/Abidjan': 'CI', 'Africa/Porto-Novo': 'BJ',
    'Africa/Ouagadougou': 'BF', 'Africa/Bamako': 'ML', 'Africa/Niamey': 'NE', 'Africa/Lome': 'TG',
    'Europe/London': 'GB', 'Europe/Dublin': 'IE', 'Europe/Paris': 'FR', 'Europe/Berlin': 'DE',
    'Europe/Madrid': 'ES', 'Europe/Rome': 'IT', 'Europe/Brussels': 'BE', 'Europe/Amsterdam': 'NL',
    'Europe/Lisbon': 'PT', 'Europe/Vienna': 'AT', 'Europe/Luxembourg': 'LU', 'Europe/Athens': 'GR',
    'Europe/Helsinki': 'FI', 'Europe/Zurich': 'CH', 'Asia/Dubai': 'AE', 'Asia/Kolkata': 'IN',
    'Asia/Calcutta': 'IN', 'Asia/Shanghai': 'CN', 'Asia/Tokyo': 'JP', 'America/Sao_Paulo': 'BR',
    'America/Toronto': 'CA', 'America/Vancouver': 'CA', 'America/Montreal': 'CA',
    'America/New_York': 'US', 'America/Chicago': 'US', 'America/Denver': 'US',
    'America/Los_Angeles': 'US', 'America/Phoenix': 'US', 'America/Anchorage': 'US',
    'Pacific/Honolulu': 'US', 'Australia/Sydney': 'AU', 'Australia/Melbourne': 'AU',
    'Australia/Brisbane': 'AU', 'Australia/Perth': 'AU'
  };

  // Countries on West Africa Time, which Windows can report as Africa/Lagos.
  var WAT = { NG: 1, CM: 1, GA: 1, CG: 1, TD: 1, CF: 1, GQ: 1, BJ: 1, NE: 1 };

  var RATES_URL = '/api/services?only=rates';
  var RATES_TTL = 12 * 60 * 60 * 1000;

  // ── storage (every access guarded: private windows can throw) ──
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* storage blocked */ } }

  function cookie(name) {
    var m = new RegExp('(?:^|;\\s*)' + name + '=([^;]*)').exec(document.cookie || '');
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return null; }
  }

  function browserLangs() {
    var l = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en'];
    return Array.prototype.slice.call(l).map(function (x) { return String(x || ''); });
  }

  // ── language ────────────────────────────────────────────
  function detectLang() {
    var saved = get('site_lang');
    if (saved && LANGS[saved]) return saved;
    var list = browserLangs();
    for (var i = 0; i < list.length; i++) {
      var p = list[i].slice(0, 2).toLowerCase();
      if (LANGS[p]) return p;
    }
    return 'en';
  }

  var lang = detectLang();
  var DICT = {};
  function norm(s) { return String(s).replace(/\s+/g, ' ').trim(); }
  if (lang !== 'en') {
    var src = (window.HARTS_I18N && window.HARTS_I18N[lang]) || {};
    Object.keys(src).forEach(function (k) { DICT[norm(k)] = src[k]; });
  }

  // t('English text') → the French text when there is one, else the English.
  // t('{n} left', { n: 3 }) fills {placeholders} after the lookup.
  function t(en, vars) {
    var s = (lang !== 'en' && DICT[norm(en)]) || en;
    if (vars) s = s.replace(/\{(\w+)\}/g, function (m, k) { return k in vars ? String(vars[k]) : m; });
    return s;
  }

  var ATTRS = ['placeholder', 'aria-label', 'alt', 'title', 'data-chip'];
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1 };

  function hasOwnText(el) {
    for (var n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.nodeValue)) return true;
    }
    return false;
  }

  // Swap every element whose own markup matches a dictionary key. The
  // French string may carry the same inline markup as the English one
  // (links, <strong>, <code>, price spans), so it replaces innerHTML.
  // The dictionary is our own file, never visitor input.
  function apply(root) {
    if (lang === 'en' || !root) return;
    var all = root.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (SKIP[el.tagName] || !el.isConnected) continue;
      if (el.tagName === 'OPTION' && !el.hasAttribute('value')) el.setAttribute('value', el.textContent);
      for (var a = 0; a < ATTRS.length; a++) {
        var v = el.getAttribute(ATTRS[a]);
        if (v && DICT[norm(v)]) el.setAttribute(ATTRS[a], DICT[norm(v)]);
      }
      if (el.tagName !== 'TEXTAREA' && hasOwnText(el)) {
        var fr = DICT[norm(el.innerHTML)];
        if (fr) el.innerHTML = fr;
      }
    }
  }

  function applyHead() {
    if (lang === 'en') return;
    document.title = t(document.title);
    ['description', 'og:title', 'og:description', 'twitter:title', 'twitter:description'].forEach(function (n) {
      var m = document.querySelector('meta[name="' + n + '"],meta[property="' + n + '"]');
      if (m && m.content) m.content = t(m.content);
    });
  }

  function setLang(l) {
    if (!LANGS[l] || l === lang) return;
    set('site_lang', l);
    set('lang', l); // the chat assistant (app.js) follows the site choice
    location.reload();
  }

  // ── currency ────────────────────────────────────────────
  function countryGuess() {
    var cc = cookie('hc_cc');
    if (cc && /^[A-Z]{2}$/.test(cc)) return cc;
    var region = null;
    browserLangs().some(function (x) {
      var m = /^[a-z]{2,3}-([A-Z]{2})$/i.exec(x);
      if (m && CC_CUR[m[1].toUpperCase()]) { region = m[1].toUpperCase(); return true; }
      return false;
    });
    var tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { /* old browser */ }
    var tzc = TZ_CC[tz];
    // Windows reports Africa/Lagos for the whole West-Central Africa zone,
    // Cameroon included. Prefer the language region there, and treat a
    // French speaker in that zone as Central Africa (XAF), not Nigeria.
    if (tz === 'Africa/Lagos') {
      if (region && WAT[region]) return region;
      if (lang === 'fr' || browserLangs()[0].slice(0, 2).toLowerCase() === 'fr') return 'CM';
      return null; // Nigeria or Cameroon? Too close to call: show USD.
    }
    return tzc || region || null;
  }

  function detectCurrency() {
    var saved = get('site_cur');
    if (saved && CURRENCIES.indexOf(saved) !== -1) return saved;
    var cc = countryGuess();
    return (cc && CC_CUR[cc]) || 'USD';
  }

  var currency = detectCurrency();
  var rates = null;      // { rates: {EUR: 0.9, ...}, updated }
  var locale = lang === 'fr' ? 'fr-FR' : 'en-US';

  function fmtMoney(amount, cur, exact) {
    var opts = { style: 'currency', currency: cur };
    if (exact) { opts.minimumFractionDigits = amount % 1 ? 2 : 0; opts.maximumFractionDigits = 2; }
    else {
      // Approximate: three significant figures, whole units from 10 up
      // (276 €, 74 €, 198 000 ₦), so it never looks more exact than it is.
      amount = Number(Number(amount).toPrecision(3));
      opts.minimumFractionDigits = 0;
      opts.maximumFractionDigits = amount >= 10 ? 0 : 2;
    }
    try { return new Intl.NumberFormat(locale, opts).format(amount); }
    catch (e) { return Math.round(amount) + ' ' + cur; }
  }

  // USD is written "$450" in both languages, matching the homepage figures.
  function fmtUsd(n) {
    var v = Number(n);
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  }

  function rateFor(cur) {
    if (cur === 'USD') return 1;
    if (!rates) return null;
    var r = rates.rates && Number(rates.rates[cur]);
    return r > 0 ? r : null;
  }

  // '≈ 276 €' for the visitor's currency, or null when it is USD or no
  // rate is known (then the page shows USD only, which is always right).
  function approx(usd) {
    if (currency === 'USD') return null;
    var r = rateFor(currency);
    if (!r) return null;
    return '≈ ' + fmtMoney(Number(usd) * r, currency, false);
  }

  function noteText() {
    if (currency === 'USD' || !rateFor(currency)) return '';
    var d = rates && rates.updated ? new Date(rates.updated) : null;
    var date = d && !isNaN(d) ? d.toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' }) : '';
    return t('Amounts in {cur} are approximate: converted from US dollars at the exchange rate of {date}, for reference only. You are never charged in {cur}.',
      { cur: currency, date: date });
  }

  // Every [data-usd] element gets an "≈ local" sibling right after it;
  // every [data-loc-note] element gets the explanation (or is hidden).
  function renderPrices() {
    document.querySelectorAll('[data-usd]').forEach(function (el) {
      var next = el.nextElementSibling;
      if (!next || !next.classList.contains('loc-approx')) {
        next = document.createElement('span');
        next.className = 'loc-approx';
        el.insertAdjacentElement('afterend', next);
      }
      var a = approx(el.getAttribute('data-usd'));
      var suffix = el.getAttribute('data-usd-suffix');
      if (a && suffix) a += ' ' + t(suffix);
      next.textContent = a || '';
      next.hidden = !a;
    });
    var text = noteText();
    document.querySelectorAll('[data-loc-note]').forEach(function (el) {
      el.textContent = text;
      if (text && rates && rates.source_url) {
        el.appendChild(document.createTextNode(' ' + t('Rates:') + ' '));
        var a = document.createElement('a');
        a.href = rates.source_url;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = rates.source || 'source';
        el.appendChild(a);
        el.appendChild(document.createTextNode('.'));
      }
      el.hidden = !text;
    });
  }

  function emit() {
    renderPrices();
    updateSwitchLabels();
    try { document.dispatchEvent(new CustomEvent('harts:locale', { detail: { lang: lang, currency: currency } })); }
    catch (e) { /* very old browser */ }
  }

  function setCurrency(c) {
    if (CURRENCIES.indexOf(c) === -1) return;
    currency = c;
    set('site_cur', c);
    emit();
  }

  function loadRates() {
    var cached = null;
    try { cached = JSON.parse(get('site_rates') || 'null'); } catch (e) { cached = null; }
    if (cached && cached.data && Date.now() - cached.at < RATES_TTL) {
      rates = cached.data;
      emit();
      return;
    }
    if (cached && cached.data) rates = cached.data; // stale beats nothing while we refresh
    if (!window.fetch) { emit(); return; }
    fetch(RATES_URL, { headers: { Accept: 'application/json' } })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        if (d && d.rates) {
          rates = d;
          // Keep a full set for 12 hours; a fallback (feed down) is not cached.
          if (d.updated) set('site_rates', JSON.stringify({ at: Date.now(), data: d }));
        }
      })
      .catch(function (e) { console.warn('i18n: rates unavailable, showing USD only', e); })
      .then(emit);
  }

  // ── switcher ────────────────────────────────────────────
  // Any element with data-locale-switch becomes a small <details> menu
  // with a language select, plus a currency select on pages that show
  // prices: those with a [data-usd] figure, or a body marked data-priced
  // (pages that draw their prices later, like the shop).
  function pagePriced() {
    return !!document.querySelector('[data-usd], body[data-priced]');
  }
  var switches = [];

  function curSymbol(c) {
    try {
      var parts = new Intl.NumberFormat(locale, { style: 'currency', currency: c, currencyDisplay: 'narrowSymbol' }).formatToParts(0);
      for (var i = 0; i < parts.length; i++) if (parts[i].type === 'currency') return parts[i].value;
    } catch (e) { /* narrowSymbol unsupported */ }
    return c;
  }

  function updateSwitchLabels() {
    switches.forEach(function (s) {
      s.label.textContent = s.cur ? lang.toUpperCase() + ' · ' + currency : lang.toUpperCase();
      if (s.cur) s.cur.value = currency;
    });
  }

  function mountSwitch(host) {
    if (!host || host.getAttribute('data-locale-ready')) return;
    host.setAttribute('data-locale-ready', '1');
    var d = document.createElement('details');
    d.className = 'loc';
    var sum = document.createElement('summary');
    sum.className = 'loc-btn';
    sum.setAttribute('aria-label', pagePriced() ? t('Language and currency') : t('Language'));
    var globe = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    globe.setAttribute('viewBox', '0 0 24 24');
    globe.setAttribute('aria-hidden', 'true');
    globe.innerHTML = '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"/>';
    var label = document.createElement('span');
    sum.appendChild(globe);
    sum.appendChild(label);

    var panel = document.createElement('div');
    panel.className = 'loc-panel';

    function field(text, sel) {
      var l = document.createElement('label');
      var s = document.createElement('span');
      s.textContent = text;
      l.appendChild(s);
      l.appendChild(sel);
      panel.appendChild(l);
    }

    var ls = document.createElement('select');
    Object.keys(LANGS).forEach(function (k) {
      var o = document.createElement('option');
      o.value = k;
      o.textContent = LANGS[k];
      o.lang = k;
      ls.appendChild(o);
    });
    ls.value = lang;
    ls.addEventListener('change', function () { setLang(ls.value); });

    var cs = document.createElement('select');
    CURRENCIES.forEach(function (c) {
      var o = document.createElement('option');
      o.value = c;
      var sym = curSymbol(c);
      o.textContent = c + (sym && sym !== c ? ' (' + sym + ')' : '');
      cs.appendChild(o);
    });
    cs.value = currency;
    cs.addEventListener('change', function () { setCurrency(cs.value); });

    field(t('Language'), ls);
    var priced = pagePriced();
    if (priced) {
      field(t('Currency'), cs);
      var p = document.createElement('p');
      p.className = 'loc-hint';
      p.textContent = t('Prices are set in US dollars. Other currencies are approximate.');
      panel.appendChild(p);
    }

    d.appendChild(sum);
    d.appendChild(panel);
    host.appendChild(d);
    switches.push({ label: label, cur: priced ? cs : null, details: d });
    updateSwitchLabels();
  }

  document.addEventListener('click', function (e) {
    switches.forEach(function (s) { if (s.details.open && !s.details.contains(e.target)) s.details.open = false; });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') switches.forEach(function (s) {
      if (s.details.open) { s.details.open = false; s.details.querySelector('summary').focus(); }
    });
  });

  // ── styles (shared by the hub pages and the cinematic homepage) ──
  function injectStyle() {
    if (document.getElementById('loc-style')) return;
    var st = document.createElement('style');
    st.id = 'loc-style';
    st.textContent =
      '.loc{position:relative;display:inline-block}' +
      '.loc-btn{list-style:none;cursor:pointer;display:inline-flex;align-items:center;gap:6px;' +
        'font:500 .72rem/1 "JetBrains Mono",ui-monospace,monospace;letter-spacing:.06em;color:#fff;' +
        'padding:8px 10px;border:1px solid rgba(255,255,255,.24);border-radius:999px;background:rgba(10,11,13,.5);white-space:nowrap}' +
      '.loc-btn::-webkit-details-marker{display:none}' +
      '.loc-btn:hover,.loc[open] .loc-btn{border-color:#fff}' +
      '.loc-btn:focus-visible{outline:2px solid #fff;outline-offset:2px}' +
      '.loc-btn svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.6}' +
      '.loc-panel{position:absolute;right:0;top:calc(100% + 8px);z-index:2000;width:min(260px,calc(100vw - 32px));' +
        'display:grid;gap:12px;padding:14px;background:#0A0B0D;border:1px solid rgba(255,255,255,.24);border-radius:10px;' +
        'box-shadow:0 18px 50px rgba(0,0,0,.6);text-align:left}' +
      '.loc-panel label{display:grid;gap:6px;font:500 .68rem/1.2 "JetBrains Mono",ui-monospace,monospace;' +
        'letter-spacing:.08em;text-transform:uppercase;color:rgba(255,255,255,.62)}' +
      '.loc-panel select{font:400 .92rem/1.2 "Instrument Sans",system-ui,sans-serif;letter-spacing:0;text-transform:none;' +
        'color:#fff;background:#14161a;border:1px solid rgba(255,255,255,.24);border-radius:6px;padding:9px 10px;width:100%;min-height:40px}' +
      '.loc-hint{margin:0;font:400 .78rem/1.45 "Instrument Sans",system-ui,sans-serif;color:rgba(255,255,255,.62)}' +
      '.loc-approx{display:inline-block;margin-left:.5em;font:400 .8rem/1.3 "JetBrains Mono",ui-monospace,monospace;' +
        'letter-spacing:0;color:rgba(255,255,255,.62);vertical-align:middle}' +
      '.loc-approx[hidden]{display:none}' +
      '.loc-only-en{max-width:1180px;margin:0 auto;padding:.45rem 1.5rem .6rem;font-size:.8rem;color:rgba(255,255,255,.62)}' +
      '.hub-nav [data-locale-switch]{margin-left:.35rem}' +
      '@media (max-width:900px){.hub-nav [data-locale-switch]{margin-left:auto}}';
    document.head.appendChild(st);
  }

  function onlyEnglishNote() {
    var n = document.createElement('p');
    n.className = 'loc-only-en';
    n.lang = lang;
    n.textContent = t('This page is only available in English.');
    return n;
  }

  // ── boot ────────────────────────────────────────────────
  var fullPage = !!(document.body && document.body.hasAttribute('data-i18n-page'));

  function boot() {
    injectStyle();
    fullPage = document.body.hasAttribute('data-i18n-page');
    if (lang !== 'en') {
      if (fullPage) {
        document.documentElement.lang = lang;
        applyHead();
        apply(document.body);
      } else {
        // Only the chrome is translated here; say so rather than mix languages silently.
        // Hub pages: site-chrome.js puts this note inside the sticky header.
        var main = document.querySelector('main');
        if (!document.getElementById('site-header') && main && !document.querySelector('.loc-only-en')) {
          main.parentNode.insertBefore(onlyEnglishNote(), main);
        }
      }
    }
    document.querySelectorAll('[data-locale-switch]').forEach(mountSwitch);
    loadRates();
  }

  window.HartsI18n = {
    lang: lang,
    get currency() { return currency; },
    t: t,
    apply: apply,
    approx: approx,
    fmtUsd: fmtUsd,
    rateFor: rateFor,
    noteText: noteText,
    renderPrices: renderPrices,
    mountSwitch: mountSwitch,
    setLang: setLang,
    setCurrency: setCurrency,
    isFullPage: function () { return fullPage; },
    onlyEnglishNote: onlyEnglishNote
  };

  // Runs at once when the DOM is already parsed (deferred, or at the end of
  // <body> on the homepage, where it must run before cinematic.js splits the
  // hero titles).
  if (document.readyState === 'loading' && !document.body) document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
