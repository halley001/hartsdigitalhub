/* ============================================================
   H@rts — shop.js
   Lists products from /api/services?only=products and runs a
   Mobile Money checkout through /api/pay/collect.

   Trust model: the browser sends WHAT is being bought (sku,
   quantity, buyer details), never a price. The status shown
   after paying is only what the server reports, and the server
   only reports what MTN or Orange told it (webhook or its own
   check). This page never decides that a payment succeeded.

   MTN: the buyer approves a prompt on their phone while this
   page polls. Orange: the server returns Orange's payment_url,
   this page goes there, and Orange sends the buyer back to
   /?ref=<reference>, where polling resumes (resumeReturn).
   ============================================================ */
(function () {
  'use strict';

  var WA = '237622341343';
  var MAX_QTY = 5;
  var POLL_MS = 4000;
  var POLL_LIMIT_MS = 3 * 60 * 1000;

  // i18n.js (when loaded) translates labels and supplies the visitor's
  // display currency. Checkout amounts always stay in XAF: that is what
  // Mobile Money charges.
  var I = window.HartsI18n;
  function t(s, vars) {
    if (I) return I.t(s, vars);
    return vars ? s.replace(/\{(\w+)\}/g, function (m, k) { return k in vars ? String(vars[k]) : m; }) : s;
  }

  var CATEGORY_LABELS = {
    laptops: 'Laptops',
    accessories: 'Accessories',
    storage: 'Storage',
    networking: 'Networking',
    other: 'Other'
  };
  var CONDITION_LABELS = { 'new': 'New', refurbished: 'Refurbished', used: 'Used' };

  var state = { products: [], rate: 600, filter: 'all', current: null, polling: null };

  var $ = function (id) { return document.getElementById(id); };

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function usd(n) {
    var v = Number(n);
    if (I) return I.fmtUsd(v);
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  }
  // Same rounding as usdToXaf() in api/pay/_lib.js.
  function xafOf(amountUsd) { return Math.round(Number(amountUsd) * state.rate); }
  function xaf(n) { return n.toLocaleString('fr-FR').replace(/ | /g, ' ') + ' XAF'; }

  function cat(c) { return t(CATEGORY_LABELS[c] || 'Other'); }
  function cond(c) { return t(CONDITION_LABELS[c] || 'New'); }

  // The line under a USD price: the visitor's currency, approximate, when
  // it is not USD or XAF; otherwise the XAF that Mobile Money will charge.
  function localLine(amountUsd) {
    var cur = I ? I.currency : 'USD';
    var a = (cur !== 'USD' && cur !== 'XAF' && I) ? I.approx(amountUsd) : null;
    return a || '≈ ' + xaf(xafOf(amountUsd));
  }

  // Only https URLs or site-relative paths are used as image sources.
  function safeImage(url) {
    if (typeof url !== 'string') return null;
    if (/^https:\/\//i.test(url) || /^\/(?!\/)/.test(url)) return url;
    return null;
  }

  function specsOf(p) { return Array.isArray(p.specs) ? p.specs.filter(function (s) { return typeof s === 'string'; }) : []; }

  function waLink(text) { return 'https://wa.me/' + WA + '?text=' + encodeURIComponent(text); }

  // ── Catalog ─────────────────────────────────────────────
  function load() {
    fetch('/api/services?only=products', { headers: { Accept: 'application/json' } })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        state.products = Array.isArray(data.products) ? data.products : [];
        if (Number(data.usd_xaf_rate) > 0) state.rate = Number(data.usd_xaf_rate);
        renderFilters();
        render();
        if (!resumeReturn()) openFromHash();
      })
      .catch(function (e) {
        console.warn('shop: catalog unavailable', e);
        showEmpty(t('The shop is unavailable right now'), t('Please try again in a few minutes, or message us on WhatsApp and we will tell you what we have.'));
      });
  }

  function showEmpty(title, text) {
    var grid = $('shop-grid');
    grid.innerHTML = '';
    grid.setAttribute('aria-busy', 'false');
    $('shop-empty-title').textContent = title;
    $('shop-empty-text').textContent = text;
    $('shop-empty').hidden = false;
  }

  function renderFilters() {
    var bar = $('shop-filters');
    var seen = {};
    state.products.forEach(function (p) { seen[p.category] = (seen[p.category] || 0) + 1; });
    var cats = Object.keys(CATEGORY_LABELS).filter(function (c) { return seen[c]; });
    bar.innerHTML = '';
    if (cats.length < 2) { bar.hidden = true; return; }
    [['all', t('All'), state.products.length]].concat(cats.map(function (c) { return [c, cat(c), seen[c]]; }))
      .forEach(function (f) {
        var b = el('button', 'shop-chip');
        b.type = 'button';
        b.dataset.filter = f[0];
        b.setAttribute('aria-pressed', String(state.filter === f[0]));
        b.appendChild(document.createTextNode(f[1] + ' '));
        b.appendChild(el('span', 'mono', String(f[2])));
        b.addEventListener('click', function () {
          state.filter = f[0];
          bar.querySelectorAll('.shop-chip').forEach(function (x) {
            x.setAttribute('aria-pressed', String(x.dataset.filter === state.filter));
          });
          render();
        });
        bar.appendChild(b);
      });
    bar.hidden = false;
  }

  function media(p, cls) {
    var box = el('div', cls);
    var src = safeImage(p.image_url);
    if (src) {
      var img = el('img');
      img.src = src;
      img.alt = p.name;
      img.loading = 'lazy';
      img.addEventListener('error', function () { img.remove(); box.appendChild(el('span', 'shop-ph mono', cat(p.category))); });
      box.appendChild(img);
    } else {
      box.appendChild(el('span', 'shop-ph mono', cat(p.category)));
    }
    return box;
  }

  function render() {
    var grid = $('shop-grid');
    grid.innerHTML = '';
    grid.setAttribute('aria-busy', 'false');
    if (!state.products.length) {
      showEmpty(t('Nothing listed right now'), t('Message us on WhatsApp and we will tell you what we have in stock.'));
      return;
    }
    $('shop-empty').hidden = true;

    state.products
      .filter(function (p) { return state.filter === 'all' || p.category === state.filter; })
      .forEach(function (p) {
        var out = !(Number(p.stock) > 0);
        var card = el('article', 'shop-card' +(out ? ' is-out' : ''));
        card.appendChild(media(p, 'shop-media'));

        var body = el('div', 'shop-body');
        var meta = el('p', 'shop-meta mono');
        meta.appendChild(el('span', null, cat(p.category)));
        meta.appendChild(el('span', 'shop-cond', cond(p.condition)));
        body.appendChild(meta);
        body.appendChild(el('h2', 'shop-name', p.name));

        var specs = specsOf(p).slice(0, 3);
        if (specs.length) {
          var ul = el('ul', 'shop-specs');
          specs.forEach(function (s) { ul.appendChild(el('li', null, s)); });
          body.appendChild(ul);
        }

        var foot = el('div', 'shop-foot');
        var price = el('p', 'shop-price');
        price.appendChild(el('strong', null, usd(p.price_usd)));
        price.appendChild(el('span', 'mono', localLine(p.price_usd)));
        foot.appendChild(price);
        foot.appendChild(el('p', 'shop-stock mono' + (out ? ' out' : ''),
          out ? t('Out of stock') : (p.stock <= 3 ? t('{n} left', { n: p.stock }) : t('In stock'))));
        body.appendChild(foot);

        var btn = el('button', 'hub-cta' + (out ? ' ghost' : ''), out ? t('Details') : t('View and buy'));
        btn.type = 'button';
        btn.setAttribute('aria-label', (out ? t('Details') : t('View and buy')) + ': ' + p.name);
        btn.addEventListener('click', function () { openProduct(p); });
        body.appendChild(btn);

        card.appendChild(body);
        grid.appendChild(card);
      });
  }

  // ── Detail + checkout ───────────────────────────────────
  var dialog, form;

  function openFromHash() {
    var m = /^#p=(.+)$/.exec(location.hash);
    if (!m) return;
    var sku = decodeURIComponent(m[1]);
    var p = state.products.filter(function (x) { return x.sku === sku; })[0];
    if (p) openProduct(p);
  }

  function openProduct(p) {
    state.current = p;
    var out = !(Number(p.stock) > 0);

    var mediaBox = $('sd-media');
    mediaBox.innerHTML = '';
    mediaBox.appendChild(media(p, 'sd-media-in'));

    $('sd-meta').textContent = cat(p.category) + ' · ' + cond(p.condition) +
      ' · ' + (out ? t('Out of stock') : t('{n} in stock', { n: p.stock }));
    $('sd-name').textContent = p.name;
    $('sd-usd').textContent = usd(p.price_usd);
    $('sd-xaf').textContent = localLine(p.price_usd);
    $('sd-desc').textContent = p.description || '';
    $('sd-desc').hidden = !p.description;

    var ul = $('sd-specs');
    ul.innerHTML = '';
    specsOf(p).forEach(function (s) { ul.appendChild(el('li', null, s)); });
    ul.hidden = !ul.children.length;

    var qty = $('sd-qty');
    qty.innerHTML = '';
    var max = Math.max(1, Math.min(MAX_QTY, Number(p.stock) || 0));
    for (var i = 1; i <= max; i++) {
      var o = el('option', null, String(i));
      o.value = String(i);
      qty.appendChild(o);
    }

    form.hidden = out;
    if (out) {
      var outNote = $('sd-desc');
      outNote.hidden = false;
      outNote.textContent = (p.description ? p.description + ' ' : '') + t('This item is out of stock. Message us on WhatsApp to ask when it is back.');
    }
    $('sd-error').textContent = '';
    showView('detail');
    updateMethod();
    updateTotal();

    if (history.replaceState) history.replaceState(null, '', '#p=' + encodeURIComponent(p.sku));
    if (!dialog.open) dialog.showModal();
  }

  function showView(which) {
    $('sd-detail').hidden = which !== 'detail';
    $('sd-state').hidden = which === 'detail';
  }

  function updateTotal() {
    var p = state.current;
    if (!p) return;
    var q = Number($('sd-qty').value) || 1;
    var totalUsd = Math.round(Number(p.price_usd) * q * 100) / 100;
    var totalXaf = xafOf(totalUsd);
    $('sd-total').textContent = usd(totalUsd) + ' · ' + xaf(totalXaf);
    $('sd-pay').textContent = t('Pay {amount} with Mobile Money', { amount: xaf(totalXaf) });
  }

  function method() {
    var r = form.querySelector('input[name="delivery_method"]:checked');
    return r ? r.value : 'delivery';
  }

  function updateMethod() {
    var delivery = method() === 'delivery';
    form.querySelectorAll('[data-delivery]').forEach(function (n) { n.hidden = !delivery; });
    $('sd-method-note').textContent = delivery
      ? t('We agree any delivery cost with you on WhatsApp before we send the item.')
      : t('We message you on WhatsApp to set a pickup time in Douala. We have no walk-in shop.');
  }

  function normalizePhone(raw) {
    var d = String(raw || '').replace(/\D/g, '');
    if (d.length === 12 && d.indexOf('237') === 0) d = d.slice(3);
    return d.length === 9 ? d : null;
  }

  // Same prefixes as detectOperator() in api/pay/_lib.js. Only pre-selects:
  // the buyer can always pick the other operator.
  function operatorOf(nine) {
    if (/^6(7\d|5[0-4]|8[0-4])/.test(nine)) return 'mtn';
    if (/^6(9\d|5[5-9]|8[5-9])/.test(nine)) return 'orange';
    return null;
  }

  function operator() {
    var r = form.querySelector('input[name="operator"]:checked');
    return r ? r.value : 'mtn';
  }

  function onPhoneInput() {
    var d = String($('sd-phone').value || '').replace(/\D/g, '').replace(/^237(?=\d{9})/, '');
    if (d.length < 3) return;
    var op = operatorOf(d);
    if (!op) return;
    var r = form.querySelector('input[name="operator"][value="' + op + '"]');
    if (r && !r.checked) r.checked = true;
  }

  // An Orange payment leaves this page. What we need to pick it up again
  // when Orange sends the buyer back is kept for this tab only.
  var PENDING_KEY = 'shop_pending_payment';
  function savePending(info) { try { sessionStorage.setItem(PENDING_KEY, JSON.stringify(info)); } catch (e) { /* storage blocked */ } }
  function readPending() { try { return JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null'); } catch (e) { return null; } }
  function clearPending() { try { sessionStorage.removeItem(PENDING_KEY); } catch (e) { /* storage blocked */ } }

  function isOrangeUrl(u) {
    try { var h = new URL(u).hostname; return /(^|\.)(orange\.(com|cm)|orange-money\.com)$/i.test(h) && new URL(u).protocol === 'https:'; }
    catch (e) { return false; }
  }

  // Back from Orange at /?ref=…: show the order's status and poll it.
  // Returns true when it took over the page.
  function resumeReturn() {
    var params = new URLSearchParams(location.search);
    var ref = params.get('ref');
    if (!ref || !/^[0-9a-f-]{36}$/i.test(ref)) return false;
    var info = readPending() || {};
    if (info.ref !== ref) info = { ref: ref };
    if (history.replaceState) history.replaceState(null, '', location.pathname);

    var p = info.sku ? state.products.filter(function (x) { return x.sku === info.sku; })[0] : null;
    if (p) openProduct(p); else if (!dialog.open) dialog.showModal();
    state.current = p || null;
    setState('wait', t('Checking your Orange Money payment'),
      params.get('cancelled')
        ? t('Orange Money says the payment was cancelled. We are confirming with Orange; this takes a few seconds.')
        : t('We are confirming your payment with Orange Money. This takes a few seconds.'),
      ref, []);
    startPolling(ref, { name: info.name || (p && p.name), method: info.method });
    return true;
  }

  function closeDialog() {
    if (dialog.open) dialog.close();
    onClosed(); // run now, not only on the async 'close' event
  }

  function onClosed() {
    stopPolling();
    state.current = null;
    if (/^#p=/.test(location.hash) && history.replaceState) history.replaceState(null, '', location.pathname + location.search);
  }

  function submit(e) {
    e.preventDefault();
    var p = state.current;
    if (!p) return;
    var err = $('sd-error');
    err.textContent = '';

    var phone = normalizePhone($('sd-phone').value);
    var name = $('sd-buyer').value.trim();
    var m = method();
    var city = $('sd-city').value.trim();
    var address = $('sd-address').value.trim();

    if (!phone) { err.textContent = t('Enter your 9-digit MTN or Orange number, for example 6XX XXX XXX.'); $('sd-phone').focus(); return; }
    if (name.length < 2) { err.textContent = t('Enter your name so we know who the order is for.'); $('sd-buyer').focus(); return; }
    if (m === 'delivery' && (!city || address.length < 5)) {
      err.textContent = t('Enter your city and a delivery address.');
      (city ? $('sd-address') : $('sd-city')).focus();
      return;
    }

    var btn = $('sd-pay');
    btn.disabled = true;
    btn.textContent = t('Sending the payment request…');

    fetch('/api/pay/collect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        product: p.sku,
        quantity: Number($('sd-qty').value) || 1,
        phone: phone,
        name: name,
        delivery_method: m,
        city: m === 'delivery' ? city : '',
        address: m === 'delivery' ? address : '',
        operator: operator(),
        lang: I && I.lang === 'fr' ? 'fr' : 'en'
      })
    })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d }; }); })
      .then(function (res) {
        if (!res.ok || !res.data.external_reference) {
          var e1 = new Error(res.data.error ? t(res.data.error) : t('We could not start the payment.'));
          e1.final = res.data.code === 'provider_unavailable'; // nothing to retry: point to WhatsApp only
          throw e1;
        }
        var d = res.data;
        var info = { ref: d.external_reference, sku: p.sku, name: p.name, method: m };
        if (d.payment_url) {
          if (!isOrangeUrl(d.payment_url)) throw new Error(t('We could not start the payment.'));
          savePending(info);
          setState('wait', t('Taking you to Orange Money'),
            t('Confirm the payment of {amount} on the Orange Money page. You will come back here afterwards.', { amount: xaf(Number(d.amount_xaf)) }),
            d.external_reference, []);
          location.href = d.payment_url;
          return;
        }
        showPending(d);
        startPolling(d.external_reference, info);
      })
      .catch(function (e2) {
        var msg = e2 && e2.message ? e2.message : t('We could not start the payment.');
        err.textContent = e2 && e2.final ? msg : msg + ' ' + t('Please try again, or message us on WhatsApp.');
      })
      .then(function () {
        btn.disabled = false;
        updateTotal();
      });
  }

  // ── Payment status (read-only from the server) ──────────
  function setState(kind, title, text, ref, actions) {
    showView('state');
    var icon = $('sd-state-icon');
    icon.className = 'sd-state-icon is-' + kind;
    icon.textContent = kind === 'ok' ? '✓' : kind === 'fail' ? '!' : '';
    $('sd-state-title').textContent = title;
    $('sd-state-text').textContent = text;
    $('sd-state-ref').textContent = ref ? t('Reference: {ref}', { ref: ref }) : '';
    var box = $('sd-state-actions');
    box.innerHTML = '';
    (actions || []).forEach(function (a) {
      var n;
      if (a.href) {
        n = el('a', 'hub-cta' + (a.ghost ? ' ghost' : ''), a.label);
        n.href = a.href;
        n.target = '_blank';
        n.rel = 'noopener';
      } else {
        n = el('button', 'hub-cta' + (a.ghost ? ' ghost' : ''), a.label);
        n.type = 'button';
        n.addEventListener('click', a.onClick);
      }
      box.appendChild(n);
    });
    $('sd-state-title').focus && $('sd-state-title').setAttribute('tabindex', '-1');
    $('sd-state-title').focus();
  }

  function showPending(d) {
    var how = d.ussd_code ? ' ' + t('If no prompt appears, dial {code} to approve it.', { code: d.ussd_code }) : '';
    setState('wait', t('Approve the payment on your phone'),
      t('We sent a request for {amount} to your Mobile Money number. Enter your PIN on your phone to approve it.', { amount: xaf(Number(d.amount_xaf)) }) + how +
      ' ' + t('Keep this window open while we wait for Mobile Money to confirm.'),
      d.external_reference, []);
  }

  function stopPolling() {
    if (state.polling) { clearTimeout(state.polling.timer); state.polling = null; }
  }

  function startPolling(ref, info) {
    stopPolling();
    info = info || {};
    var started = Date.now();
    var name = info.name || (state.current ? state.current.name : t('my order'));
    var pickup = (info.method || method()) === 'pickup';
    // "Try again" needs the product form; without it, close instead.
    function retry() { if (state.current) showView('detail'); else closeDialog(); }
    state.polling = { timer: null };

    function tick() {
      if (!state.polling) return;
      fetch('/api/pay/collect?ref=' + encodeURIComponent(ref), { headers: { Accept: 'application/json' } })
        .then(function (r) { return r.ok ? r.json() : { status: 'PENDING' }; })
        .catch(function () { return { status: 'PENDING' }; })
        .then(function (d) {
          if (!state.polling) return;
          var s = String(d.status || 'PENDING').toUpperCase();
          if (s === 'SUCCESSFUL' || s === 'FAILED') clearPending();
          if (s === 'SUCCESSFUL') {
            stopPolling();
            setState('ok', t('Payment received'),
              (pickup
                ? t('Mobile Money reported your payment for {name} as successful. Our team checks every payment and will message you on WhatsApp to arrange a pickup time.', { name: name })
                : t('Mobile Money reported your payment for {name} as successful. Our team checks every payment and will message you on WhatsApp to arrange delivery.', { name: name })),
              ref, [{ label: t('Message us on WhatsApp'), href: waLink(t('Hi, I paid for {name} in the H@rts shop. Reference: {ref}', { name: name, ref: ref })) },
                    { label: t('Back to the shop'), ghost: true, onClick: closeDialog }]);
          } else if (s === 'FAILED') {
            stopPolling();
            setState('fail', t('The payment did not go through'),
              t('Mobile Money reported this payment as failed or declined. You can try again. If money left your account, message us with the reference below.'),
              ref, [{ label: t('Try again'), onClick: retry },
                    { label: t('Message us on WhatsApp'), ghost: true, href: waLink(t('Hi, my H@rts shop payment failed. Reference: {ref}', { ref: ref })) }]);
          } else if (Date.now() - started > POLL_LIMIT_MS) {
            stopPolling();
            setState('wait', t('Still waiting for Mobile Money'),
              t('We have not had a confirmation yet. If you approved the payment, there is nothing more to do: our team checks it and messages you on WhatsApp. If you did not approve it, you can try again.'),
              ref, [{ label: t('Message us on WhatsApp'), href: waLink(t('Hi, I am waiting on a H@rts shop payment. Reference: {ref}', { ref: ref })) },
                    { label: t('Try again'), ghost: true, onClick: retry }]);
          } else {
            state.polling.timer = setTimeout(tick, POLL_MS);
          }
        });
    }
    state.polling.timer = setTimeout(tick, POLL_MS);
  }

  // ── Boot ────────────────────────────────────────────────
  function init() {
    dialog = $('shop-dialog');
    form = $('sd-form');
    $('sd-close').addEventListener('click', closeDialog);
    dialog.addEventListener('close', onClosed);
    dialog.addEventListener('click', function (e) { if (e.target === dialog) closeDialog(); });
    $('sd-qty').addEventListener('change', updateTotal);
    form.querySelectorAll('input[name="delivery_method"]').forEach(function (r) { r.addEventListener('change', updateMethod); });
    form.addEventListener('submit', submit);
    $('sd-phone').addEventListener('input', onPhoneInput);
    window.addEventListener('hashchange', openFromHash);
    // Currency changed in the switcher, or rates arrived: redraw prices.
    document.addEventListener('harts:locale', function () {
      if (state.products.length) render();
      if (state.current) $('sd-xaf').textContent = localLine(state.current.price_usd);
    });
    load();
  }

  if (document.readyState !== 'loading') init();
  else document.addEventListener('DOMContentLoaded', init);
})();
