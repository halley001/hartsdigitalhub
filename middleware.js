// Four hosts, one deployment.
//
//   www.hartsdigitalhub.com    the cinematic site, the build log, legal pages,
//                              reviews. Vercel redirects the bare domain here.
//   app.hartsdigitalhub.com    the assistant, as a full page, at its root.
//   shop.hartsdigitalhub.com   the shop (shop.html) at its root.
//   learn.hartsdigitalhub.com  the Git & GitHub course: the course page
//                              (training.html) at its root, plus sign-in,
//                              dashboard and certificate verification.
//
// Each page has one home. Asked for on another of our hosts, it redirects
// there (308, query kept; the browser keeps any #fragment, which the
// magic-link sign-in relies on). Assets and /api/* are served on every host,
// so each page's API calls stay same-origin.
//
// Preview deployments (*.vercel.app) and local tests are not our domains:
// there every page is served from the one host, so the whole site works.

const ROOT_DOMAIN = 'hartsdigitalhub.com';
// The main site's own address. Vercel redirects the bare domain to www, so
// redirects go straight to www and skip that extra hop.
const MAIN_HOST = 'www.hartsdigitalhub.com';

// The hosts other than the main site, with the pages each one owns. `root`
// is the page shown at '/' on that host.
const SITES = [
  { host: 'app.hartsdigitalhub.com',   root: '/chat.html',     pages: ['/chat.html'] },
  { host: 'shop.hartsdigitalhub.com',  root: '/shop.html',     pages: ['/shop.html', '/admin.html'] },
  { host: 'learn.hartsdigitalhub.com', root: '/training.html',
    pages: ['/training.html', '/login.html', '/dashboard.html', '/verify.html'] },
];

// Old or printed addresses → [site root page or path, on the host that owns it].
// '/verify' is printed on certificates issued before the move.
const ALIASES = {
  '/training-hub.html': '/training.html',
  '/training': '/training.html',
  '/verify': '/verify.html',
  '/login': '/login.html',
  '/dashboard': '/dashboard.html',
  '/shop': '/shop.html',
  '/admin': '/admin.html',
};

// A page (not an asset or an API call): '/', '/x.html' or an extensionless path.
function isPage(pathname) {
  if (pathname.startsWith('/api/') || pathname.startsWith('/_vercel/')) return false;
  return pathname === '/' || pathname.endsWith('.html') || !pathname.split('/').pop().includes('.');
}

function siteForHost(host) { return SITES.find(s => s.host === host) || null; }
function siteForPage(pathname) { return SITES.find(s => s.pages.includes(pathname)) || null; }

// Where a page lives: https://host/path, with a site's root page shown as '/'.
function homeUrl(pathname, search) {
  const site = siteForPage(pathname);
  if (!site) return `https://${MAIN_HOST}${pathname}${search}`;
  return `https://${site.host}${pathname === site.root ? '/' : pathname}${search}`;
}

// Country for display prices. Vercel puts the visitor's approximate country
// (from the IP address) in x-vercel-ip-country; we copy just that two-letter
// code into a short-lived cookie so i18n.js can pick a display currency with
// no permission prompt. Only page requests get it, and only when it changed.
// Returns the Set-Cookie value, or null when there is nothing to set.
function countryCookie(request, url) {
  const p = url.pathname;
  if (!(p === '/' || p.endsWith('.html') || !p.includes('.'))) return null;
  if (p.startsWith('/api/')) return null;
  const cc = (request.headers.get('x-vercel-ip-country') || '').toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return null;
  const cookies = request.headers.get('cookie') || '';
  if (new RegExp(`(?:^|;\\s*)hc_cc=${cc}(?:;|$)`).test(cookies)) return null;
  return `hc_cc=${cc}; Path=/; Max-Age=86400; SameSite=Lax; Secure`;
}

// Continue to the page as normal, adding the country cookie when needed
// (the same thing @vercel/functions' next() does).
function next(request, url) {
  const setCookie = countryCookie(request, url);
  if (!setCookie) return undefined;
  return new Response(null, { headers: { 'x-middleware-next': '1', 'set-cookie': setCookie } });
}

// Show another file at this URL (the address bar keeps '/').
function rewrite(request, url, pathname) {
  const rewriteUrl = new URL(pathname, request.url);
  rewriteUrl.search = url.search;
  const headers = { 'x-middleware-rewrite': rewriteUrl.toString() };
  const setCookie = countryCookie(request, url);
  if (setCookie) headers['set-cookie'] = setCookie;
  return new Response(null, { headers });
}

export default function middleware(request) {
  const url = new URL(request.url);
  const host = request.headers.get('host') || '';
  const onOurDomain = host === ROOT_DOMAIN || host.endsWith('.' + ROOT_DOMAIN);
  let path = url.pathname;

  // The old Training Hub overview page is retired; redirect it everywhere.
  if (path === '/training-hub.html') {
    return Response.redirect(onOurDomain ? homeUrl('/training.html', '') : new URL('/training.html', request.url).toString(), 308);
  }
  if (!onOurDomain) return next(request, url);

  if (ALIASES[path]) return Response.redirect(homeUrl(ALIASES[path], url.search), 308);

  const here = siteForHost(host);

  if (here) {
    // The root of this host is its own page; that page has one address, '/'.
    if (path === '/') return rewrite(request, url, here.root);
    if (path === here.root) return Response.redirect(`https://${host}/${url.search}`, 308);
    if (!isPage(path) || here.pages.includes(path)) return next(request, url);
    // Any other page belongs to another host.
    return Response.redirect(homeUrl(path, url.search), 308);
  }

  // Main site: pages owned by another host go there.
  if (siteForPage(path)) return Response.redirect(homeUrl(path, url.search), 308);
  return next(request, url);
}

export const config = {
  matcher: '/:path*',
};
