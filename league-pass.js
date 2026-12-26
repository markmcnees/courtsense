/* CourtSense league pass
 *
 * The league pages (KotB/QotB, 4v4, the city league page) write to the database from the
 * browser. The database rules let a league change through only from a signed-in league admin,
 * and a chat post only from the player it names. This file turns the sessions a page already
 * holds (the league admin PIN session, the player's CourtSense sign-in) into a Firebase pass
 * from the worker (POST /auth/firebase-pass) and signs this page's database connection in.
 *
 *   CSLeaguePass.init({ scope, leagueToken: fn, accountToken: fn })
 *   CSLeaguePass.warm(need)       -> Promise<bool>   get the pass now, before a save needs it
 *   CSLeaguePass.run(need, fn)    -> fn()'s result, with the pass in place first
 *     need: 'league' (admin changes) or 'account' (chat)
 *
 * run() calls fn straight away when the pass is already in place, so a save updates the screen
 * at once as it always did. When no pass can be had it still calls fn: the database decides,
 * and the page's own "could not save" message is what the person sees.
 * The pass is kept in memory for this page only. No token is stored or logged here.
 */
(function(global){
  if(global.CSLeaguePass) return;
  const WORKER = 'https://courtsense-email-worker.markmcnees-479.workers.dev';
  const AUTH_SRC = 'https://www.gstatic.com/firebasejs/10.8.0/firebase-auth-compat.js';
  const TOKEN_RE = /^[a-f0-9]{64}$/;
  const WAIT_MS = 8000;                        // never hold a save longer than this

  let _scope = '', _leagueToken = null, _accountToken = null;
  let _have = { league:'', account:'', exp:0 };  // the sessions the current pass was made from
  let _chain = Promise.resolve();
  let _loader = null;

  function tok(fn){
    let t = '';
    try{ t = fn ? fn() : ''; }catch(e){ t = ''; }
    return (typeof t === 'string' && TOKEN_RE.test(t)) ? t : '';
  }
  function init(opts){
    _scope = opts.scope || '';
    _leagueToken = opts.leagueToken || null;
    _accountToken = opts.accountToken || null;
  }
  function ready(need){
    if(_have.exp <= Date.now()) return false;
    const want = tok(need === 'account' ? _accountToken : _leagueToken);
    return !!want && want === (need === 'account' ? _have.account : _have.league);
  }
  function loadAuth(){
    if(typeof firebase === 'undefined') return Promise.resolve(false);
    if(typeof firebase.auth === 'function') return Promise.resolve(true);
    if(_loader) return _loader;
    _loader = new Promise(function(res){
      const s = document.createElement('script');
      s.src = AUTH_SRC; s.async = true;
      s.onload = function(){ res(typeof firebase.auth === 'function'); };
      s.onerror = function(){ _loader = null; res(false); };
      document.head.appendChild(s);
    });
    return _loader;
  }
  async function ask(body){
    const r = await fetch(WORKER + '/auth/firebase-pass', {
      method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body)
    });
    const j = await r.json().catch(function(){ return null; });
    return (j && j.ok === true && typeof j.passToken === 'string') ? j : null;
  }
  async function get(need){
    if(ready(need)) return true;
    let league = tok(_leagueToken);
    const account = tok(_accountToken);
    if(!(need === 'account' ? account : league)) return false;
    try{
      let j = null;
      if(league) j = await ask({ kind:'league', scope:_scope, token:league, accountToken:account });
      // An ended admin session must not stop a player from posting in chat.
      if(!j && need === 'account'){ league = ''; j = await ask({ kind:'account', token:account }); }
      if(!j || !(await loadAuth())) return false;
      const auth = firebase.auth();
      await auth.setPersistence(firebase.auth.Auth.Persistence.NONE);
      await auth.signInWithCustomToken(j.passToken);
      _have = { league:league, account:account, exp:(typeof j.expiresAt === 'number') ? j.expiresAt : 0 };
      return true;
    }catch(e){ return false; }
  }
  function warm(need){
    if(ready(need)) return Promise.resolve(true);
    const p = _chain.then(function(){ return get(need); });
    _chain = p.then(function(){}, function(){});
    return Promise.race([p, new Promise(function(res){ setTimeout(function(){ res(false); }, WAIT_MS); })]);
  }
  function run(need, fn){
    if(ready(need)) return fn();
    return warm(need).then(fn, fn);
  }
  global.CSLeaguePass = { init: init, warm: warm, run: run, ready: ready };
})(window);
