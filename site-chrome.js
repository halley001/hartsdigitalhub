/* ============================================================
   H@rts — site-chrome.js
   Single source of truth for the HEADER and FOOTER on the pages
   that still use the hub layout (training, build log, legal, and
   the app pages). The homepage is the cinematic one-page site and
   carries its own nav and footer.
   Every hub page provides two placeholders:
     <header id="site-header"></header>
     <footer id="site-footer"></footer>
   The active nav item is chosen from <body data-page="…">.
   Requires hub.css (for .hub-nav / .hub-footer styling).
   Edit the markup here once → it changes on every page.
   ============================================================ */
(function () {
  'use strict';

  // Labels go through i18n.js when it is loaded (French or English), and
  // stay English when it is not.
  var I = window.HartsI18n;
  function t(s) { return I ? I.t(s) : s; }

  var PHONE = '+237 622 341 343';
  var PHONE_E164 = '+237622341343';   // tel: / wa.me form (no spaces)
  var EMAIL = 'support@hartsdigitalhub.com';
  var GITHUB = 'https://github.com/halley001';
  var GITLAB = 'https://gitlab.com/halleymail100';
  var FOUNDED = 2024;   // company start year — footer shows FOUNDED–present

  // Primary navigation. `key` matches <body data-page="…"> for active state.
  // Section links point at the one-page homepage (canonical root, no index.html,
  // so Vercel's clean-URL redirect never strips a hash or query).
  var NAV = [
    { label: 'Web apps',       href: '/#web-apps',       key: 'web-apps' },
    { label: 'Chatbots',       href: '/#chatbots',       key: 'chatbots' },
    { label: 'Pricing',        href: '/#pricing',        key: 'pricing' },
    { label: 'Shop',           href: '/shop.html',       key: 'shop', shop: true },
    { label: 'Build log',      href: 'insights.html',    key: 'insights' }
  ];

  // The course pages (learn.hartsdigitalhub.com) get a short menu of their
  // own: someone learning Git is not shopping for a web app.
  var COURSE_PAGES = ['training', 'login', 'dashboard', 'verify'];
  var COURSE_NAV = [
    { label: 'The course',     href: '/training.html',   key: 'training' },
    { label: 'My dashboard',   href: '/dashboard.html',  key: 'dashboard' }
  ];

  var FOOT_LINKS = [
    { label: 'Home',               href: '/' },
    { label: 'Web apps',           href: '/#web-apps' },
    { label: 'Chatbots',           href: '/#chatbots' },
    { label: 'Pricing',            href: '/#pricing' },
    { label: 'Shop',               href: '/shop.html', shop: true },
    { label: 'Build log',          href: 'insights.html' },
    { label: 'Training',         href: 'training.html' },
    { label: 'Get a quote',        href: '/#quote' },
    { label: 'Leave a review',     href: 'reviews.html' },
    { label: 'Privacy policy',     href: 'privacy-policy.html' },
    { label: 'Terms',              href: 'terms.html' }
  ];

  // Pages live on four hosts (see middleware.js). On our real domains, links
  // go straight to the page's own host; on previews and local tests every link
  // stays relative so the whole site works from one host. Keep this map in
  // step with SITES in middleware.js.
  var MAIN_HOST = 'www.hartsdigitalhub.com';
  var SITES = [
    { host: 'app.hartsdigitalhub.com',   root: '/chat.html',     pages: ['/chat.html'] },
    { host: 'shop.hartsdigitalhub.com',  root: '/shop.html',     pages: ['/shop.html'] },
    { host: 'learn.hartsdigitalhub.com', root: '/training.html', pages: ['/training.html', '/login.html', '/dashboard.html', '/verify.html'] }
  ];
  var host = location.hostname;
  var onRealDomain = /(^|\.)hartsdigitalhub\.com$/.test(host);
  var hereHost = host === 'hartsdigitalhub.com' ? MAIN_HOST : host;
  function href(h) {
    if (!onRealDomain) return h;
    var hashAt = h.indexOf('#');
    var path = hashAt === -1 ? h : h.slice(0, hashAt);
    var hash = hashAt === -1 ? '' : h.slice(hashAt);
    if (path === '') path = '/';
    if (path.charAt(0) !== '/') path = '/' + path;
    var site = null;
    SITES.forEach(function (s) { if (s.pages.indexOf(path) !== -1) site = s; });
    var target = site ? site.host : MAIN_HOST;
    if (site && path === site.root) path = '/';
    return (target === hereHost ? '' : 'https://' + target) + path + hash;
  }

  // Shop links start hidden and appear once the shop lists something
  // (showShopLinks), so nobody is sent to an empty shop. On the shop page
  // itself the nav item stays, marked as the current page.
  function shopAttr(l, page) {
    return l.shop && page !== 'shop' ? ' data-shop-link hidden' : '';
  }

  function navHTML(page) {
    var course = COURSE_PAGES.indexOf(page) !== -1;
    var items = (course ? COURSE_NAV : NAV).map(function (l) {
      var on = l.key === page;
      return '<li' + shopAttr(l, page) + '><a class="hub-nav-link' + (on ? ' active' : '') + '"' +
             (on ? ' aria-current="page"' : '') +
             ' href="' + href(l.href) + '">' + t(l.label) + '</a></li>';
    }).join('');
    return '' +
      '<div class="hub-nav-inner">' +
        '<a href="' + href('/') + '" class="hub-brand" aria-label="' + t('H@rts home') + '"><img src="/assets/logo.png" alt="" width="74" height="20"></a>' +
        '<ul class="hub-nav-links">' + items +
          (course ? '' : '<li><a class="hub-cta" href="' + href('/#quote') + '">' + t('Get a quote') + '</a></li>') +
        '</ul>' +
        '<div data-locale-switch></div>' +
        '<button class="hub-nav-toggle" id="hub-nav-toggle" aria-label="' + t('Menu') + '" aria-expanded="false">&#9776;</button>' +
      '</div>';
  }

  function footHTML(page) {
    var now = new Date().getFullYear();
    var years = now > FOUNDED ? FOUNDED + '–' + now : '' + FOUNDED;
    var links = FOOT_LINKS.map(function (l) {
      return '<a href="' + href(l.href) + '"' + shopAttr(l, page) + '>' + t(l.label) + '</a>';
    }).join('');
    return '' +
      '<div>' +
        '<a href="' + href('/') + '" class="hub-brand" aria-label="' + t('H@rts home') + '"><img src="/assets/logo.png" alt="" width="96" height="26" style="height:26px"></a>' +
        '<p style="margin-top:.6rem;max-width:34ch">' + t('Web apps and AI chatbots, built to work together: the system your team runs on, and the bot that answers your customers from it. Built in any language, for clients worldwide.') + '</p>' +
      '</div>' +
      '<nav class="hub-footer-links" aria-label="' + t('Footer') + '">' + links + '</nav>' +
      // Contact block — real, clickable ways to reach a human, not just the form.
      '<address class="hub-footer-contact" style="font-style:normal">' +
        '<a href="mailto:' + EMAIL + '">' + EMAIL + '</a>' +
        '<a href="tel:' + PHONE_E164 + '">' + PHONE + '</a>' +
        '<a href="https://wa.me/' + PHONE_E164.replace('+', '') + '" target="_blank" rel="noopener">' + t('WhatsApp us') + '</a>' +
        '<a href="' + GITHUB + '" target="_blank" rel="noopener">GitHub</a>' +
        '<a href="' + GITLAB + '" target="_blank" rel="noopener">GitLab</a>' +
        '<span>' + t('Virtual office &middot; Clients worldwide &middot; Based in Douala, Cameroon &middot; Meetings by appointment only') + '</span>' +
      '</address>' +
      '<div>&copy; ' + years + ' H@rts &middot; ' + t('All rights reserved.') + '</div>';
  }

  // Ask once per tab (then every 10 minutes) whether the shop lists
  // anything; on any error the links simply stay hidden.
  var SHOP_KEY = 'shop_open';
  function showShopLinks() {
    var links = document.querySelectorAll('[data-shop-link]');
    if (!links.length) return;
    function reveal(open) { if (open) links.forEach(function (n) { n.hidden = false; }); }
    var cached = null;
    try { cached = JSON.parse(sessionStorage.getItem(SHOP_KEY) || 'null'); } catch (e) { cached = null; }
    if (cached && Date.now() - cached.at < 10 * 60 * 1000) { reveal(cached.open); return; }
    if (!window.fetch) return;
    fetch('/api/services?only=shop_open', { headers: { Accept: 'application/json' } })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (d) {
        var open = !!(d && d.open);
        try { sessionStorage.setItem(SHOP_KEY, JSON.stringify({ at: Date.now(), open: open })); } catch (e) { /* storage blocked */ }
        reveal(open);
      })
      .catch(function () { /* stay hidden */ });
  }

  function mount() {
    var page = (document.body.getAttribute('data-page') || '').toLowerCase();

    var header = document.getElementById('site-header');
    if (header) {
      header.className = 'hub-nav';
      header.innerHTML = navHTML(page);
      if (I) I.mountSwitch(header.querySelector('[data-locale-switch]'));
    }

    var footer = document.getElementById('site-footer');
    if (footer) {
      footer.className = 'hub-footer';
      footer.innerHTML = footHTML(page);
    }
    // On a page that is not translated, the body stays lang="en" and
    // only the chrome is marked as the visitor's language.
    if (I && I.lang !== 'en' && !I.isFullPage()) {
      if (header) { header.lang = I.lang; header.appendChild(I.onlyEnglishNote()); }
      if (footer) footer.lang = I.lang;
    }

    // Mobile menu toggle (owned here so every page gets it)
    var toggle = document.getElementById('hub-nav-toggle');
    if (header && toggle) {
      toggle.addEventListener('click', function () {
        header.classList.toggle('menu-open');
        toggle.setAttribute('aria-expanded', header.classList.contains('menu-open'));
      });
      header.querySelectorAll('.hub-nav-link, .hub-cta').forEach(function (a) {
        a.addEventListener('click', function () {
          header.classList.remove('menu-open');
          toggle.setAttribute('aria-expanded', 'false');
        });
      });
    }

    showShopLinks();
  }

  if (document.readyState !== 'loading') mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
