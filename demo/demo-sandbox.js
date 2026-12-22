/*
 * CourtSense demo sandbox, shared by the generated demo pages (/demo/pickup/, /demo/pickup/poll/).
 * Loaded first on every demo page, before any other script. It keeps a demo page from touching
 * anything real:
 *   - localStorage and sessionStorage are swapped for in-memory stores, so real sign-ins and
 *     saved choices on this device are never read, written or removed.
 *   - fetch answers from the demo routes the page's data file registers (window.csDemo.route);
 *     any other worker or outside request gets {ok:false, code:'demo_mode'} and is listed in
 *     csDemo.net.blocked. XMLHttpRequest, sendBeacon and window.open to another site are blocked
 *     and listed the same way. Same-site GETs of static files still load.
 *   - window.firebase is an in-memory database seeded from the page's demo data, so reads and
 *     writes stay in this tab. The real database is never reached.
 *   - window.CourtSenseAuth is a stand-in that signs in the demo's fictional player, with no
 *     password and no session check.
 * A page reload starts over from the demo data. Nothing is ever sent.
 */
(function(){
  'use strict';
  if (window.csDemo) return;
  var net = { blocked: [], answered: [] };
  var writes = [];
  var routes = [];
  var demo = window.csDemo = { net: net, writes: writes, player: null, seed: {}, route: function(method, re, fn){ routes.push([method, re, fn]); } };

  // ── storage ──
  function MemStore(){
    var m = new Map();
    return {
      getItem: function(k){ k = String(k); return m.has(k) ? m.get(k) : null; },
      setItem: function(k, v){ m.set(String(k), String(v)); },
      removeItem: function(k){ m.delete(String(k)); },
      clear: function(){ m.clear(); },
      key: function(i){ return Array.from(m.keys())[i] || null; },
      get length(){ return m.size; }
    };
  }
  var mem = { localStorage: MemStore(), sessionStorage: MemStore() };
  ['localStorage', 'sessionStorage'].forEach(function(n){
    try { Object.defineProperty(window, n, { configurable: true, get: function(){ return mem[n]; } }); } catch (e) {}
  });
  demo.storage = mem;

  // ── network ──
  var realFetch = window.fetch ? window.fetch.bind(window) : null;
  function sameSite(u){ return u.origin === location.origin; }
  function answer(obj, status){
    return new Response(JSON.stringify(obj), { status: status || 200, headers: { 'Content-Type': 'application/json' } });
  }
  window.fetch = function(input, init){
    init = init || {};
    var raw = (input && typeof input === 'object' && input.url) ? input.url : String(input);
    var method = String(init.method || (input && input.method) || 'GET').toUpperCase();
    var u;
    try { u = new URL(raw, location.href); } catch (e) { net.blocked.push(raw); return Promise.resolve(answer({ ok: false, code: 'demo_mode' })); }
    if (sameSite(u) && method === 'GET' && realFetch) return realFetch(input, init);
    var body = null;
    try { body = init.body ? JSON.parse(init.body) : null; } catch (e) { body = null; }
    for (var i = 0; i < routes.length; i++){
      var r = routes[i];
      if ((r[0] === '*' || r[0] === method) && r[1].test(u.pathname)){
        net.answered.push(method + ' ' + u.pathname);
        var out;
        try { out = r[2]({ url: u, path: u.pathname, query: u.searchParams, body: body || {}, method: method }); }
        catch (e) { out = { ok: false, code: 'demo_mode' }; }
        return Promise.resolve(out).then(function(o){ return answer(o && o.__status ? o.body : o, o && o.__status ? o.__status : 200); });
      }
    }
    net.blocked.push(method + ' ' + u.href);
    return Promise.resolve(answer({ ok: false, code: 'demo_mode', error: 'Active in the live version.' }));
  };
  window.XMLHttpRequest = function(){
    var x = this;
    x.readyState = 0; x.status = 0; x.responseText = '';
    x.open = function(m, url){ x._u = String(url); };
    x.setRequestHeader = function(){};
    x.abort = function(){};
    x.send = function(){
      net.blocked.push('XHR ' + x._u);
      setTimeout(function(){ x.readyState = 4; if (x.onerror) x.onerror(new Error('demo_mode')); if (x.onreadystatechange) x.onreadystatechange(); }, 0);
    };
    x.addEventListener = function(t, fn){ if (t === 'error') x.onerror = fn; if (t === 'readystatechange') x.onreadystatechange = fn; };
  };
  if (navigator.sendBeacon) navigator.sendBeacon = function(url){ net.blocked.push('beacon ' + url); return true; };
  var realOpen = window.open;
  window.open = function(url){
    var u; try { u = new URL(String(url), location.href); } catch (e) { u = null; }
    if (u && sameSite(u) && /^\/demo\//.test(u.pathname)) return realOpen.apply(window, arguments);
    net.blocked.push('open ' + url);
    demoToast('Links out of the demo are off.');
    return null;
  };

  function demoToast(msg){
    try {
      var t = document.createElement('div');
      t.textContent = msg;
      t.setAttribute('style', 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:100000;background:#082A4F;color:#fff;padding:10px 16px;border-radius:10px;font:600 14px Barlow,sans-serif;');
      document.body.appendChild(t);
      setTimeout(function(){ t.remove(); }, 2200);
    } catch (e) {}
  }
  demo.toast = demoToast;
  // The banner wraps to two lines on a phone: keep the page clear of it at any width.
  function fitBanner(){
    var b = document.getElementById('cs-demo-banner');
    if (b && document.body) document.body.style.setProperty('padding-top', b.offsetHeight + 'px', 'important');
  }
  document.addEventListener('DOMContentLoaded', fitBanner);
  window.addEventListener('resize', fitBanner);
  // The banner wraps differently once its web font arrives, so it is measured again then.
  window.addEventListener('load', function(){
    fitBanner();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitBanner);
  });
  // Links stay inside /demo/: a link to a live page that has a demo copy opens the copy, and a
  // tap on a link to any other page shows a note instead.
  var TWINS = { '/pickup/poll/': '/demo/pickup/poll/', '/pickup/': '/demo/pickup/', '/partners/': '/demo/partners/', '/kotb/': '/demo/kotb/', '/community/profile/': '/demo/profile/' };
  function twinOf(href){
    var u; try { u = new URL(href, location.href); } catch (e) { return ''; }
    if (u.origin !== location.origin) return '';
    return Object.prototype.hasOwnProperty.call(TWINS, u.pathname) ? TWINS[u.pathname] + u.search + u.hash : '';
  }
  demo.twinOf = twinOf;
  // The address bar too: a page that rewrites its own address to a live path gets the demo
  // copy's path, so a refresh stays in the demo.
  ['pushState', 'replaceState'].forEach(function(n){
    var real = history[n];
    if (typeof real !== 'function') return;
    history[n] = function(state, title, url){
      if (url != null){ var t = twinOf(String(url)); if (t) url = t; else if (!insideDemo(String(url))) return; }
      return real.call(history, state, title, url);
    };
  });
  function insideDemo(href){
    var u; try { u = new URL(href, location.href); } catch (e) { return false; }
    return u.origin === location.origin && /^\/demo\//.test(u.pathname);
  }
  demo.insideDemo = insideDemo;
  document.addEventListener('click', function(e){
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var h = a.getAttribute('href') || '';
    if (h.charAt(0) === '#' || /^javascript:/i.test(h) || insideDemo(h)) return;
    e.preventDefault();
    e.stopPropagation();
    var twin = twinOf(h);
    if (twin){ location.href = twin; return; }
    net.blocked.push('link ' + h);
    demoToast('That page opens in the live version.');
  }, true);

  // ── in-memory database ──
  var tree = {};
  var listeners = [];
  function parts(p){ return String(p || '').split('/').filter(Boolean); }
  function clone(v){ return v === undefined ? null : JSON.parse(JSON.stringify(v)); }
  // Like the real database: null and empty objects are not kept, server timestamps become now.
  function clean(v){
    if (v === undefined || v === null) return null;
    if (typeof v !== 'object') return v;
    if (v['.sv'] === 'timestamp') return Date.now();
    var keys = Object.keys(v), out = {}, n = 0;
    keys.forEach(function(k){ var c = clean(v[k]); if (c !== null){ out[k] = c; n++; } });
    if (!n) return null;
    // As the real database answers: keys that are all whole numbers, more than half of them
    // filled from 0 up, come back as a list.
    var kept = Object.keys(out), max = -1;
    for (var i = 0; i < kept.length; i++){ if (!/^(0|[1-9][0-9]*)$/.test(kept[i])) return out; max = Math.max(max, +kept[i]); }
    if (kept.length * 2 <= max + 1) return out;
    var arr = []; for (var j = 0; j <= max; j++) arr.push(j in out ? out[j] : null);
    return arr;
  }
  function getAt(p){
    var node = tree;
    var ps = parts(p);
    for (var i = 0; i < ps.length; i++){ if (node === null || typeof node !== 'object' || !(ps[i] in node)) return null; node = node[ps[i]]; }
    return clone(node);
  }
  function setAt(p, v){
    var ps = parts(p);
    v = clean(clone(v));
    if (!ps.length){ tree = v || {}; return; }
    var node = tree;
    for (var i = 0; i < ps.length - 1; i++){
      if (node[ps[i]] === null || typeof node[ps[i]] !== 'object') node[ps[i]] = {};
      node = node[ps[i]];
    }
    var last = ps[ps.length - 1];
    if (v === null) delete node[last]; else node[last] = v;
    prune(ps.slice(0, -1));
  }
  function prune(ps){
    for (var d = ps.length; d > 0; d--){
      var parent = tree, i;
      for (i = 0; i < d - 1; i++) parent = parent[ps[i]];
      var k = ps[d - 1];
      if (parent && parent[k] && typeof parent[k] === 'object' && !Object.keys(parent[k]).length) delete parent[k];
    }
  }
  function related(a, b){ var x = parts(a).join('/'), y = parts(b).join('/'); return x === y || !x || !y || x.indexOf(y + '/') === 0 || y.indexOf(x + '/') === 0; }
  function changed(p){
    listeners.forEach(function(l){ if (related(l.ref.path, p)) setTimeout(function(){ fire(l); }, 0); });
  }
  function seen(l){ var v = l.ref._value(); return JSON.stringify(v); }
  function fire(l){
    if (l.off) return;
    var now = l.ref._value();
    if (l.event === 'value'){ var s = JSON.stringify(now); if (s === l.last) return; l.last = s; l.cb(snap(l.ref.path, now, l.ref)); return; }
    var before = l.kids || {}, after = (now && typeof now === 'object') ? now : {};
    Object.keys(after).forEach(function(k){
      var p = l.ref.path + '/' + k;
      if (!(k in before)){ if (l.event === 'child_added') l.cb(snap(p, after[k])); }
      else if (JSON.stringify(before[k]) !== JSON.stringify(after[k])){ if (l.event === 'child_changed') l.cb(snap(p, after[k])); }
    });
    Object.keys(before).forEach(function(k){ if (!(k in after) && l.event === 'child_removed') l.cb(snap(l.ref.path + '/' + k, before[k])); });
    l.kids = clone(after);
  }
  function snap(p, v, ref){
    var ps = parts(p);
    var s = {
      key: ps.length ? ps[ps.length - 1] : null,
      ref: ref || mkRef(p),
      val: function(){ return clone(v); },
      exportVal: function(){ return clone(v); },
      exists: function(){ return v !== null && v !== undefined; },
      child: function(c){ var cv = v, cp = parts(c); for (var i = 0; i < cp.length; i++){ cv = (cv && typeof cv === 'object') ? cv[cp[i]] : null; if (cv === undefined) cv = null; } return snap(p + '/' + c, cv); },
      hasChild: function(c){ return s.child(c).exists(); },
      hasChildren: function(){ return !!(v && typeof v === 'object' && Object.keys(v).length); },
      numChildren: function(){ return v && typeof v === 'object' ? Object.keys(v).length : 0; },
      forEach: function(fn){ if (!v || typeof v !== 'object') return false; var ks = Object.keys(v); for (var i = 0; i < ks.length; i++){ if (fn(snap(p + '/' + ks[i], v[ks[i]])) === true) return true; } return false; }
    };
    return s;
  }
  var pushN = 0;
  function pushId(){ pushN++; return '-Demo' + Date.now().toString(36) + String(pushN).padStart(4, '0'); }
  function mkRef(p, q){
    var path = parts(p).join('/');
    q = q || {};
    var ref = {
      path: path,
      key: path ? path.split('/').pop() : null,
      toString: function(){ return 'demo://' + path; },
      child: function(c){ return mkRef(path + '/' + c); },
      get parent(){ var ps = parts(path); return ps.length ? mkRef(ps.slice(0, -1).join('/')) : null; },
      get root(){ return mkRef(''); },
      _value: function(){
        var v = path === '.info/connected' ? true : getAt(path);
        if (!q.order || !v || typeof v !== 'object') return v;
        var ks = Object.keys(v);
        var keyOf = function(k){ return q.order === 'key' ? k : q.order === 'value' ? v[k] : (v[k] && typeof v[k] === 'object' ? v[k][q.child] : undefined); };
        if (q.eq !== undefined) ks = ks.filter(function(k){ return keyOf(k) === q.eq; });
        if (q.start !== undefined) ks = ks.filter(function(k){ return keyOf(k) >= q.start; });
        if (q.end !== undefined) ks = ks.filter(function(k){ return keyOf(k) <= q.end; });
        ks.sort(function(a, b){ var x = keyOf(a), y = keyOf(b); return x < y ? -1 : x > y ? 1 : 0; });
        if (q.first) ks = ks.slice(0, q.first);
        if (q.last) ks = ks.slice(-q.last);
        var out = {}; ks.forEach(function(k){ out[k] = v[k]; });
        return ks.length ? out : null;
      },
      _q: function(more){ var n = {}; Object.keys(q).forEach(function(k){ n[k] = q[k]; }); Object.keys(more).forEach(function(k){ n[k] = more[k]; }); return mkRef(path, n); },
      orderByChild: function(c){ return ref._q({ order: 'child', child: c }); },
      orderByKey: function(){ return ref._q({ order: 'key' }); },
      orderByValue: function(){ return ref._q({ order: 'value' }); },
      equalTo: function(x){ return ref._q({ eq: x }); },
      startAt: function(x){ return ref._q({ start: x }); },
      endAt: function(x){ return ref._q({ end: x }); },
      limitToFirst: function(n){ return ref._q({ first: n }); },
      limitToLast: function(n){ return ref._q({ last: n }); },
      on: function(event, cb, err){
        var l = { ref: ref, event: event || 'value', cb: cb, last: undefined, kids: {} };
        listeners.push(l);
        setTimeout(function(){ fire(l); }, 0);
        return cb;
      },
      off: function(event, cb){
        listeners.forEach(function(l){ if (l.ref.path === path && (!event || l.event === event) && (!cb || l.cb === cb)) l.off = true; });
        listeners = listeners.filter(function(l){ return !l.off; });
      },
      once: function(event, cb){
        var s = snap(path, ref._value(), ref);
        if (typeof cb === 'function') setTimeout(function(){ cb(s); }, 0);
        return Promise.resolve(s);
      },
      get: function(){ return Promise.resolve(snap(path, ref._value(), ref)); },
      set: function(v, done){ writes.push(['set', path]); setAt(path, v); changed(path); if (done) setTimeout(function(){ done(null); }, 0); return Promise.resolve(); },
      update: function(obj, done){
        writes.push(['update', path]);
        Object.keys(obj || {}).forEach(function(k){ setAt(path + '/' + k, obj[k]); });
        changed(path);
        if (done) setTimeout(function(){ done(null); }, 0);
        return Promise.resolve();
      },
      remove: function(done){ writes.push(['remove', path]); setAt(path, null); changed(path); if (done) setTimeout(function(){ done(null); }, 0); return Promise.resolve(); },
      push: function(v){
        var r = mkRef(path + '/' + pushId());
        if (v === undefined) return r;
        var pr = r.set(v);
        r.then = function(a, b){ return pr.then(function(){ return r; }).then(a, b); };
        r.catch = function(b){ return pr.catch(b); };
        return r;
      },
      transaction: function(fn, done){
        writes.push(['transaction', path]);
        var next = fn(getAt(path));
        var committed = next !== undefined;
        if (committed){ setAt(path, next); changed(path); }
        var s = snap(path, getAt(path), ref);
        if (done) setTimeout(function(){ done(null, committed, s); }, 0);
        return Promise.resolve({ committed: committed, snapshot: s });
      },
      onDisconnect: function(){ var ok = function(){ return Promise.resolve(); }; return { set: ok, update: ok, remove: ok, cancel: ok, setWithPriority: ok }; },
      keepSynced: function(){}
    };
    return ref;
  }
  var database = { ref: function(p){ return mkRef(p || ''); }, goOnline: function(){}, goOffline: function(){} };
  var apps = [];
  window.firebase = {
    apps: apps,
    initializeApp: function(cfg){ var a = { name: '[DEFAULT]', options: {} }; apps.push(a); return a; },
    database: function(){ return database; },
    auth: function(){ return { onAuthStateChanged: function(){ return function(){}; }, currentUser: null, signInWithCustomToken: function(){ return Promise.reject(new Error('demo_mode')); }, signOut: function(){ return Promise.resolve(); } }; }
  };
  window.firebase.database.ServerValue = { TIMESTAMP: { '.sv': 'timestamp' } };
  demo.seedTree = function(t){ tree = clean(clone(t)) || {}; };
  demo.tree = function(){ return clone(tree); };

  // ── sign-in stand-in ──
  var TOKEN = new Array(65).join('d');
  var opts = null;
  window.CourtSenseAuth = {
    init: function(o){
      opts = o || {};
      setTimeout(function(){ if (demo.player && opts.onLogin) opts.onLogin(demo.player); }, 0);
      return Promise.resolve(demo.player);
    },
    currentPlayer: function(){ return demo.player; },
    getSessionToken: function(){ return demo.player ? TOKEN : null; },
    isVerified: function(){ return !!demo.player; },
    recheckSession: function(){ return Promise.resolve(demo.player ? TOKEN : null); },
    showLogin: function(){ demoToast('On the demo you are signed in as ' + (demo.player ? demo.player.displayName : 'the demo player') + '.'); },
    hideLogin: function(){},
    logout: function(){ demoToast('Sign out is off on the demo.'); },
    quickSignup: function(){ return Promise.resolve({ ok: false, code: 'demo_mode', error: 'Active in the live version.' }); },
    createPlayer: function(){ return Promise.resolve({ success: false, error: 'Active in the live version.' }); },
    changePassword: function(){ return Promise.resolve({ ok: false, code: 'failed' }); }
  };
})();
