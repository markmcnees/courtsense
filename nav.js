/* CourtSense shared menu
 *
 * One dependency-free script, loaded as <script src="/nav.js"></script>. It puts the same
 * Menu button on a page and opens the same menu everywhere. Edit SECTIONS below to change
 * the menu. The tag carries no ?v= stamp on purpose: a change here reaches every page within
 * the site's 10 minute browser cache, with no page to edit and no "Last updated" date moved
 * on the generated tournament and city pages.
 *
 * Where the button goes: every element with id "cs-nav" or the attribute data-cs-nav.
 *   <span id="cs-nav" style="color:#fff"></span>    in a header row; the button takes the
 *                                                   text color, so set it to suit the header
 *   data-cs-nav="corner"                            top right corner of the nearest positioned
 *                                                   parent, for a page with no header row
 *   data-cs-nav="icon"                              the three lines only, for a crowded header
 *   data-cs-nav="wide"                              the word is dropped below 380px
 * A page that has no such element gets the button in its top right corner.
 *
 * Page config (set BEFORE the nav.js script tag, all optional):
 *   window.COURTSENSE_NAV = {
 *     signIn: function(){}   // the page's own sign-in, used instead of the profile page
 *   }
 *
 * CourtSenseNav.mount(root)          put the button in any new slot under root (for an app
 *                                    that draws its header later). Safe to call again.
 * CourtSenseNav.open(), .close()
 * CourtSenseNav.isSignedInHint()     true when this device holds an unexpired auth.js session
 *                                    ('courtsenseAuth'). Read only: never verifies or clears it.
 * CourtSenseNav.applyAccountLink(el) when the hint is true, turns el into a "Profile" link to
 *                                    /community/profile/ and returns true.
 *
 * Your teams and leagues: a team app, club app or league opened on this device is remembered
 * here (localStorage 'csMenuPlaces', path and name only, never sent anywhere), so its players
 * get back to it from any page. Demos are never remembered.
 *
 * The button and the menu live in shadow roots, so page styles cannot change them and theirs
 * cannot leak out. Null-safe throughout: this script must never break a page.
 */
(function(global){
  if(global.CourtSenseNav) return;
  var doc = global.document;

  var PROFILE = '/community/profile/';
  var SIGNUP = '/community/signup/';
  var SECTIONS = [
    { title: 'Play', cls: '', links: [
      ['Find a pickup game', '/pickup/'],
      ['Tournaments', '/pickup/?view=tournaments'],
      ['Find a tournament partner', '/partners/'],
      ['Where to play', '/volleyball/'],
      ['Tallahassee city league', '/league/tallahassee/']
    ] },
    { title: 'Run a program', cls: 'two', links: [
      ['High school coaches', '/coaches/'],
      ['Athletic directors', '/athletic-directors/'],
      ['College clubs', '/clubs/'],
      ['City leagues', '/city-leagues/'],
      ['Pickup ambassadors', '/ambassadors/']
    ] },
    { title: 'Help', cls: 'two', links: [
      ['How-to videos', '/videos/'],
      ['FAQ', '/faq/'],
      ['Coach help', '/coach/help/'],
      ['Email us', 'mailto:mark@courtsense.app']
    ] }
  ];

  // ── signed-in hint ──
  // A label hint only. It reads the same key auth.js writes, localStorage first (keep
  // me signed in), then sessionStorage. The page the link opens does the real check.
  var AUTH_KEY = 'courtsenseAuth';
  function readKey(which, key){
    try {
      var store = global[which];
      var raw = store ? store.getItem(key) : null;
      return raw ? JSON.parse(raw) : null;
    } catch(e){ return null; }
  }
  function isSignedInHint(){
    var now = Date.now();
    var all = [readKey('localStorage', AUTH_KEY), readKey('sessionStorage', AUTH_KEY)];
    for(var i = 0; i < all.length; i++){
      var p = all[i];
      if(!p || typeof p !== 'object' || typeof p.playerId !== 'string' || !p.playerId) continue;
      if(typeof p.exp === 'number' && p.exp <= now) continue;
      if(typeof p.sessionExpiresAt === 'number' && p.sessionExpiresAt <= now) continue;
      return true;
    }
    return false;
  }
  function applyAccountLink(el){
    if(!el || !isSignedInHint()) return false;
    el.textContent = 'Profile';
    if(el.tagName === 'A') el.setAttribute('href', PROFILE);
    return true;
  }

  // ── your teams and leagues ──
  var PLACES_KEY = 'csMenuPlaces';
  var PLACES_MAX = 4;
  var PLACE_PATH = /^\/[a-z0-9][a-z0-9_-]{0,39}\/$/;
  var LEAGUES = { '/kotb/': 'Tally KotB', '/4v4/': 'Tally 4v4' };
  function places(){
    var v = readKey('localStorage', PLACES_KEY);
    if(!Array.isArray(v)) return [];
    return v.filter(function(p){
      return p && typeof p.href === 'string' && PLACE_PATH.test(p.href) && typeof p.name === 'string' && p.name;
    }).slice(0, PLACES_MAX);
  }
  function rememberPlace(){
    try {
      var path = location.pathname.replace(/index\.html$/, '');
      if(!PLACE_PATH.test(path)) return;
      var sc = global.SCHOOL_CONFIG;
      var name = LEAGUES[path];
      if(!name && sc && !sc.demoMode) name = sc.displayName || sc.schoolName;
      if(!name) return;
      var list = places().filter(function(p){ return p.href !== path; });
      list.unshift({ href: path, name: String(name).slice(0, 60) });
      global.localStorage.setItem(PLACES_KEY, JSON.stringify(list.slice(0, PLACES_MAX)));
    } catch(e){ /* storage off or full: the menu works without it */ }
  }

  // Two links can share a path (/pickup/ and /pickup/?view=tournaments). The one with the
  // query is current only when the page has it, and then the plain one is not.
  function isCurrent(href){
    try {
      var path = location.pathname.replace(/index\.html$/, '');
      var onTournaments = path === '/pickup/' && /[?&]view=tournaments(&|$)/.test(location.search || '');
      if(href === '/pickup/?view=tournaments') return onTournaments;
      if(href === '/pickup/') return path === href && !onTournaments;
      if(href === '/volleyball/') return path.indexOf(href) === 0;
      return path === href;
    } catch(e){ return false; }
  }

  // ── drawing ──
  function el(tag, cls, text){
    var n = doc.createElement(tag);
    if(cls) n.className = cls;
    if(text != null) n.textContent = text;
    return n;
  }
  var FONT = "font-family:'Barlow',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,sans-serif;";
  var BTN_CSS = ''
    + ':host{display:inline-flex;flex:0 0 auto;vertical-align:middle;}'
    + ':host([data-cs-nav="corner"]){position:absolute;top:10px;right:12px;z-index:60;}'
    + 'button{' + FONT + 'display:inline-flex;align-items:center;justify-content:center;gap:8px;box-sizing:border-box;'
    +   'min-width:44px;height:44px;margin:0;padding:0 12px;border:0;border-radius:10px;'
    +   'background:rgba(128,140,155,.24);color:inherit;font-size:15px;font-weight:700;letter-spacing:.2px;line-height:1;'
    +   'text-transform:none;white-space:nowrap;cursor:pointer;-webkit-tap-highlight-color:transparent;}'
    + 'button:hover{background:rgba(128,140,155,.38);}'
    + 'button:focus-visible{outline:3px solid #F2B22E;outline-offset:2px;}'
    + 'svg{display:block;flex:0 0 auto;}'
    + ':host([data-cs-nav="icon"]) span{display:none;}'
    + '@media (max-width:359px){span{display:none;}}'
    + '@media (max-width:379px){:host([data-cs-nav="wide"]) span{display:none;}}'
    + '@media print{:host{display:none !important;}}';
  var MENU_CSS = ''
    + '*{box-sizing:border-box;}'
    + 'dialog{' + FONT + 'position:fixed;inset:0 0 0 auto;width:min(360px,calc(100vw - 32px));max-width:none;'
    +   'height:100%;height:100dvh;max-height:none;margin:0;padding:0;border:0;background:#FBF7F0;color:#13243A;'
    +   'overflow-y:auto;overscroll-behavior:contain;box-shadow:-8px 0 40px rgba(8,42,79,.35);font-size:16px;line-height:1.3;text-align:left;}'
    + 'dialog::backdrop{background:rgba(8,26,48,.55);}'
    + '.top{position:sticky;top:0;z-index:1;display:flex;align-items:center;justify-content:space-between;'
    +   'padding:8px 8px 8px 16px;padding-top:max(8px,env(safe-area-inset-top));background:#082A4F;color:#fff;}'
    + '.home{display:inline-flex;align-items:center;gap:10px;min-height:44px;color:#F2B22E;text-decoration:none;'
    +   "font-family:'Bebas Neue','Barlow',sans-serif;font-size:24px;letter-spacing:2px;}"
    + '.home img{width:32px;height:32px;border-radius:6px;display:block;}'
    + '.x{width:44px;height:44px;border:0;border-radius:10px;background:transparent;color:#fff;cursor:pointer;display:flex;align-items:center;justify-content:center;}'
    + '.x:hover{background:rgba(255,255,255,.14);}'
    + '.acct{display:flex;gap:8px;padding:14px 16px 2px;}'
    + '.acct a,.acct button{' + FONT + 'flex:1 1 0;min-height:46px;display:flex;align-items:center;justify-content:center;'
    +   'padding:6px 10px;border-radius:10px;border:2px solid #082A4F;font-size:15px;font-weight:700;line-height:1.2;text-align:center;text-decoration:none;cursor:pointer;}'
    + '.main{background:#082A4F;color:#fff;}'
    + '.ghost{background:transparent;color:#082A4F;}'
    + 'section{padding:12px 16px 0;}'
    + 'section + section{margin-top:10px;border-top:1px solid #E4DDCF;}'
    + 'section:last-child{padding-bottom:max(18px,env(safe-area-inset-bottom));}'
    + 'h2{margin:0;padding:0 0 2px;font-size:13px;font-weight:700;color:#5C6B7A;}'
    + 'ul{list-style:none;margin:0 -10px;padding:0;}'
    + 'li a{display:flex;align-items:center;min-height:44px;padding:4px 10px;border-radius:8px;color:#082A4F;font-size:17px;font-weight:600;text-decoration:none;overflow-wrap:anywhere;}'
    // The two groups a player rarely needs sit in two columns, so the whole menu fits a phone.
    + '.two ul{display:grid;grid-template-columns:1fr 1fr;}'
    + '.two li a{font-size:15px;color:#13243A;}'
    + 'li a:hover{background:rgba(8,42,79,.07);}'
    + 'li a[aria-current]{background:#E3F1F1;color:#175F5F;font-weight:700;}'
    + 'a:focus-visible,button:focus-visible{outline:3px solid #F2B22E;outline-offset:-3px;}'
    + '@media (prefers-reduced-motion:no-preference){dialog[open]{animation:in .18s ease-out;}@keyframes in{from{transform:translateX(40px);opacity:.4;}}}';

  var LINES = '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M2 5h16M2 10h16M2 15h16"/></svg>';
  var CROSS = '<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M4 4l12 12M16 4L4 16"/></svg>';

  function shadow(host, css){
    var root = host.attachShadow({ mode: 'open' });
    root.appendChild(el('style', '', css));
    return root;
  }

  var _dialog = null, _body = null, _opener = null, _overflow = '';

  function link(text, href, cls){
    var a = el('a', cls, text);
    a.href = href;
    if(isCurrent(href)) a.setAttribute('aria-current', 'page');
    // The same page with only a #place never reloads, so the menu closes itself.
    a.addEventListener('click', close);
    return a;
  }
  function section(title, cls, links){
    var s = el('section', cls);
    s.appendChild(el('h2', '', title));
    var ul = el('ul');
    links.forEach(function(l){
      var li = el('li');
      li.appendChild(link(l[0], l[1]));
      ul.appendChild(li);
    });
    s.appendChild(ul);
    return s;
  }
  function player(){
    try { return global.CourtSenseAuth && global.CourtSenseAuth.currentPlayer && global.CourtSenseAuth.currentPlayer(); }
    catch(e){ return null; }
  }
  function actButton(text, cls, fn){
    var b = el('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', function(){ close(); try { fn(); } catch(e){} });
    return b;
  }
  function account(){
    var box = el('div', 'acct');
    var signedIn = player();
    if(signedIn || isSignedInHint()){
      box.appendChild(link('My profile', PROFILE, 'main'));
      // Log out needs auth.js to end the session properly, so it shows only where that is loaded.
      if(signedIn && (typeof global.doLogout === 'function' || global.CourtSenseAuth.logout)){
        box.appendChild(actButton('Log out', 'ghost', function(){
          if(typeof global.doLogout === 'function') global.doLogout();
          else global.CourtSenseAuth.logout();
        }));
      }
    } else {
      var cfg = global.COURTSENSE_NAV || {};
      box.appendChild(typeof cfg.signIn === 'function' ? actButton('Sign in', 'ghost', cfg.signIn) : link('Sign in', PROFILE, 'ghost'));
      box.appendChild(link('Create free account', SIGNUP, 'main'));
    }
    return box;
  }

  function build(){
    var host = el('div');
    host.id = 'cs-menu';
    var root = shadow(host, MENU_CSS);
    var d = el('dialog');
    d.setAttribute('aria-label', 'CourtSense menu');
    var top = el('div', 'top');
    var home = link('', '/', 'home');
    var img = el('img');
    img.src = '/logo.png'; img.alt = '';
    home.appendChild(img);
    home.appendChild(el('span', '', 'CourtSense'));
    home.setAttribute('aria-label', 'CourtSense home');
    var x = el('button', 'x');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close menu');
    x.innerHTML = CROSS;
    x.addEventListener('click', close);
    top.appendChild(home);
    top.appendChild(x);
    d.appendChild(top);
    _body = el('nav');
    _body.setAttribute('aria-label', 'CourtSense');
    d.appendChild(_body);
    // A tap on the dimmed page lands on the dialog itself, outside its box.
    d.addEventListener('click', function(e){
      if(e.target !== d) return;
      var r = d.getBoundingClientRect();
      if(e.clientX < r.left) close();
    });
    d.addEventListener('close', closed);
    root.appendChild(d);
    doc.body.appendChild(host);
    _dialog = d;
  }

  // Filled at every opening, so a sign-in or a new team since the last one shows.
  function fill(){
    _body.textContent = '';
    _body.appendChild(account());
    var mine = places().map(function(p){ return [p.name, p.href]; });
    if(mine.length) _body.appendChild(section('Your teams and leagues', '', mine));
    SECTIONS.forEach(function(s){ _body.appendChild(section(s.title, s.cls, s.links)); });
  }

  function open(ev){
    try {
      if(!_dialog) build();
      if(_dialog.open) return;
      fill();
      _opener = ev && ev.currentTarget && ev.currentTarget.setAttribute ? ev.currentTarget : null;
      if(_opener) _opener.setAttribute('aria-expanded', 'true');
      _overflow = doc.documentElement.style.overflow;
      doc.documentElement.style.overflow = 'hidden';
      if(_dialog.showModal) _dialog.showModal(); else _dialog.setAttribute('open', '');
      _dialog.scrollTop = 0;
    } catch(e){ closed(); }
  }
  function close(){
    if(!_dialog || !_dialog.hasAttribute('open')) return;
    if(_dialog.close) _dialog.close(); else { _dialog.removeAttribute('open'); closed(); }
  }
  function closed(){
    doc.documentElement.style.overflow = _overflow;
    if(_opener){ _opener.setAttribute('aria-expanded', 'false'); _opener = null; }
  }

  function mountOne(host){
    if(host.shadowRoot) return;
    var root = shadow(host, BTN_CSS);
    var b = el('button');
    b.type = 'button';
    b.setAttribute('aria-label', 'Menu');
    b.setAttribute('aria-haspopup', 'dialog');
    b.setAttribute('aria-expanded', 'false');
    b.innerHTML = LINES;
    b.appendChild(el('span', '', 'Menu'));
    b.addEventListener('click', open);
    root.appendChild(b);
  }
  function mount(root){
    try {
      var slots = (root || doc).querySelectorAll('#cs-nav,[data-cs-nav]');
      for(var i = 0; i < slots.length; i++) mountOne(slots[i]);
      return slots.length;
    } catch(e){ return 0; }
  }

  function start(){
    rememberPlace();
    if(mount()) return;
    try {
      var s = el('span');
      s.setAttribute('data-cs-nav', 'corner');
      doc.body.appendChild(s);
      mountOne(s);
    } catch(e){ /* best effort: never break the page */ }
  }

  global.CourtSenseNav = { mount: mount, open: open, close: close, isSignedInHint: isSignedInHint, applyAccountLink: applyAccountLink };

  if(doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start);
  else start();
})(window);
