/* CourtSense shared auth module
 *
 * Email + password sign-in for the pickup app. Coach actions on CourtSense
 * happen via admin-players.html, which is separately PIN-gated.
 *
 * Pattern:
 *   CourtSenseAuth.init({ firebaseDb, rosterPath, onLogin, onLogout })
 *   CourtSenseAuth.showLogin() / hideLogin() / currentPlayer()
 *   CourtSenseAuth.logout()
 *   CourtSenseAuth.changePassword(oldPw, newPw) -> Promise<{ok:true} | {ok:false, code}>
 *     codes: 'wrong_password' | 'no_account' | 'same_password' | 'failed'
 *     On ok:true the player's passwordHash + updatedAt are written and a
 *     'password_changed' row is queued in tally_kotb_pickup/email_queue.
 *   CourtSenseAuth.createPlayer({ email, password, displayName, city, skillLevel, gender, keepSignedIn, tenant, over13, adult })
 *     -> Promise<{ok:true, playerKey} | {ok:false, error}>
 *     gender is optional: 'M' | 'F' | 'unspecified'. When present the worker stores it
 *     in the private account record (never the public one, since 2026-11-15); the
 *     in-memory session copy carries it at profile.gender. Absent or unrecognized
 *     values are dropped, never fatal.
 *     tenant is optional: { slug, name } identifying the club or school this
 *     signup came through (slug is the courtsense_school_configs key). When
 *     present it rides along in the welcome email payload so the worker can
 *     brand the email. Absent on the plain community signup, which keeps that
 *     path byte-identical.
 *     Self-serve community signup. Writes verified:false player record at
 *     {rosterPath}/{snake_case_displayName}, queues a 'welcome' email with
 *     generated_password:null (user picked their own), and signs the new
 *     player in immediately. keepSignedIn (default false) controls whether
 *     the session persists across browser close. Phase D will add email
 *     verification gating against the verified flag.
 *
 * Storage: passwordHash lives at {rosterPath}/{playerId}/passwordHash.
 * Hashing happens here (cost 10) at signup time and at admin-players.html
 * approval time. Verifying happens here at login time. Plaintext is never
 * persisted; it only lives in the welcome email payload.
 *
 * Session: a single key 'courtsenseAuth' = { playerId, ts[, exp] }. Lives
 * in sessionStorage by default (clears on browser close). When "Keep me
 * signed in on this device" is checked at login or signup, lives in
 * localStorage with exp = now + 75 days instead. autoLogin prefers
 * localStorage, then falls back to sessionStorage; expired localStorage
 * entries are dropped. Logout clears both stores.
 *
 * Worker session: sign-in and signup also return { sessionToken,
 * sessionExpiresAt }, stored on the same key. autoLogin restores exactly as
 * before, then asks the worker to confirm the token (/auth/player-session).
 * isVerified() is true only when the worker confirmed it for this same
 * playerId; getSessionToken() returns the token only then. Features that must
 * know "this is me" (voting, absence) send that token, never the playerId.
 *
 * No password reset email flow in v1: admin resets via admin-players.html
 * and texts the new plaintext to the player.
 */
(function(global){
  if(global.CourtSenseAuth) return;

  const SS_KEY = 'courtsenseAuth';
  const BCRYPT_URL = 'https://cdn.jsdelivr.net/npm/bcryptjs@2.4.3/dist/bcrypt.min.js';
  const LOGO_URL = '/logo.png';
  const ADMIN_MAIL = 'mailto:mark@markmcnees.com';
  // Cloudflare worker that verifies passwords server-side, so the client never
  // reads passwordHash from the roster. See courtsense-email-worker /auth/verify.
  const AUTH_WORKER = 'https://courtsense-email-worker.markmcnees-479.workers.dev';

  let _db = null;
  let _rosterPath = '';
  // Worker session state. _verified is true only after the worker confirms the token.
  let _sessionToken = null;
  let _verified = false;
  let _onLogin = null;
  let _onLogout = null;
  let _currentPlayer = null;
  let _initialized = false;
  let _overlayBuilt = false;

  function esc(s){
    return String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }

  // League auto-link helper. On createPlayer, scan the Tally KotB kings + queens
  // rosters for a case-insensitive trimmed name match on the new signup's
  // displayName. Returns { side, playerId } on match, null on no match or read
  // failure. Hardcoded to the Tally KotB league for Phase A.5; multi-tenant
  // matching via window.LEAGUE_CONFIG.dbRoot is deferred to a later phase.
  async function findLeagueMatch(name){
    const target = String(name == null ? '' : name).trim().toLowerCase();
    if(!target) return null;
    const sides = ['kings', 'queens'];
    for(let i = 0; i < sides.length; i++){
      const side = sides[i];
      try {
        const snap = await _db.ref('tally_kotb/' + side + '/players').once('value');
        const players = snap.val() || {};
        for(const pid in players){
          const p = players[pid] || {};
          const pname = String(p.name == null ? '' : p.name).trim().toLowerCase();
          if(pname && pname === target){
            return { side: side, playerId: pid };
          }
        }
      } catch(e){
        console.warn('CourtSenseAuth.createPlayer: league lookup failed for ' + side, e);
      }
    }
    return null;
  }

  // bcryptjs is loaded lazily (login screens are rare; no need to ship it eagerly).
  let _bcryptPromise = null;
  function loadBcrypt(){
    if(_bcryptPromise) return _bcryptPromise;
    _bcryptPromise = new Promise((resolve, reject) => {
      const existing = (global.dcodeIO && global.dcodeIO.bcrypt) || global.bcrypt;
      if(existing) return resolve(existing);
      const s = document.createElement('script');
      s.src = BCRYPT_URL;
      s.onload = () => {
        const lib = (global.dcodeIO && global.dcodeIO.bcrypt) || global.bcrypt;
        lib ? resolve(lib) : reject(new Error('bcrypt loaded but global missing'));
      };
      s.onerror = () => reject(new Error('Failed to load bcryptjs'));
      document.head.appendChild(s);
    });
    return _bcryptPromise;
  }

  const STYLE = `
.cs-auth-overlay{display:none;position:fixed;inset:0;background:linear-gradient(150deg,#0f2347 0%,#1a3a6b 100%);z-index:9500;align-items:flex-start;justify-content:center;padding:48px 16px 16px;overflow-y:auto;font-family:'Barlow',sans-serif;color:#111827;}
.cs-auth-overlay.on{display:flex;}
.cs-auth-box,.cs-auth-input,.cs-auth-btn{box-sizing:border-box;max-width:100%;}
.cs-auth-box{background:#fff;border-radius:18px;padding:28px 22px 22px;width:100%;max-width:420px;box-shadow:0 12px 40px rgba(0,0,0,.35);}
.cs-auth-logo{display:block;width:100%;max-width:240px;height:auto;margin:0 auto 6px;}
.cs-auth-sub{text-align:center;font-family:'Bebas Neue',sans-serif;font-size:14px;letter-spacing:1.5px;color:#1a3a6b;margin-bottom:18px;}
.cs-auth-view{display:none;}
.cs-auth-view.on{display:block;}
.cs-auth-input{width:100%;padding:13px 12px;border:1.5px solid #d1d5db;border-radius:10px;font-family:'Barlow',sans-serif;font-size:15px;color:#111827;background:#fff;margin-bottom:10px;min-height:48px;}
.cs-auth-input:focus{outline:none;border-color:#1a3a6b;}
.cs-auth-keep{display:flex;align-items:center;gap:8px;font-size:14px;color:#374151;margin:2px 2px 14px;cursor:pointer;user-select:none;}
.cs-auth-keep input{width:18px;height:18px;cursor:pointer;}
.cs-auth-age{border:0;padding:0;margin:0 2px 12px;font-size:14px;color:#374151;}
.cs-auth-age legend{padding:0;margin-bottom:2px;}
.cs-auth-age label{display:inline-flex;align-items:center;gap:8px;min-height:44px;margin-right:20px;cursor:pointer;}
.cs-auth-age input{width:18px;height:18px;cursor:pointer;}
.cs-auth-err{color:#dc2626;font-size:13px;font-weight:600;min-height:18px;margin:2px 2px 8px;}
.cs-auth-btn{display:block;width:100%;padding:14px 18px;border-radius:10px;border:none;font-family:'Bebas Neue',sans-serif;font-size:15px;letter-spacing:1.5px;cursor:pointer;background:#1a3a6b;color:#fff;min-height:50px;}
.cs-auth-btn:active{filter:brightness(.9);}
.cs-auth-btn:disabled{opacity:.5;cursor:not-allowed;}
.cs-auth-toggle{display:block;width:100%;text-align:center;background:none;border:none;color:#1a3a6b;font-family:'Barlow',sans-serif;font-size:14px;font-weight:600;padding:12px 8px 4px;cursor:pointer;}
.cs-auth-toggle:hover{text-decoration:underline;}
.cs-auth-foot{text-align:center;font-size:12px;color:#6b7280;margin-top:14px;line-height:1.5;}
.cs-auth-foot a{color:#1a3a6b;text-decoration:none;font-weight:600;}
.cs-auth-foot a:hover{text-decoration:underline;}
`;

  function injectStyle(){
    if(document.getElementById('cs-auth-style')) return;
    const s = document.createElement('style');
    s.id = 'cs-auth-style';
    s.textContent = STYLE;
    document.head.appendChild(s);
  }

  function buildOverlay(){
    if(_overlayBuilt) return;
    injectStyle();
    const overlay = document.createElement('div');
    overlay.className = 'cs-auth-overlay';
    overlay.id = 'cs-auth-overlay';
    overlay.innerHTML = `
      <div class="cs-auth-box">
        <img src="${LOGO_URL}" alt="CourtSense" class="cs-auth-logo" onerror="this.style.display='none'">
        <div class="cs-auth-sub">Beach and grass volleyball, organized</div>

        <div class="cs-auth-view on" id="cs-auth-view-login">
          <input type="email" class="cs-auth-input" id="cs-auth-email" placeholder="Email" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false">
          <input type="password" class="cs-auth-input" id="cs-auth-pw" placeholder="Password" autocomplete="current-password">
          <label class="cs-auth-keep"><input type="checkbox" id="cs-auth-keep" checked> Keep me signed in on this device</label>
          <div class="cs-auth-err" id="cs-auth-err"></div>
          <button class="cs-auth-btn" id="cs-auth-go">Log In</button>
          <button type="button" class="cs-auth-toggle" id="cs-auth-show-register">New here? Create an account</button>
          <div class="cs-auth-foot">Forgot password? <a href="/community/reset/">Reset it.</a></div>
        </div>

        <div class="cs-auth-view" id="cs-auth-view-register">
          <input type="email" class="cs-auth-input" id="cs-auth-reg-email" placeholder="Email" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false">
          <input type="password" class="cs-auth-input" id="cs-auth-reg-pw" placeholder="Password (at least 8 characters)" autocomplete="new-password">
          <input type="password" class="cs-auth-input" id="cs-auth-reg-pw2" placeholder="Confirm password" autocomplete="new-password">
          <input type="text" class="cs-auth-input" id="cs-auth-reg-name" placeholder="Display name" autocomplete="nickname" maxlength="40">
          <input type="text" class="cs-auth-input" id="cs-auth-reg-city" placeholder="City you play in, like Tampa, FL" aria-label="City you play in" autocomplete="address-level2" maxlength="60">
          <label class="cs-auth-keep"><input type="checkbox" id="cs-auth-reg-13"> I'm 13 or older</label>
          <fieldset class="cs-auth-age"><legend>Are you 18 or older?</legend>
            <label><input type="radio" name="cs-auth-reg-adult" value="yes"> Yes</label>
            <label><input type="radio" name="cs-auth-reg-adult" value="no"> No</label>
          </fieldset>
          <label class="cs-auth-keep"><input type="checkbox" id="cs-auth-reg-keep" checked> Keep me signed in on this device</label>
          <div class="cs-auth-err" id="cs-auth-reg-err"></div>
          <button class="cs-auth-btn" id="cs-auth-reg-go">Create account</button>
          <button type="button" class="cs-auth-toggle" id="cs-auth-show-login">Already have an account? Sign in</button>
          <div class="cs-auth-foot">Forgot password? <a href="/community/reset/">Reset it.</a></div>
        </div>
      </div>`;
    document.body.appendChild(overlay);

    // Login view wiring
    overlay.querySelector('#cs-auth-go').addEventListener('click', handleLoginClick);
    overlay.querySelector('#cs-auth-email').addEventListener('keydown', e => {
      if(e.key === 'Enter') handleLoginClick();
    });
    overlay.querySelector('#cs-auth-pw').addEventListener('keydown', e => {
      if(e.key === 'Enter') handleLoginClick();
    });
    overlay.querySelector('#cs-auth-show-register').addEventListener('click', () => showView('register'));

    // Register view wiring
    overlay.querySelector('#cs-auth-reg-go').addEventListener('click', handleRegisterClick);
    ['#cs-auth-reg-email','#cs-auth-reg-pw','#cs-auth-reg-pw2','#cs-auth-reg-name','#cs-auth-reg-city'].forEach(sel => {
      overlay.querySelector(sel).addEventListener('keydown', e => {
        if(e.key === 'Enter') handleRegisterClick();
      });
    });
    overlay.querySelector('#cs-auth-show-login').addEventListener('click', () => showView('login'));

    _overlayBuilt = true;
  }

  function showView(which){
    const lv = document.getElementById('cs-auth-view-login');
    const rv = document.getElementById('cs-auth-view-register');
    if(!lv || !rv) return;
    if(which === 'register'){
      lv.classList.remove('on');
      rv.classList.add('on');
      const c = document.getElementById('cs-auth-reg-city');
      if(c && !c.value) c.value = savedAreaCity();
      const f = document.getElementById('cs-auth-reg-email');
      if(f) setTimeout(() => { try { f.focus(); } catch(e){} }, 0);
    } else {
      rv.classList.remove('on');
      lv.classList.add('on');
      const f = document.getElementById('cs-auth-email');
      if(f) setTimeout(() => { try { f.focus(); } catch(e){} }, 0);
    }
  }

  // The city the pickup page already saved on this device (cs_pickup_area, picked by the
  // player or taken from a city group's link), as "Tampa, FL". Empty when there is none.
  function savedAreaCity(){
    try {
      const a = JSON.parse(localStorage.getItem('cs_pickup_area') || 'null');
      if(a && typeof a.city === 'string' && a.city.trim().length > 1 && /^[A-Z]{2}$/.test(a.state)) return (a.city.trim() + ', ' + a.state).slice(0, 60);
    } catch(e){}
    return '';
  }

  function lastNameOf(p){
    if(p && p.lastName) return String(p.lastName);
    const n = String((p && p.name) || '').trim();
    if(!n) return '';
    const parts = n.split(/\s+/);
    return parts.length > 1 ? parts[parts.length - 1] : n;
  }
  function displayNameOf(p, key){
    if(p && p.firstName && p.lastName) return p.firstName + ' ' + p.lastName;
    if(p && p.name) return p.name;
    return key;
  }

  // Resolve a player record's name to a display STRING. Some records store name as
  // a { first, last } object; downstream code (host name match, display, name keys)
  // assumes a string. Precedence mirrors nameStr/Identity.setCurrent: displayName,
  // then first + last when name is an object, then a string name. Idempotent on
  // records that already store a string name. In-memory only; never written back.
  function normalizedName(p){
    if(!p) return '';
    if(typeof p.displayName === 'string' && p.displayName.trim()) return p.displayName.trim();
    const n = p.name;
    if(n && typeof n === 'object'){ const f = ((n.first||'')+' '+(n.last||'')).trim(); if(f) return f; }
    if(typeof n === 'string' && n.trim()) return n.trim();
    return '';
  }

  async function attemptLogin(email, password, remember){
    if(!email) return { success: false, error: 'Enter your email' };
    if(!password) return { success: false, error: 'Enter your password' };

    // Password verification happens server-side in the worker so the client never
    // reads passwordHash. The worker returns { ok:true, player } (player.id set,
    // passwordHash stripped) or { ok:false, code, error } with a generic message.
    let res;
    try {
      const r = await fetch(AUTH_WORKER + '/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rosterPath: _rosterPath,
          email: String(email).trim().toLowerCase(),
          password: password,
          remember: !!remember
        })
      });
      res = await r.json();
    } catch(e) {
      console.error('CourtSenseAuth verify failed', e);
      return { success: false, error: 'Network error. Try again.' };
    }

    if(!res || res.ok !== true){
      return { success: false, error: (res && res.error) || 'Login failed' };
    }

    _currentPlayer = res.player;
    _currentPlayer.name = normalizedName(_currentPlayer); // guarantee name is a string downstream
    return { success: true, player: _currentPlayer, playerId: res.player.id, session: sessionFrom(res) };
  }

  // The owner's own gender and age answer. Since 2026-11-15 both live only in the private
  // account record; the worker returns them to the owner's own sign-in and session restore,
  // never on the public record, so the in-memory player takes them from that answer. A worker
  // answer without them leaves whatever the public record still had (before the move).
  function applyOwnTraits(target, fromWorker){
    if(!target || !fromWorker) return;
    const g = fromWorker.profile && fromWorker.profile.gender;
    if(g === 'M' || g === 'F' || g === 'unspecified'){ target.profile = Object.assign({}, target.profile || {}, { gender: g }); }
    const a = fromWorker.adult;
    if(a && typeof a === 'object' && typeof a.value === 'boolean') target.adult = { value: a.value, at: a.at };
  }

  // The worker session fields from a sign-in response, or null when absent (an older
  // worker, or a mint that failed server side).
  function sessionFrom(res){
    if(!res || typeof res.sessionToken !== 'string' || !res.sessionToken) return null;
    return { sessionToken: res.sessionToken, sessionExpiresAt: Number(res.sessionExpiresAt) || 0 };
  }

  async function handleLoginClick(){
    const emailEl = document.getElementById('cs-auth-email');
    const pwEl    = document.getElementById('cs-auth-pw');
    const keepEl  = document.getElementById('cs-auth-keep');
    const errEl   = document.getElementById('cs-auth-err');
    const btnEl   = document.getElementById('cs-auth-go');
    if(!emailEl || !pwEl || !errEl || !btnEl) return;
    errEl.textContent = '';
    btnEl.disabled = true;
    btnEl.textContent = 'Logging in...';
    try {
      const keep = !!(keepEl && keepEl.checked);
      const res = await attemptLogin(emailEl.value, pwEl.value, keep);
      if(!res.success){
        errEl.textContent = res.error || 'Login failed';
        return;
      }
      persistSession(res.playerId, keep, (res.player && (res.player.email || (res.player.emails && res.player.emails.primary))) || '', res.session);
      pwEl.value = '';
      hideLogin();
      if(typeof _onLogin === 'function') _onLogin(res.player);
    } finally {
      btnEl.disabled = false;
      btnEl.textContent = 'Log In';
    }
  }

  async function handleRegisterClick(){
    const emailEl = document.getElementById('cs-auth-reg-email');
    const pwEl    = document.getElementById('cs-auth-reg-pw');
    const pw2El   = document.getElementById('cs-auth-reg-pw2');
    const nameEl  = document.getElementById('cs-auth-reg-name');
    const cityEl  = document.getElementById('cs-auth-reg-city');
    const keepEl  = document.getElementById('cs-auth-reg-keep');
    const errEl   = document.getElementById('cs-auth-reg-err');
    const btnEl   = document.getElementById('cs-auth-reg-go');
    if(!emailEl || !pwEl || !nameEl || !errEl || !btnEl) return;
    errEl.textContent = '';
    if(pw2El && pwEl.value !== pw2El.value){
      errEl.textContent = 'Passwords do not match';
      return;
    }
    // The city is what lets us tell a player about games near them, so it is required.
    const city = String((cityEl && cityEl.value) || '').replace(/\s+/g, ' ').trim();
    if(city.length < 2 || !/[a-z\u00c0-\u024f]/i.test(city)){
      errEl.textContent = 'Enter the city you play in.';
      return;
    }
    // The same two age questions as quick sign-up, both required.
    const age13El = document.getElementById('cs-auth-reg-13');
    const adultEl = document.querySelector('input[name="cs-auth-reg-adult"]:checked');
    if(!age13El || !age13El.checked){
      errEl.textContent = 'You must be 13 or older to create an account.';
      return;
    }
    if(!adultEl){
      errEl.textContent = 'Tell us whether you are 18 or older.';
      return;
    }
    const adult = adultEl.value === 'yes';
    btnEl.disabled = true;
    btnEl.textContent = 'Creating account...';
    try {
      // skillLevel is required by createPlayer's validators and this short form doesn't
      // ask for it, so pass a placeholder; the profile page lets players change it.
      // The sign-up success card (signup-success.js): flag this tab as just signed up
      // BEFORE createPlayer, because createPlayer fires onLogin, and the page's onLogin
      // (pickup, or the partner board it returns to) shows the card once. A failed
      // sign-up takes the flag back.
      const ss = window.csSignupSuccess;
      if(ss && ss.markJustSignedUp) ss.markJustSignedUp(0, adult ? 'adult' : 'minor');
      const res = await createPlayer({
        email: emailEl.value,
        password: pwEl.value,
        displayName: nameEl.value,
        city: city,
        skillLevel: 'Recreational',
        over13: true,
        adult: adult,
        keepSignedIn: !!(keepEl && keepEl.checked)
      });
      if(!res.ok){
        if(ss && ss.takeJustSignedUp) ss.takeJustSignedUp();
        errEl.textContent = res.error || 'Could not create account';
        return;
      }
      // createPlayer wrote the session and fired onLogin; just close the overlay.
      age13El.checked = false;
      adultEl.checked = false;
      pwEl.value = '';
      if(pw2El) pw2El.value = '';
      nameEl.value = '';
      hideLogin();
    } finally {
      btnEl.disabled = false;
      btnEl.textContent = 'Create account';
    }
  }

  // Remember-me: localStorage with exp (75 days). Default: sessionStorage,
  // which clears on browser close. Writing one always clears the other so
  // there is exactly one source of truth for the active session.
  function persistSession(playerId, keepSignedIn, email, session){
    const now = Date.now();
    // Persist the owner's own email alongside the session so auto-login can serve
    // it without reading the public players node, which no longer carries email
    // after the Track B strip. This is the owner's own email on the owner's own
    // device; it is never another player's data.
    const base = { playerId, ts: now };
    if(email) base.email = email;
    // A token the worker just issued for this same sign-in is verified by definition.
    if(session && session.sessionToken){
      base.sessionToken = session.sessionToken;
      base.sessionExpiresAt = session.sessionExpiresAt;
      _sessionToken = session.sessionToken;
      _verified = true;
    } else {
      _sessionToken = null;
      _verified = false;
    }
    if(keepSignedIn){
      base.exp = now + 75 * 24 * 60 * 60 * 1000;
      try { localStorage.setItem(SS_KEY, JSON.stringify(base)); } catch(e){}
      try { sessionStorage.removeItem(SS_KEY); } catch(e){}
    } else {
      try { sessionStorage.setItem(SS_KEY, JSON.stringify(base)); } catch(e){}
      try { localStorage.removeItem(SS_KEY); } catch(e){}
    }
  }

  // Which store holds the session: 'local', 'session', or '' when neither does.
  function storedSessionWhere(){
    try { if(localStorage.getItem(SS_KEY)) return 'local'; } catch(e){}
    try { if(sessionStorage.getItem(SS_KEY)) return 'session'; } catch(e){}
    return '';
  }

  // Edit the stored session in place, in whichever store holds it. Never moves it.
  function updateStoredSession(fn){
    const where = storedSessionWhere();
    if(!where) return;
    const store = where === 'local' ? localStorage : sessionStorage;
    try {
      const p = JSON.parse(store.getItem(SS_KEY));
      if(!p || !p.playerId) return;
      fn(p);
      store.setItem(SS_KEY, JSON.stringify(p));
    } catch(e){}
  }

  // Forget the worker token only. The playerId session (and every feature that uses
  // it today) is left exactly as it was.
  function dropSessionToken(){
    _sessionToken = null;
    _verified = false;
    updateStoredSession(function(p){ delete p.sessionToken; delete p.sessionExpiresAt; });
  }

  // Ask the worker to confirm a stored token. Resolves to 'ok' (with the worker's
  // player), 'rejected' (401), or 'error' (network, timeout, anything else).
  async function checkSessionToken(token){
    let ctl = null, timer = null;
    try { ctl = new AbortController(); timer = setTimeout(function(){ ctl.abort(); }, 6000); } catch(e){ ctl = null; }
    try {
      const r = await fetch(AUTH_WORKER + '/auth/player-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token }),
        signal: ctl ? ctl.signal : undefined
      });
      if(r.status === 401) return { result: 'rejected' };
      if(!r.ok) return { result: 'error' };
      const j = await r.json();
      return (j && j.ok === true && j.player) ? { result: 'ok', player: j.player } : { result: 'error' };
    } catch(e){
      return { result: 'error' };
    } finally {
      if(timer) clearTimeout(timer);
    }
  }

  async function autoLogin(){
    _sessionToken = null;
    _verified = false;
    // Prefer localStorage (keep-signed-in) over sessionStorage. Expired
    // localStorage entries are dropped and we fall through to sessionStorage.
    let parsed = null;
    try {
      const raw = localStorage.getItem(SS_KEY);
      if(raw){
        const p = JSON.parse(raw);
        if(p && p.playerId){
          if(typeof p.exp === 'number' && p.exp <= Date.now()){
            try { localStorage.removeItem(SS_KEY); } catch(e){}
          } else {
            parsed = p;
          }
        }
      }
    } catch(e){ /* fall through */ }
    if(!parsed){
      try {
        const raw = sessionStorage.getItem(SS_KEY);
        if(raw) parsed = JSON.parse(raw);
      } catch(e){ return null; }
    }
    if(!parsed || !parsed.playerId) return null;
    // Start the worker check now so it runs alongside the roster read below. An
    // expired token is not worth a call; it is dropped.
    let tokenCheck = null;
    if(typeof parsed.sessionToken === 'string' && parsed.sessionToken){
      if(typeof parsed.sessionExpiresAt === 'number' && parsed.sessionExpiresAt <= Date.now()){
        dropSessionToken();
      } else {
        tokenCheck = checkSessionToken(parsed.sessionToken);
      }
    }
    try {
      const snap = await _db.ref(_rosterPath + '/' + parsed.playerId).once('value');
      const player = snap.val();
      if(!player || player.blocked){
        try { localStorage.removeItem(SS_KEY); } catch(e){}
        try { sessionStorage.removeItem(SS_KEY); } catch(e){}
        return null;
      }
      _currentPlayer = Object.assign({ id: parsed.playerId }, player);
      _currentPlayer.name = normalizedName(_currentPlayer); // guarantee name is a string downstream
      delete _currentPlayer.passwordHash;
      // Owner email is served from the persisted session (captured at login),
      // since the public players record no longer carries email after the Track B
      // strip. Only the owner sees their own email.
      if(parsed.email){
        _currentPlayer.email = parsed.email;
        _currentPlayer.emails = Object.assign({}, _currentPlayer.emails, { primary: parsed.email });
      }
      // Verified only when the worker confirms the token AND it belongs to this same
      // playerId. A 401 drops the token; a network error just leaves it unverified.
      if(tokenCheck){
        const chk = await tokenCheck;
        if(chk.result === 'ok' && chk.player && chk.player.id === parsed.playerId){
          _sessionToken = parsed.sessionToken;
          _verified = true;
          applyOwnTraits(_currentPlayer, chk.player);
        } else if(chk.result === 'rejected' || chk.result === 'ok'){
          dropSessionToken();
        }
      }
      return _currentPlayer;
    } catch(e) {
      console.warn('CourtSenseAuth autoLogin read failed', e);
      return null;
    }
  }

  // message (optional) is shown in the login view's message line, e.g. why the page is
  // asking to sign in again.
  function showLogin(message){
    if(!_overlayBuilt) buildOverlay();
    const overlay = document.getElementById('cs-auth-overlay');
    if(overlay) overlay.classList.add('on');
    // Always open in the login view; clear inputs and errors on both views.
    showView('login');
    ['cs-auth-err','cs-auth-reg-err'].forEach(id => {
      const el = document.getElementById(id); if(el) el.textContent = '';
    });
    if(typeof message === 'string' && message){
      const err = document.getElementById('cs-auth-err'); if(err) err.textContent = message;
    }
    const pw  = document.getElementById('cs-auth-pw');      if(pw)  pw.value = '';
    const rpw = document.getElementById('cs-auth-reg-pw');  if(rpw) rpw.value = '';
    const rpw2 = document.getElementById('cs-auth-reg-pw2'); if(rpw2) rpw2.value = '';
    const keep  = document.getElementById('cs-auth-keep');     if(keep)  keep.checked = true;
    const rkeep = document.getElementById('cs-auth-reg-keep'); if(rkeep) rkeep.checked = true;
  }

  function hideLogin(){
    const overlay = document.getElementById('cs-auth-overlay');
    if(overlay) overlay.classList.remove('on');
  }

  function currentPlayer(){ return _currentPlayer; }

  function getSessionToken(){ return _verified ? _sessionToken : null; }
  function isVerified(){ return _verified; }

  // Runs the worker confirm again for the stored token, for a player who is signed in
  // but unverified (say the check at autoLogin hit a network error). Resolves to the
  // verified token, or null. A token the worker rejects is dropped, as at autoLogin.
  async function recheckSession(){
    if(_verified && _sessionToken) return _sessionToken;
    if(!_currentPlayer || !_currentPlayer.id) return null;
    let token = '';
    updateStoredSession(function(p){ token = typeof p.sessionToken === 'string' ? p.sessionToken : ''; });
    if(!token) return null;
    const chk = await checkSessionToken(token);
    if(chk.result === 'ok' && chk.player && chk.player.id === _currentPlayer.id){
      _sessionToken = token;
      _verified = true;
      return token;
    }
    if(chk.result === 'rejected' || chk.result === 'ok') dropSessionToken();
    return null;
  }

  // The stored token, verified or not, so logout can end it on the worker.
  function storedSessionToken(){
    let token = '';
    updateStoredSession(function(p){ token = typeof p.sessionToken === 'string' ? p.sessionToken : ''; });
    return token || _sessionToken || '';
  }

  function logout(){
    // Best effort and not awaited: storage is cleared either way, and keepalive lets
    // the request finish if the page navigates away.
    const token = storedSessionToken();
    if(token){
      try {
        fetch(AUTH_WORKER + '/auth/player-logout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: token }),
          keepalive: true
        }).catch(function(){});
      } catch(e){}
    }
    _sessionToken = null;
    _verified = false;
    try { sessionStorage.removeItem(SS_KEY); } catch(e) {}
    try { localStorage.removeItem(SS_KEY); } catch(e) {}
    _currentPlayer = null;
    if(typeof _onLogout === 'function') _onLogout();
    showLogin();
  }

  async function changePassword(oldPw, newPw){
    if(!_currentPlayer) return { ok:false, code:'no_account' };
    if(!oldPw) return { ok:false, code:'wrong_password' };
    if(!newPw || newPw.length < 8) return { ok:false, code:'failed' };
    if(newPw === oldPw) return { ok:false, code:'same_password' };

    const email = _currentPlayer.email || (_currentPlayer.emails && _currentPlayer.emails.primary) || '';

    // Verify the old password and write the new hash server-side. The worker
    // writes only to the locked-down credentials node; the client never touches
    // passwordHash.
    let res;
    try {
      const r = await fetch(AUTH_WORKER + '/auth/change-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rosterPath: _rosterPath, playerId: (_currentPlayer && _currentPlayer.id) || '', email: email, oldPassword: oldPw, newPassword: newPw, remember: storedSessionWhere() === 'local' })
      });
      res = await r.json();
    } catch(e) {
      console.error('CourtSenseAuth changePassword failed', e);
      return { ok:false, code:'failed' };
    }
    if(!res || res.ok !== true){
      // Map worker codes onto the codes the UI already understands.
      return { ok:false, code: (res && res.code === 'invalid') ? 'wrong_password' : 'failed' };
    }

    // The worker ended every session for this account, this device's included, and
    // issued a fresh one. Keep it in the same store; without one, drop the old token.
    const fresh = sessionFrom(res);
    if(fresh){
      updateStoredSession(function(p){ p.sessionToken = fresh.sessionToken; p.sessionExpiresAt = fresh.sessionExpiresAt; });
      _sessionToken = fresh.sessionToken;
      _verified = true;
    } else {
      dropSessionToken();
    }

    // Queue the password_changed notification via the worker /notify endpoint
    // (the client no longer writes email_queue directly). The worker resolves the
    // recipient server-side from the player record. Best-effort.
    // The password has already been changed server-side and stays changed either way.
    // This is only the confirmation email. The response was never inspected, so a
    // worker 500 left no trace at all: the fetch resolved and the catch never ran.
    try {
      const now = Date.now();
      const nr = await fetch(AUTH_WORKER + '/auth/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'password_changed',
          rosterPath: _rosterPath,
          playerId: _currentPlayer.id,
          email: email || undefined,
          data: {
            player_name: _currentPlayer.name || null,
            player_email: email || null,
            changed_at_iso: new Date(now).toISOString()
          }
        })
      });
      if(!nr.ok){
        let t=''; try{ t = await nr.text(); }catch(te){ t='(body unavailable)'; }
        console.error('CourtSenseAuth changePassword: notify HTTP', nr.status, t.slice(0,300));
      }
    } catch(e) {
      console.error('CourtSenseAuth changePassword: notification enqueue failed', e);
    }
    // Unconditional: the change succeeded. A failed confirmation email never turns a
    // successful password change into a failure.
    return { ok:true };
  }

  // The link that brought this browser here (?src=, kept 30 days by /signup-source.js),
  // sent with a new account as signupSource and signupSourceAt. Empty when the page did
  // not load that script or there is none; never stops a sign-up. With no real tag, the
  // general word (signupRef: google, facebook, ...) goes instead, only when adult is true:
  // the page asked, and the person said they are 18 or older.
  function signupSourceFields(adult){
    try {
      const s = window.csSignupSource;
      const v = s && s.get();
      if(v) return { signupSource: v.signupSource, signupSourceAt: v.signupSourceAt };
      const ref = adult === true && s && s.ref ? s.ref() : '';
      return ref ? { signupRef: ref, adult: true } : {};
    } catch(e){ return {}; }
  }

  // ── quickSignup: a quick account from a pickup poll link ──────────────────
  // POST /auth/quick-signup with first and last name, email, password, the 13 or older
  // box, the 18 or older answer and the Turnstile token. On success the session is saved
  // exactly as sign-in saves it (persistSession), so every page sees the player signed
  // in. The worker checks every field; errors come back as the worker words them.
  // With inviteId it joins that pickup game instead (POST /pickup/quick-join): no password is
  // sent, the answer carries the seat, and the page's onLogin runs as after any sign-in.
  async function quickSignup(opts){
    const o = opts || {};
    if(o.over13 !== true) return { ok:false, error:'You must be 13 or older to create an account.' };
    const email = String(o.email == null ? '' : o.email).trim().toLowerCase();
    let res = null;
    try {
      const r = await fetch(AUTH_WORKER + (o.inviteId ? '/pickup/quick-join' : '/auth/quick-signup'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({
          firstName: String(o.firstName == null ? '' : o.firstName).trim(),
          lastName: String(o.lastName == null ? '' : o.lastName).trim(),
          email: email,
          over13: true,
          adult: o.adult === true ? true : o.adult === false ? false : null,
          turnstileToken: String(o.turnstileToken == null ? '' : o.turnstileToken),
          remember: o.keepSignedIn !== false
        }, o.inviteId ? { inviteId: String(o.inviteId) } : { password: o.password == null ? '' : String(o.password) }, signupSourceFields(o.adult)))
      });
      res = await r.json();
    } catch(e) {
      return { ok:false, error:'Network error. Try again.' };
    }
    if(!res || res.ok !== true || !res.playerId){
      return { ok:false, error:(res && res.error) || 'Could not create your account. Try again.', code:(res && res.code) || '' };
    }
    persistSession(res.playerId, o.keepSignedIn !== false, email, sessionFrom(res));
    const dn = (String(o.firstName || '').trim() + ' ' + String(o.lastName || '').trim()).trim();
    _currentPlayer = { id: res.playerId, displayName: dn, name: dn, profileIncomplete: true };
    // The age answer just given, for this session only (it is stored privately by the worker).
    if(o.adult === true || o.adult === false) _currentPlayer.adult = { value: o.adult, at: Date.now() };
    // The gameplay key (pickup RSVPs, ratings) the worker stored, so this first session
    // keys by it and not by the display name. Older workers send none: nothing changes.
    if(typeof res.nameKey === 'string' && res.nameKey) _currentPlayer.nameKey = res.nameKey;
    if(o.inviteId && typeof _onLogin === 'function'){
      try { _onLogin(_currentPlayer); } catch(e){ console.warn('CourtSenseAuth.quickSignup: onLogin handler threw', e); }
    }
    return { ok:true, playerId: res.playerId, sessionToken: res.sessionToken || '', seat: res.seat || null };
  }

  // ── createPlayer: self-serve community signup ────────────────────────────
  // Validates input, asks the worker's /auth/signup to create the account (record,
  // password, and email, all server side), queues a 'welcome' email
  // (generated_password:null since the user picked it), and sets the session so
  // the new account is immediately logged in.
  async function createPlayer(opts){
    const o = opts || {};
    const email = String(o.email == null ? '' : o.email).trim();
    const password = o.password == null ? '' : String(o.password);
    const displayName = String(o.displayName == null ? '' : o.displayName).trim();
    const city = String(o.city == null ? '' : o.city).trim();
    const skillLevel = o.skillLevel == null ? '' : String(o.skillLevel);
    const gender = o.gender == null ? '' : String(o.gender);
    // Optional club or school context, supplied by a tenant signup page. Never
    // validated against the registry here: the worker resolves the slug against
    // courtsense_school_configs and ignores anything it cannot match, so a bad
    // value degrades to the plain CourtSense welcome rather than failing signup.
    const tenant = (o.tenant && typeof o.tenant === 'object') ? o.tenant : null;
    const tenantSlug = tenant ? String(tenant.slug == null ? '' : tenant.slug).trim() : '';
    const tenantName = tenant ? String(tenant.name == null ? '' : tenant.name).trim() : '';
    // The age answers, from a form that asks both questions. adult false counts only beside
    // over13 true: a club join page's empty "I'm 18 or older" box is no answer, never under 18.
    const adult = o.adult === true ? true : (o.adult === false && o.over13 === true) ? false : null;
    const ageFields = Object.assign(o.over13 === true ? { over13: true } : {}, adult === null ? {} : { adult: adult });

    if(o.over13 === false) return { ok:false, error:'You must be 13 or older to create an account.' };
    if(!email) return { ok:false, error:'Email is required.' };
    if(!/^\S+@\S+\.\S+$/.test(email)) return { ok:false, error:"That email doesn't look right." };
    if(!password || password.length < 8) return { ok:false, error:'Password must be at least 8 characters.' };
    if(!displayName) return { ok:false, error:'Display name is required.' };
    if(displayName.length > 40) return { ok:false, error:'Display name must be 40 characters or fewer.' };
    if(!city) return { ok:false, error:'City is required.' };
    const VALID_SKILLS = ['Recreational','BB','A','AA','Open'];
    if(VALID_SKILLS.indexOf(skillLevel) === -1) return { ok:false, error:'Pick a skill level.' };
    // Gender is optional and never fatal. Single platform vocabulary:
    // 'M' | 'F' | 'unspecified'. The Grass Club roster filter in app.js reads
    // 'M'/'F' literally, so this vocabulary maps onto it without translation.
    // Unrecognized values are dropped (with a warn) rather than failing signup.
    const VALID_GENDERS = ['M','F','unspecified'];
    const genderVal = VALID_GENDERS.indexOf(gender) !== -1 ? gender : null;
    if(gender && !genderVal) console.warn('CourtSenseAuth.createPlayer: unrecognized gender value dropped');

    if(!_db || !_rosterPath){
      return { ok:false, error:'Auth not initialized. Reload the page.' };
    }

    // League auto-link suggestion. A read failure here returns null (not blocking)
    // so signup still succeeds when the league roster is unreachable. The worker
    // keeps the link only if that league record exists and its name matches.
    const leagueMatch = await findLeagueMatch(displayName);

    const emailLower = email.toLowerCase();

    // The worker creates the whole account in one request: the public record, the
    // password (in the locked credentials node), and the email (in the locked
    // private node). The browser writes nothing, so a password can only ever land
    // on a record that same request created. The worker also refuses an email that
    // already has an account and a display name whose key is taken, before writing
    // anything, which replaces the lookup and key checks that used to run here.
    let reg = null;
    try {
      const rr = await fetch(AUTH_WORKER + '/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({
          email: emailLower,
          password: password,
          displayName: displayName,
          city: city,
          skillLevel: skillLevel,
          gender: genderVal || '',
          leaguePlayerId: leagueMatch,
          tenant: (tenantSlug || tenantName) ? { slug: tenantSlug, name: tenantName } : null,
          remember: !!o.keepSignedIn
        }, ageFields, signupSourceFields(adult)))
      });
      reg = await rr.json();
    } catch(e){
      console.error('CourtSenseAuth.createPlayer: signup failed', e);
      return { ok:false, error:'Network error. Try again.' };
    }
    if(!reg || reg.ok !== true || !reg.playerId){
      const code = reg && reg.code;
      if(code === 'email_exists'){
        return { ok:false, code:'EMAIL_EXISTS', error:'It looks like you already have an account. Head to the join page to claim it or log in.' };
      }
      if(code === 'name_taken'){
        // The worker words it ("add a middle initial or nickname"); the page shows it and
        // the person edits the name and tries again. Older workers send their own line.
        return { ok:false, code:'NAME_TAKEN', error:(reg && reg.error) || 'Display name already taken. Try a variation.' };
      }
      // Validation, rate limit, and bad-name refusals carry a message meant for the
      // person; anything else gets the generic retry line.
      if(code === 'bad_request' || code === 'under_13' || code === 'weak_password' || code === 'bad_name' || code === 'rate_limited'){
        return { ok:false, error: (reg && reg.error) || 'Could not create account. Try again.' };
      }
      return { ok:false, error:'Could not finish creating your account. Please try again.', code:'REGISTER_FAILED' };
    }
    const playerKey = reg.playerId;

    // The in-memory copy of what the worker just wrote, for the session. Same shape
    // the worker writes; it never carries a password or an email.
    const now = Date.now();
    const playerRecord = {
      displayName: displayName,
      name: displayName, // legacy field used by the login picker (auth.js displayNameOf)
      city: city,
      profile: genderVal ? { skillLevel: skillLevel, gender: genderVal } : { skillLevel: skillLevel },
      leaguePlayerId: leagueMatch,
      verified: false,
      createdAt: now,
      updatedAt: now
    };
    // The gameplay key (pickup RSVPs, ratings) the worker stored, so this first session
    // keys by it and not by the display name. Older workers send none: nothing changes.
    if(typeof reg.nameKey === 'string' && reg.nameKey) playerRecord.nameKey = reg.nameKey;
    // The age answer just given, for this session only (it is stored privately by the worker).
    if(adult !== null) playerRecord.adult = { value: adult, at: now };

    // Set session so the new account is immediately logged in. keepSignedIn
    // defaults to false to preserve prior behavior for callers that omit it;
    // the in-overlay register flow passes the checkbox value explicitly.
    persistSession(playerKey, !!o.keepSignedIn, emailLower, sessionFrom(reg));

    _currentPlayer = Object.assign({ id: playerKey }, playerRecord);
    _currentPlayer.name = normalizedName(_currentPlayer); // guarantee name is a string downstream
    // Owner email lives in the private node + the session, never on the public
    // record. Attach it to the in-memory session so owner views show it immediately
    // after signup (persistSession also stores it for auto-login).
    _currentPlayer.email = emailLower;
    _currentPlayer.emails = { primary: emailLower };

    // Welcome email via the worker /notify endpoint (recipient resolved
    // server-side from the just-created record). Fire-and-forget.
    // Tenant keys go inside data, not at the top level: /auth/notify reads only
    // its known top-level fields and drops the rest, but passes data through whole.
    // With no tenant the object is exactly what it has always been.
    const notifyData = { player_name: displayName, player_email: emailLower, generated_password: null };
    if(tenantSlug) notifyData.tenant_slug = tenantSlug;
    if(tenantName) notifyData.tenant_name = tenantName;
    // Not awaited, so signup stays instant. The account is already created and the
    // session already set; a failed welcome email never undoes either. The old .catch
    // fired only on a network fault, so a worker 500 produced no record anywhere.
    try {
      fetch(AUTH_WORKER + '/auth/notify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: 'welcome',
          rosterPath: _rosterPath,
          playerId: playerKey,
          email: emailLower,
          data: notifyData
        })
      }).then(function(nr){
        if(nr.ok) return;
        return nr.text().catch(function(){ return '(body unavailable)'; }).then(function(t){
          console.error('CourtSenseAuth.createPlayer: welcome notify HTTP', nr.status, String(t).slice(0,300));
        });
      }).catch(function(e){ console.error('CourtSenseAuth.createPlayer: welcome notify failed', e); });
    } catch(e){ console.error('CourtSenseAuth.createPlayer: welcome notify failed', e); }

    if(typeof _onLogin === 'function'){
      try { _onLogin(_currentPlayer); }
      catch(e){ console.warn('CourtSenseAuth.createPlayer: onLogin handler threw', e); }
    }

    return { ok:true, playerKey: playerKey, autoLinked: leagueMatch !== null };
  }

  async function init(opts){
    if(_initialized) return _currentPlayer;
    if(!opts || !opts.firebaseDb || !opts.rosterPath){
      throw new Error('CourtSenseAuth.init requires firebaseDb and rosterPath');
    }
    _db = opts.firebaseDb;
    _rosterPath = opts.rosterPath;
    _onLogin = typeof opts.onLogin === 'function' ? opts.onLogin : null;
    _onLogout = typeof opts.onLogout === 'function' ? opts.onLogout : null;
    // autoShowLogin defaults to true (gating apps like pickup). Browse
    // surfaces like /community pass false so the page stays public unless
    // the user explicitly opens the login overlay.
    const autoShow = opts.autoShowLogin !== false;
    _initialized = true;

    buildOverlay();

    const restored = await autoLogin();
    if(restored){
      hideLogin();
      if(_onLogin) _onLogin(restored);
      return restored;
    }
    if(autoShow) showLogin();
    // Warm bcrypt in the background so the first login click is snappy.
    loadBcrypt().catch(() => {});
    return null;
  }

  global.CourtSenseAuth = {
    init,
    showLogin,
    hideLogin,
    currentPlayer,
    logout,
    changePassword,
    createPlayer,
    quickSignup,
    getSessionToken,
    isVerified,
    recheckSession
  };
})(typeof window !== 'undefined' ? window : globalThis);
