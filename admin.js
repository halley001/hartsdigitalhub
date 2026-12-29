/* ============================================================
   H@rts — admin.js  (admin.html on shop.hartsdigitalhub.com)
   The team's product editor for the shop.

   Sign-in: an emailed Supabase sign-in link that comes back to this
   page. The session is kept in sessionStorage (this tab only) and
   sent to /api/services?only=admin as a Bearer token. The server
   checks the email is on SHOP_ADMIN_EMAILS for every request, so
   this page decides nothing about who may change the catalog.
   ============================================================ */
(function () {
  'use strict';

  // Public values (the same ones login.html uses). The anon key only
  // allows what Supabase's policies allow; the shop tables have none.
  var SUPABASE_URL = 'https://agowbkdofhausujswwbb.supabase.co';
  var SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFnb3dia2RvZmhhdXN1anN3d2JiIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMyNTk5NTUsImV4cCI6MjA5ODgzNTk1NX0.urXxAP0f_3LkpCpQOLDIiHJzJPYztFgEl3hkONpAhJ0';
  var API = '/api/services?only=admin';
  var SESSION_KEY = 'shop_admin_session';
  var PHOTO_MAX_PX = 1600;

  var CATEGORY_LABELS = { laptops: 'Laptops', accessories: 'Accessories', storage: 'Storage', networking: 'Networking', other: 'Other' };
  var CONDITION_LABELS = { 'new': 'New', refurbished: 'Refurbished', used: 'Used' };

  var I = window.HartsI18n;
  function t(s, vars) {
    if (I) return I.t(s, vars);
    return vars ? s.replace(/\{(\w+)\}/g, function (m, k) { return k in vars ? String(vars[k]) : m; }) : s;
  }

  var $ = function (id) { return document.getElementById(id); };
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  var state = { products: [], editing: null, isNew: false, search: '' };

  // ── session ─────────────────────────────────────────────
  function getSession() {
    try { return JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null'); } catch (e) { return null; }
  }
  function setSession(s) {
    try {
      if (s) sessionStorage.setItem(SESSION_KEY, JSON.stringify(s));
      else sessionStorage.removeItem(SESSION_KEY);
    } catch (e) { /* storage blocked: the session lasts until reload */ }
    memSession = s;
  }
  var memSession = getSession();

  // The sign-in link lands here with the session in the URL hash.
  function takeSessionFromHash() {
    if (!location.hash || location.hash.indexOf('access_token=') === -1) return;
    var p = new URLSearchParams(location.hash.slice(1));
    var at = p.get('access_token'), rt = p.get('refresh_token');
    var exp = Number(p.get('expires_in')) || 3600;
    if (history.replaceState) history.replaceState(null, '', location.pathname + location.search);
    if (at && rt) setSession({ at: at, rt: rt, exp: Date.now() + exp * 1000 });
  }

  function refreshSession() {
    var s = memSession;
    if (!s || !s.rt) return Promise.resolve(null);
    return fetch(SUPABASE_URL + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY },
      body: JSON.stringify({ refresh_token: s.rt })
    })
      .then(function (r) {
        // Supabase being busy or down says nothing about the session: keep it.
        if (r.status === 429 || r.status >= 500) throw new Error('HTTP ' + r.status);
        return r.ok ? r.json() : null;
      })
      .then(function (d) {
        if (!d || !d.access_token) { setSession(null); return null; }
        setSession({ at: d.access_token, rt: d.refresh_token, exp: Date.now() + (Number(d.expires_in) || 3600) * 1000 });
        return memSession;
      });
    // A failed connection rejects, and the caller says "try again". Only a
    // refused token signs the person out.
  }

  function token() {
    var s = memSession;
    if (!s) return Promise.resolve(null);
    if (s.exp - Date.now() > 60 * 1000) return Promise.resolve(s.at);
    return refreshSession().then(function (n) { return n ? n.at : null; });
  }

  // fetch to the admin API with the session. Resolves { status, data }.
  function api(method, body) {
    return token().then(function (at) {
      if (!at) return { status: 401, data: {} };
      return fetch(API, {
        method: method,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + at },
        body: body ? JSON.stringify(body) : undefined
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) { return { status: r.status, data: d }; });
      });
    });
  }

  function signOut() {
    var s = memSession;
    setSession(null);
    if (s && s.at) {
      fetch(SUPABASE_URL + '/auth/v1/logout', { method: 'POST', headers: { apikey: SUPABASE_ANON_KEY, Authorization: 'Bearer ' + s.at } }).catch(function () {});
    }
    show('signin');
  }

  // ── views ───────────────────────────────────────────────
  function show(which) {
    $('adm-signin').hidden = which !== 'signin';
    $('adm-denied').hidden = which !== 'denied';
    $('adm-app').hidden = which !== 'app';
    $('adm-loading').hidden = which !== 'loading';
    if (which === 'signin') { $('adm-signin-form').hidden = false; $('adm-sent').hidden = true; }
  }

  function sendLink(e) {
    e.preventDefault();
    var email = $('adm-email').value.trim();
    var err = $('adm-signin-error');
    err.textContent = '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { err.textContent = t('Please enter a valid email.'); return; }
    var btn = $('adm-signin-btn');
    btn.disabled = true;
    fetch(SUPABASE_URL + '/auth/v1/otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY },
      body: JSON.stringify({ email: email, create_user: true, options: { emailRedirectTo: location.origin + location.pathname } })
    })
      .then(function (r) {
        if (r.ok) {
          $('adm-sent-email').textContent = email;
          $('adm-signin-form').hidden = true;
          $('adm-sent').hidden = false;
          return;
        }
        // Say why Supabase refused, so a rate limit isn't mistaken for an outage.
        return r.json().catch(function () { return {}; }).then(function (d) {
          var msg = String(d.msg || d.error_description || d.message || '');
          if (r.status === 429 || /rate limit|security purposes/i.test(msg)) {
            var wait = /(\d+)\s*seconds?/i.exec(msg);
            err.textContent = wait
              ? t('Too many sign-in emails. Try again in {n} seconds.', { n: wait[1] })
              : t('Too many sign-in emails have been sent for now. Try again later, or use a link already in your inbox.');
          } else {
            err.textContent = t("Couldn't send the link. Please try again in a moment.") + (msg ? ' (' + msg + ')' : '');
          }
        });
      })
      .catch(function () { err.textContent = t("Couldn't send the link. Please try again in a moment."); })
      .then(function () { btn.disabled = false; });
  }

  function load() {
    $('adm-loading').textContent = t('Loading…');
    show('loading');
    api('GET').then(function (res) {
      if (res.status === 401) { setSession(null); show('signin'); return; }
      if (res.status === 403 || res.status === 503) {
        $('adm-denied-text').textContent = t(res.data.error || 'This email is not on the shop admin list.') + ' ' +
          t('Ask the person who manages the site to add it to SHOP_ADMIN_EMAILS in Vercel.');
        show('denied');
        return;
      }
      if (res.status !== 200) {
        show('loading');
        $('adm-loading').textContent = t('The product list could not be loaded. Try again in a moment.');
        return;
      }
      state.products = res.data.products || [];
      $('adm-who').textContent = res.data.email || '';
      $('adm-note').textContent = t('Prices are set and charged in US dollars, and buyers order on WhatsApp or pay by card when Stripe is set up. Hidden products stay in the records but are not shown in the shop. There is no delete, so past orders always point to a real product.');
      render();
      show('app');
    }).catch(function () {
      $('adm-loading').textContent = t('The product list could not be loaded. Try again in a moment.');
      show('loading');
    });
  }

  // ── list ────────────────────────────────────────────────
  function usd(n) {
    var v = Number(n);
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  }
  function thumb(p, cls) {
    var box = el('div', cls);
    if (p && p.image_url) {
      var img = el('img');
      img.src = p.image_url;
      img.alt = '';
      img.loading = 'lazy';
      box.appendChild(img);
    } else {
      box.appendChild(el('span', 'mono', t('No photo')));
    }
    return box;
  }

  function render() {
    var list = $('adm-list');
    list.innerHTML = '';
    var q = state.search.toLowerCase();
    var rows = state.products.filter(function (p) {
      return !q || (p.name || '').toLowerCase().indexOf(q) !== -1 || (p.sku || '').indexOf(q) !== -1;
    });
    var hidden = state.products.filter(function (p) { return !p.active; }).length;
    var n = state.products.length;
    $('adm-count').textContent = !n ? ''
      : t(n === 1 ? '1 product · {h} hidden' : '{n} products · {h} hidden', { n: n, h: hidden });

    if (!state.products.length) {
      var empty = el('div', 'shop-empty');
      empty.appendChild(el('h2', 'cap-title', t('No products yet')));
      empty.appendChild(el('p', 'cap-text', t('Add your first product. It shows in the shop as soon as it is saved with stock and "Show in the shop" ticked.')));
      list.appendChild(empty);
      return;
    }
    if (!rows.length) { list.appendChild(el('p', 'cap-text', t('No product matches your search.'))); return; }

    rows.forEach(function (p) {
      var row = el('article', 'adm-row' + (p.active ? '' : ' is-hidden'));
      row.appendChild(thumb(p, 'adm-thumb'));
      var main = el('div', 'adm-row-main');
      main.appendChild(el('h3', 'adm-row-name', p.name));
      var meta = el('p', 'adm-row-meta mono');
      meta.textContent = p.sku + ' · ' + t(CATEGORY_LABELS[p.category] || 'Other') + ' · ' + t(CONDITION_LABELS[p.condition] || 'New');
      main.appendChild(meta);
      row.appendChild(main);

      var nums = el('div', 'adm-row-nums');
      var price = el('p', 'adm-row-price');
      price.appendChild(el('strong', null, usd(p.price_usd)));
      nums.appendChild(price);
      var stock = Number(p.stock) || 0;
      nums.appendChild(el('p', 'adm-row-stock mono' + (stock ? '' : ' out'), stock ? t('{n} in stock', { n: stock }) : t('Out of stock')));
      nums.appendChild(el('p', 'adm-badge mono' + (p.active ? ' on' : ''), p.active ? t('Visible') : t('Hidden')));
      row.appendChild(nums);

      var edit = el('button', 'hub-cta ghost', t('Edit'));
      edit.type = 'button';
      edit.setAttribute('aria-label', t('Edit') + ': ' + p.name);
      edit.addEventListener('click', function () { openEditor(p); });
      row.appendChild(edit);
      list.appendChild(row);
    });
  }

  // ── editor ──────────────────────────────────────────────
  var dialog, form;

  function slugify(s) {
    return String(s || '').toLowerCase()
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  }

  function openEditor(p) {
    state.isNew = !p;
    state.editing = p ? Object.assign({}, p) : null;
    var v = p || { name: '', sku: '', category: 'laptops', condition: 'new', price_usd: '', stock: 1, sort_order: 0, description: '', specs: [], active: true };
    $('adm-form-title').textContent = p ? t('Edit product') : t('Add a product');
    $('f-name').value = v.name || '';
    $('f-sku').value = v.sku || '';
    $('f-sku').readOnly = !!p;
    $('f-sku-hint').textContent = p ? t("The SKU can't be changed.") : t("Lowercase letters, digits and dashes. It can't be changed after saving.");
    $('f-category').value = v.category || 'laptops';
    $('f-condition').value = v.condition || 'new';
    $('f-price').value = v.price_usd !== '' && v.price_usd != null ? Number(v.price_usd) : '';
    $('f-stock').value = v.stock != null ? v.stock : 0;
    $('f-order').value = v.sort_order || 0;
    $('f-desc').value = v.description || '';
    $('f-specs').value = (Array.isArray(v.specs) ? v.specs : []).join('\n');
    $('f-active').checked = v.active !== false;
    $('adm-form-error').textContent = '';
    skuTouched = !!p;
    updatePhoto();
    if (!dialog.open) dialog.showModal();
    $('f-name').focus();
  }

  var skuTouched = false;

  function updatePhoto() {
    var box = $('f-photo-preview');
    box.innerHTML = '';
    var p = state.editing;
    box.appendChild(thumb(p, 'adm-thumb-in'));
    var saved = !state.isNew && p;
    $('f-photo-btn').disabled = !saved;
    $('f-photo-btn').textContent = p && p.image_url ? t('Replace the photo') : t('Choose a photo');
    $('f-photo-note').textContent = saved
      ? t('JPEG, PNG or WebP. It is resized to 1600 px before upload.')
      : t('Save the product first, then add its photo. It is resized to 1600 px before upload.');
  }

  function readForm() {
    return {
      sku: $('f-sku').value.trim().toLowerCase(),
      name: $('f-name').value.trim(),
      category: $('f-category').value,
      condition: $('f-condition').value,
      price_usd: Number($('f-price').value),
      stock: Number($('f-stock').value),
      sort_order: Number($('f-order').value) || 0,
      description: $('f-desc').value.trim(),
      specs: $('f-specs').value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 8),
      active: $('f-active').checked
    };
  }

  function validate(p) {
    if (p.name.length < 2) return [t('Enter a product name.'), 'f-name'];
    if (!/^[a-z0-9][a-z0-9-]{1,59}$/.test(p.sku)) return [t('The SKU must be 2 to 60 lowercase letters, digits or dashes.'), 'f-sku'];
    if (!(p.price_usd > 0 && p.price_usd <= 100000)) return [t('Enter a price in US dollars, above 0.'), 'f-price'];
    if (!(Number.isInteger(p.stock) && p.stock >= 0 && p.stock <= 9999)) return [t('Stock must be a whole number from 0 to 9999.'), 'f-stock'];
    return null;
  }

  function upsertLocal(saved) {
    var i = state.products.findIndex(function (x) { return x.sku === saved.sku; });
    if (i === -1) state.products.push(saved); else state.products[i] = saved;
    state.products.sort(function (a, b) {
      return a.category.localeCompare(b.category) || (a.sort_order - b.sort_order) || a.name.localeCompare(b.name);
    });
  }

  function save(e) {
    e.preventDefault();
    var err = $('adm-form-error');
    err.textContent = '';
    var p = readForm();
    var bad = validate(p);
    if (bad) { err.textContent = bad[0]; $(bad[1]).focus(); return; }
    var btn = $('adm-save');
    btn.disabled = true;
    btn.textContent = t('Saving…');
    var wasNew = state.isNew;
    api('POST', { action: 'save', isNew: wasNew, product: p })
      .then(function (res) {
        if (res.status === 401) { err.textContent = t('Your sign-in has expired. Sign in again; your changes in this form were not saved.'); return; }
        if (res.status !== 200) { err.textContent = t(res.data.error || 'The product could not be saved.'); return; }
        upsertLocal(res.data.product);
        state.editing = res.data.product;
        state.isNew = false;
        render();
        $('f-sku').readOnly = true;
        $('adm-form-title').textContent = t('Edit product');
        updatePhoto();
        err.textContent = '';
        if (wasNew) {
          $('f-photo-note').textContent = t('Saved. You can add a photo now.');
          $('f-photo-btn').focus();
        } else {
          closeEditor();
        }
      })
      .catch(function () { err.textContent = t('The product could not be saved. Check your connection and try again.'); })
      .then(function () { btn.disabled = false; btn.textContent = t('Save product'); });
  }

  // Shrink to PHOTO_MAX_PX on the long side and re-encode as JPEG, so uploads
  // stay small (well under the 4.5 MB request limit) and load fast in the shop.
  function resize(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, PHOTO_MAX_PX / Math.max(img.naturalWidth, img.naturalHeight));
        var w = Math.round(img.naturalWidth * scale), h = Math.round(img.naturalHeight * scale);
        var c = document.createElement('canvas');
        c.width = w; c.height = h;
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#ffffff'; // transparent PNGs get a white background, not black
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        var data = c.toDataURL('image/jpeg', 0.85);
        resolve(data.slice(data.indexOf(',') + 1));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('unreadable')); };
      img.src = url;
    });
  }

  function uploadPhoto() {
    var file = $('f-photo').files[0];
    $('f-photo').value = '';
    if (!file || !state.editing) return;
    var note = $('f-photo-note');
    var btn = $('f-photo-btn');
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { note.textContent = t('The photo must be a JPEG, PNG or WebP image.'); return; }
    btn.disabled = true;
    note.textContent = t('Uploading the photo…');
    resize(file)
      .then(function (b64) { return api('POST', { action: 'image', sku: state.editing.sku, type: 'image/jpeg', data: b64 }); })
      .then(function (res) {
        if (res.status === 401) { note.textContent = t('Your sign-in has expired. Sign in again, then add the photo.'); return; }
        if (res.status !== 200) { note.textContent = t(res.data.error || 'The photo could not be uploaded.'); return; }
        upsertLocal(res.data.product);
        state.editing = res.data.product;
        render();
        updatePhoto();
        note.textContent = t('Photo saved.');
      })
      .catch(function () { note.textContent = t('The photo could not be read or uploaded. Try another file.'); })
      .then(function () { btn.disabled = !state.editing; });
  }

  function closeEditor() {
    if (dialog.open) dialog.close();
  }

  // ── boot ────────────────────────────────────────────────
  function init() {
    dialog = $('adm-dialog');
    form = $('adm-form');
    $('adm-signin-form').addEventListener('submit', sendLink);
    document.querySelectorAll('[data-signout]').forEach(function (b) { b.addEventListener('click', signOut); });
    $('adm-add').addEventListener('click', function () { openEditor(null); });
    $('adm-search').addEventListener('input', function (e) { state.search = e.target.value.trim(); render(); });
    $('adm-close').addEventListener('click', closeEditor);
    $('adm-cancel').addEventListener('click', closeEditor);
    dialog.addEventListener('click', function (e) { if (e.target === dialog) closeEditor(); });
    form.addEventListener('submit', save);
    $('f-name').addEventListener('input', function () { if (state.isNew && !skuTouched) $('f-sku').value = slugify($('f-name').value); });
    $('f-sku').addEventListener('input', function () { skuTouched = true; });
    $('f-photo-btn').addEventListener('click', function () { $('f-photo').click(); });
    $('f-photo').addEventListener('change', uploadPhoto);

    // An expired or already used link comes back as #error=… instead.
    var badLink = /[#&]error(_code|_description)?=/.test(location.hash);
    if (badLink && history.replaceState) history.replaceState(null, '', location.pathname + location.search);
    takeSessionFromHash();
    if (memSession) { load(); return; }
    show('signin');
    if (badLink) $('adm-signin-error').textContent = t('That sign-in link has expired or was already used. Request a new one.');
  }

  if (document.readyState !== 'loading') init();
  else document.addEventListener('DOMContentLoaded', init);
})();
