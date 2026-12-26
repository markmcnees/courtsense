// ─── LEAGUE CONFIG (injected by shell via window.LEAGUE_CONFIG) ───
const LC = window.LEAGUE_CONFIG;
// Note: LC.colors is currently informational only.
// CSS variables for kings/queens themes are defined in the shell <style>.
// Future enhancement: inject from LC.colors at boot for true config-driven theming.
const FB_CFG    = LC.fbConfig;
const DB_ROOT   = LC.dbRoot;
const AI_URL    = LC.aiProxyUrl;
// The admin PIN is checked by the worker, never in the page. The scope names this
// league's PIN on the server (courtsense_coach_pins/league_admin/tally_kotb).
const LA_SCOPE  = DB_ROOT;

// ─── STATE ───
let db = null;
let SIDE = 'kings';
let _pendingRoundsUpdate = null;
let _mainFP = null; // fingerprint of the MAPPED children only; skips re-render when only unmapped nodes (e.g. messages) change
let _genFromScore = false;
let _editCourtCtx = null;
// promptClearSchedule reads this to decide whether to skip the PIN. It was never
// declared, so that read threw a ReferenceError and the Clear Schedule button did
// nothing at all. Declared false here, which is the safe branch: clearing always goes
// through the admin PIN.
let _plannerUnlocked = false;
let _pendingUnlockWid = null;
// The scoring action waiting on the PIN pad, replayed once the PIN is correct.
let _pendingScoreAction = null;
let tab  = 'standings';
let sortK = {key:'diff', dir:'desc'};
let liveWeek = null;
let liveRound = 1;
// In progress (unsaved) score entry, keyed by side + week + round + court index so
// that each round is completely independent. Keying on court index alone made every
// round share the same slot, so typing a score in one round showed it in all of them.
// Side is part of the key because switchSide does not reset liveWeek and both sides
// use the same week ids.
const lscore = {};
function scoreKey(idx,side,wid,round){
  return (side||SIDE)+':'+(wid||liveWeek)+':'+(round||liveRound)+':'+idx;
}

let D = {
  kings:  {config:{}, players:{}, weeks:{}, results:{}},
  queens: {config:{}, players:{}, weeks:{}, results:{}},
  ratings: {},
  courtPlan: null
};

// ─── HELPERS ───
const $ = id => document.getElementById(id);
function gi(p){return p+Date.now().toString(36)+Math.random().toString(36).slice(2,5);}
function td(){const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');}
function fD(s){if(!s)return'';return new Date(s+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric'});}
function pm(v){return(v>0?'+':'')+v;}
function pmc(v){return v>0?'pos':v<0?'neg':'neu';}
function toast(m){const t=$('toast');t.textContent=m;t.classList.add('on');setTimeout(()=>t.classList.remove('on'),2400);}

// ─── STICKY SCORE FAILURE NOTICE ───
// A failed score is the one write a director cannot recover by redoing, because the
// typed value is normally gone by the time they notice. toast() is the wrong carrier
// for it: every toast shares one element and one 2400ms timer, so the next court's
// "saved" message overwrites this one within two seconds.
//
// This renders into its own fixed element that no toast can touch, and it stays until
// the director dismisses it. Failures stack rather than replace, so three bad courts
// read as three lines. Styles are inline so no shell CSS or markup has to exist first,
// and the whole thing is guarded: if the DOM refuses, fall back to alert() rather than
// let the one message that matters disappear.
function _scoreFailHost(){
  let h = document.getElementById('score-fail-host');
  if(h) return h;
  h = document.createElement('div');
  h.id = 'score-fail-host';
  h.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:99999;display:flex;flex-direction:column;gap:1px;';
  document.body.appendChild(h);
  return h;
}
// Three tones, one row shape. fail is red and permanent. wait is amber and means the
// write is queued but not confirmed. done is green and means a queued write landed.
// The host, the stacking and the dismiss-only lifetime are unchanged.
const _NOTICE_TONE = { fail:'#b3261e', wait:'#8a5300', done:'#1b5e20' };
function _paintNotice(row, msg, tone){
  const bg = _NOTICE_TONE[tone] || _NOTICE_TONE.fail;
  row.style.cssText = 'background:'+bg+';color:#fff;font:600 14px/1.45 system-ui,-apple-system,sans-serif;padding:12px 14px;display:flex;align-items:flex-start;gap:12px;box-shadow:0 2px 10px rgba(0,0,0,.35);';
  row._btn.style.cssText = 'flex:0 0 auto;background:#fff;color:'+bg+';border:0;border-radius:6px;padding:7px 12px;font:700 13px system-ui,-apple-system,sans-serif;cursor:pointer;';
  row._txt.textContent = msg;
}
// Returns the row so a queued notice can be rewritten in place once the write it is
// about finally settles, instead of leaving a stale warning over a court that now
// reads as scored.
function scoreWriteFailed(msg, tone){
  try{
    const host = _scoreFailHost();
    const row = document.createElement('div');
    const txt = document.createElement('div');
    txt.style.cssText = 'flex:1;';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = 'Dismiss';
    btn.onclick = function(){ row.remove(); if(host && !host.children.length) host.remove(); };
    row.appendChild(txt);
    row.appendChild(btn);
    row._txt = txt;
    row._btn = btn;
    _paintNotice(row, msg, tone || 'fail');
    host.appendChild(row);
    return row;
  }catch(e){
    console.error('score failure notice could not render', e, msg);
    try{ alert(msg); }catch(e2){}
    return null;
  }
}
// A queued write that lands turns its own notice green and clears it a few seconds
// later. By then the court itself has repainted as scored, so the court is the durable
// signal and a lingering banner is just clutter.
function scoreNoticeResolved(row, msg){
  try{
    if(!row || !row.isConnected) return;
    _paintNotice(row, msg, 'done');
    setTimeout(function(){
      const host = row.parentNode;
      row.remove();
      if(host && !host.children.length) host.remove();
    }, 8000);
  }catch(e){ console.error('notice resolve failed', e); }
}
// A queued write that finally fails becomes an ordinary permanent failure notice. If the
// director already dismissed the amber one, post a fresh notice rather than repaint a
// detached node into nowhere.
function scoreNoticeFailed(row, msg){
  try{
    if(row && row.isConnected){ _paintNotice(row, msg, 'fail'); return; }
  }catch(e){}
  scoreWriteFailed(msg);
}

// ─── BOUNDED WRITE OUTCOME ───
// Firebase queues a write locally when the connection is down, and the promise then
// simply stays pending. It has no timeout of its own. Awaiting it bare leaves the
// director looking at a Save button that did nothing, which is how a second tap and a
// duplicate result happen.
//
// This stops WAITING after WRITE_ACK_MS. It never starts a second write: the one promise
// handed in is still the only write in flight, and it is still watched, so a queued write
// that lands later rewrites its own notice in place.
//
// 8 seconds. Under about 5 it cries wolf on a slow but perfectly healthy park
// connection. Past about 10 the director has already decided the app is broken and
// tapped again, which is the thing being prevented.
const WRITE_ACK_MS = 8000;

// One scoring write at a time per court. A second tap while the first is still in flight
// mints a fresh result id and stores the game twice, so the key is held until the write
// actually settles, queued or not.
const _writesInFlight = Object.create(null);
function beginScoreWrite(key){
  if(_writesInFlight[key]) return false;
  _writesInFlight[key] = true;
  return true;
}
// Resolves 'ok', 'failed' or 'pending'.
//
// opts.subject   what this write is about, reused in all three messages
// opts.failTail  what did not happen, for a confirmed failure
// opts.pendTail  what is true right now, for a queued write. A save is still on screen,
//                a delete is still showing as recorded, so this cannot be shared text.
// opts.landed    what is true once a queued write lands
// opts.onLanded  runs only on the pending path, only if the write lands, and only once
async function settleScoreWrite(promise, opts){
  const key = opts.key;
  let timer = null;
  const waited = new Promise(function(res){ timer = setTimeout(function(){ res('pending'); }, WRITE_ACK_MS); });
  const first = await Promise.race([promise, waited]);
  clearTimeout(timer);
  if(first === true){ delete _writesInFlight[key]; return 'ok'; }
  if(first === false){
    delete _writesInFlight[key];
    scoreWriteFailed(opts.subject + ' ' + opts.failTail);
    return 'failed';
  }
  // A timeout is not a failure. The write is queued locally and may still land, so the
  // wording has to stop short of saying it was lost.
  const row = scoreWriteFailed(opts.subject + ' is QUEUED and NOT confirmed yet. Your '
    + 'connection is slow or down. ' + opts.pendTail + ' Do NOT tap again. This notice '
    + 'updates itself the moment the write lands.', 'wait');
  const done = function(ok){
    delete _writesInFlight[key];
    if(ok){
      scoreNoticeResolved(row, opts.subject + ' ' + opts.landed);
      if(typeof opts.onLanded === 'function'){
        try{ opts.onLanded(); }catch(e){ console.error('late write follow-up failed', e); }
      }
    }else{
      scoreNoticeFailed(row, opts.subject + ' ' + opts.failTail);
    }
  };
  promise.then(done, function(err){
    console.error('queued write rejected', err);
    done(false);
  });
  return 'pending';
}

// ─── COURTS ───
// Courts are an explicit list of physical court NUMBERS, not a count. Kings and
// Queens run the same night on the same sand, so both sides numbering their courts
// from 1 put two different games on one patch of ground. Storing the real numbers
// lets Queens hold 1, 2, 3 while Kings holds 4. Same shape 4v4 already uses.
const DEFAULT_COURTS = [1, 2];

// parseCourts handles what a director TYPES: "4" means court 4, "1, 2, 3" means
// those three. Never expands a number into a range, because in the text field a
// bare 3 means court 3. Duplicates are dropped, typed order is kept.
function parseCourts(raw){
  const list = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(',') : []);
  const out = [];
  list.forEach(x => {
    const n = parseInt(String(x).trim(), 10);
    if(Number.isInteger(n) && n > 0 && out.indexOf(n) < 0) out.push(n);
  });
  return out;
}

// configCourts handles what is STORED. An array is the current shape. A bare number
// is the legacy count written by the old spinner, so a stored 3 still means courts
// 1, 2, 3 and keeps working untouched. Nothing is migrated on read or write.
function configCourts(cfg){
  const raw = (cfg || {}).courts;
  // 'none' is written by the court split when this side has no court at all.
  if(raw === 'none') return [];
  if(Array.isArray(raw)){
    const a = parseCourts(raw);
    return a.length ? a : DEFAULT_COURTS.slice();
  }
  const n = parseInt(raw, 10);
  if(Number.isInteger(n) && n > 0){
    const out = [];
    for(let i = 1; i <= n; i++) out.push(i);   // legacy count, 3 means 1, 2, 3
    return out;
  }
  return DEFAULT_COURTS.slice();
}

// "4" / "1 and 2" / "1, 2 and 3", for prompts and messages.
function courtsPhrase(nums){
  const a = (nums || []).slice();
  if(!a.length) return '';
  if(a.length === 1) return String(a[0]);
  return a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
}

// ─── COURT SPLIT BETWEEN KINGS AND QUEENS ───
// Both sides share the same sand. The league enters every court number once and the app
// splits them fairly from the active rosters. Pure helpers, no reads or writes.

// One side's night on c courts: sit share per round, rounds for 6 games each, sitters per
// round. A side under 4 players cannot play at all and is left out of the comparison.
function _ksSideNight(n,c){
  if(n<4) return {playable:false,courts:0,sitShare:0,rounds:0,sitters:0};
  if(c<1) return {playable:true,courts:0,sitShare:1,rounds:Infinity,sitters:n};
  const S=n-4*c;
  return {playable:true,courts:c,sitShare:S/n,rounds:S===0?6:Math.ceil(n*6/(4*c)),sitters:S};
}
// The fair split. Each side is capped at one court per 4 players. Lowest worst sit share
// wins; then the shorter night for the slower side; then fewer sitters in total; then, on
// an exact tie, the side that did not win the last tie (Queens when there is none).
// Queens get the lowest court numbers, Kings the next ones, never overlapping.
function _ksCourtSplit(total,K,Q,lastTieWinner){
  const nums=parseCourts(total).slice().sort((a,b)=>a-b),N=nums.length;
  K=Math.max(0,Math.floor(K)||0);Q=Math.max(0,Math.floor(Q)||0);
  const capK=Math.floor(K/4),capQ=Math.floor(Q/4);
  const prefer=lastTieWinner==='queens'?'kings':'queens';
  const worse=(a,b)=>{
    if(Math.abs(a[0]-b[0])>1e-9) return a[0]-b[0];
    if(a[1]!==b[1]) return a[1]<b[1]?-1:1;
    return a[2]-b[2];
  };
  let best=null,tie=false;
  for(let k=0;k<=Math.min(N,capK);k++){
    for(let q=0;q<=Math.min(N-k,capQ);q++){
      const sk=_ksSideNight(K,k),sq=_ksSideNight(Q,q);
      const key=[Math.max(sk.sitShare,sq.sitShare),Math.max(sk.rounds,sq.rounds),sk.sitters+sq.sitters];
      const d=best?worse(key,best.key):-1;
      if(d<0){best={k,q,key};tie=false;}
      else if(d===0){
        tie=true;
        if(prefer==='queens'?q>best.q:k>best.k) best={k,q,key};
      }
    }
  }
  const queens=nums.slice(0,best.q),kings=nums.slice(best.q,best.q+best.k);
  let prop=null;
  if(N>=2&&K>=4&&Q>=4){
    const pk=Math.max(1,Math.min(N-1,Math.round(N*K/(K+Q))));
    prop={kings:pk,queens:N-pk};
  }
  return {
    courts:nums,kings,queens,unused:nums.slice(best.q+best.k),
    tie,tieWinner:tie?prefer:null,
    tooFew:K>=4&&Q>=4&&(best.k===0||best.q===0),
    stats:{kings:_ksSideNight(K,best.k),queens:_ksSideNight(Q,best.q)},
    prop
  };
}
// Checks an admin's split. Returns '' when it is fine, else what is wrong.
function _ksCourtCheck(total,kings,queens,K,Q){
  const all=parseCourts(total),k=parseCourts(kings),q=parseCourts(queens);
  if(!all.length) return "Enter the league's court numbers first.";
  const off=k.concat(q).filter(x=>all.indexOf(x)<0);
  if(off.length) return "Court "+off[0]+" is not one of the league's courts.";
  const both=k.filter(x=>q.indexOf(x)>=0);
  if(both.length) return 'Court '+both[0]+' is on both sides.';
  if(k.length>Math.floor(K/4)) return 'Kings have '+K+' active players, enough for '+Math.floor(K/4)+' court'+(Math.floor(K/4)===1?'':'s')+'.';
  if(q.length>Math.floor(Q/4)) return 'Queens have '+Q+' active players, enough for '+Math.floor(Q/4)+' court'+(Math.floor(Q/4)===1?'':'s')+'.';
  const need=(K>=4?1:0)+(Q>=4?1:0);
  if(all.length>=need){
    if(K>=4&&!k.length) return 'Kings need at least one court.';
    if(Q>=4&&!q.length) return 'Queens need at least one court.';
  }
  return '';
}
// What to show and whether to apply on its own. stored is tally_kotb/court_plan, with
// kings and queens holding the split in force. Auto applies the fair split only while no
// schedule exists on either side; after that it only suggests. Manual is never changed.
function _ksCourtPlan(stored,K,Q,hasSchedule){
  const st=stored||{};
  const courts=parseCourts(st.courts||[]);
  if(!courts.length) return {ready:false};
  const fair=_ksCourtSplit(courts,K,Q,st.lastTieWinner);
  const mode=st.mode==='manual'?'manual':'auto';
  const current={kings:parseCourts(st.kings||[]),queens:parseCourts(st.queens||[])};
  const same=(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]);
  const differs=!same(fair.kings,current.kings)||!same(fair.queens,current.queens);
  const autoApply=mode==='auto'&&!hasSchedule&&!fair.tooFew&&differs;
  return {ready:true,mode,fair,current,differs,autoApply};
}
// The one multi-path update that puts a split in force: the plan and both sides' court
// lists land together or not at all.
function _ksCourtPlanUpdates(prev,kings,queens,mode,K,Q,tieWinner){
  const p=prev||{};
  const plan={
    courts:parseCourts(p.courts||[]),mode:mode==='manual'?'manual':'auto',
    kings:parseCourts(kings),queens:parseCourts(queens),
    basis:{kings:K,queens:Q},
    lastTieWinner:p.lastTieWinner||null,tieWinner:tieWinner||null,
    setAt:Date.now(),setBy:'pin'
  };
  const u={};
  u['court_plan']=plan;
  // Firebase cannot hold an empty list, and a missing one reads back as the default
  // courts, so a side with no courts is stored as 'none', which configCourts reads as [].
  u['kings/config/courts']=plan.kings.length?plan.kings:'none';
  u['queens/config/courts']=plan.queens.length?plan.queens:'none';
  return u;
}
// What Close & Archive changes in the plan: the next season starts on the fair split
// (mode back to auto), the league's courts stay, and this season's tie winner becomes
// lastTieWinner so the next exact tie goes the other way. Null when there is no plan.
function _ksCourtPlanArchiveUpdates(plan){
  if(!plan) return null;
  const u={'court_plan/mode':'auto'};
  if(plan.tieWinner){u['court_plan/lastTieWinner']=plan.tieWinner;u['court_plan/tieWinner']=null;}
  return u;
}
// Firebase write failure reporting. set() and remove() return a promise that
// rejects on a rules denial or a lost connection. Discarding it made a failed
// write look exactly like a successful one, because the call sites toast success
// on the next line either way. Handled once here so no call site has to change.
// Every path here is SIDE-prefixed (mens/results/x), so the label walk starts at
// the second segment; keying on the first would only ever find the side.
const _FB_LABELS={
  players:'the player', results:'the result', weeks:'the week',
  config:'the settings', messages:'the message'
};
function _fbLabel(p){
  const seg=String(p==null?'':p).split('/');
  for(let i=0;i<seg.length;i++){ if(_FB_LABELS[seg[i]]) return _FB_LABELS[seg[i]]; }
  return '';
}
// Guarded: the toast element can be absent mid-render, and a reporting failure
// must not become a second silent failure or an unhandled rejection.
function _fbWriteFailed(verb,p,err){
  console.error('Firebase '+verb+' failed:',DB_ROOT+'/'+p,err);
  const lbl=_fbLabel(p);
  // No admin session behind this change (it ended while the page stayed open): lock scoring
  // again and open the PIN pad, so the next try goes through.
  if(!laGet(LA_SCOPE)){ _scoreUnlocked=false; try{ _scoreGate(); toast('Not saved. Enter the admin PIN, then save again.'); }catch(e){} return; }
  try{ toast('Could not '+verb+(lbl?' '+lbl:'')+'. Try again.'); }catch(e){}
}
// Resolve true only on a server-acknowledged write, false on any failure. The
// promise previously resolved undefined either way, so a caller could not tell a
// landed write from a failed one, which is what the archive verify-before-delete
// and the schedule lock both need to know. Same contract as 4v4.
//
// The rejection is reported and swallowed so the existing fire-and-forget call
// sites do not become unhandled rejections. Callers that need the outcome await
// and check. No connection means no write, so that resolves false.
function fbSet(p,v){
  if(!db) return Promise.resolve(false);
  return CSLeaguePass.run('league', function(){ return db.ref(DB_ROOT+'/'+p).set(v); }).then(function(){ return true; })
    .catch(function(err){ _fbWriteFailed('save',p,err); return false; });
}
function fbDel(p){
  if(!db) return Promise.resolve(false);
  return CSLeaguePass.run('league', function(){ return db.ref(DB_ROOT+'/'+p).remove(); }).then(function(){ return true; })
    .catch(function(err){ _fbWriteFailed('delete',p,err); return false; });
}
function gP(id){return (D[SIDE].players||{})[id]||null;}
function pN(id){const p=gP(id);return p?p.name:'?';}
// Display a value taken from a stored result slot. Slots hold roster ids, but two
// legacy results still hold a bare sub name written by an older build, so show that
// string rather than a bare question mark. Nothing here writes, it only renders.
function pNR(v){const p=gP(v);return p?p.name:(typeof v==='string'&&v.trim()?v:'?');}
// A court override marks a slot as "a sub played here". Older builds stored the
// string '__SUB__'; current code stores true. Accept both so a page left open across
// a deploy keeps working.
function isSubMark(v){return v===true||v==='__SUB__';}
// Players who marked themselves out for a week (written by the worker, never by a page).
function weekOut(wid){ const w=((D[SIDE]||{}).weeks||{})[wid]; return (w&&w.out&&typeof w.out==='object')?w.out:{}; }
// Sub marks for one court: the week's out list, then this device's own marks on top. A
// device mark is an explicit true or false, so a scorer can clear a pre-mark when the
// player turns up after all.
function courtSubsFor(wid, round, idx){
  const own=(window._courtSubs&&window._courtSubs[wid+':'+round+':'+idx])||{};
  const out=weekOut(wid), m={};
  Object.keys(out).forEach(pid=>{ if(out[pid]) m[pid]=true; });
  Object.keys(own).forEach(pid=>{ m[pid]=own[pid]===false?false:isSubMark(own[pid]); });
  return m;
}
function closeModal(id){$(id).classList.remove('on');}

// ─── WEEK LOCK ───
// A week locks itself the first time a score is recorded on it, and a locked week
// refuses regeneration and clearing until it is explicitly unlocked. Results carry a
// weekId, round and court, so replacing the rounds under a scored week leaves those
// scores pointing at matchups that no longer exist, with no way to match them back up.
//
// side is an explicit parameter on every helper so a caller that has pinned its side
// can pass it rather than reading the global again.
function isWeekLocked(wid, side){
  const w = ((D[side || SIDE] || {}).weeks || {})[wid];
  return !!(w && w.locked === true);
}
function weekResultCount(wid, side){
  return Object.values((D[side || SIDE] || {}).results || {}).filter(r => r && r.weekId === wid).length;
}
function weekNumOf(wid, side){
  const w = ((D[side || SIDE] || {}).weeks || {})[wid];
  return (w && w.weekNum != null) ? w.weekNum : '?';
}
// One refusal shared by every path that would rewrite or remove a locked week's rounds.
// Returns true when the week is locked and the caller must stop. A visible message and
// a return, never a confirm: a locked week is not a question.
function _refuseLockedWeek(wid, action, side){
  if(!isWeekLocked(wid, side)) return false;
  const n = weekResultCount(wid, side);
  const wn = weekNumOf(wid, side);
  alert('Week ' + wn + ' is locked because ' + n + ' result' + (n === 1 ? ' has' : 's have')
    + ' been recorded on it.\n\nA locked week cannot be ' + action
    + ', so those scores stay matched to the rounds they were played on.\n\n'
    + 'Unlock the week first if you really mean to replace those matchups.');
  toast('Week ' + wn + ' is locked');
  return true;
}
// Locks the week the first time a result lands on it, so a director never has to
// remember to do it. Deliberately does NOT patch D optimistically. If the write fails
// the week is genuinely still unlocked, and painting it as locked would be worse than
// painting it unlocked, so the failure is reported and the listener brings the truth
// back on success.
async function _autoLockWeek(wid, side){
  if(!wid || isWeekLocked(wid, side)) return;
  const ok = await fbSet((side || SIDE) + '/weeks/' + wid + '/locked', true);
  if(!ok){
    alert('The score was saved, but this week could not be locked.\n\n'
      + 'That means regenerating or clearing the schedule could still replace the rounds these scores were played on. '
      + 'Check your connection, then record another score or reload to lock it.');
    return;
  }
  loadWeekDetail();
}
function promptUnlockWeek(wid){
  if(!wid){ toast('Select a week first'); return; }
  if(!isWeekLocked(wid)){ toast('That week is not locked'); return; }
  _pendingUnlockWid = wid;
  _pinAction = 'unlockweek';
  _pinEntry = '';
  updatePinDots();
  $('pin-error').textContent = '';
  $('pin-modal-title').textContent = 'Admin PIN: Unlock Week';
  $('pin-modal').classList.add('on');
}
// The only way back to a regenerable week. Names the exact number of results that
// regenerating would decouple, the way the 4v4 unlock names its count.
async function doUnlockWeek(){
  const wid = _pendingUnlockWid;
  _pendingUnlockWid = null;
  if(!wid) return;
  const side = SIDE;
  if(!isWeekLocked(wid, side)){ toast('That week is not locked'); return; }
  const n = weekResultCount(wid, side);
  const wn = weekNumOf(wid, side);
  if(!confirm('Unlock week ' + wn + '?\n\n'
    + 'Unlocking allows this week to be regenerated or cleared, which replaces every matchup.\n\n'
    + 'This week has ' + n + ' recorded result' + (n === 1 ? '' : 's') + '. '
    + (n === 1 ? 'It stays' : 'They stay') + ' saved and still ' + (n === 1 ? 'counts' : 'count')
    + ' in the standings, but ' + (n === 1 ? 'it' : 'they') + ' will no longer match the rounds shown, '
    + 'and there is no way to match ' + (n === 1 ? 'it' : 'them') + ' back up.\n\n'
    + 'Click OK to unlock, or Cancel to leave it locked.')) return;
  const ok = await fbSet(side + '/weeks/' + wid + '/locked', false);
  if(!ok){
    alert('The week could not be unlocked, so it stays locked and your schedule is unchanged.\n\nCheck your connection and try again.');
    return;
  }
  toast('Week ' + wn + ' unlocked');
  loadWeekDetail();
}


// ─── SEASON MANAGEMENT ───
function promptCloseSeason(){
  const name=(D[SIDE].config.seasonName||'Season '+(new Date().getFullYear()));
  const label=prompt('Name this season before archiving (e.g. "Spring 2025"):',name);
  if(!label)return;
  _pinAction='closeseason';window._pendingSeasonLabel=label;
  _pinEntry='';updatePinDots();
  $('pin-error').textContent='';
  $('pin-modal-title').textContent='Admin PIN';
  $('pin-modal').classList.add('on');
}

// Firebase forbids . # $ / [ ] in a key. They become spaces rather than underscores,
// and the result is whitespace collapsed, trimmed and capped. Ported from the 4v4
// build so the two apps sanitize a season name identically.
function sanitizeSeasonLabel(s){
  return String(s == null ? '' : s)
    .replace(/[.#$/[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}
// Child count and key list that tolerate Firebase returning a numerically keyed node
// as an array. Used by the verifier so a legitimate array or object shift is not read
// as data loss.
function _childKeys(v){
  if(v == null) return [];
  if(Array.isArray(v)) return v.map((x,i) => x == null ? null : String(i)).filter(x => x !== null);
  if(typeof v !== 'object') return [];
  return Object.keys(v);
}
function _childCount(v){ return _childKeys(v).length; }

// Compares what came back from Firebase against what we sent. Returns null when the
// snapshot is sound, or a plain sentence naming the first problem found. Deliberately
// key based rather than a deep JSON compare: Firebase drops empty objects and may
// return numeric-keyed maps as arrays, either of which would fail a naive equality
// check and block a perfectly good archive.
//
// players is verified here as well as weeks and results. That is the one place this
// differs from the 4v4 verifier, and it differs because KotB clears the roster on
// close and 4v4 does not, so the roster is data this archive is responsible for.
// Contact details never go into an archive: archives are world readable, while emails and
// phones live privately with the worker. Each record keeps its name, id and stats; any
// field whose name contains "email" or "phone" (any case) is dropped, at any depth.
const ARCHIVE_CONTACT_RE = /e-?mail|phone/i;
function archiveSafe(v){
  if(Array.isArray(v)) return v.map(archiveSafe);
  if(!v || typeof v !== 'object') return v;
  const out = {};
  Object.keys(v).forEach(function(k){ if(!ARCHIVE_CONTACT_RE.test(k)) out[k] = archiveSafe(v[k]); });
  return out;
}
// A map of records (players or teams by id): the ids stay, each record is made archive safe.
function archiveSafeRecords(recs){
  const out = {};
  if(!recs || typeof recs !== 'object') return out;
  Object.keys(recs).forEach(function(id){ out[id] = archiveSafe(recs[id]); });
  return out;
}
function verifyArchiveSnapshot(back, snap){
  if(!back) return 'the archive came back empty';
  if(back.label !== snap.label) return 'the season name did not match';
  if(back.side !== snap.side) return 'the side did not match';
  const parts = ['players','weeks','results'];
  for(let i=0;i<parts.length;i++){
    const p = parts[i];
    const want = _childKeys(snap[p]).slice().sort();
    const got  = _childKeys(back[p]).slice().sort();
    if(want.length !== got.length){
      return want.length + ' ' + p + ' were sent but ' + got.length + ' read back';
    }
    for(let j=0;j<want.length;j++){
      if(want[j] !== got[j]) return 'a ' + p + ' entry did not match (' + want[j] + ')';
    }
  }
  if(_childCount(snap.config) > 0 && _childCount(back.config) === 0) return 'the settings did not read back';
  return null;
}

// The PIN dispatch calls doCloseSeason without awaiting it, so nothing else prevents
// two overlapping runs.
let _closeSeasonInProgress = false;

// Snapshot the pinned side's season under archive/{label}/{side}, VERIFY that snapshot
// reads back, and only then clear the live season. Nothing is deleted unless the
// archive is confirmed present, which is the whole point of the function.
async function doCloseSeason(){
  const raw = window._pendingSeasonLabel;
  // Consumed once, so a run that stops early leaves no stale label behind for the next
  // PIN entry to pick up.
  window._pendingSeasonLabel = null;
  if(!raw) return;
  if(_closeSeasonInProgress){ toast('An archive is already running'); return; }
  if(!db){ alert('Not connected, so nothing was changed.\n\nCheck your connection and try again.'); return; }

  // Pin the side for the whole run. SIDE is a global that the header toggle reassigns,
  // and archiving one side while deleting the other is the worst outcome available
  // here. Every path below uses this local, never SIDE.
  const side = SIDE;
  const sideLabel = side === 'kings' ? 'Kings' : 'Queens';

  // Freeze the four values BEFORE the first await. The Firebase listener reassigns
  // D[side].players and friends wholesale on every remote change, so holding only a
  // reference to D[side] would let the payload drift out from under the counts. The
  // listener replaces these objects rather than mutating them, so the references
  // captured here stay the season as it was at this moment.
  const S = D[side] || {};
  const srcConfig  = S.config  || {};
  const srcPlayers = S.players || {};
  const srcWeeks   = S.weeks   || {};
  const srcResults = S.results || {};
  const nPlayers = _childCount(srcPlayers);
  const nWeeks   = _childCount(srcWeeks);
  const nResults = _childCount(srcResults);
  if(nPlayers === 0 && nWeeks === 0 && nResults === 0){
    alert('There is nothing to archive on the ' + sideLabel + ' side.\n\nNo players, weeks, or results are recorded, so nothing was changed.');
    return;
  }

  const label = sanitizeSeasonLabel(raw);
  if(!label){ alert('A season name is required, so nothing was changed.'); return; }
  const archPath = 'archive/' + label + '/' + side;

  // label, side, archivedAt and counts live INSIDE the side node on purpose.
  // renderArchives enumerates Object.keys(archive) to list seasons, so a metadata
  // sibling at the label level would render as a phantom season row.
  const snap = {
    label: label,
    side: side,
    archivedAt: Date.now(),
    counts: { players: nPlayers, weeks: nWeeks, results: nResults },
    config:  srcConfig,
    players: archiveSafeRecords(srcPlayers),
    weeks:   srcWeeks,
    results: srcResults
  };

  // Refuse to silently overwrite a previous archive. This probes the SIDE leaf, not
  // the label. Both sides legitimately archive under the same season name, so a label
  // level check would false positive the moment the other side had been archived.
  let existing = null;
  try{
    existing = (await db.ref(DB_ROOT + '/' + archPath).once('value')).val();
  }catch(e){
    console.error('archive: existing check failed', e);
    alert('Could not read the existing archives, so nothing was changed.\n\nCheck your connection and try again.');
    return;
  }
  if(existing){
    if(!confirm('A ' + sideLabel + ' archive named "' + label + '" already exists.\n\nClick OK to replace it, or Cancel to pick another name.')) return;
  }

  const summary = nPlayers + ' player' + (nPlayers===1?'':'s') + ', '
                + nWeeks + ' week' + (nWeeks===1?'':'s') + ', '
                + nResults + ' recorded result' + (nResults===1?'':'s');
  if(!confirm('Archive the ' + sideLabel + ' season as "' + label + '"?\n\nThis saves ' + summary
    + ', then clears the roster, the weeks, and the results so a new season can start.\n\n'
    + 'The archive is verified before anything is deleted. Your courts, night, and win score are kept. '
    + 'The other side is not touched.\n\nClick OK to archive, or Cancel to stop.')) return;

  _closeSeasonInProgress = true;
  try{
    // (a) Write the full snapshot.
    toast('Saving the archive...');
    const wrote = await fbSet(archPath, snap);
    if(!wrote){
      alert('The archive could not be saved, so nothing was deleted.\n\nYour season is exactly as it was. Check your connection and try again.');
      return;
    }

    // (b) Read it back and verify BEFORE deleting anything.
    toast('Verifying the archive...');
    let back = null;
    try{
      back = (await db.ref(DB_ROOT + '/' + archPath).once('value')).val();
    }catch(e){
      console.error('archive: verification read failed', e);
      alert('The archive was saved but could not be read back to verify it, so nothing was deleted.\n\nYour season is exactly as it was. Try again in a moment.');
      return;
    }
    const problem = verifyArchiveSnapshot(back, snap);
    if(problem){
      console.error('archive: verification failed:', problem, {sent: snap, back: back});
      alert('The archive did not verify: ' + problem + '.\n\nNothing was deleted and your season is exactly as it was. Try again, and if it keeps failing take your own copy of the season before doing anything else.');
      return;
    }

    // (c) Verified. Now clear the live season, one node at a time so a partial failure
    // is reported rather than assumed.
    toast('Archive verified. Clearing the season...');
    const failed = [];
    const nodes = ['weeks','results','players'];
    for(let i=0;i<nodes.length;i++){
      const ok = await fbDel(side + '/' + nodes[i]);
      if(!ok) failed.push(nodes[i]);
    }
    // Config is reduced, not deleted, so the court list, night and win score carry into
    // the new season. Existing intended behavior, now with a checked outcome and reading
    // from the same frozen config that was archived.
    const cfgOk = await fbSet(side + '/config', {
      courts: srcConfig.courts || 2,
      dayOfWeek: srcConfig.dayOfWeek ?? 1,
      winScore: srcConfig.winScore || 15
    });
    if(!cfgOk) failed.push('settings');
    const _cpu=_ksCourtPlanArchiveUpdates(D.courtPlan);
    if(_cpu){
      const cpOk=await fbUpdate(_cpu);
      if(!cpOk) failed.push('court plan');
    }

    if(failed.length){
      alert('The ' + sideLabel + ' season was archived and verified as "' + label + '".\n\n'
        + 'But these did not clear: ' + failed.join(', ') + '.\n\n'
        + 'Nothing was lost, the archive holds a full copy. Run Close & Archive Season again with the same name to finish clearing.');
    }else{
      toast('Season "' + label + '" archived. Set a new start date to begin.');
    }
  }catch(err){
    console.error('archive: unexpected failure', err);
    alert('Something went wrong while archiving.\n\nNothing is deleted until the archive has been read back and verified, so if that had not happened yet your season is exactly as it was.');
  }finally{
    _closeSeasonInProgress = false;
    renderPlannerCfg();
    renderArchives();
  }
}

function renderArchives(){
  const cont=$('archive-list');
  if(!cont)return;
  if(!db){cont.innerHTML='<p style="color:var(--gray);font-size:13px;">Not connected.</p>';return;}
  cont.innerHTML='<p style="font-size:13px;color:var(--gray);">Loading…</p>';
  db.ref(DB_ROOT+'/archive').once('value',snap=>{
    const arch=snap.val()||{};
    const seasons=Object.keys(arch).sort().reverse();
    if(!seasons.length){cont.innerHTML='<p style="font-size:13px;color:var(--gray);">No archived seasons yet.</p>';return;}
    cont.innerHTML=seasons.map(name=>{
      const sd=arch[name][SIDE]||{};
      const players=Object.values(sd.players||{}).filter(p=>p&&p.name);
      const results=Object.values(sd.results||{});
      const wins=results.filter(r=>r.s1>r.s2).length;
      const label=name.replace(/_/g,' ');
      return `<div style="padding:12px 0;border-bottom:1px solid var(--sand-border);">
        <div style="font-weight:700;font-size:14px;">${esc(label)}</div>
        <div style="font-size:12px;color:var(--gray);margin-top:2px;">${players.length} players · ${results.length} games played</div>
        <button class="btn btn-g btn-sm" style="margin-top:8px;" onclick="viewArchiveSeason('${escAttr(name)}')">📊 View Standings</button>
      </div>`;
    }).join('');
  });
}

function viewArchiveSeason(name){
  if(!db)return;
  db.ref(DB_ROOT+'/archive/'+name+'/'+SIDE).once('value',snap=>{
    const sd=snap.val()||{};
    const players=Object.values(sd.players||{}).filter(p=>p&&p.name);
    const results=Object.values(sd.results||{});
    const stats={};
    players.forEach(p=>{stats[p.id]={name:p.name,gp:0,w:0,l:0,pf:0,pa:0};});
    results.forEach(r=>{
      const process=(team,sf,sa)=>(team||[]).forEach(pid=>{
        if(!stats[pid])stats[pid]={name:pid,gp:0,w:0,l:0,pf:0,pa:0};
        stats[pid].gp++;stats[pid].pf+=sf;stats[pid].pa+=sa;
        sf>sa?stats[pid].w++:stats[pid].l++;
      });
      process(r.t1,r.s1,r.s2);process(r.t2,r.s2,r.s1);
    });
    const rows=Object.values(stats).filter(p=>p.gp>0)
      .sort((a,b)=>(b.w-b.l)-(a.w-a.l)||(b.pf-b.pa)-(a.pf-a.pa))
      .map((p,i)=>`<tr><td>${i+1}</td><td style="font-weight:700;">${p.name}</td><td>${p.gp}</td><td>${p.w}</td><td>${p.l}</td><td style="font-weight:700;color:${p.pf-p.pa>=0?'var(--win)':'var(--loss)'};">${p.pf-p.pa>=0?'+':''}${p.pf-p.pa}</td></tr>`).join('');
    const label=name.replace(/_/g,' ');
    const overlay=document.createElement('div');
    overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:9000;display:flex;align-items:center;justify-content:center;padding:16px;';
    overlay.innerHTML=`<div style="background:#fff;border-radius:12px;padding:20px;max-width:420px;width:100%;max-height:85vh;overflow-y:auto;">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
        <div style="font-family:'Bebas Neue',sans-serif;font-size:20px;letter-spacing:1px;">${label}</div>
        <button onclick="this.closest('div[style]').remove()" style="background:none;border:none;font-size:20px;cursor:pointer;">✕</button>
      </div>
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead><tr style="font-size:11px;color:var(--gray);border-bottom:2px solid #eee;">
          <th style="text-align:left;padding:6px 4px;">#</th>
          <th style="text-align:left;padding:6px 4px;">Player</th>
          <th style="padding:6px 4px;">GP</th><th style="padding:6px 4px;">W</th><th style="padding:6px 4px;">L</th>
          <th style="padding:6px 4px;">+/-</th>
        </tr></thead>
        <tbody>${rows||'<tr><td colspan="6" style="text-align:center;color:#aaa;padding:16px;">No results recorded</td></tr>'}</tbody>
      </table>
    </div>`;
    document.body.appendChild(overlay);
  });
}

// ─── FIREBASE INIT ───
function initFB(){
  try{
    if(!firebase.apps.length) firebase.initializeApp(FB_CFG);
    db = firebase.database();
    setSS(true);
    db.ref(DB_ROOT).on('value', snap=>{
      const v=snap.val()||{};
      ['kings','queens'].forEach(s=>{
        const sv=v[s]||{};
        D[s].config  = sv.config||{};
        D[s].players = sv.players||{};
        D[s].weeks   = sv.weeks||{};
        if(_pendingRoundsUpdate&&_pendingRoundsUpdate.side===s&&Date.now()-_pendingRoundsUpdate.ts<8000){
          if(D[s].weeks[_pendingRoundsUpdate.weekId]) D[s].weeks[_pendingRoundsUpdate.weekId].rounds=_pendingRoundsUpdate.rounds;
        }
        D[s].results = sv.results||{};
      });
      D.courtPlan = v.court_plan||null;
      // Skip the full re-render when only unmapped nodes (e.g. <side>/messages) changed.
      // Fingerprint the MAPPED children AFTER mapping + the _pendingRoundsUpdate patch so
      // the optimistic-rounds render is never masked. First fire: _mainFP is null -> renders.
      const fp = JSON.stringify([
        D.kings.config,  D.kings.players,  D.kings.weeks,  D.kings.results,
        D.queens.config, D.queens.players, D.queens.weeks, D.queens.results,
        D.courtPlan
      ]);
      if(fp === _mainFP) return;
      _mainFP = fp;
      refreshAll();
    }, e=>{console.error(e);setSS(false);});
    db.ref('tally_kotb_pickup/ratings').on('value', snap=>{
      D.ratings = snap.val()||{};
      if(tab==='ratings') refreshTab('ratings');
    }, e=>console.warn('ratings read failed', e));
    db.ref('.info/connected').on('value',s=>setSS(s.val()===true));
    // League Chat login: read/post require a CourtSense player login. autoShowLogin
    // false keeps the league app usable without login; the board gates itself.
    if(window.CourtSenseAuth){
      // Kept so the weather poll card can wait for sign-in to settle before it asks.
      _authReady = Promise.resolve(CourtSenseAuth.init({
        firebaseDb: db,
        rosterPath: 'tally_kotb_pickup/players',
        autoShowLogin: false,
        onLogin: lcOnLogin,
        onLogout: lcOnLogout
      })).catch(function(){});
    }
  }catch(e){console.error(e);setSS(false);}
}
function setSS(on){
  const d=$('sync');
  d.className='sync '+(on?'on':'off');
  d.title=on?'Connected':'Offline';
}
function openProfile(){
  if(window.Identity) Identity.openProfile({ db });
  else toast('Profile module not loaded yet, refresh the page');
}

// ─── SIDE / TAB ───
function switchSide(s){
  SIDE=s;
  document.body.classList.toggle('queens',s==='queens');
  $('btn-k').classList.toggle('on',s==='kings');
  $('btn-q').classList.toggle('on',s==='queens');
  $('brand-ico').textContent=s==='kings'?'👑':'👸';
  // Board follows the active side: re-point its scoped listener and retitle to the new side.
  if(_lcOpen){ lcAttach(); $('lc-title').textContent=lcSideLabel()+' League Chat'; }
  refreshAll();
}

function initTabs(){
  document.querySelectorAll('.tab').forEach(t=>{
    t.addEventListener('click',()=>{
      const dest=t.dataset.tab;
      if(dest==='planner'){
        _pinAction='planner';_pinEntry='';updatePinDots();
        $('pin-error').textContent='';
        $('pin-modal-title').textContent='Admin PIN';
        $('pin-modal').classList.add('on');
        // store the tab element for after PIN
        window._pendingTab=t;
        return;
      }
      document.querySelectorAll('.tab').forEach(x=>x.classList.remove('on'));
      document.querySelectorAll('.pane').forEach(x=>x.classList.remove('on'));
      t.classList.add('on');
      tab=t.dataset.tab;
      $('pane-'+tab).classList.add('on');
      refreshTab(tab);
    });
  });
  document.querySelectorAll('#stbl th[data-sort]').forEach(th=>{
    th.style.cursor='pointer';
    th.addEventListener('click',()=>{
      if(sortK.key===th.dataset.sort){sortK.dir=sortK.dir==='asc'?'desc':'asc';}
      else{sortK={key:th.dataset.sort,dir:'desc'};}
      renderStandings();
    });
  });
  document.querySelectorAll('#rtbl th[data-rsort]').forEach(th=>{
    th.style.cursor='pointer';
    th.addEventListener('click',()=>{
      if(ratingSort.key===th.dataset.rsort){ratingSort.dir=ratingSort.dir==='asc'?'desc':'asc';}
      else{ratingSort={key:th.dataset.rsort,dir:'desc'};}
      renderRatings();
    });
  });
  // Deep link support: /kotb/#ratings opens that tab on load. Planner is excluded
  // on purpose, it sits behind the Admin PIN and a hash must not bypass that gate.
  const hashTab=(location.hash||'').replace('#','');
  if(hashTab&&hashTab!=='planner'){
    const ht=document.querySelector('.tab[data-tab="'+hashTab+'"]');
    const hp=$('pane-'+hashTab);
    if(ht&&hp){
      document.querySelectorAll('.tab').forEach(x=>x.classList.remove('on'));
      document.querySelectorAll('.pane').forEach(x=>x.classList.remove('on'));
      ht.classList.add('on');
      hp.classList.add('on');
      tab=hashTab;
    }
  }
  $('cfg-start').value=td();
}

function refreshAll(){fillWeekSels();refreshTab(tab);}
function refreshTab(t){
  if(t==='standings'){ renderStandings(); pcMaybeLoad(); ocMaybeLoad(); }
  else if(t==='planner'){renderRoster();renderPlannerCfg();loadWeekDetail();renderArchives();renderLinkAccounts();renderLeagueSettings();renderPollAdmin();}
  else if(t==='score'){fillWeekSels();renderScoreAbsencePanel();renderWeekActions();renderRoundPills();renderLiveCourts();ocMaybeLoad();}
  else if(t==='ratings'){renderRatings();renderRatingsHeader();}
}

// ─── STATS ───
function calcStats(pid){
  let gp=0,w=0,l=0,pf=0,pa=0;
  Object.values(D[SIDE].results||{}).forEach(r=>{
    const in1=(r.t1||[]).includes(pid),in2=(r.t2||[]).includes(pid);
    if(!in1&&!in2)return;
    // Skip if this player was flagged as a sub for this game
    if(r.subSlots&&r.subSlots.includes(pid))return;
    gp++;const ms=in1?r.s1:r.s2,os=in1?r.s2:r.s1;
    pf+=ms;pa+=os;ms>os?w++:l++;
  });
  return{gp,w,l,pct:gp>0?Math.round(w/gp*100)+'%':'N/A',pf,pa,diff:pf-pa};
}

function partnerHistory(pid){
  const ph={};
  Object.values(D[SIDE].results||{}).forEach(r=>{
    let team=null;
    if((r.t1||[]).includes(pid))team=r.t1;
    else if((r.t2||[]).includes(pid))team=r.t2;
    if(!team)return;
    const partner=team.find(p=>p!==pid);
    if(!partner)return;
    if(!ph[partner])ph[partner]={gp:0,w:0,l:0,pf:0,pa:0};
    const ms=(r.t1||[]).includes(pid)?r.s1:r.s2,os=(r.t1||[]).includes(pid)?r.s2:r.s1;
    ph[partner].gp++;ph[partner].pf+=ms;ph[partner].pa+=os;ms>os?ph[partner].w++:ph[partner].l++;
  });
  return ph;
}

// ─── STANDINGS ───
function renderStandings(){
  const players=Object.values(D[SIDE].players||{}).filter(p=>p&&p.name);
  if(!players.length){
    $('sbody').innerHTML=`<tr><td colspan="7" style="text-align:center;padding:28px;color:var(--gray);">No players yet. Add some in the Roster tab.</td></tr>`;
    return;
  }
  let rows=players.map(p=>({p,s:calcStats(p.id)}));
  rows.sort((a,b)=>{
    const k=sortK.key;
    let va=k==='name'?a.p.name:k==='pct'?parseFloat(a.s.pct)||0:a.s[k]||0;
    let vb=k==='name'?b.p.name:k==='pct'?parseFloat(b.s.pct)||0:b.s[k]||0;
    if(typeof va==='string')return sortK.dir==='asc'?va.localeCompare(vb):vb.localeCompare(va);
    return sortK.dir==='asc'?va-vb:vb-va;
  });
  const rc=['r1','r2','r3'];
  $('sbody').innerHTML=rows.map(({p,s},i)=>`
    <tr onclick="showPH('${p.id}')" style="cursor:pointer;">
      <td style="padding-left:14px;"><span class="rnk ${rc[i]||''}">${i+1}</span></td>
      <td class="pname">${p.name}</td>
      <td class="gp">${s.gp}</td>
      <td class="win">${s.w}</td>
      <td class="loss">${s.l}</td>
      <td style="font-size:12px;">${s.pct}</td>
      <td class="${pmc(s.diff)}">${s.gp>0?pm(s.diff):'N/A'}</td>
    </tr>`).join('');

  document.querySelectorAll('#stbl th[data-sort]').forEach(th=>{
    const isSorted=th.dataset.sort===sortK.key;
    th.classList.toggle('sorted',isSorted);
    const labels={pct:'Win%',diff:'+/-'};
    th.textContent=(labels[th.dataset.sort]||th.dataset.sort)+(isSorted?(sortK.dir==='asc'?' ▲':' ▼'):'');
  });
}

function showPH(pid){
  const player=gP(pid);if(!player)return;
  showPlayerRatingDetail(player.name);
}

function showPlayerRatingDetail(name){
  if(!name) return;
  const k = window.Ratings ? Ratings.nameKey(name) : '';
  // No fabricated record. A player with no rating row reads as null here, and
  // an unrated player never has a rating or an RD rendered.
  const rec = (D.ratings||{})[k] || null;
  const rated = Ratings.isRated(rec);
  const toGo = Ratings.gamesUntilRated(rec);
  const rating = rec && rec.rating != null ? rec.rating : null;
  const rd = rec && rec.rd != null ? rec.rd : null;
  const gp = (rec && rec.gamesPlayed) || 0;
  const peak = rec && rec.peakRating != null ? rec.peakRating : rating;
  const history = rec && rec.history ? Object.values(rec.history) : [];
  history.sort((a,b)=>(b.timestamp||0)-(a.timestamp||0));
  // A history entry is a game only when it carries a boolean won. Rating
  // history also holds non-game events, specifically a verification raise where
  // an admin lifts a stale rating to match an external number. Those have no
  // won, no partner, no opponents and no score, and every count below either
  // derives losses by subtraction or labels itself in games, so they have to be
  // filtered out here rather than guarded against one site at a time.
  const games = history.filter(h => h && typeof h.won === 'boolean');
  const wins = games.filter(h=>h.won).length;
  const losses = games.length - wins;

  const partnerAgg = {};
  history.forEach(h=>{
    const pn = h.partner; if(!pn) return;
    if(!partnerAgg[pn]) partnerAgg[pn] = { gp:0, w:0, l:0, pf:0, pa:0 };
    partnerAgg[pn].gp++;
    partnerAgg[pn].pf += (h.score||0);
    partnerAgg[pn].pa += (h.opponentScore||0);
    if(h.won) partnerAgg[pn].w++; else partnerAgg[pn].l++;
  });
  const partnerRows = Object.entries(partnerAgg).sort((a,b)=>b[1].gp-a[1].gp || (b[1].w-b[1].l)-(a[1].w-a[1].l));

  // The display gate applies to opponents too. An opponent with no record, or
  // one under the games threshold, has no number to show, so they cannot anchor
  // a highlight. Returns null rather than an invented 1500. Games where no
  // opponent has a shown rating are skipped below instead of being ranked
  // against a number nobody earned.
  function ratingOf(nm){
    const kk = Ratings.nameKey(nm);
    const rec = (D.ratings||{})[kk] || null;
    return Ratings.isRated(rec) ? rec.rating : null;
  }
  let bestWin = null, worstLoss = null;
  history.forEach(h=>{
    const opps = [h.opponent1, h.opponent2].filter(Boolean);
    if(!opps.length) return;
    // Only opponents with a shown rating can rank a highlight. Dropping the
    // nulls keeps the ordering honest: max and min are taken over real
    // ratings only, and a game with no rated opponent is not a candidate.
    const oppRatings = opps.map(ratingOf).filter(v => v != null);
    if(!oppRatings.length) return;
    const oppPeak = Math.max(...oppRatings), oppWeak = Math.min(...oppRatings);
    if(h.won && (!bestWin || oppPeak > bestWin.r)) bestWin = { r:oppPeak, opp:opps.join(' & '), score:h.score+'-'+h.opponentScore, ts:h.timestamp };
    if(!h.won && (!worstLoss || oppWeak < worstLoss.r)) worstLoss = { r:oppWeak, opp:opps.join(' & '), score:h.score+'-'+h.opponentScore, ts:h.timestamp };
  });

  const recent = games.slice(0, 20);
  const chartH = 90, chartW = 320, pad = 6;
  let chartHTML;
  if(games.length<2){
    chartHTML = `<p style="font-size:12px;color:var(--gray);text-align:center;padding:18px 0;">Need at least 2 games for a chart.</p>`;
  } else {
    const sortedAsc = games.slice().sort((a,b)=>(a.timestamp||0)-(b.timestamp||0));
    const ratings = sortedAsc.map(h=>h.ratingAfter);
    const minR = Math.min(...ratings), maxR = Math.max(...ratings);
    const span = Math.max(1, maxR - minR);
    const xStep = (chartW - pad*2) / (sortedAsc.length-1);
    const points = sortedAsc.map((h,i)=>{
      const x = pad + i*xStep;
      const y = pad + (1 - (h.ratingAfter - minR)/span) * (chartH - pad*2);
      return x.toFixed(1)+','+y.toFixed(1);
    }).join(' ');
    chartHTML = `<svg viewBox="0 0 ${chartW} ${chartH}" style="width:100%;height:${chartH}px;display:block;background:var(--sand);border-radius:8px;">
      <polyline fill="none" stroke="var(--primary)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" points="${points}"/>
    </svg>
    <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--gray);margin-top:4px;"><span>${Math.round(minR)}</span><span>${sortedAsc.length} games</span><span>${Math.round(maxR)}</span></div>`;
  }
  const sourceBadge = src => {
    const map = { league_kings:['KINGS','#1a3a6b'], league_queens:['QUEENS','#6b21a8'], pickup:['PICKUP','#d4a843'], league_4v4:['4V4','#0891b2'], club_tournament:['TOURNAMENT','#047857'], club_practice:['CLUB','#782f40'] };
    const v = map[src] || [src||'?', '#6b7280'];
    return `<span style="font-family:'Bebas Neue';font-size:9px;letter-spacing:1px;background:${v[1]};color:#fff;padding:2px 6px;border-radius:4px;vertical-align:middle;">${v[0]}</span>`;
  };
  const esc = s => String(s==null?'':s).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  $('ph-title').textContent = name;
  $('ph-body').innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;flex-wrap:wrap;gap:8px;">
      <div>
        ${rated
          ? `<div style="font-family:'Bebas Neue';font-size:42px;line-height:1;color:var(--primary);">${Math.round(rating)}</div>
        <div style="font-size:12px;color:var(--gray);margin-top:2px;">± ${Math.round(rd)} · ${gp} game${gp===1?'':'s'} · peak ${Math.round(peak)}</div>`
          : `<div style="font-family:'Bebas Neue';font-size:42px;line-height:1;color:var(--gray);">Unrated</div>
        <div style="font-size:12px;color:var(--gray);margin-top:2px;">${rec ? (toGo > 0 ? toGo + ' more game' + (toGo===1?'':'s') + ' to get rated' : gp + ' game' + (gp===1?'':'s')) : 'No games played yet'}</div>`}
      </div>
      <div style="text-align:right;">
        <div style="font-family:'Bebas Neue';font-size:18px;letter-spacing:1px;"><span class="win">${wins}W</span> · <span class="loss">${losses}L</span></div>
        <div style="font-size:12px;color:var(--gray);">${gp>0 ? Math.round(wins/gp*100)+'% win rate' : ''}</div>
      </div>
    </div>
    <div class="ctitle" style="margin-top:8px;"><span class="bar"></span>Rating Trend</div>
    ${chartHTML}
    <div class="ctitle" style="margin-top:18px;"><span class="bar"></span>Recent Games</div>
    ${recent.length ? `<div style="border-top:1px solid var(--sand-border);">${recent.map(h=>{
      const dStr = h.timestamp ? new Date(h.timestamp).toLocaleDateString('en-US',{month:'short',day:'numeric'}) : '';
      const partner = h.partner ? `with ${esc(h.partner)}` : 'solo';
      const opps = [h.opponent1,h.opponent2].filter(Boolean).map(esc).join(' & ') || '?';
      const change = (h.ratingChange||0);
      const sign = change>=0?'+':'';
      return `<div style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--sand-border);">
        <div style="flex:1;">
          <div style="font-size:13px;font-weight:700;">${h.won?'✓':'✕'} ${h.score||0}-${h.opponentScore||0} ${sourceBadge(h.source)}</div>
          <div style="font-size:11px;color:var(--gray);margin-top:2px;">${dStr} · ${partner} vs ${opps}</div>
        </div>
        <div style="font-family:'Bebas Neue';font-size:14px;color:${change>=0?'var(--win)':'var(--loss)'};min-width:48px;text-align:right;">${sign}${change.toFixed(1)}</div>
      </div>`;
    }).join('')}</div>` : '<p style="color:var(--gray);font-size:13px;padding:8px 0;">No rated games yet.</p>'}
    ${(bestWin || worstLoss) ? `<div class="ctitle" style="margin-top:18px;"><span class="bar"></span>Highlights</div>
    ${bestWin ? `<div style="padding:10px 0;border-bottom:1px solid var(--sand-border);font-size:13px;">
      <div style="font-size:11px;color:var(--gray);text-transform:uppercase;letter-spacing:1px;">Best Win</div>
      <div style="font-weight:700;">vs ${esc(bestWin.opp)}${bestWin.r != null ? ' (' + Math.round(bestWin.r) + ')' : ''}</div>
      <div style="font-size:12px;color:var(--gray);">${bestWin.score} on ${new Date(bestWin.ts).toLocaleDateString('en-US',{month:'short',day:'numeric'})}</div>
    </div>` : ''}
    ${worstLoss ? `<div style="padding:10px 0;border-bottom:1px solid var(--sand-border);font-size:13px;">
      <div style="font-size:11px;color:var(--gray);text-transform:uppercase;letter-spacing:1px;">Toughest Loss</div>
      <div style="font-weight:700;">vs ${esc(worstLoss.opp)}${worstLoss.r != null ? ' (' + Math.round(worstLoss.r) + ')' : ''}</div>
      <div style="font-size:12px;color:var(--gray);">${worstLoss.score} on ${new Date(worstLoss.ts).toLocaleDateString('en-US',{month:'short',day:'numeric'})}</div>
    </div>` : ''}` : ''}
    ${partnerRows.length ? `<div class="ctitle" style="margin-top:18px;"><span class="bar"></span>Partners</div>
    <table style="width:100%;border-collapse:collapse;">
      <thead><tr style="font-family:'Bebas Neue';font-size:11px;letter-spacing:1px;color:var(--gray);">
        <th style="padding:6px 0;text-align:left;">Partner</th>
        <th style="padding:6px;text-align:center;">GP</th>
        <th style="padding:6px;text-align:center;">W</th>
        <th style="padding:6px;text-align:center;">L</th>
        <th style="padding:6px;text-align:center;">+/-</th>
      </tr></thead>
      <tbody>${partnerRows.map(([nm,s])=>`
        <tr style="border-top:1px solid var(--sand-border);font-size:13px;">
          <td style="padding:10px 0;font-weight:700;">${esc(nm)}</td>
          <td style="padding:10px;text-align:center;color:var(--gray);">${s.gp}</td>
          <td style="padding:10px;text-align:center;" class="win">${s.w}</td>
          <td style="padding:10px;text-align:center;" class="loss">${s.l}</td>
          <td style="padding:10px;text-align:center;" class="${pmc(s.pf-s.pa)}">${pm(s.pf-s.pa)}</td>
        </tr>`).join('')}
      </tbody>
    </table>` : ''}
  `;
  $('ph-modal').classList.add('on');
}

// RATINGS TAB
let ratingSort = { key:'rating', dir:'desc' };
function timeAgo(ts){
  const d = Date.now() - ts;
  if(d < 60*1000) return 'just now';
  if(d < 60*60*1000) return Math.round(d/60000)+' min ago';
  if(d < 24*60*60*1000) return Math.round(d/3600000)+' hr ago';
  return Math.round(d/86400000)+' day'+(Math.round(d/86400000)===1?'':'s')+' ago';
}
function renderRatingsHeader(){
  const cont = $('ratings-header'); if(!cont) return;
  // Only rated players are listed, so the count, average and last update all come
  // from that same set. Ratings.isRated is the one rule for who is rated.
  const ratedOnly = Object.values(D.ratings||{}).filter(r=>r&&r.name&&Ratings.isRated(r));
  const total = ratedOnly.length;
  const avg = ratedOnly.length ? Math.round(ratedOnly.reduce((s,r)=>s+r.rating,0)/ratedOnly.length) : 0;
  const lastTs = ratedOnly.reduce((m,r)=>Math.max(m, r.lastUpdated||0), 0);
  const ago = lastTs ? timeAgo(lastTs) : 'never';
  cont.innerHTML = `<div class="card" style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;">
    <div style="flex:1;min-width:140px;">
      <div style="font-family:'Bebas Neue';font-size:24px;color:var(--primary);">${total}</div>
      <div style="font-size:11px;color:var(--gray);text-transform:uppercase;letter-spacing:1px;">Players Ranked</div>
    </div>
    <div style="flex:1;min-width:140px;">
      <div style="font-family:'Bebas Neue';font-size:24px;">${avg}</div>
      <div style="font-size:11px;color:var(--gray);text-transform:uppercase;letter-spacing:1px;">Avg Rating</div>
    </div>
    <div style="flex:1;min-width:140px;">
      <div style="font-size:13px;font-weight:700;">Updated ${ago}</div>
      <button class="btn btn-g btn-sm" style="margin-top:6px;" onclick="$('how-modal').classList.add('on')">ⓘ How ratings work</button>
    </div>
  </div>`;
}
function renderRatings(){
  const tbody = $('rbody'); if(!tbody) return;
  // Unrated players are not listed at all. A hidden seed number must never decide
  // where anyone sits on the public board.
  const all = Object.values(D.ratings||{}).filter(r=>r&&r.name&&Ratings.isRated(r));
  if(!all.length){
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;padding:28px;color:var(--gray);">No rated players yet. A rating shows after '+Ratings.RATED_MIN_GAMES+' rated games.</td></tr>';
    return;
  }
  const k = ratingSort.key;
  all.sort((a,b)=>{
    const va = a[k]||0, vb = b[k]||0;
    return ratingSort.dir==='asc' ? va-vb : vb-va;
  });
  const rc = ['r1','r2','r3'];
  tbody.innerHTML = all.map((r,i)=>`
    <tr onclick="showPlayerRatingDetail('${String(r.name).replace(/'/g,"\\'")}')" style="cursor:pointer;">
      <td style="padding-left:14px;"><span class="rnk ${rc[i]||''}">${i+1}</span></td>
      <td class="pname">${r.name}</td>
      <td style="font-family:'Bebas Neue';font-size:18px;color:${Ratings.isRated(r)?'var(--primary)':'var(--gray)'};">${Ratings.isRated(r)?Math.round(r.rating):'Unrated'}</td>
      <td style="font-size:12px;color:var(--gray);">${Ratings.isRated(r)?'± '+Math.round(r.rd):''}</td>
      <td class="gp">${r.gamesPlayed||0}</td>
    </tr>`).join('');
  document.querySelectorAll('#rtbl th[data-rsort]').forEach(th=>{
    const isSorted = th.dataset.rsort===ratingSort.key;
    th.classList.toggle('sorted', isSorted);
    const labels = { rating:'Rating', rd:'RD', gamesPlayed:'GP' };
    th.textContent = (labels[th.dataset.rsort]||th.dataset.rsort) + (isSorted ? (ratingSort.dir==='asc'?' ▲':' ▼') : '');
  });
}

// ─── ROSTER ───
function renderRoster(){
  const players=Object.values(D[SIDE].players||{}).filter(p=>p&&p.name).sort((a,b)=>a.name.localeCompare(b.name));
  $('pcnt').textContent=`(${players.length})`;
  if(!players.length){$('plist').innerHTML='<p style="color:var(--gray);font-size:14px;padding:16px;text-align:center;">No players yet.</p>';return;}
  $('plist').innerHTML=players.map((p,i)=>`
    <div class="pitem ${p.active===false?'off':''}">
      <span class="pnum">${i+1}</span>
      <span class="pname2">${p.name}</span>
      <div class="pacts">
        <button class="btn btn-g btn-sm" onclick="toggleActive('${p.id}')" style="font-size:11px;padding:8px 10px;">${p.active===false?'Activate':'Pause'}</button>
        <button class="btn btn-d btn-sm" onclick="removePlayer('${p.id}')">✕</button>
      </div>
    </div>`).join('');
}

function addPlayer(){
  const inp=$('new-name'),name=inp.value.trim();
  if(!name){toast('Enter a name');return;}
  // Require admin PIN to add players
  window._pendingPlayerName=name;
  _pinAction='addplayer';_pinEntry='';updatePinDots();
  $('pin-error').textContent='';
  $('pin-modal-title').textContent='Admin PIN';
  $('pin-modal').classList.add('on');
}
function _doAddPlayer(){
  const name=window._pendingPlayerName;
  if(!name)return;
  const id=gi('p');
  fbSet(SIDE+'/players/'+id,{id,name,active:true});
  $('new-name').value='';
  window._pendingPlayerName=null;
  toast(name+' added!');
}
function removePlayer(id){const p=gP(id);if(p){fbDel(SIDE+'/players/'+id);toast(p.name+' removed');}}
function toggleActive(id){const p=gP(id);if(p)fbSet(SIDE+'/players/'+id+'/active',p.active===false);}

// ─── SEASON CONFIG ───
function saveSeasonCfg(){
  const cfg={
    dayOfWeek:parseInt($('cfg-day').value),
    startDate:$('cfg-start').value,
    numWeeks:parseInt($('cfg-weeks').value)||10,
    // Stored as an explicit array of court numbers so this side does not collide
    // with the other one running the same night.
    courts:parseCourts($('cfg-courts').value),
    winScore:parseInt($('cfg-score').value)||15
  };
  // Once the league's courts are set in the Courts card, Override and Apply are the only
  // writers of courts. The box is read-only, and this save keeps the stored list as is.
  const _leagueCourts=_cpLeagueCourtsSet();
  if(_leagueCourts){
    const cur=(D[SIDE].config||{}).courts;
    if(cur!=null) cfg.courts=cur; else delete cfg.courts;
  }
  else if(!cfg.courts.length){toast('Enter at least one court number, e.g. 4 or 1, 2, 3');return;}
  if(!cfg.startDate){toast('Pick a start date');return;}
  const skipText=$('cfg-skips')?$('cfg-skips').value.trim():'';
  const skipDates=skipText?skipText.split('\n').map(x=>x.trim()).filter(x=>/^\d{4}-\d{2}-\d{2}$/.test(x)):[];
  cfg.skipDates=skipDates;
  fbSet(SIDE+'/config',cfg);
  const start=new Date(cfg.startDate+'T12:00:00');
  for(let w=0;w<cfg.numWeeks;w++){
    const d=new Date(start);d.setDate(d.getDate()+w*7);
    const ds=d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
    const wid='w'+(w+1);
    const isSk=skipDates.includes(ds);
    if(!D[SIDE].weeks[wid]) fbSet(SIDE+'/weeks/'+wid,{id:wid,weekNum:w+1,date:ds,absences:[],subs:null,rounds:null,skipped:isSk});
    else fbSet(SIDE+'/weeks/'+wid+'/skipped',isSk);
  }
  toast('Season saved!');
}

function renderPlannerCfg(){
  const c=D[SIDE].config||{};
  if(c.dayOfWeek!=null)$('cfg-day').value=c.dayOfWeek;
  if(c.startDate)$('cfg-start').value=c.startDate;
  if(c.numWeeks)$('cfg-weeks').value=c.numWeeks;
  // Always fill from configCourts so a legacy stored count shows as the court
  // numbers it has always meant (3 becomes "1, 2, 3") instead of a bare "3",
  // which in the new field would read as court 3 only. Null guarded because this
  // line is unconditional, unlike the c.X checks around it.
  const _cc=$('cfg-courts'); if(_cc)_cc.value=configCourts(c).join(', ');
  const _lc=_cpLeagueCourtsSet();
  if(_cc) _cc.readOnly=_lc;
  const _cn=$('cfg-courts-note'); if(_cn) _cn.style.display=_lc?'block':'none';
  if(c.winScore)$('cfg-score').value=c.winScore;
  if(c.skipDates&&c.skipDates.length){const el=$('cfg-skips');if(el)el.value=c.skipDates.join('\n');}
  renderCourtPlan();
}
// ─── COURTS (both sides) ───
// The Courts block at the top of Season Config. Only rendered inside the Admin tab,
// which already needs the league or master PIN, so every write here is an admin's.
function _cpLeagueCourtsSet(){return !!(D.courtPlan&&parseCourts(D.courtPlan.courts||[]).length);}
function _cpActive(side){return Object.values((D[side]&&D[side].players)||{}).filter(p=>p&&p.name&&p.active!==false).length;}
function _cpHasSchedule(){
  return ['kings','queens'].some(s=>Object.values((D[s]&&D[s].weeks)||{}).some(w=>w&&w.rounds&&(Array.isArray(w.rounds)?w.rounds.length:Object.keys(w.rounds).length)));
}
// The plan with the split in force filled in. Before the first apply the plan holds no
// split, so each side's own court list stands in for it.
function _cpStored(){
  const p=D.courtPlan||{};
  return Object.assign({},p,{
    kings:p.setAt?(p.kings||[]):configCourts(D.kings.config),
    queens:p.setAt?(p.queens||[]):configCourts(D.queens.config)
  });
}
function fbUpdate(u){
  if(!db) return Promise.resolve(false);
  return CSLeaguePass.run('league', function(){ return db.ref(DB_ROOT).update(u); }).then(function(){ return true; })
    .catch(function(err){ _fbWriteFailed('save','court plan',err); return false; });
}
let _cpBusy=false,_cpOverride=false;
function _cpWrite(kings,queens,mode,tieWinner,msg){
  if(_cpBusy) return Promise.resolve(false);
  _cpBusy=true;
  const u=_ksCourtPlanUpdates(D.courtPlan,kings,queens,mode,_cpActive('kings'),_cpActive('queens'),tieWinner);
  return fbUpdate(u).then(ok=>{ if(ok&&msg) toast(msg); return ok; }).finally(()=>{ _cpBusy=false; });
}
// Auto mode puts the fair split in force by itself, but only while neither side has a
// schedule. Returns true when it wrote.
function _cpMaybeAuto(){
  const r=_ksCourtPlan(_cpStored(),_cpActive('kings'),_cpActive('queens'),_cpHasSchedule());
  if(!r.ready||!r.autoApply||_cpBusy) return false;
  _cpWrite(r.fair.kings,r.fair.queens,'auto',r.fair.tieWinner,'Courts split fairly from the rosters');
  return true;
}
function cpSaveCourts(){
  const nums=parseCourts($('cp-courts').value).sort((a,b)=>a-b);
  if(!nums.length){toast('Enter the court numbers, e.g. 1, 2, 3, 4');return;}
  const p=D.courtPlan||{};
  const u={'court_plan/courts':nums};
  if(!p.mode) u['court_plan/mode']='auto';
  fbUpdate(u).then(ok=>{ if(ok) toast('Courts saved'); });
}
function cpApplyFair(){
  const r=_ksCourtPlan(_cpStored(),_cpActive('kings'),_cpActive('queens'),_cpHasSchedule());
  if(!r.ready) return;
  if(r.fair.tooFew){toast('Not enough courts for both sides. Use Override.');return;}
  if(_cpHasSchedule()&&!confirm('A schedule already exists.\n\nThe new split applies to both sides for nights generated from now on. Weeks already scheduled, locked or scored keep their courts until they are regenerated.\n\nApply it?')) return;
  _cpWrite(r.fair.kings,r.fair.queens,'auto',r.fair.tieWinner,'Fair split applied');
  _cpOverride=false;
}
function cpToggleOverride(){_cpOverride=!_cpOverride;renderCourtPlan();}
function cpSaveOverride(){
  const st=_cpStored(),K=_cpActive('kings'),Q=_cpActive('queens');
  const q=parseCourts($('cp-oq').value),k=parseCourts($('cp-ok').value);
  const err=_ksCourtCheck(st.courts||[],k,q,K,Q);
  if(err){toast(err);return;}
  if(_cpHasSchedule()&&!confirm('A schedule already exists.\n\nThis split applies to both sides for nights generated from now on. Weeks already scheduled, locked or scored keep their courts.\n\nSave it?')) return;
  _cpWrite(k,q,'manual',null,'Override saved. It stays until you tap Use the fair split.');
  _cpOverride=false;
}
function renderCourtPlan(){
  const el=$('cp-body'); if(!el) return;
  const inp=$('cp-courts');
  const p=D.courtPlan||{};
  if(inp&&document.activeElement!==inp) inp.value=parseCourts(p.courts||[]).join(', ');
  const K=_cpActive('kings'),Q=_cpActive('queens'),sched=_cpHasSchedule();
  const r=_ksCourtPlan(_cpStored(),K,Q,sched);
  if(!r.ready){
    el.innerHTML='<div style="font-size:13px;color:var(--gray);line-height:1.5;">Enter every court number the league plays on, for both sides. The app then splits them fairly between Kings and Queens from the active rosters.</div>';
    return;
  }
  if(_cpMaybeAuto()) return;
  const pct=x=>Math.round(x*100)+'%';
  const list=a=>a.length?a.join(', '):'none';
  const row=(label,n,courts)=>{
    const s=_ksSideNight(n,courts.length);
    const detail=!s.playable?'needs 4 players to play':!courts.length?'no court':pct(s.sitShare)+' sit each round, '+s.rounds+' rounds a night';
    return '<tr><td style="padding:4px 6px;font-weight:700;">'+label+'</td><td style="padding:4px 6px;">'+n+' players</td><td style="padding:4px 6px;">Courts '+esc(list(courts))+'</td><td style="padding:4px 6px;color:var(--gray);">'+detail+'</td></tr>';
  };
  const f=r.fair,cur=r.current;
  let h='<div style="font-size:12px;font-weight:700;color:var(--gray);margin:4px 0;">'
    +(r.mode==='manual'?'OVERRIDE IN FORCE (kept until you tap Use the fair split)':'AUTO (fair split from active rosters)')+'</div>';
  h+='<table style="width:100%;border-collapse:collapse;font-size:13px;">'+row('Queens',Q,cur.queens)+row('Kings',K,cur.kings)+'</table>';
  if(r.differs&&!f.tooFew){
    h+='<div style="font-size:13px;margin-top:10px;font-weight:700;">Fair split for these rosters</div>';
    h+='<table style="width:100%;border-collapse:collapse;font-size:13px;">'+row('Queens',Q,f.queens)+row('Kings',K,f.kings)+'</table>';
  }
  if(f.prop&&(f.prop.kings!==f.kings.length||f.prop.queens!==f.queens.length)){
    h+='<div style="font-size:12px;color:var(--gray);margin-top:6px;">By registrations alone it would be Queens '+f.prop.queens+', Kings '+f.prop.kings+'. The fair split evens out how often players sit instead.</div>';
  }
  const warn=[];
  if(f.tooFew) warn.push('Not enough courts for both sides: with '+f.courts.length+' court'+(f.courts.length===1?'':'s')+' one side cannot play. Add a court or set an override.');
  if(f.unused.length&&!f.tooFew) warn.push(K===0&&Q===0?'Add players to see the court split.':'Court'+(f.unused.length===1?' ':'s ')+f.unused.join(', ')+(f.unused.length===1?' is':' are')+' not needed: each side gets at most one court per 4 players.');
  if(K>0&&K<4) warn.push('Kings have '+K+' active player'+(K===1?'':'s')+'; 4 are needed to play.');
  if(Q>0&&Q<4) warn.push('Queens have '+Q+' active player'+(Q===1?'':'s')+'; 4 are needed to play.');
  if(warn.length) h+='<div style="background:#fef3c7;border-radius:8px;padding:8px 10px;margin-top:10px;font-size:13px;line-height:1.5;">'+warn.map(esc).join('<br>')+'</div>';
  if(sched) h+='<div style="font-size:12px;color:var(--gray);margin-top:8px;line-height:1.5;">A schedule exists, so the split no longer changes on its own. A change applies to both sides for nights generated after it; locked or scored weeks keep their courts.</div>';
  h+='<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">';
  if(r.mode==='manual'&&!f.tooFew) h+='<button class="btn btn-a btn-sm" onclick="cpApplyFair()">Use the fair split</button>';
  else if(r.differs&&!f.tooFew) h+='<button class="btn btn-a btn-sm" onclick="cpApplyFair()">Apply fair split</button>';
  h+='<button class="btn btn-g btn-sm" onclick="cpToggleOverride()">'+(_cpOverride?'Cancel override':'Override')+'</button></div>';
  if(_cpOverride){
    h+='<div class="row2" style="margin-top:10px;">'
      +'<div class="fg" style="margin:0;"><label class="lbl">Queens courts</label><input class="inp" type="text" id="cp-oq" maxlength="60" value="'+escAttr(cur.queens.join(', '))+'"></div>'
      +'<div class="fg" style="margin:0;"><label class="lbl">Kings courts</label><input class="inp" type="text" id="cp-ok" maxlength="60" value="'+escAttr(cur.kings.join(', '))+'"></div></div>'
      +'<button class="btn btn-a btn-w" style="margin-top:8px;" onclick="cpSaveOverride()">Save override</button>';
  }
  el.innerHTML=h;
}

function fillWeekSels(){
  const weeks=Object.values(D[SIDE].weeks||{}).sort((a,b)=>a.weekNum-b.weekNum);
  ['week-sel','live-sel'].forEach(selId=>{
    const sel=$(selId);if(!sel)return;
    const cur=sel.value;
    sel.innerHTML='<option value="">Select Week</option>'+weeks.map(w=>{
      const lbl=w.cancelled?' (Cancelled)':w.skipped?' (Skipped)':'';
      return`<option value="${w.id}">Week ${w.weekNum} · ${fD(w.date)}${lbl}</option>`;
    }).join('');
    if(cur)sel.value=cur;
  });
}

// ─── WEEK DETAIL ───
// Keeps the planner's regenerate button in step with the selected week's lock, so the
// refusal is visible before the click rather than after it.
function _syncGenWeekBtn(week){
  const gb=$('gen-week-btn'); if(!gb)return;
  const locked=!!(week&&week.locked===true);
  gb.disabled=locked;
  gb.textContent=locked
    ? '🔒 Week '+(week.weekNum!=null?week.weekNum:'?')+' locked, unlock to regenerate'
    : 'Regenerate one week';
  gb.style.opacity=locked?'0.55':'';
  gb.style.cursor=locked?'not-allowed':'';
}

// The planner's week selector. The planner and the score tab used to hold independent
// selections that were never synced, so a coach could score week 1 on the Score tab
// while the planner sat on week 2, then regenerate week 2 believing it was the week
// just scored. Both the lock guard and the result count read the planner's week, so
// they answered for the wrong one.
//
// Mirroring lives here rather than in loadWeekDetail because loadWeekDetail is also
// called by renders and by _autoLockWeek, and moving liveWeek from a render would
// change the scored week out from under an active session. Only a real week id
// mirrors: the blank "Select Week" option must never clear the other tab's choice.
function pickPlannerWeek(){
  const wid=$('week-sel').value;
  if(wid){
    const ls=$('live-sel');
    if(ls && ls.value!==wid) ls.value=wid;
    if(liveWeek!==wid){ liveWeek=wid; liveRound=1; }
  }
  loadWeekDetail();
}

function loadWeekDetail(){
  const wid=$('week-sel').value;
  const week=D[SIDE].weeks[wid];
  const cont=$('week-detail');
  _syncGenWeekBtn(week);
  if(!week){cont.innerHTML='';return;}
  const locked=week.locked===true;
  const nRes=weekResultCount(wid);
  const absences=week.absences||[];
  const subs=week.subs||[];
  let h=`<div style="font-size:14px;margin-bottom:10px;">
    <strong>Week ${week.weekNum}</strong> · ${fD(week.date)}`;
  const abNames=absences.map(id=>pN(id)).filter(n=>n!=='?');
  if(abNames.length) h+=`<div class="chip-grp">${abNames.map(n=>`<span class="abs-chip">📵 ${n}</span>`).join('')}</div>`;
  // Players who marked themselves out from the app, kept apart from the admin's own list.
  const outNow=week.out||{};
  const outNames=Object.keys(outNow).filter(id=>outNow[id]).map(id=>pN(id)).filter(n=>n!=='?');
  if(outNames.length) h+=`<div class="chip-grp">${outNames.map(n=>`<span class="abs-chip">Out (self): ${esc(n)}</span>`).join('')}</div>`;
  const subNames=(subs||[]).map(s=>`${s.name} ➜ ${pN(s.forPlayerId)}`);
  if(subNames.length) h+=`<div class="chip-grp">${subNames.map(n=>`<span class="abs-chip sub-chip">🔄 ${n}</span>`).join('')}</div>`;
  h+='</div>';
  if(locked){
    h+=`<div style="background:#fef3c7;border:1px solid #fcd34d;border-radius:10px;padding:10px 12px;margin-bottom:10px;font-size:12px;color:#92400e;line-height:1.5;">
      🔒 <strong>Week ${week.weekNum} is locked.</strong> ${nRes} result${nRes===1?' has':'s have'} been recorded, so this schedule cannot be regenerated or cleared. Those scores stay matched to the rounds they were played on. Unlock the week to replace the matchups.
    </div>`;
  }
  if(week.rounds&&week.rounds.length){
    week.rounds.forEach(rd=>{
      h+=`<div class="rblock"><div class="rtitle">Round ${rd.round}</div>`;
      (rd.courts||[]).forEach((c,cidx)=>{
        const t1=c.t1.map(id=>pN(id)).join(' & ');
        const t2=c.t2.map(id=>pN(id)).join(' & ');
        const hasQ=c.t1.concat(c.t2).some(id=>pN(id)==='?');
        h+=`<div class="crow" style="align-items:center;">
          <span class="cbadge">CT ${c.court}</span>
          <span style="flex:1;">${t1}</span>
          <span style="color:var(--gray);padding:0 4px;">vs</span>
          <span style="flex:1;text-align:right;">${t2}</span>
          <button onclick="promptEditCourtPlayers('${wid}',${rd.round},${cidx})" style="margin-left:8px;padding:4px 8px;font-size:11px;background:${hasQ?'var(--loss)':'var(--gray)'};color:#fff;border:none;border-radius:6px;cursor:pointer;white-space:nowrap;flex-shrink:0;">${hasQ?'⚠️ Fix':'✏️'}</button>
        </div>`;
      });
      if(rd.sitting&&rd.sitting.length) h+=`<div class="sit">Sitting: ${rd.sitting.map(id=>pN(id)).join(', ')}</div>`;
      h+=`</div>`;
    });
  } else {
    h+=`<div class="empty"><p class="etxt">No schedule yet. An admin can build it in Admin, Step 5.</p></div>`;
  }
  // Clearing is disabled and relabelled on a locked week rather than failing after the
  // tap. The unlock sits directly under it, so the way forward is where the refusal is.
  if(week.rounds&&week.rounds.length&&!locked){
    h+=`<button onclick="promptClearSchedule('${wid}')" style="margin-top:12px;width:100%;padding:10px;background:#fee2e2;color:var(--loss);border:1.5px solid #fca5a5;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">🗑 Clear Schedule</button>`;
  }else if(week.rounds&&week.rounds.length&&locked){
    h+=`<button disabled title="Unlock the week first" style="margin-top:12px;width:100%;padding:10px;background:var(--gray-lighter);color:var(--gray);border:1.5px solid #ddd;border-radius:10px;font-size:13px;font-weight:700;cursor:not-allowed;">🔒 Locked, unlock to clear</button>`;
  }
  if(locked){
    h+=`<button onclick="promptUnlockWeek('${wid}')" style="margin-top:8px;width:100%;padding:10px;background:#fff;color:#92400e;border:1.5px solid #fcd34d;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;">🔓 Unlock Week ${week.weekNum}</button>`;
  }
  cont.innerHTML=h;
}

// ─── CLEAR SCHEDULE ───
function promptClearSchedule(wid){
  // Refuse before the PIN as well as inside doClearSchedule, so a coach is never asked
  // for a PIN to authorize something that is going to be refused anyway.
  if(_refuseLockedWeek(wid,'cleared')) return;
  if(_plannerUnlocked){
    if(confirm('Clear the schedule for this week? This cannot be undone.')) doClearSchedule(wid);
    return;
  }
  _editCourtCtx = {wid, roundNum:null, courtIdx:null};
  _pinAction = 'clearschedule';
  _pinEntry = '';
  updatePinDots();
  $('pin-error').textContent = '';
  $('pin-modal-title').textContent = 'Admin PIN: Clear Schedule';
  $('pin-modal').classList.add('on');
}
function doClearSchedule(wid){
  // Checked here too, not only in promptClearSchedule. The PIN dispatch calls this
  // directly, so the prompt is not the only way in.
  if(_refuseLockedWeek(wid,'cleared')) return;
  fbDel(SIDE+'/weeks/'+wid+'/rounds');
  toast('Schedule cleared.');
  loadWeekDetail();
}

// ─── ABSENCE MODAL ───
function openAbsModal(){
  const wid=$('week-sel').value;
  if(!wid){toast('Select a week first');return;}
  const week=D[SIDE].weeks[wid];if(!week)return;
  const players=Object.values(D[SIDE].players||{}).filter(p=>p&&p.name&&p.active!==false);
  const absences=week.absences||[];
  let h=`<div style="font-size:14px;color:var(--gray);margin-bottom:14px;"><strong style="color:var(--black);">Week ${week.weekNum}</strong> · ${fD(week.date)}</div>`;
  h+=`<div style="font-family:'Bebas Neue';font-size:12px;letter-spacing:1px;color:var(--gray);margin-bottom:10px;">MARK ABSENCES, tap to flag anyone out this week</div>`;
  players.forEach(p=>{
    const isAbs=absences.includes(p.id);
    h+=`<div style="padding:12px 0;border-bottom:1px solid var(--sand-border);">
      <div style="display:flex;align-items:center;gap:12px;">
        <input type="checkbox" id="abs-${p.id}" ${isAbs?'checked':''} style="width:22px;height:22px;accent-color:var(--primary);cursor:pointer;">
        <label for="abs-${p.id}" style="flex:1;font-weight:700;font-size:15px;cursor:pointer;">${p.name}</label>
      </div>
    </div>`;
  });
  $('abs-body').innerHTML=h;
  $('abs-modal').classList.add('on');
}

function saveAbsences(){
  const wid=$('week-sel').value;
  const week=D[SIDE].weeks[wid];if(!week)return;
  const players=Object.values(D[SIDE].players||{}).filter(p=>p&&p.name&&p.active!==false);
  const absences=[];
  players.forEach(p=>{
    const cb=$('abs-'+p.id);
    if(cb&&cb.checked) absences.push(p.id);
  });
  fbSet(SIDE+'/weeks/'+wid+'/absences',absences.length?absences:null);
  // A fill-in player's name is not league data and is no longer captured anywhere.
  // Clear any name a previous build stored on this week.
  fbSet(SIDE+'/weeks/'+wid+'/subs',null);
  $('abs-modal').classList.remove('on');
  toast('Absences saved!');
  loadWeekDetail();
}

// ─── SCHEDULE GENERATION PIN PROTECTION ───
function promptGenSchedule(fromScore){
  _genFromScore = !!fromScore;
  _pinAction = 'genschedule';
  _pinEntry = '';
  updatePinDots();
  $('pin-error').textContent = '';
  $('pin-modal-title').textContent = 'Admin PIN: Generate Schedule';
  $('pin-modal').classList.add('on');
}
async function doGenScheduleAction(){
  if(_genFromScore){
    if(!liveWeek){toast('Select a week first');return;}
    const weekSel=$('week-sel');if(weekSel)weekSel.value=liveWeek;
    await genNight();
    renderWeekActions();renderRoundPills();renderLiveCourts();
  } else {
    await genNight();
  }
}

// ─── EDIT COURT PLAYERS (PLANNER) ───
function promptEditCourtPlayers(wid, roundNum, courtIdx){
  _editCourtCtx = {wid, roundNum, courtIdx};
  _pinAction = 'editcourt';
  _pinEntry = '';
  updatePinDots();
  $('pin-error').textContent = '';
  $('pin-modal-title').textContent = 'Admin PIN: Edit Court';
  $('pin-modal').classList.add('on');
}
function openEditCourtModal(){
  const {wid, roundNum, courtIdx} = _editCourtCtx;
  const week = D[SIDE].weeks[wid];
  if(!week){toast('Week not found');return;}
  const rd = (week.rounds||[]).find(r=>r.round===roundNum);
  if(!rd){toast('Round not found');return;}
  const court = rd.courts[courtIdx];
  if(!court){toast('Court not found');return;}
  const players = Object.values(D[SIDE].players||{})
    .filter(p=>p&&p.name&&p.active!==false)
    .sort((a,b)=>a.name.localeCompare(b.name));

  $('edit-court-title').textContent = `Edit Court \u2014 Round ${roundNum} Court ${court.court}`;

  let h = `<div style="font-size:13px;color:var(--gray);margin-bottom:14px;">Select the correct registered players for each slot. Changes save directly to the schedule.</div>`;

  ['Team 1','Team 2'].forEach((label,ti)=>{
    const team = ti===0 ? court.t1 : court.t2;
    h += `<div style="font-family:'Bebas Neue';font-size:13px;letter-spacing:1px;color:var(--primary);margin:14px 0 8px;">${label}</div>`;
    team.forEach((pid,pi)=>{
      const knownPlayer = players.find(p=>p.id===pid);
      const unknownBadge = knownPlayer ? '' : ` <span style="color:var(--loss);">(fix this)</span>`;
      const opts = players.map(p=>`<option value="${p.id}"${p.id===pid?' selected':''}>${p.name}</option>`).join('');
      const unknownOpt = knownPlayer ? '' : `<option value="${pid}" selected>? (unknown)</option>`;
      h += `<div style="margin-bottom:10px;">
        <label style="font-size:11px;letter-spacing:1px;color:var(--gray);display:block;margin-bottom:4px;">PLAYER ${pi+1}${unknownBadge}</label>
        <select data-team="${ti}" data-slot="${pi}" style="width:100%;padding:10px 12px;border:1.5px solid #ddd;border-radius:10px;font-size:15px;background:#fff;color:#222;">
          ${unknownOpt}${opts}
        </select>
      </div>`;
    });
  });

  if(rd.sitting&&rd.sitting.length){
    h += `<div style="font-size:12px;color:var(--gray);margin-top:10px;padding-top:10px;border-top:1px solid #eee;">Sitting this round: ${rd.sitting.map(id=>pN(id)).join(', ')}</div>`;
  }

  $('edit-court-body').innerHTML = h;
  $('edit-court-modal').classList.add('on');
}

function saveEditCourt(){
  const {wid, roundNum, courtIdx} = _editCourtCtx;
  const week = D[SIDE].weeks[wid];
  if(!week){toast('Week not found');return;}
  const rounds = JSON.parse(JSON.stringify(week.rounds||[]));
  const rdIdx = rounds.findIndex(r=>r.round===roundNum);
  if(rdIdx===-1){toast('Round not found');return;}
  const court = rounds[rdIdx].courts[courtIdx];
  $('edit-court-body').querySelectorAll('select').forEach(sel=>{
    const ti = parseInt(sel.dataset.team);
    const pi = parseInt(sel.dataset.slot);
    if(ti===0) court.t1[pi]=sel.value;
    else court.t2[pi]=sel.value;
  });
  rounds[rdIdx].courts[courtIdx] = court;
  fbSet(SIDE+'/weeks/'+wid+'/rounds', rounds);
  closeModal('edit-court-modal');
  toast('Court updated!');
  loadWeekDetail();
}

// ─── SCORE TAB SCHEDULE GENERATION ───
async function genNightFromScore(){
  if(!liveWeek){toast('Select a week first');return;}
  const weekSel=$('week-sel');if(weekSel)weekSel.value=liveWeek;
  await genNight();
  renderWeekActions();renderRoundPills();renderLiveCourts();
}

// ─── AI SCHEDULE GENERATION ───
// --- SCHEDULE HEALER ---
function healSchedule(parsed,pool,pCounts,oCounts,TARGET_GAMES){
  const validIds=pool.map(p=>p.id);
  const poolSet=new Set(validIds);

  function countGames(sched){
    const c={};validIds.forEach(id=>c[id]=0);
    sched.forEach(rd=>(rd.courts||[]).forEach(ct=>[...(ct.t1||[]),...(ct.t2||[])].forEach(id=>{if(c[id]!=null)c[id]++;})));
    return c;
  }

  function pickBest(candidates,partnerIds,oppIds,gameCounts){
    return candidates.slice().sort((a,b)=>{
      const sc=id=>(gameCounts[id]||0)*1+partnerIds.reduce((s,q)=>s+(pCounts[id]&&pCounts[id][q]!=null?pCounts[id][q]:0)*3,0)+oppIds.reduce((s,q)=>s+(oCounts[id]&&oCounts[id][q]!=null?oCounts[id][q]:0)*2,0);
      return sc(a)-sc(b);
    })[0];
  }

  // Pass 1: fix "?" / invalid / missing slots per round
  parsed.forEach(rd=>{
    const roundUsed=new Set();
    (rd.courts||[]).forEach(ct=>[...(ct.t1||[]),...(ct.t2||[])].forEach(id=>{if(poolSet.has(id)&&id!=='?')roundUsed.add(id);}));
    const sittingSet=new Set((rd.sitting||[]).filter(id=>poolSet.has(id)));
    (rd.courts||[]).forEach(ct=>{
      const fixTeam=(team,other)=>team.forEach((id,i)=>{
        if(!id||id.trim()==='?'||!poolSet.has(id)){
          let available=validIds.filter(pid=>!roundUsed.has(pid));
          // Fallback: if all court slots are full, steal from sitting list
          if(!available.length) available=[...sittingSet];
          if(!available.length)return;
          const partner=team.filter((_,j)=>j!==i&&poolSet.has(_)&&_&&_.trim()!=='?');
          const gc=countGames(parsed);
          const chosen=pickBest(available,partner,(other||[]).filter(q=>poolSet.has(q)),gc);
          if(!chosen)return;
          team[i]=chosen;roundUsed.add(chosen);sittingSet.delete(chosen);
        }
      });
      fixTeam(ct.t1,ct.t2||[]);
      fixTeam(ct.t2,ct.t1||[]);
    });
    rd.sitting=[...sittingSet];
  });

  // Pass 2: even out games played. Total slots rarely divide evenly by the
  // roster, so an exact TARGET_GAMES for everyone is often unreachable. The
  // bound is a one game spread: keep swapping the most played into the least
  // played until max and min are within one.
  for(let iter=0;iter<50;iter++){
    const counts=countGames(parsed);
    if(!validIds.length)break;
    const vals=validIds.map(id=>counts[id]||0);
    const min=Math.min.apply(null,vals),max=Math.max.apply(null,vals);
    if(max-min<=1)break;
    const under=validIds.filter(id=>(counts[id]||0)===min);
    const over=validIds.filter(id=>(counts[id]||0)===max);
    let swapped=false;
    for(const uid of under){
      for(const rd of parsed){
        if(!(rd.sitting||[]).includes(uid))continue;
        for(const ct of(rd.courts||[])){
          for(const team of[ct.t1,ct.t2]){
            for(let i=0;i<team.length;i++){
              if(over.includes(team[i])){
                const swapId=team[i];
                rd.sitting=rd.sitting.filter(s=>s!==uid);
                rd.sitting.push(swapId);
                team[i]=uid;
                swapped=true;break;
              }
            }if(swapped)break;
          }if(swapped)break;
        }if(swapped)break;
      }if(swapped)break;
    }
    if(!swapped)break;
  }
  return parsed;
}

// Pulls the first JSON array that actually parses. The model often writes prose
// before the array, and that prose can itself contain a bracket, so anchoring on
// the first '[' alone is not safe. Bounded: the response is a few KB.
function extractJsonArray(clean){
  const end=clean.lastIndexOf(']');
  if(end===-1) return null;
  for(let s=clean.indexOf('[');s!==-1&&s<end;s=clean.indexOf('[',s+1)){
    try{
      const v=JSON.parse(clean.slice(s,end+1));
      if(Array.isArray(v)) return v;
    }catch(ignored){}
  }
  return null;
}

// Renders an AI failure into the week detail panel. The ai-err class is what
// clearAiError looks for, so a stale failure can be wiped without touching a
// real schedule render.
function aiErr(msg){
  const el=$('week-detail'); if(!el) return;
  el.innerHTML='<div class="ai-err" style="color:var(--loss);font-size:13px;padding:12px;">'+esc(msg)+'<br><button onclick="genNight(true)" style="margin-top:10px;padding:8px 18px;background:var(--acc);color:#fff;border:none;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;">🔄 Retry</button></div>';
}
// Clears a previous AI failure only. A rendered schedule is left alone.
function clearAiError(){
  const el=$('week-detail');
  if(el&&el.querySelector('.ai-err')) el.innerHTML='';
}
// Neutral notice above a rendered schedule. Not an error, so no error styling.
// Called after loadWeekDetail, which rewrites the panel.
function schedNote(msg){
  const el=$('week-detail'); if(!el) return;
  const d=document.createElement('div');
  d.className='sched-note';
  d.style.cssText='font-size:12px;color:var(--gray);padding:8px 12px;';
  d.textContent=msg;
  el.insertBefore(d,el.firstChild);
}

// One night from the deterministic season generator. Sit counts start fresh
// because this is a single night, and the partner and opponent maps are copied
// so buildSeasonNight's own bookkeeping does not inflate the history counts
// that healSchedule scores against afterwards.
function buildLocalNight(pool,courtNums,pCounts,oCounts,TARGET_GAMES,weekIdx){
  const ids=pool.map(p=>p.id);
  const pC=JSON.parse(JSON.stringify(pCounts));
  const oC=JSON.parse(JSON.stringify(oCounts));
  const res=buildSeasonNight(ids,courtNums,pC,oC,{},TARGET_GAMES,weekIdx||0);
  return res?res.rounds:null;
}

// Shared tail for both schedule engines: heal, validate, save, render. The save
// shape is identical no matter which engine produced the rounds. Returns false
// if placeholder slots survive healing, so the caller can decide what to do.
function applyGeneratedRounds(wid,rounds,pool,pCounts,oCounts,TARGET_GAMES,noteMsg){
  const parsed=healSchedule(rounds,pool,pCounts,oCounts,TARGET_GAMES);
  console.log('[KotB] Post-heal slots:', parsed.flatMap(rd=>(rd.courts||[]).flatMap(ct=>[...ct.t1,...ct.t2])));
  const hasPlaceholder=parsed.some(rd=>(rd.courts||[]).some(ct=>[...(ct.t1||[]),...(ct.t2||[])].some(id=>!id||String(id).trim()==='?')));
  if(hasPlaceholder) return false;
  fbSet(SIDE+'/weeks/'+wid+'/rounds',parsed);
  // Store pending update so Firebase listener re-applies if it fires with stale data
  _pendingRoundsUpdate={side:SIDE,weekId:wid,rounds:parsed,ts:Date.now()};
  setTimeout(()=>{_pendingRoundsUpdate=null;},10000);
  // Update in-memory D immediately so Score tab renders without waiting for Firebase roundtrip
  if(D[SIDE]&&D[SIDE].weeks&&D[SIDE].weeks[wid]) D[SIDE].weeks[wid].rounds=parsed;
  toast('Schedule generated! ✓');
  loadWeekDetail();
  if(noteMsg) schedNote(noteMsg);
  return true;
}

// The AI schedule path is retired: every night, any court count, uses the built in
// engine, which scripts/check-rotation-fairness.js measures and the AI cannot be.
// The AI code below is kept but unreachable while this is false, so no schedule build
// makes a network call.
const KOTB_AI_SCHEDULE=false;
async function genNight(skipOverwriteCheck){
  clearAiError();
  const wid=$('week-sel').value;
  if(!wid){toast('Select a week first');return;}
  const week=D[SIDE].weeks[wid];if(!week)return;
  // ── Lock guard ──
  // Deliberately OUTSIDE the skipOverwriteCheck branch below. The Retry button in the
  // AI error banner calls genNight(true), so a guard placed inside that branch would
  // let Retry walk straight through it. A locked week refuses here no matter which
  // entry point called, and no matter what skipOverwriteCheck says.
  if(_refuseLockedWeek(wid,'regenerated')){ loadWeekDetail(); return; }
  // ── Overwrite guard (fix #1): warn before replacing an existing schedule ──
  if(!skipOverwriteCheck){
    const existingRounds=Array.isArray(week.rounds)?week.rounds.length:(week.rounds?Object.keys(week.rounds).length:0);
    const resultCount=Object.values(D[SIDE].results||{}).filter(r=>r&&r.weekId===wid).length;
    if(existingRounds>0){
      const msg=resultCount>0
        ? 'Heads up: this week already has a schedule and '+resultCount+' recorded result'+(resultCount===1?'':'s')+'.\n\nGenerating a new schedule will replace the current matchups. Your recorded scores stay saved, but they may no longer match the new rounds.\n\nReplace the schedule anyway?'
        : 'This week already has a schedule.\n\nGenerating a new one will replace the current matchups.\n\nReplace it?';
      if(!confirm(msg)) return;
    }
  }
  const cfg=D[SIDE].config||{};
  // courtNums is the physical court list; courts stays the count that the capacity
  // math and the single court shortcut below already depend on.
  const courtNums=configCourts(cfg);
  const courts=courtNums.length;
  const absences=getSessionAbsences();
  const allP=Object.values(D[SIDE].players||{}).filter(p=>p&&p.name&&p.active!==false);
  const present=allP.filter(p=>!absences.includes(p.id));
  // Absent players hold their spot as an anonymous Sub 1, Sub 2 placeholder. A
  // fill-in player's real name is deliberately never used here: it would become the
  // slot value, and from there it would be written into a saved result as if it were
  // a player id. The durable record of a sub is subSlots on the result.
  let subCounter=0;
  const subPlayers=absences.map(abPid=>{
    const subName='Sub '+(++subCounter);
    return {id:subName,name:subName,isSub:true,forId:abPid};
  });
  const pool=[...present,...subPlayers];
  if(pool.length<4){toast('Need at least 4 players (present + subs)');return;}

  // Partner counts + opponent counts for optimization
  const pCounts={};
  const oCounts={};
  pool.forEach(p=>{
    pCounts[p.id]={};
    oCounts[p.id]={};
    pool.forEach(q=>{if(p.id!==q.id){pCounts[p.id][q.id]=0;oCounts[p.id][q.id]=0;}});
  });
  Object.values(D[SIDE].results||{}).forEach(r=>{
    // Partners: teammates on same team
    const processTeam=team=>{if(!team||team.length<2)return;const[a,b]=team;if(pCounts[a]&&pCounts[a][b]!=null)pCounts[a][b]++;if(pCounts[b]&&pCounts[b][a]!=null)pCounts[b][a]++;};
    processTeam(r.t1);processTeam(r.t2);
    // Opponents: players on opposite teams
    const t1=r.t1||[],t2=r.t2||[];
    t1.forEach(a=>t2.forEach(b=>{
      if(oCounts[a]&&oCounts[a][b]!=null)oCounts[a][b]++;
      if(oCounts[b]&&oCounts[b][a]!=null)oCounts[b][a]++;
    }));
  });

  $('week-detail').innerHTML='<div class="ai-load"><div class="spin"></div><div>Building schedule...</div></div>';
  // Let the spinner paint before the build takes the main thread for a moment.
  await new Promise(r=>setTimeout(r,30));

  // Build short IDs (P1..PN) so the AI doesn't have to track Firebase keys
  const shortId={};   // realId -> shortId
  const shortIdRev={}; // shortId -> realId
  pool.forEach((p,i)=>{ const sid='P'+(i+1); shortId[p.id]=sid; shortIdRev[sid]=p.id; });

  const playerList=pool.map(p=>shortId[p.id]+':'+p.name+(p.isSub?' (SUB for '+pN(p.forId)+')':'')).join(', ');
  const pSummary=pool.map(p=>`${p.name}(${shortId[p.id]}) partnered with: ${Object.entries(pCounts[p.id]||{}).filter(([,c])=>c>0).map(([id,c])=>pN(id)||id+' x'+c).join(', ')||'nobody yet'}`).join('\n');
  const oSummary=pool.map(p=>`${p.name}(${shortId[p.id]}) faced: ${Object.entries(oCounts[p.id]||{}).filter(([,c])=>c>0).map(([id,c])=>pN(id)||id+' x'+c).join(', ')||'nobody yet'}`).join('\n');

  // Rounds needed so every player gets exactly 6 games
  const TARGET_GAMES=6;
  const slotsPerRound=courts*4;
  const totalRounds=pool.length<=slotsPerRound
    ? TARGET_GAMES
    : Math.ceil(pool.length*TARGET_GAMES/slotsPerRound);
  const sitPerRound=Math.max(0,pool.length-slotsPerRound);

  // Any AI failure lands here instead of dead ending. The logging at each call
  // site is untouched, so the reason is still in the console.
  const fallbackLocal=()=>{
    const local=buildLocalNight(pool,courtNums,pCounts,oCounts,TARGET_GAMES,week.weekNum);
    if(!local||!applyGeneratedRounds(wid,local,pool,pCounts,oCounts,TARGET_GAMES,'AI was unavailable, schedule generated locally.')){
      aiErr('Could not build a schedule. Check the roster and the court count.');
    }
  };

  // The built in engine handles every court count. The AI branch after this only runs
  // if KOTB_AI_SCHEDULE is turned back on, and even then never for a single court.
  if(!KOTB_AI_SCHEDULE||courts===1){
    const local=buildLocalNight(pool,courtNums,pCounts,oCounts,TARGET_GAMES,week.weekNum);
    if(!local||!applyGeneratedRounds(wid,local,pool,pCounts,oCounts,TARGET_GAMES)){
      aiErr('Could not build a schedule. Check the roster and the court count.');
    }
    return;
  }

  const prompt=`You are scheduling a King/Queen of the Beach recreational league night.

PLAYERS TONIGHT (${pool.length} players, ${courts} court${courts===1?'':'s'}, numbered ${courtsPhrase(courtNums)}):
${playerList}

PAST PARTNER HISTORY (who has played on the same team together):
${pSummary}

PAST OPPONENT HISTORY (who has played against each other):
${oSummary}

RULES:
- Each round: ${courts} court${courts===1?'':'s'} running simultaneously. Each court = 2v2 (4 players per court).
- COURT NUMBERS: this side plays on court${courts===1?'':'s'} ${courtsPhrase(courtNums)}. Use exactly ${courts===1?'that number':'those numbers'} in the "court" field, in that order, one per court in each round. Do not renumber them starting at 1.
- Active per round: ${slotsPerRound} players. Sitting out: ${sitPerRound} per round.
- Generate EXACTLY ${totalRounds} rounds.
- PRIMARY GOAL: every player plays as close to ${TARGET_GAMES} games as possible. No player may finish more than one game above or below any other player. An exactly equal split is often impossible, so aim for the tightest spread, never wider than one game.
- Distribute sit-outs evenly. Each player sits out roughly ${totalRounds-TARGET_GAMES} times.
- PARTNER VARIETY: NEVER pair the same two players as partners twice in one night if possible. Prioritize pairs who have never partnered before.
- OPPONENT VARIETY: equally important. Avoid putting the same two players on opposite sides of the net repeatedly. Spread opponent matchups as evenly as possible across all players.
- SEASON GOAL: by end of season every player should have partnered with AND faced every other player roughly equal times.
- SUB players: include them in matchups normally. Track by their given IDs.

Return ONLY a valid JSON array. No explanation, no markdown:
[
  {"round":1,"courts":[${courtNums.map((cn,i)=>'{"court":'+cn+',"t1":["P'+(i*4+1)+'","P'+(i*4+2)+'"],"t2":["P'+(i*4+3)+'","P'+(i*4+4)+'"]}').join(',')}],"sitting":["P${courts*4+1}","P${courts*4+2}"]},
  ...${totalRounds} rounds total
]

VERIFICATION: Before returning, mentally count how many times each player ID appears across all t1+t2 arrays. The highest count and the lowest count must differ by at most one. Adjust sitting lists until this is true.

Use ONLY the short IDs (P1, P2, P3...) exactly as listed above. CRITICAL: NEVER use "?" or any placeholder. Every slot in t1 and t2 must be one of the P-codes from the player list. If unsure, use any valid P-code rather than "?". Return only the JSON array.`;

  try{
    const res=await fetch(AI_URL,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model:'claude-sonnet-4-6',max_tokens:16000,messages:[{role:'user',content:prompt}]})});
    // A dead endpoint, an expired key, or a rate limit all arrive here. Without
    // this check they fall through as an empty body and read as a parse failure.
    if(!res.ok){
      let body='';
      try{ body=await res.text(); }catch(be){ body='(body unavailable)'; }
      console.error('[KotB] AI HTTP error', res.status, body.slice(0,500));
      fallbackLocal();
      return;
    }
    const data=await res.json();
    if(data.type==='error'||data.error!=null){
      console.error('[KotB] AI error envelope', data);
      fallbackLocal();
      return;
    }
    const text=data.content?.map(c=>c.text||'').join('')||'';
    const clean=text.replace(/```json|```/g,'').trim();
    const s=clean.indexOf('['),e=clean.lastIndexOf(']');
    if(s===-1||e===-1){
      console.error('[KotB] AI returned no JSON array', text.slice(0,500));
      fallbackLocal();
      return;
    }
    let parsed=extractJsonArray(clean);
    if(!parsed){
      console.error('[KotB] AI parse failed, no candidate array parsed', text.slice(0,500));
      fallbackLocal();
      return;
    }
    try{
      // Convert short IDs (P1..PN) back to real IDs, and fix any name-as-ID usage
      const nameToId={};
      pool.forEach(p=>{ nameToId[p.name.toLowerCase().trim()]=p.id; });
      parsed.forEach(rd=>{
        (rd.courts||[]).forEach((ct,ci)=>{
          // Court numbers are assigned by POSITION from the configured list, not taken
          // from the model. The prompt asks for the real numbers, but a model that
          // renumbers from 1 anyway would silently put this side on the other side's
          // sand, and that is the exact collision this change exists to remove.
          ct.court = courtNums[ci] != null ? courtNums[ci] : (ci + 1);
          ['t1','t2'].forEach(team=>{
            ct[team]=(ct[team]||[]).map(sid=>{
              if(shortIdRev[sid]) return shortIdRev[sid];            // P1..PN -> real ID
              const byName=nameToId[String(sid).toLowerCase().trim()];
              if(byName) return byName;                               // name -> real ID
              return sid;                                             // pass through (healer will catch)
            });
          });
        });
        rd.sitting=(rd.sitting||[]).map(sid=>{
          if(shortIdRev[sid]) return shortIdRev[sid];
          const byName=nameToId[String(sid).toLowerCase().trim()];
          if(byName) return byName;
          return sid;
        });
      });
    }catch(pe){
      console.error('[KotB] AI parse failed', pe, text.slice(0,500));
      fallbackLocal();
      return;
    }
    // Heal first (fixes '?' and invalid slots), then validate
    console.log('[KotB] Pool IDs:', pool.map(p=>p.id));
    console.log('[KotB] Raw AI slots (pre-heal):', parsed.flatMap(rd=>(rd.courts||[]).flatMap(ct=>[...ct.t1,...ct.t2])));
    if(!applyGeneratedRounds(wid,parsed,pool,pCounts,oCounts,TARGET_GAMES)){
      console.error('[KotB] AI schedule still had placeholder slots after healing');
      fallbackLocal();
    }
  }catch(err){
    console.error('[KotB] AI request failed', err);
    fallbackLocal();
  }
}

// ─── ROTATION ENGINE (no AI) ───
// One night of rounds, used by both the single night button and the full season build.
// Goals in priority order: partners and opponents even across the season, then even
// within the night, then rest (nobody plays more than 2 in a row or sits more than 1 in a
// row, spread out), where the setup allows it. Games per player stay within one, every
// player gets at least TARGET games, no byes. Subs are ordinary ids here, same as before.
function _csPv(C,a,b){return (C[a]&&C[a][b])||0;}
function _csChg(C,a,b,d){if(!C[a])C[a]={};if(!C[b])C[b]={};C[a][b]=(C[a][b]||0)+d;C[b][a]=(C[b][a]||0)+d;}
// Seeded random numbers, so the same roster and week always build the same night.
function _ksRng(seed){
  let a=seed>>>0;
  return function(){a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};
}
// Rest floors for a player who plays g of R rounds: the longest play run and sit run that
// no spacing can avoid. s sits cut the games into at most s+1 runs, and g games cut the
// sits into at most g+1 runs.
function _ksFloors(g,R){
  const s=R-g;
  return {play:Math.ceil(g/(s+1)),sit:s>0?Math.ceil(s/(g+1)):0};
}
// courtNums is the explicit list of physical court numbers this side plays on, e.g.
// [4] or [1,2,3]. A legacy integer is still accepted so any older caller keeps working.
// pC and oC hold the season partner and opponent counts so far; tonight is added to them
// before returning, and sitCount gains tonight's sits, exactly as before.
function buildSeasonNight(ids,courtNums,pC,oC,sitCount,TARGET,weekIdx){
  const courtList=Array.isArray(courtNums)?parseCourts(courtNums):configCourts({courts:courtNums});
  const n=ids.length,courtsN=Math.min(courtList.length,Math.floor(n/4));
  if(courtsN<1)return null;
  const A=courtsN*4,S=n-A;
  const R=S===0?TARGET:Math.ceil(n*TARGET/A);
  const wk=weekIdx||0;
  sitCount=sitCount||{};
  let seed=2166136261;
  const mix=v=>{seed=Math.imul(seed^v,16777619)>>>0;};
  mix(n);mix(courtsN);mix(wk+1);ids.forEach(id=>{const s=String(id);for(let i=0;i<s.length;i++)mix(s.charCodeAt(i));});
  const rng=_ksRng(seed);
  const NN=n*n,all=[];for(let i=0;i<n;i++)all.push(i);

  // Season history so far, by index.
  const hP=new Int32Array(NN),hO=new Int32Array(NN);
  let sumP=0,sumO=0;
  for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){
    const p=_csPv(pC,ids[i],ids[j]),o=_csPv(oC,ids[i],ids[j]);
    hP[i*n+j]=hP[j*n+i]=p;hO[i*n+j]=hO[j*n+i]=o;sumP+=p;sumO+=o;
  }
  // Bands. The best reachable spread puts every pair on the whole numbers just below
  // and above the average, so only counts outside that band cost anything. Inside the
  // band all schedules tie, which is what lets the lower tiers choose between them.
  const nPairs=n*(n-1)/2,games=R*courtsN;
  const sLoP=Math.floor((sumP+games*2)/nPairs),sHiP=Math.ceil((sumP+games*2)/nPairs);
  const sLoO=Math.floor((sumO+games*4)/nPairs),sHiO=Math.ceil((sumO+games*4)/nPairs);
  const nLoP=Math.floor(games*2/nPairs),nHiP=Math.ceil(games*2/nPairs);
  const nLoO=Math.floor(games*4/nPairs),nHiO=Math.ceil(games*4/nPairs);
  const band=(c,lo,hi)=>c<lo?(lo-c)*(lo-c):c>hi?(c-hi)*(c-hi):0;

  // Candidate play patterns: plays[r] is the list of players on court in round r.
  // 1. The previous sitter choice: most games tonight sit first, then fewest season sits.
  const candOld=()=>{
    const gtw=new Array(n).fill(0),sc=ids.map(id=>sitCount[id]||0),out=[];
    for(let r=1;r<=R;r++){
      const rotor=r*5+wk*3;
      const order=all.slice().sort((a,b)=>(gtw[b]-gtw[a])||(sc[a]-sc[b])||(((a+rotor)%n)-((b+rotor)%n)));
      order.slice(0,S).forEach(i=>sc[i]++);
      const act=order.slice(S);act.forEach(i=>gtw[i]++);
      out.push(act);
    }
    return out;
  };
  // 2 and 3. Rest first rotations. Players go round in a cycle, k at a time, where k is the
  // smaller of the players on court and the players sitting, so turns come back evenly
  // spaced. jit 0 keeps the same cycle all night; jit k lets each lap drift by under one
  // round, which mixes who shares a round while keeping the spacing nearly even. A drift
  // under k cannot bring a player back inside one chunk, because a lap is at least 2k long.
  const candSeq=jit=>{
    if(S===0)return Array.from({length:R},()=>all.slice());
    const chunkPlay=A<=S,k=chunkPlay?A:S;
    // The first places in the lap take the extra turn when the night does not divide
    // evenly, so they go to whoever the season owes it to.
    const tie=all.map(()=>rng());
    let lap=all.slice().sort((a,b)=>{const d=(sitCount[ids[a]]||0)-(sitCount[ids[b]]||0);return (chunkPlay?-d:d)||(tie[a]-tie[b]);});
    const seq=[];
    while(seq.length<R*k){
      seq.push(...lap);
      if(jit){const key=lap.map((x,i)=>i+rng()*jit),pos=lap.map((x,i)=>i).sort((a,b)=>key[a]-key[b]);lap=pos.map(i=>lap[i]);}
    }
    const out=[];
    for(let r=0;r<R;r++){
      const chunk=seq.slice(r*k,r*k+k);
      if(new Set(chunk).size<k)return jit?candSeq(0):null;
      out.push(chunkPlay?chunk:all.filter(i=>chunk.indexOf(i)<0));
    }
    return out;
  };

  // Score and improve one candidate. Tiers, compared in order:
  //   cap    : streaks more than one past the setup floor (the hard rest limit)
  //   guard  : a pair meeting tonight more than one past tonight's band
  //   season : season pair counts outside the season band, partners 3x, opponents 2x
  //   night  : tonight's pair counts outside tonight's band, partners weighted 3x
  //   rest   : streaks past the target (rule or floor, whichever is higher), plus sits
  //            bunched closer than an even spread
  const solve=plays=>{
    const slot=new Int32Array(R*A),play=new Uint8Array(n*R),tP=new Int32Array(NN),tO=new Int32Array(NN);
    const addCourt=(b,d)=>{
      const a0=slot[b],a1=slot[b+1],b0=slot[b+2],b1=slot[b+3];
      tP[a0*n+a1]+=d;tP[a1*n+a0]+=d;tP[b0*n+b1]+=d;tP[b1*n+b0]+=d;
      tO[a0*n+b0]+=d;tO[b0*n+a0]+=d;tO[a0*n+b1]+=d;tO[b1*n+a0]+=d;
      tO[a1*n+b0]+=d;tO[b0*n+a1]+=d;tO[a1*n+b1]+=d;tO[b1*n+a1]+=d;
    };
    // Greedy first draw: least partnered pairs, then the teams that have met least.
    for(let r=0;r<R;r++){
      const rem=plays[r].slice(),teams=[];
      rem.forEach(i=>{play[i*R+r]=1;});
      while(rem.length){
        let bi=0,bj=1,bc=Infinity;
        for(let i=0;i<rem.length;i++)for(let j=i+1;j<rem.length;j++){const k=rem[i]*n+rem[j],c=hP[k]+tP[k];if(c<bc){bc=c;bi=i;bj=j;}}
        teams.push([rem[bi],rem[bj]]);rem.splice(bj,1);rem.splice(bi,1);
      }
      for(let c=0;c<courtsN;c++){
        let bi=0,bj=1,bc=Infinity;
        for(let i=0;i<teams.length;i++)for(let j=i+1;j<teams.length;j++){
          let s=0;teams[i].forEach(x=>teams[j].forEach(y=>{const k=x*n+y;s+=hO[k]+tO[k];}));
          if(s<bc){bc=s;bi=i;bj=j;}
        }
        const b=r*A+c*4;
        slot[b]=teams[bi][0];slot[b+1]=teams[bi][1];slot[b+2]=teams[bj][0];slot[b+3]=teams[bj][1];
        teams.splice(bj,1);teams.splice(bi,1);
        addCourt(b,1);
      }
    }
    // Rest limits. Cross round swaps never change anyone's game count, so these hold for
    // the whole search. The hard limit is one past the setup floor (the worst player's
    // floor), the same for everyone, because per player floors cannot all be met at once.
    // The soft target is per player: the rule (2 games, 1 sit) or that player's own floor.
    const pT=new Int32Array(n),pK=new Int32Array(n),sT=new Int32Array(n),sK=new Int32Array(n),ib=new Int32Array(n);
    let fP=0,fS=0,gMin=R,gMax=0;
    for(let i=0;i<n;i++){
      let g=0;for(let r=0;r<R;r++)g+=play[i*R+r];
      const f=_ksFloors(g,R),s=R-g;
      fP=Math.max(fP,f.play);fS=Math.max(fS,f.sit);gMin=Math.min(gMin,g);gMax=Math.max(gMax,g);
      pT[i]=Math.max(2,f.play);sT[i]=Math.max(1,f.sit);
      ib[i]=s>=2?Math.floor(g/(s+1)):0;
    }
    // Someone always sits the first round and someone the last, and that sit uses up one
    // of their gaps, so the setup floor is at least ceil(games/sits) for them. Likewise a
    // first round player splits their sits over one gap fewer.
    if(S>0){fP=Math.max(fP,Math.ceil(gMin/(R-gMin)));fS=Math.max(fS,Math.ceil((R-gMax)/gMax));}
    for(let i=0;i<n;i++){pK[i]=Math.max(2,fP+1);sK[i]=fS+1;}
    let oc=0,op=0;
    const restOf=i=>{
      let cap=0,pen=0,r=0;const base=i*R;
      while(r<R){
        const v=play[base+r];let e=r+1;while(e<R&&play[base+e]===v)e++;
        const len=e-r;
        if(v){
          if(len>pK[i])cap+=len-pK[i];
          if(len>pT[i])pen+=(len-pT[i])*(len-pT[i]);
          if(r>0&&e<R&&len<ib[i])pen+=ib[i]-len;
        }else{
          if(len>sK[i])cap+=len-sK[i];
          if(len>sT[i])pen+=(len-sT[i])*(len-sT[i]);
        }
        r=e;
      }
      oc=cap;op=pen;
    };
    const rC=new Int32Array(n),rP=new Int32Array(n);
    for(let i=0;i<n;i++){restOf(i);rC[i]=oc;rP[i]=op;}

    // Incremental tier cost. A swap only changes pairs inside the courts it touches, so
    // only pairs among those players (at most 8 players, 28 pairs) are scored.
    const memb=new Int32Array(8);let mc=0,cS=0,cN=0,cG=0;
    const addM=b=>{for(let t=0;t<4;t++){const x=slot[b+t];let f=false;for(let u=0;u<mc;u++)if(memb[u]===x){f=true;break;}if(!f)memb[mc++]=x;}};
    const tiers=()=>{
      cS=0;cN=0;cG=0;
      for(let u=0;u<mc;u++)for(let v=u+1;v<mc;v++){
        const k=memb[u]*n+memb[v],p=tP[k],o=tO[k];
        cS+=3*band(hP[k]+p,sLoP,sHiP)+2*band(hO[k]+o,sLoO,sHiO);
        cN+=3*band(p,nLoP,nHiP)+band(o,nLoO,nHiO);cG+=(p>nHiP+1?p-nHiP-1:0)+(o>nHiO+1?o-nHiO-1:0);
      }
    };
    const pairsR=[];for(let r1=0;r1<R;r1++)for(let r2=r1+1;r2<R;r2++)pairsR.push(r1*R+r2);
    const shuffle=a=>{for(let i=a.length-1;i>0;i--){const j=Math.floor(rng()*(i+1)),t=a[i];a[i]=a[j];a[j]=t;}return a;};
    // One descent: keep taking improving moves until none is left or the budget is spent.
    const descend=budget=>{
      let evals=0,improved=true,pass=0;
      while(improved&&pass<80&&evals<budget){
        improved=false;pass++;
        // Within a round: swap two players on different teams. Who sits is untouched, so
        // rest cannot change; only the pairing does.
        for(let r=0;r<R;r++){
          for(let p=0;p<A;p++)for(let q=p+1;q<A;q++){
            if((p>>1)===(q>>1))continue;
            evals++;
            const b1=r*A+(p&~3),b2=r*A+(q&~3),one=b1===b2;
            mc=0;addM(b1);if(!one)addM(b2);
            tiers();const g0=cG,s0=cS,n0=cN;
            addCourt(b1,-1);if(!one)addCourt(b2,-1);
            let t=slot[r*A+p];slot[r*A+p]=slot[r*A+q];slot[r*A+q]=t;
            addCourt(b1,1);if(!one)addCourt(b2,1);
            tiers();
            if(cG<g0||(cG===g0&&(cS<s0||(cS===s0&&cN<n0)))){improved=true;continue;}
            addCourt(b1,-1);if(!one)addCourt(b2,-1);
            t=slot[r*A+p];slot[r*A+p]=slot[r*A+q];slot[r*A+q]=t;
            addCourt(b1,1);if(!one)addCourt(b2,1);
          }
        }
        if(S===0)continue;
        // Across rounds: a plays r1 and sits r2, b the reverse; trade them. This changes who
        // sits, so it is never allowed to push either player past the hard rest limit.
        shuffle(pairsR);
        for(const pr of pairsR){
          const r1=Math.floor(pr/R),r2=pr%R;
          for(let p=0;p<A;p++){
            const a=slot[r1*A+p];if(play[a*R+r2])continue;
            for(let q=0;q<A;q++){
              const b=slot[r2*A+q];if(play[b*R+r1])continue;
              evals++;
              const c0=rC[a]+rC[b],p0=rP[a]+rP[b];
              play[a*R+r1]=0;play[a*R+r2]=1;play[b*R+r2]=0;play[b*R+r1]=1;
              restOf(a);const ca=oc,pa=op;restOf(b);const cb=oc,pb=op;
              if(ca+cb>c0){play[a*R+r1]=1;play[a*R+r2]=0;play[b*R+r2]=1;play[b*R+r1]=0;continue;}
              const b1=r1*A+(p&~3),b2=r2*A+(q&~3);
              mc=0;addM(b1);addM(b2);
              tiers();const g0=cG,s0=cS,n0=cN;
              addCourt(b1,-1);addCourt(b2,-1);slot[r1*A+p]=b;slot[r2*A+q]=a;addCourt(b1,1);addCourt(b2,1);
              tiers();
              const dc=ca+cb-c0,dg=cG-g0,ds=cS-s0,dn=cN-n0,dp=pa+pb-p0;
              if(dc<0||(dc===0&&(dg<0||(dg===0&&(ds<0||(ds===0&&(dn<0||(dn===0&&dp<0)))))))){rC[a]=ca;rP[a]=pa;rC[b]=cb;rP[b]=pb;improved=true;break;}
              addCourt(b1,-1);addCourt(b2,-1);slot[r1*A+p]=a;slot[r2*A+q]=b;addCourt(b1,1);addCourt(b2,1);
              play[a*R+r1]=1;play[a*R+r2]=0;play[b*R+r2]=1;play[b*R+r1]=0;
            }
          }
        }
      }
      return evals;
    };
    // Full score, compared tier by tier.
    const total=()=>{
      let tc=0,tr=0,ts=0,tn=0,tg=0;
      for(let i=0;i<n;i++){tc+=rC[i];tr+=rP[i];}
      for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){
        const k=i*n+j,p=tP[k],o=tO[k];
        ts+=3*band(hP[k]+p,sLoP,sHiP)+2*band(hO[k]+o,sLoO,sHiO);
        tn+=3*band(p,nLoP,nHiP)+band(o,nLoO,nHiO);tg+=(p>nHiP+1?p-nHiP-1:0)+(o>nHiO+1?o-nHiO-1:0);
      }
      return [tc,tg,ts,tn,tr];
    };
    // Random moves that ignore the score but never break the hard rest limit. Used to
    // step off a local optimum before descending again.
    const kick=m=>{
      for(let t=0;t<m;t++){
        if(S>0&&rng()<0.5){
          const r1=Math.floor(rng()*R),r2=Math.floor(rng()*R);if(r1===r2)continue;
          const p=Math.floor(rng()*A),q=Math.floor(rng()*A),a=slot[r1*A+p],b=slot[r2*A+q];
          if(play[a*R+r2]||play[b*R+r1])continue;
          const c0=rC[a]+rC[b];
          play[a*R+r1]=0;play[a*R+r2]=1;play[b*R+r2]=0;play[b*R+r1]=1;
          restOf(a);const ca=oc,pa=op;restOf(b);const cb=oc,pb=op;
          if(ca+cb>c0){play[a*R+r1]=1;play[a*R+r2]=0;play[b*R+r2]=1;play[b*R+r1]=0;continue;}
          const b1=r1*A+(p&~3),b2=r2*A+(q&~3);
          addCourt(b1,-1);addCourt(b2,-1);slot[r1*A+p]=b;slot[r2*A+q]=a;addCourt(b1,1);addCourt(b2,1);
          rC[a]=ca;rP[a]=pa;rC[b]=cb;rP[b]=pb;
        }else{
          const r=Math.floor(rng()*R),p=Math.floor(rng()*A),q=Math.floor(rng()*A);
          if((p>>1)===(q>>1))continue;
          const b1=r*A+(p&~3),b2=r*A+(q&~3),one=b1===b2;
          addCourt(b1,-1);if(!one)addCourt(b2,-1);
          const x=slot[r*A+p];slot[r*A+p]=slot[r*A+q];slot[r*A+q]=x;
          addCourt(b1,1);if(!one)addCourt(b2,1);
        }
      }
    };
    const lexLess=(x,y)=>{for(let t=0;t<5;t++)if(x[t]!==y[t])return x[t]<y[t];return false;};
    const save=()=>({slot:slot.slice(),play:play.slice(),tP:tP.slice(),tO:tO.slice(),rC:rC.slice(),rP:rP.slice()});
    const load=v=>{slot.set(v.slot);play.set(v.play);tP.set(v.tP);tO.set(v.tO);rC.set(v.rC);rP.set(v.rP);};
    // Iterated local search: descend, then kick and descend again, keeping the best.
    // run() can be called again to keep searching from where it stopped.
    let bestScore=null,bestState=null;
    const run=budget=>{
      let left=budget;
      if(!bestState){left-=descend(left);bestScore=total();bestState=save();}
      while(left>0){
        kick(2+Math.floor(rng()*4));
        left-=descend(left)+1;
        const sc=total();
        if(lexLess(sc,bestScore)){bestScore=sc;bestState=save();}
        else load(bestState);
      }
      load(bestState);
      return bestScore;
    };
    return {run,lexLess,get score(){return bestScore;},slot,play};
  };

  // Search effort for the night, counted in scored moves so a given night always comes
  // out the same on any device. Each candidate gets a short run, then the best one gets
  // the rest. Sized so the slowest setup stays well under a second a night in Node.
  const NIGHT_EVALS=240000,TRIAL=Math.floor(NIGHT_EVALS/8);
  let best=null;
  [candOld(),candSeq(0),candSeq(A<=S?A:S),candSeq(A<=S?A:S)].forEach(plays=>{
    if(!plays)return;
    const res=solve(plays);
    res.run(TRIAL);
    if(!best||res.lexLess(res.score,best.score))best=res;
  });
  best.run(NIGHT_EVALS-4*TRIAL);

  // Write tonight into the season counts and build the saved round shape.
  const rounds=[];
  for(let r=0;r<R;r++){
    const carr=[];
    for(let c=0;c<courtsN;c++){
      const b=r*A+c*4,t1=[ids[best.slot[b]],ids[best.slot[b+1]]],t2=[ids[best.slot[b+2]],ids[best.slot[b+3]]];
      _csChg(pC,t1[0],t1[1],1);_csChg(pC,t2[0],t2[1],1);
      t1.forEach(x=>t2.forEach(y=>_csChg(oC,x,y,1)));
      carr.push({court:courtList[c]!=null?courtList[c]:(c+1),t1,t2});
    }
    const sitting=all.filter(i=>!best.play[i*R+r]).map(i=>ids[i]);
    sitting.forEach(id=>{sitCount[id]=(sitCount[id]||0)+1;});
    rounds.push({round:r+1,courts:carr,sitting});
  }
  return {rounds};
}
function promptGenFullSeason(){
  _pinAction='genseason';_pinEntry='';updatePinDots();
  $('pin-error').textContent='';
  $('pin-modal-title').textContent='Admin PIN: Generate Full Season';
  $('pin-modal').classList.add('on');
}
function doGenSeasonAction(){ genFullSeason(); }
// The season build runs the engine once per week. In a Web Worker that work stays off
// the page thread, so a phone keeps scrolling and the spinner keeps turning. The worker
// is handed this page's own engine functions as source, so there is one engine.
// Resolves to an array of week round lists, or null if the roster cannot fill a court.
function _seasonWorker(pool,courtNums,nWeeks,TARGET){
  return new Promise((resolve,reject)=>{
    let w=null,url=null;
    const stop=()=>{try{if(w)w.terminate();}catch(e){}try{if(url)URL.revokeObjectURL(url);}catch(e){}};
    try{
      const src=['const DEFAULT_COURTS='+JSON.stringify(DEFAULT_COURTS)+';',parseCourts,configCourts,_csPv,_csChg,_ksRng,_ksFloors,buildSeasonNight].map(String).join(String.fromCharCode(10))
        +String.fromCharCode(10)+'onmessage=function(e){var d=e.data,pC={},oC={},sc={},out=[];for(var wi=0;wi<d.n;wi++){var r=buildSeasonNight(d.pool,d.courts,pC,oC,sc,d.target,wi);if(!r){postMessage({ok:true,weeks:null});return;}out.push(r.rounds);}postMessage({ok:true,weeks:out});};';
      url=URL.createObjectURL(new Blob([src],{type:'text/javascript'}));
      w=new Worker(url);
    }catch(e){stop();reject(e);return;}
    w.onmessage=e=>{stop();if(e.data&&e.data.ok)resolve(e.data.weeks);else reject(new Error('worker'));};
    w.onerror=e=>{stop();reject(e);};
    w.postMessage({pool,courts:courtNums,n:nWeeks,target:TARGET});
  });
}
// Fallback when a Worker cannot start: the same loop on the page, yielding between weeks
// so the page can repaint.
async function _seasonChunked(pool,courtNums,nWeeks,TARGET){
  const pC={},oC={},sitCount={},out=[];
  for(let wi=0;wi<nWeeks;wi++){
    await new Promise(r=>setTimeout(r,0));
    const res=buildSeasonNight(pool,courtNums,pC,oC,sitCount,TARGET,wi);
    if(!res)return null;
    out.push(res.rounds);
  }
  return out;
}
let _seasonBuilding=false;
async function genFullSeason(){
  if(_seasonBuilding){toast('Still building the season schedule');return;}
  clearAiError();
  const pool=Object.values(D[SIDE].players||{}).filter(p=>p&&p.name&&p.active!==false).map(p=>p.id);
  if(pool.length<4){toast('Need at least 4 active players');return;}
  const weeks=Object.values(D[SIDE].weeks||{}).filter(w=>w&&!w.skipped&&!w.cancelled).sort((a,b)=>a.weekNum-b.weekNum);
  if(!weeks.length){toast('Set up a season first');return;}
  const resultCount=Object.values(D[SIDE].results||{}).length;
  if(resultCount>0){
    alert('Cannot regenerate the season: '+resultCount+' result'+(resultCount===1?' is':'s are')+' already recorded.\n\nRegenerating would break the link between recorded scores and the schedule. Use Close & Archive Season to start fresh.');
    return;
  }
  // Additive to the result-count block above, which is unchanged. A week keeps its lock
  // after its results are deleted, so that count can read zero while a locked week still
  // holds the rounds those scores were played on. Without this, deleting the last result
  // would quietly reopen every locked week to a full season regenerate.
  const lockedWeeks=weeks.filter(w=>w&&w.locked===true);
  if(lockedWeeks.length){
    alert('Cannot regenerate the season: week'+(lockedWeeks.length===1?' ':'s ')
      +lockedWeeks.map(w=>w.weekNum).join(', ')+' '+(lockedWeeks.length===1?'is':'are')+' locked.\n\n'
      +'Unlock '+(lockedWeeks.length===1?'it':'them')+' first, or use Close & Archive Season to start fresh.');
    return;
  }
  const hasSchedules=weeks.some(w=>w.rounds&&(Array.isArray(w.rounds)?w.rounds.length:Object.keys(w.rounds).length));
  if(hasSchedules&&!confirm('This replaces the schedule for all '+weeks.length+' weeks. No results are recorded yet, so nothing is lost. Continue?')) return;
  const courtNums=configCourts(D[SIDE].config||{});
  const TARGET=6;
  // Pin the side now: the build takes a few seconds and the director could switch sides
  // meanwhile, and the writes must land on the side that was asked for.
  const side=SIDE;
  _seasonBuilding=true;
  const el=$('week-detail');
  if(el) el.innerHTML='<div class="ai-load"><div class="spin"></div><div>Building schedule...</div></div>';
  let all=null;
  try{
    try{ all=await _seasonWorker(pool,courtNums,weeks.length,TARGET); }
    catch(we){ console.warn('[KotB] season worker unavailable, building on the page',we); all=await _seasonChunked(pool,courtNums,weeks.length,TARGET); }
  }catch(be){ console.error('[KotB] season build failed',be); }
  finally{ _seasonBuilding=false; }
  if(!all){toast('Could not build the season. Check the roster and the court count.');loadWeekDetail();return;}
  // Same guards again before writing: a result or a lock may have arrived during the build.
  const nowResults=Object.values((D[side]&&D[side].results)||{}).length;
  const nowLocked=weeks.some(w=>D[side]&&D[side].weeks&&D[side].weeks[w.id]&&D[side].weeks[w.id].locked===true);
  if(nowResults>0||nowLocked){toast('Season not saved: a result or a lock arrived while it was building');loadWeekDetail();return;}
  let built=0;
  for(let wi=0;wi<weeks.length;wi++){
    const wid=weeks[wi].id;
    fbSet(side+'/weeks/'+wid+'/rounds',all[wi]);
    if(D[side]&&D[side].weeks&&D[side].weeks[wid]) D[side].weeks[wid].rounds=all[wi];
    built++;
  }
  toast('Full season generated for '+built+' week'+(built===1?'':'s')+' \u2713');
  fillWeekSels();loadWeekDetail();
}

// ─── LIVE SCORING ───

// ─── SCORE TAB INLINE ABSENCE PANEL (localStorage, same-day persistence) ────
function _absKey(){
  const today=td();
  return'kotb_abs_'+SIDE+'_'+today;
}
function getSessionAbsences(){
  try{const v=localStorage.getItem(_absKey());return v?JSON.parse(v):[];}catch(e){return[];}
}
function setSessionAbsences(arr){
  try{localStorage.setItem(_absKey(),JSON.stringify(arr));}catch(e){}
  // Clean up other days
  try{
    Object.keys(localStorage).forEach(k=>{
      if(k.startsWith('kotb_abs_')&&k!==_absKey())localStorage.removeItem(k);
    });
  }catch(e){}
}

function renderScoreAbsencePanel(){
  const panel=$('score-absence-panel');if(!panel)return;
  // UI removal (2026-06-03): the "Tonight's Roster" / absence panel no longer renders on the Score tab.
  // Players should not mark absences here; substitutions are handled via "Edit Players" on each court.
  // UI-only hide: getSessionAbsences/setSessionAbsences/toggleScoreAbsence and the schedule generator's
  // absence labeling are all left intact. Delete these two lines to restore the panel.
  panel.style.display='none'; return;
  if(!liveWeek){panel.style.display='none';return;}
  const week=D[SIDE].weeks[liveWeek];
  if(!week||week.cancelled||week.skipped){panel.style.display='none';return;}
  panel.style.display='block';

  const players=Object.values(D[SIDE].players||{}).filter(p=>p&&p.name&&p.active!==false)
    .sort((a,b)=>a.name.localeCompare(b.name));
  const absences=getSessionAbsences();
  const absentCount=absences.length;
  const hasSchedule=!!(week.rounds&&week.rounds.length);

  // Figure out which sub slots are still unscored (for late arrival)
  const scoredRounds=new Set(
    Object.values(D[SIDE].results||{})
      .filter(r=>r.weekId===liveWeek)
      .map(r=>r.round)
  );

  let h=`<div style="background:var(--sand-bg);border:1px solid var(--sand-border);border-radius:10px;overflow:hidden;">
    <div style="padding:12px 14px;border-bottom:1px solid var(--sand-border);display:flex;align-items:center;justify-content:space-between;cursor:pointer;" onclick="toggleAbsPanel()">
      <div style="font-family:'Bebas Neue';font-size:14px;letter-spacing:1px;color:var(--primary);">👥 Tonight's Roster</div>
      <div style="display:flex;align-items:center;gap:8px;">
        ${absentCount?`<span style="background:#fee2e2;color:#b91c1c;font-size:11px;font-weight:700;padding:3px 8px;border-radius:20px;">${absentCount} absent</span>`:'<span style="font-size:12px;color:var(--gray);">All present</span>'}
        <span id="abs-panel-arrow" style="font-size:12px;color:var(--gray);">▾</span>
      </div>
    </div>
    <div id="abs-panel-body" style="display:none;padding:10px 14px;">
      <div style="font-size:12px;color:var(--gray);margin-bottom:10px;">Tap to mark a player absent. Their spot fills as Sub 1, Sub 2, etc. when the schedule generates.</div>`;

  let subN=0;
  players.forEach(p=>{
    const isAbs=absences.includes(p.id);
    if(isAbs)subN++;
    const subLabel=isAbs?'Sub '+subN:'';
    const roundsLeft=hasSchedule?(week.rounds||[]).filter(rd=>!scoredRounds.has(rd.round)).length:0;
    h+=`<div style="display:flex;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid var(--sand-border);">
      <div style="flex:1;font-weight:${isAbs?'400':'700'};font-size:14px;color:${isAbs?'var(--gray)':'var(--black)'};text-decoration:${isAbs?'line-through':'none'};">${p.name}</div>
      ${isAbs?`<span style="font-size:11px;color:#92400e;font-weight:600;font-style:italic;white-space:nowrap;">${subLabel}</span>`:''}
      ${isAbs&&hasSchedule&&roundsLeft>0
        ?`<button onclick="lateArrival('${p.id}')" style="background:#d1fae5;color:#065f46;border:none;border-radius:8px;padding:6px 10px;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;">🏃 Arrived</button>`
        :''}
      <button onclick="toggleScoreAbsence('${p.id}')" style="background:${isAbs?'#fee2e2':'var(--gray-lighter)'};color:${isAbs?'#b91c1c':'var(--gray)'};border:none;border-radius:8px;padding:6px 12px;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap;">
        ${isAbs?'✕ Absent':'Absent'}
      </button>
    </div>`;
  });

  h+=`<div style="padding-top:10px;font-size:12px;color:var(--gray);">${absentCount} absent · ${players.length-absentCount} playing tonight</div>
    </div></div>`;

  panel.innerHTML=h;
  if(window._absPanelOpen){
    const body=$('abs-panel-body'),arrow=$('abs-panel-arrow');
    if(body)body.style.display='block';
    if(arrow)arrow.textContent='▴';
  }
}

function toggleAbsPanel(){
  const body=$('abs-panel-body'),arrow=$('abs-panel-arrow');
  if(!body)return;
  const open=body.style.display==='none';
  body.style.display=open?'block':'none';
  if(arrow)arrow.textContent=open?'▴':'▾';
  window._absPanelOpen=open;
}

function toggleScoreAbsence(pid){
  if(!liveWeek)return;
  let absences=getSessionAbsences();
  const isAbs=absences.includes(pid);
  if(isAbs) absences=absences.filter(id=>id!==pid);
  else absences.push(pid);
  setSessionAbsences(absences);
  window._absPanelOpen=true;
  renderScoreAbsencePanel();
}

function lateArrival(pid){
  if(!_scoreGate(function(){ lateArrival(pid); })) return;
  if(!liveWeek)return;
  const week=D[SIDE].weeks[liveWeek];if(!week)return;
  const p=gP(pid);if(!p)return;

  // Find unscored rounds
  const scoredRounds=new Set(
    Object.values(D[SIDE].results||{}).filter(r=>r.weekId===liveWeek).map(r=>r.round)
  );
  const unscoredRounds=(week.rounds||[]).filter(rd=>!scoredRounds.has(rd.round));
  if(!unscoredRounds.length){toast('No remaining rounds to add '+p.name+' to');return;}

  // Find their sub label so we can replace it in rounds
  const absences=getSessionAbsences();
  const abIdx=absences.indexOf(pid);
  const subLabel='Sub '+(abIdx+1);

  // Replace the sub slot in each unscored round
  let changed=0;
  unscoredRounds.forEach(rd=>{
    let updated=false;
    (rd.courts||[]).forEach(c=>{
      ['t1','t2'].forEach(team=>{
        const idx=c[team].indexOf(subLabel);
        if(idx===-1)return;
        c[team][idx]=pid;
        updated=true;
        changed++;
      });
    });
    if(updated) fbSet(SIDE+'/weeks/'+liveWeek+'/rounds',week.rounds);
  });

  // Remove from absences
  const newAbs=absences.filter(id=>id!==pid);
  setSessionAbsences(newAbs);
  window._absPanelOpen=true;
  toast(p.name+' added to '+unscoredRounds.length+' remaining round'+(unscoredRounds.length>1?'s':'')+'!');
  renderScoreAbsencePanel();
  renderRoundPills();
  renderLiveCourts();
}

function loadLive(){
  const wid=$('live-sel').value;
  liveWeek=wid;liveRound=1;
  // Mirror onto the planner so genNight's lock guard and its result count ask about the
  // week that is actually being scored here.
  if(wid){ const ws=$('week-sel'); if(ws && ws.value!==wid) ws.value=wid; }
  renderScoreAbsencePanel();
  renderWeekActions();
  renderRoundPills();
  renderLiveCourts();
}

function renderWeekActions(){
  const acts=$('score-week-actions');if(!acts)return;
  const week=D[SIDE].weeks[liveWeek];
  if(!week){acts.style.display='none';return;}
  acts.style.display='block';
  if(week.cancelled){
    acts.innerHTML=`<div style="background:#fee2e2;border-radius:10px;padding:12px 14px;text-align:center;"><div style="font-family:'Bebas Neue';font-size:14px;letter-spacing:1px;color:var(--loss);margin-bottom:4px;">Night Cancelled</div><div style="font-size:13px;color:#b91c1c;margin-bottom:10px;">Season extended by 1 week.</div><button onclick="promptUncancelNight()" style="padding:8px 20px;background:#b91c1c;color:#fff;border:none;border-radius:8px;font-size:13px;font-weight:700;cursor:pointer;">Uncancel Night</button></div>`;
    return;
  }
  if(week.skipped){
    acts.innerHTML=`<div style="background:var(--gray-lighter);border-radius:10px;padding:12px 14px;text-align:center;"><div style="font-family:'Bebas Neue';font-size:13px;letter-spacing:1px;color:var(--gray);">Scheduled Skip: No Play This Week</div></div>`;
    return;
  }
  const hasSchedule=week.rounds&&week.rounds.length>0;
  acts.innerHTML='<div style="display:flex;gap:8px;flex-wrap:wrap;">'
    +`<button class="btn btn-sm cancel-btn" onclick="promptCancelNight()">🌧 Cancel Night</button>`
    +'</div>';
}

function renderRoundPills(){
  const week=D[SIDE].weeks[liveWeek];
  const rounds=week?week.rounds||[]:[];
  if(!rounds.length){$('round-pills').innerHTML='';return;}
  $('round-pills').innerHTML=rounds.map(rd=>{
    const done=isRoundDone(rd);
    return`<button class="rpill ${liveRound===rd.round?(done?'on done':'on'):(done?'done':'')}" onclick="pickRound(${rd.round})">R${rd.round}${done?' ✓':''}</button>`;
  }).join('');
}

function pickRound(r){liveRound=r;renderRoundPills();renderLiveCourts();}

function isRoundDone(rd){
  const res=Object.values(D[SIDE].results||{});
  const rRes=res.filter(r=>r.weekId===liveWeek&&r.round===rd.round);
  return rRes.length>=(rd.courts||[]).length&&(rd.courts||[]).length>0;
}

function renderLiveCourts(){
  renderOutChip();
  const cont=$('live-courts');
  const week=D[SIDE].weeks[liveWeek];
  if(!week){cont.innerHTML=`<div class="empty"><div class="eico">📅</div><p class="etxt">Select a week to load tonight's games.</p></div>`;return;}
  const rounds=week.rounds||[];
  const rd=rounds.find(r=>r.round===liveRound);
  if(!rd){cont.innerHTML=`<div class="empty"><p class="etxt">No schedule for this week yet. An admin can build it in Admin, Step 5.</p></div>`;return;}

  const cfg=D[SIDE].config||{};
  const results=Object.values(D[SIDE].results||{});

  // courtSubs: runtime sub marks {weekId:round:courtIdx: {pid: true}}. Marks only,
  // never names. A marked player stays in the team and is recorded in subSlots.
  if(!window._courtSubs) window._courtSubs = {};

  let h='';
  (rd.courts||[]).forEach((c,idx)=>{
    // Sub marks for this court: players marked out for the week, plus this device's marks.
    const overrides = courtSubsFor(liveWeek, liveRound, idx);
    const outNow = weekOut(liveWeek);

    // Build team arrays. The scheduled player's name is always what shows: a sub is
    // indicated by the marker styling, never by substituting a different name.
    const resolveTeam = (team) => team.map(id => {
      const isRegistered=!!(D[SIDE].players||{})[id];
      return {
        id,
        displayName: isRegistered?pN(id):pNR(id),
        isSub: !isRegistered||isSubMark(overrides[id]),
        out: isRegistered&&!!outNow[id]
      };
    });
    const t1r = resolveTeam(c.t1);
    const t2r = resolveTeam(c.t2);

    // Forfeit: both on a team have sub overrides OR are absent scheduled players
    const t1AllSubs = t1r.every(p => p.isSub);
    const t2AllSubs = t2r.every(p => p.isSub);
    const isForfeit = t1AllSubs || t2AllSubs;

    // A player who marked themselves out reads "Name (out)"; a mark made on this device
    // alone keeps the "Name*" form.
    const teamHTML = (team) => team.map(p =>
      p.isSub
        ? `<span style="color:#92400e;font-style:italic;">${esc(p.displayName)}${p.out?' (out)':'*'}</span>`
        : esc(p.displayName)
    ).join(' &amp; ');

    const t1html = teamHTML(t1r);
    const t2html = teamHTML(t2r);

    const existing = results.find(r=>r.weekId===liveWeek&&r.round===liveRound&&r.court===c.court);
    const cls = existing ? (existing.isForfeit ? 'forf' : 'done') : '';

    h += `<div class="scard ${cls}" id="sc-${idx}">`;
    h += `<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;">
      <div style="font-family:'Bebas Neue';font-size:11px;letter-spacing:2px;color:var(--primary);">Round ${rd.round} · Court ${c.court}</div>
      ${!existing ? `<button class="btn btn-g btn-sm" onclick="openSubSwap('${liveWeek}',${liveRound},${idx},'${c.t1.join(',')}','${c.t2.join(',')}')" style="font-size:11px;padding:7px 12px;">✏️ Edit Players</button>` : ''}
    </div>`;

    if(isForfeit && !existing){
      const winHTML = t1AllSubs ? t2html : t1html;
      h += `<div class="forf-banner">🚫 Forfeit: both players are subs.<br>${winHTML} wins 15–10</div>`;
      h += `<div class="matchup" style="margin-bottom:12px;"><div class="tname">${t1html}</div><div class="vs">vs</div><div class="tname right">${t2html}</div></div>`;
      h += `<button class="btn btn-a btn-w" onclick="saveForfeit('${liveWeek}',${liveRound},${c.court},'${c.t1.join(',')}','${c.t2.join(',')}',${t1AllSubs},${idx})">⚡ Record Forfeit (15–10)</button>`;
    } else if(existing){
      const w1 = existing.s1 > existing.s2;
      h += `<div class="done-result">
        <div class="done-name" style="color:${w1?'var(--win)':'var(--loss)'}">${t1html}</div>
        <div class="done-score" style="color:${w1?'var(--win)':'var(--loss)'}">${existing.s1}–${existing.s2}</div>
        <div class="done-name right" style="color:${!w1?'var(--win)':'var(--loss)'}">${t2html}</div>
      </div>`;
      h += `<div style="display:flex;justify-content:flex-end;gap:8px;margin-top:8px;">
        <button class="btn btn-g btn-sm" onclick="openEditResult('${existing.id}')">✏️ Edit</button>
        <button class="btn btn-g btn-sm" onclick="delResult('${existing.id}')">✕ Clear</button>
      </div>`;
    } else {
      const sk = scoreKey(idx);
      const us = lscore[sk]?.us||0, them = lscore[sk]?.them||0;
      h += `<div class="matchup" style="margin-bottom:12px;">
        <div class="tname">${t1html}</div><div class="vs">vs</div><div class="tname right">${t2html}</div>
      </div>`;
      h += `<div class="score-grid">
        <div class="scol">
          <div class="scol-lbl">Score</div>
          <button class="sbtn sbtn-p" onclick="adj(${idx},'us',1)">+</button>
          <input type="number" class="snum" id="su-${idx}" value="${us}" min="0" oninput="setS(${idx},'us',this.value)">
          <button class="sbtn sbtn-m" onclick="adj(${idx},'us',-1)">−</button>
        </div>
        <div class="sdash">:</div>
        <div class="scol">
          <div class="scol-lbl">Score</div>
          <button class="sbtn sbtn-p" onclick="adj(${idx},'them',1)">+</button>
          <input type="number" class="snum" id="st-${idx}" value="${them}" min="0" oninput="setS(${idx},'them',this.value)">
          <button class="sbtn sbtn-m" onclick="adj(${idx},'them',-1)">−</button>
        </div>
      </div>`;
      h += `<button class="btn btn-p btn-w" style="margin-top:12px;" onclick="saveScore('${liveWeek}',${liveRound},${c.court},'${c.t1.join(',')}','${c.t2.join(',')}',${idx})">✓ Save Set</button>`;
    }
    h += `</div>`;
  });

  if(rd.sitting&&rd.sitting.length){
    h += `<div class="card" style="opacity:.65;"><div style="font-size:14px;color:var(--gray);">Sitting out Round ${rd.round}: <strong>${rd.sitting.map(id=>pN(id)).join(', ')}</strong></div></div>`;
  }
  cont.innerHTML = h;
  scorerOutCheck();
}

// ─── SUB MARK MODAL ───
// Opens a sheet to mark any scheduled player on a court as "a sub played for them".
// It records a MARK against the scheduled player's id, never a replacement name. The
// name of a fill-in player is not league data and is never stored.
let _swapCtx = null;
function openSubSwap(weekId, round, idx, t1s, t2s){
  _swapCtx = {weekId, round, idx, t1:t1s.split(',').filter(Boolean), t2:t2s.split(',').filter(Boolean)};
  const overrides = courtSubsFor(weekId, round, idx);

  let h = `<div style="font-family:'Bebas Neue';font-size:12px;letter-spacing:1.5px;color:var(--gray);margin-bottom:14px;">Tap Sub for anyone who is out tonight and had someone fill in. Their name stays on the card, and the game will not count for them.</div>`;

  ['Team 1', 'Team 2'].forEach((label, ti) => {
    const team = ti===0 ? _swapCtx.t1 : _swapCtx.t2;
    h += `<div style="font-family:'Bebas Neue';font-size:13px;letter-spacing:1px;color:var(--primary);margin:12px 0 8px;">${label}</div>`;
    team.forEach(pid => {
      const isSub = isSubMark(overrides[pid]);
      h += `<div style="padding:10px 0;border-bottom:1px solid var(--sand-border);">
        <div style="display:flex;align-items:center;gap:10px;">
          <div style="flex:1;">
            <div style="font-weight:700;font-size:14px;">${pN(pid)}</div>
            <div style="font-size:12px;color:var(--gray);" id="subhint-${pid}">${isSub?'A sub played this slot':'Scheduled player'}</div>
          </div>
          <label style="display:flex;align-items:center;gap:6px;font-size:13px;font-weight:600;cursor:pointer;background:${isSub?'var(--primary)':'var(--gray-lighter)'};color:${isSub?'#fff':'var(--gray)'};padding:7px 12px;border-radius:8px;transition:.15s;">
            <input type="checkbox" id="issub-${pid}" ${isSub?'checked':''} onchange="toggleSubMode('${pid}')" style="display:none;">
            👤 Sub
          </label>
        </div>
      </div>`;
    });
  });

  h += `<div style="margin-top:6px;font-size:12px;color:var(--gray);">💡 If both players on a team are subs, a forfeit button appears automatically. You can also set this afterwards with Edit on a saved result.</div>`;

  $('abs-body').innerHTML = h;
  $('abs-modal').querySelector('.mtitle span').textContent = 'Subs, Round '+round+' Court '+(idx+1);
  $('abs-modal').querySelector('.btn.btn-p.btn-w').textContent = 'Apply Changes';
  $('abs-modal').querySelector('.btn.btn-p.btn-w').onclick = applySubSwap;
  $('abs-modal').classList.add('on');
}

function toggleSubMode(pid){
  const cb=document.getElementById('issub-'+pid);
  if(!cb)return;
  const lbl=cb.closest('label');
  const hint=document.getElementById('subhint-'+pid);
  if(hint) hint.textContent = cb.checked ? 'A sub played this slot' : 'Scheduled player';
  if(lbl){
    lbl.style.background = cb.checked ? 'var(--primary)' : 'var(--gray-lighter)';
    lbl.style.color = cb.checked ? '#fff' : 'var(--gray)';
  }
}

function applySubSwap(){
  if(!_swapCtx) return;
  const key = _swapCtx.weekId+':'+_swapCtx.round+':'+_swapCtx.idx;
  if(!window._courtSubs) window._courtSubs = {};
  // Marks only, true or false for every slot on the court, so nothing here can become a
  // team slot and an unchecked box clears a pre-mark from the week's out list.
  const overrides = {};
  [..._swapCtx.t1, ..._swapCtx.t2].forEach(pid => {
    const cb = document.getElementById('issub-'+pid);
    overrides[pid] = !!(cb && cb.checked);
  });
  window._courtSubs[key] = overrides;
  $('abs-modal').classList.remove('on');
  // Restore absence modal button for next use
  $('abs-modal').querySelector('.btn.btn-p.btn-w').textContent = 'Save';
  $('abs-modal').querySelector('.btn.btn-p.btn-w').onclick = saveAbsences;
  renderLiveCourts();
  toast('Subs updated ✓');
}

function adj(idx,side,d){
  const k=scoreKey(idx);
  if(!lscore[k])lscore[k]={us:0,them:0};
  lscore[k][side]=Math.max(0,(lscore[k][side]||0)+d);
  const el2=$(side==='us'?'su-'+idx:'st-'+idx);
  if(el2)el2.value=lscore[k][side];
}

function setS(idx,side,v){const k=scoreKey(idx);if(!lscore[k])lscore[k]={us:0,them:0};lscore[k][side]=Math.max(0,parseInt(v)||0);}

function ratingsSourceForSide(){ return SIDE==='queens' ? 'league_queens' : 'league_kings'; }
function namesForRatedTeam(team, subSlots){
  const ss = new Set(subSlots||[]);
  return (team||[])
    .filter(idOrName => !ss.has(idOrName))
    .map(idOrName => { const p = gP(idOrName); return p ? p.name : null; })
    .filter(Boolean);
}
function applyRatingsLeague(gameId, t1, t2, s1, s2, subSlots, isForfeit){
  if(!window.Ratings || !db) return;
  const team1Names = namesForRatedTeam(t1, subSlots);
  const team2Names = namesForRatedTeam(t2, subSlots);
  if(isForfeit){
    // Forfeit: only the winning (show-up) side is rated (as a zero-point win), so it must
    // proceed even when the no-show side resolves to zero rated players. Bail only if the
    // WINNER side (the 15) has no rated player.
    const winnerNames = s1>s2 ? team1Names : team2Names;
    if(!winnerNames.length) return;
  } else {
    // Normal game: unchanged. Both sides need at least one rated player.
    if(!team1Names.length || !team2Names.length) return;
  }
  // Rating records take a write only with a league admin's pass.
  CSLeaguePass.run('league', () => Ratings.applyGame({
    db, dbRoot:'tally_kotb_pickup',
    gameId, source: ratingsSourceForSide(),
    ts: Date.now(), team1Names, team2Names, s1, s2, isForfeit: !!isForfeit
  })).catch(err => console.warn('rating apply failed', err));
}
function reverseRatingsLeague(gameId, t1, t2, subSlots){
  if(!window.Ratings || !db) return;
  CSLeaguePass.run('league', () => Ratings.reverseGame({
    db, dbRoot:'tally_kotb_pickup', gameId,
    team1Names: namesForRatedTeam(t1, subSlots),
    team2Names: namesForRatedTeam(t2, subSlots)
  })).catch(err => console.warn('rating reverse failed', err));
}

// Nothing here is allowed to run ahead of the write. The typed score lives only in the
// inputs and in lscore, so clearing lscore or repainting the court before Firebase has
// acknowledged the write is what destroys a score the director cannot get back.
// Everything downstream of the write now waits for a true.
async function saveScore(wid,round,court,t1s,t2s,idx){
  // The replay re-reads the score inputs, which the PIN modal does not disturb, so the
  // coach's typed values are the ones saved.
  if(!_scoreGate(function(){ saveScore(wid,round,court,t1s,t2s,idx); })) return;
  const s1=parseInt($('su-'+idx)?.value)||0;
  const s2=parseInt($('st-'+idx)?.value)||0;
  if(s1===s2){toast('Scores cannot be tied');return;}
  const t1=t1s.split(',').filter(Boolean);
  const t2=t2s.split(',').filter(Boolean);
  const id=gi('r');
  const ov=courtSubsFor(wid,round,idx);
  // The teams stored are ALWAYS the scheduled player ids. A marked slot keeps its id
  // and is recorded in subSlots, which is what calcStats and the rating resolver skip.
  // Nothing from the override map is ever written into a team, so a slot cannot hold
  // anything but a roster id.
  const subSlots=[...t1,...t2].filter(pid=>isSubMark(ov[pid]));
  const t1Saved=t1.slice(), t2Saved=t2.slice();
  // The court, not the result id, is the key: a fresh id is minted on every tap, so
  // keying on the id would let a second tap store the same game twice.
  const wKey='kotb:'+SIDE+':'+wid+':'+round+':'+court;
  if(!beginScoreWrite(wKey)){ toast('Still saving that court. Give it a moment.'); return; }
  const subject='Round '+round+', Court '+court+': the '+s1+'-'+s2+' score';
  // First score on this week locks it. Side is pinned at the call so the lock cannot
  // land on the other side if the header is tapped while the write is in the air. The
  // lock and the ratings are the two things that must still happen if the write is
  // queued and lands late, so they are the late follow-up too.
  const after=function(){
    _autoLockWeek(wid, SIDE);
    applyRatingsLeague(id, t1Saved, t2Saved, s1, s2, subSlots, false);
  };
  const outcome=await settleScoreWrite(
    fbSet(SIDE+'/results/'+id,{id,weekId:wid,round,court,t1:t1Saved,t2:t2Saved,s1,s2,isForfeit:false,subSlots:subSlots.length?subSlots:null,ts:Date.now()}),
    { key:wKey, subject:subject, onLanded:after,
      failTail:'did NOT save. It is still on screen. Check your connection, then tap Save Set again.',
      pendTail:'It is still on screen and nothing has been lost.',
      landed:'has now saved. Nothing to re-enter.' });
  // Anything but a confirmed write leaves the typed score alone: no lscore clear and no
  // repaint, so the inputs still hold it and a re-render restores it from lscore.
  if(outcome!=='ok') return;
  after();
  // Clear only the game just saved. Other rounds may have entry in progress.
  delete lscore[scoreKey(idx,SIDE,wid,round)];
  toast((s1>s2?'Win':'Loss')+' · '+s1+'–'+s2+' saved ✓');
  const _sy=window.scrollY;
  setTimeout(()=>{renderRoundPills();renderLiveCourts();window.scrollTo({top:_sy,behavior:'instant'});},400);
}

async function saveForfeit(wid,round,court,t1s,t2s,t1forfeit,idx){
  if(!_scoreGate(function(){ saveForfeit(wid,round,court,t1s,t2s,t1forfeit,idx); })) return;
  const t1=t1s.split(',').filter(Boolean);
  const t2=t2s.split(',').filter(Boolean);
  const id=gi('r');
  // Same rule saveScore follows. This path used to map the override value straight
  // into the team, which is how the literal marker string reached storage as a team
  // member. The teams are the scheduled ids and the marks go to subSlots.
  const overrides=courtSubsFor(wid,round,idx||0);
  const subSlots=[...t1,...t2].filter(pid=>isSubMark(overrides[pid]));
  const st1=t1.slice(),st2=t2.slice();
  const s1=t1forfeit?10:15, s2=t1forfeit?15:10;
  // Same court key as saveScore, so a forfeit and a score cannot both go in on one court.
  const wKey='kotb:'+SIDE+':'+wid+':'+round+':'+court;
  if(!beginScoreWrite(wKey)){ toast('Still saving that court. Give it a moment.'); return; }
  const subject='Round '+round+', Court '+court+': the forfeit';
  // A forfeit is a recorded result like any other, so it locks the week too.
  const after=function(){
    _autoLockWeek(wid, SIDE);
    applyRatingsLeague(id, st1, st2, s1, s2, subSlots, true);
  };
  const outcome=await settleScoreWrite(
    fbSet(SIDE+'/results/'+id,{id,weekId:wid,round,court,t1:st1,t2:st2,s1,s2,isForfeit:true,subSlots:subSlots.length?subSlots:null,ts:Date.now()}),
    { key:wKey, subject:subject, onLanded:after,
      failTail:'did NOT save. Check your connection, then record it again.',
      pendTail:'Nothing has been lost.',
      landed:'has now saved. Nothing to re-enter.' });
  if(outcome!=='ok') return;
  after();
  toast('Forfeit recorded · 15-10');
  const _sf=window.scrollY;
  setTimeout(()=>{renderRoundPills();renderLiveCourts();window.scrollTo({top:_sf,behavior:'instant'});},400);
}

function openEditResult(id){
  if(!_scoreGate(function(){ openEditResult(id); })) return;
  const r=((D[SIDE]||{}).results||{})[id];if(!r)return;
  window._editResultId=id;
  // Every slot is a roster player or empty. A legacy result may still hold a bare sub
  // name written by an older build, so show what is stored as a note and let the
  // director replace it with a real player. Saving can only ever write roster ids.
  const allP=Object.values(D[SIDE].players||{}).filter(p=>p&&p.name&&p.active!==false).sort((a,b)=>a.name.localeCompare(b.name));
  const subSet=new Set(Array.isArray(r.subSlots)?r.subSlots:[]);
  function pSelect(fid,val){
    const isRoster=!!gP(val);
    const wasSub=subSet.has(val);
    let opts='<option value="">No player</option>'+allP.map(p=>`<option value="${p.id}" ${p.id===val?'selected':''}>${p.name}</option>`).join('');
    const stray=(!isRoster&&typeof val==='string'&&val.trim())
      ? `<div style="font-size:11px;color:var(--loss);">Currently stored: ${pNR(val)}. Pick a player or leave empty.</div>`
      : '';
    return `<div style="display:flex;flex-direction:column;gap:4px;flex:1;">
      <select class="inp" id="${fid}-sel" style="font-size:13px;padding:8px;">${opts}</select>
      ${stray}
      <label style="font-size:11px;color:var(--gray);display:flex;align-items:center;gap:5px;cursor:pointer;">
        <input type="checkbox" id="${fid}-sub" ${wasSub?'checked':''}> a sub played this slot
      </label>
    </div>`;
  }
  const body=$('edit-result-body');
  body.innerHTML=
    `<div style="display:flex;gap:10px;margin-bottom:14px;align-items:flex-end;">
      <div style="flex:1;"><label style="font-size:11px;font-weight:700;color:var(--gray);display:block;margin-bottom:4px;">COURT</label>
        <input class="inp" type="number" id="er-court" value="${r.court}" min="1" max="8" style="font-size:14px;padding:8px;width:100%;"></div>
      <div style="flex:1;"><label style="font-size:11px;font-weight:700;color:var(--gray);display:block;margin-bottom:4px;">ROUND</label>
        <input class="inp" type="number" id="er-round" value="${r.round}" min="1" max="20" style="font-size:14px;padding:8px;width:100%;"></div>
    </div>
    <div style="font-family:'Bebas Neue';font-size:12px;letter-spacing:1.5px;color:var(--primary);margin-bottom:8px;">TEAM 1</div>
    <div style="display:flex;gap:8px;margin-bottom:14px;">${pSelect('er-t1p1',r.t1[0]||'')}${pSelect('er-t1p2',r.t1[1]||'')}</div>
    <div style="font-family:'Bebas Neue';font-size:12px;letter-spacing:1.5px;color:var(--primary);margin-bottom:8px;">TEAM 2</div>
    <div style="display:flex;gap:8px;margin-bottom:14px;">${pSelect('er-t2p1',r.t2[0]||'')}${pSelect('er-t2p2',r.t2[1]||'')}</div>
    <div style="font-family:'Bebas Neue';font-size:12px;letter-spacing:1.5px;color:var(--primary);margin-bottom:8px;">SCORE</div>
    <div style="display:flex;gap:12px;align-items:center;margin-bottom:4px;">
      <input class="inp" type="number" id="er-s1" value="${r.s1}" min="0" style="font-size:20px;font-weight:700;padding:10px;text-align:center;flex:1;">
      <span style="font-family:'Bebas Neue';font-size:18px;color:var(--gray);">:</span>
      <input class="inp" type="number" id="er-s2" value="${r.s2}" min="0" style="font-size:20px;font-weight:700;padding:10px;text-align:center;flex:1;">
    </div>`;
  $('edit-result-modal').classList.add('on');
}

async function saveEditResult(){
  const id=window._editResultId;if(!id)return;
  const r=((D[SIDE]||{}).results||{})[id];if(!r)return;
  // Roster ids only. There is no free-text path any more, so no code here can put a
  // name string into a team.
  const SLOTS=['er-t1p1','er-t1p2','er-t2p1','er-t2p2'];
  const resolveSel=pre=>{const sel=$(pre+'-sel');return sel&&sel.value?sel.value:'';};
  const court=parseInt($('er-court')?.value)||r.court;
  const round=parseInt($('er-round')?.value)||r.round;
  const t1=[resolveSel('er-t1p1'),resolveSel('er-t1p2')].filter(Boolean);
  const t2=[resolveSel('er-t2p1'),resolveSel('er-t2p2')].filter(Boolean);
  const s1=parseInt($('er-s1')?.value)||0;
  const s2=parseInt($('er-s2')?.value)||0;
  if(!t1.length||!t2.length){toast('Each team needs at least one player');return;}
  // Rebuild the sub flags from the checkboxes, so one set in error can be cleared
  // here rather than needing a direct database edit. Only a roster id still present
  // in a team can carry a flag.
  const inPlay=new Set([...t1,...t2]);
  const subSlots=SLOTS
    .map(pre=>({pre,val:resolveSel(pre)}))
    .filter(x=>x.val&&gP(x.val)&&inPlay.has(x.val)&&$(x.pre+'-sub')&&$(x.pre+'-sub').checked)
    .map(x=>x.val)
    .filter((v,i,a)=>a.indexOf(v)===i);
  if(s1===s2){toast('Scores cannot be tied');return;}
  // The result id is stable here, so it is a safe key.
  const wKey='kotb:edit:'+id;
  if(!beginScoreWrite(wKey)){ toast('Still saving that edit. Give it a moment.'); return; }
  const subject='Round '+round+', Court '+court+': the edit';
  // Ratings are only rewound once the replacement result is actually stored. Reversing
  // first meant a failed write left the old result standing with its ratings removed.
  // Closing the modal is guarded on it still showing this result, so a late close cannot
  // shut a box the director has since reopened on a different game.
  const after=function(){
    // The reversal must undo what was actually applied, so it uses the OLD flags.
    // The re-apply uses the NEW ones, which is what makes a flag change take effect.
    reverseRatingsLeague(id, r.t1||[], r.t2||[], r.subSlots||null);
    applyRatingsLeague(id, t1, t2, s1, s2, subSlots.length?subSlots:null, r.isForfeit===true);
    if(window._editResultId===id) $('edit-result-modal').classList.remove('on');
  };
  // Preserve the stored forfeit flag on edit; do not silently convert a forfeit to a rated game.
  const outcome=await settleScoreWrite(
    fbSet(SIDE+'/results/'+id,{...r,court,round,t1,t2,s1,s2,isForfeit:r.isForfeit===true,subSlots:subSlots.length?subSlots:null}),
    { key:wKey, subject:subject, onLanded:after,
      failTail:'did NOT save. The old result is unchanged and your edits are still in the box. '
        +'Check your connection, then tap Save again.',
      pendTail:'The old result still stands and your edits are still in the box.',
      landed:'has now saved.' });
  // The modal stays open with the edited values in it, so nothing has to be retyped.
  if(outcome!=='ok') return;
  after();
  toast('Result updated ✓');
  setTimeout(()=>{renderRoundPills();renderLiveCourts();},300);
}

async function delResult(id){
  if(!_scoreGate(function(){ delResult(id); })) return;
  const r=((D[SIDE]||{}).results||{})[id];
  const wKey='kotb:del:'+id;
  if(!beginScoreWrite(wKey)){ toast('Still clearing that result. Give it a moment.'); return; }
  const where=r?('Round '+r.round+', Court '+r.court+': '):'';
  const subject=where+'the result';
  // Same ordering rule as the edit path: nothing is rewound until the delete lands.
  const after=function(){ if(r) reverseRatingsLeague(id, r.t1||[], r.t2||[], r.subSlots||null); };
  const outcome=await settleScoreWrite(
    fbDel(SIDE+'/results/'+id),
    { key:wKey, subject:subject, onLanded:after,
      failTail:'was NOT cleared. It is still recorded and still counts in the standings. '
        +'Check your connection, then tap Clear again.',
      pendTail:'It is still showing as recorded until the delete lands.',
      landed:'has now been cleared.' });
  if(outcome!=='ok') return;
  after();
  toast('Result cleared');
  const _sd=window.scrollY;
  setTimeout(()=>{renderRoundPills();renderLiveCourts();window.scrollTo({top:_sd,behavior:'instant'});},400);
}

// ─── ROSTER IMPORT ───
function importRoster(input){
  const file = input.files[0];
  if(!file){return;}
  const preview = $('roster-import-preview');
  preview.innerHTML = '<div style="font-size:13px;color:var(--gray);padding:8px 0;">Reading file...</div>';

  const reader = new FileReader();
  reader.onload = function(e){
    try{
      if(typeof XLSX === 'undefined'){toast('Excel library not loaded');return;}
      const data = new Uint8Array(e.target.result);
      const wb = XLSX.read(data, {type:'array'});
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(ws, {header:1, defval:''});

      // Build players[] from columns 0 (Name), 1 (Email), 2 (Phone). Skip blank rows + likely header row.
      const players = [];
      rows.forEach((row, i) => {
        const name  = String(row[0]||'').trim();
        if(!name) return;
        const isHeader = /^(name|player|first|full|#)/i.test(name) && i === 0;
        if(isHeader) return;
        const email = String(row[1]||'').trim();
        const phone = String(row[2]||'').trim();
        players.push({name, email, phone});
      });

      if(!players.length){
        preview.innerHTML = '<div style="color:var(--loss);font-size:13px;padding:8px;">No names found. Make sure names are in the first column.</div>';
        return;
      }

      // Validate emails: every player must have a non-empty, well-formed email. Phone is optional.
      const emailRe = /^\S+@\S+\.\S+$/;
      const invalid = players.filter(p => !p.email || !emailRe.test(p.email));
      if(invalid.length){
        const bad = invalid.map(p => p.name).join(', ');
        preview.innerHTML = `
          <div style="background:#fee2e2;border:1px solid #fca5a5;border-radius:10px;padding:12px;margin-top:8px;font-size:13px;color:#7f1d1d;">
            <div style="font-weight:700;margin-bottom:6px;">These players need a valid email before importing:</div>
            <div>${bad}</div>
            <div style="font-size:11px;margin-top:8px;">Fix the spreadsheet and choose the file again. Phone is optional.</div>
          </div>`;
        return;
      }

      // Preview with confirm button.
      preview.innerHTML = `
        <div style="background:var(--light);border-radius:10px;padding:12px;margin-top:8px;">
          <div style="font-family:'Bebas Neue';font-size:12px;letter-spacing:1px;color:var(--primary);margin-bottom:8px;">
            Found ${players.length} player${players.length!==1?'s':''}. Review before importing:
          </div>
          <div style="max-height:200px;overflow-y:auto;margin-bottom:10px;">
            ${players.map((p,i)=>`<div style="padding:7px 0;border-bottom:1px solid var(--sand-border);font-size:14px;"><span style="font-weight:600;">${i+1}. ${p.name}</span> <span style="color:var(--gray);font-size:12px;">· ${p.email}${p.phone?' · '+p.phone:''}</span></div>`).join('')}
          </div>
          <div style="display:flex;gap:8px;">
            <button class="btn btn-p" style="flex:1;" onclick="confirmRosterImport(${JSON.stringify(players).replace(/"/g,'&quot;')})">
              ✓ Import All
            </button>
            <button class="btn btn-g" onclick="$('roster-import-preview').innerHTML='';$('roster-file').value='';">
              Cancel
            </button>
          </div>
          <div style="font-size:11px;color:var(--gray);margin-top:8px;">
            ⚠️ This adds to your existing roster; it won't delete players already there.
          </div>
        </div>`;
    }catch(err){
      console.error(err);
      preview.innerHTML = '<div style="color:var(--loss);font-size:13px;padding:8px;">Error reading file: '+err.message+'</div>';
    }
  };
  reader.readAsArrayBuffer(file);
  input.value = ''; // reset so same file can be re-selected
}

function confirmRosterImport(players){
  if(!players||!players.length)return;
  // Get existing player names to avoid exact duplicates
  const existing = new Set(
    Object.values(D[SIDE].players||{}).map(p=>p&&p.name?p.name.toLowerCase().trim():'')
  );
  // A player already on the roster is skipped, but their contact details still go to
  // the worker, so importing the same file again fills in what an earlier one missed.
  const idByName = {};
  Object.keys(D[SIDE].players||{}).forEach(k=>{ const p=D[SIDE].players[k]; if(p&&p.name) idByName[p.name.toLowerCase().trim()] = p.id || k; });
  let added = 0, skipped = 0;
  const contacts = [];
  players.forEach(p=>{
    const name  = (p && p.name  ? String(p.name).trim()  : '');
    const email = (p && p.email ? String(p.email).trim() : '');
    const phone = (p && p.phone ? String(p.phone).trim() : '');
    if(!name)return;
    if(existing.has(name.toLowerCase())){
      skipped++;
      const known = idByName[name.toLowerCase()];
      if(known && (email || phone)) contacts.push(rosterContactRow(known, email, phone));
      return;
    }
    const id = gi('p');
    // The roster is world readable, so it carries the name only. Email and phone go to
    // the worker, which keeps them where only the league admin can read them.
    fbSet(SIDE+'/players/'+id, {id, name, active:true});
    if(email || phone) contacts.push(rosterContactRow(id, email, phone));
    added++;
  });
  $('roster-import-preview').innerHTML = `
    <div style="background:#dcfce7;border-radius:10px;padding:12px;margin-top:8px;font-size:14px;">
      ✅ Added <strong>${added}</strong> player${added!==1?'s':''}${skipped?` · Skipped ${skipped} duplicate${skipped!==1?'s':''}`:''}.
      <div id="roster-contact-status" style="font-size:12px;margin-top:6px;color:var(--gray);">${contacts.length?'Saving contact details privately...':''}</div>
    </div>`;
  $('roster-file').value='';
  toast(added+' player'+(added!==1?'s':'')+' imported!');
  if(contacts.length) saveRosterContacts(contacts);
}

// Only the cells the sheet filled in: an empty cell leaves what is on file alone.
function rosterContactRow(id, email, phone){
  const row = { rosterId:id };
  if(email) row.email = email;
  if(phone) row.phone = phone;
  return row;
}

// Emails and phones from an import, stored privately by the worker under the league
// admin session (POST /league/contacts/save). The players are already on the roster
// either way; a failure only says the contact details still need saving.
async function saveRosterContacts(rows){
  const el = document.getElementById('roster-contact-status');
  const say = (msg, bad) => { if(el){ el.textContent = msg; el.style.color = bad ? 'var(--loss)' : 'var(--gray)'; } };
  const s = laGet(LA_SCOPE);
  if(!s){ say('Contact details were not saved: your admin session ended. Unlock admin and import the file again.', true); return; }
  try{
    const r = await fetch(LA_WORKER+'/league/contacts/save', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ token:s.token, scope:LA_SCOPE, sub:SIDE, rows:rows })
    });
    const j = await r.json().catch(()=>null);
    if(r.ok && j && j.ok){ say('Contact details saved privately. Only league admins can see them.'); return; }
    say('Contact details were not saved: '+((j && j.error) || 'try the import again.'), true);
  }catch(e){
    say('Contact details were not saved: '+LA_MSG_NET, true);
  }
}

// ─── EXCEL EXPORT ───
function exportExcel(){
  if(typeof XLSX==='undefined'){toast('Excel library not loaded');return;}
  const wb = XLSX.utils.book_new();
  const side = SIDE;
  const sideName = side==='kings'?'Kings':'Queens';

  // ── Sheet 1: Standings ──
  const players = Object.values(D[side].players||{}).filter(p=>p&&p.name);
  const standRows = players.map(p=>{
    const s = calcStats(p.id);
    return {Player:p.name, GP:s.gp, W:s.w, L:s.l, 'Win%':s.pct, PF:s.pf, PA:s.pa, '+/-':s.diff};
  }).sort((a,b)=>b['+/-']-a['+/-']);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(standRows), sideName+' Standings');

  // ── Sheet 2: All Results ──
  const results = Object.values(D[side].results||{}).sort((a,b)=>a.ts-b.ts);
  const resultRows = results.map(r=>{
    const week = D[side].weeks[r.weekId];
    const t1names = (r.t1||[]).map(id=>pNR(id)).join(' & ');
    const t2names = (r.t2||[]).map(id=>pNR(id)).join(' & ');
    const w1 = r.s1>r.s2;
    return {
      Week: week?('Week '+week.weekNum):(r.weekId||''),
      Date: week?week.date:'',
      Round: r.round,
      Court: r.court,
      'Team 1': t1names,
      'Score 1': r.s1,
      'Score 2': r.s2,
      'Team 2': t2names,
      Winner: w1?t1names:t2names,
      Forfeit: r.isForfeit?'Yes':'No'
    };
  });
  if(resultRows.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(resultRows), sideName+' Results');

  // ── Sheet 3: Partner History ──
  const phRows = [];
  players.forEach(p=>{
    const ph = partnerHistory(p.id);
    Object.entries(ph).forEach(([partnerId,s])=>{
      phRows.push({
        Player: p.name,
        Partner: pNR(partnerId),
        GP: s.gp, W: s.w, L: s.l,
        PF: s.pf, PA: s.pa, '+/-': s.pf-s.pa
      });
    });
  });
  if(phRows.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(phRows), sideName+' Partners');

  // ── Sheet 4: Weekly Schedule ──
  const schedRows = [];
  Object.values(D[side].weeks||{}).sort((a,b)=>a.weekNum-b.weekNum).forEach(week=>{
    (week.rounds||[]).forEach(rd=>{
      (rd.courts||[]).forEach(c=>{
        schedRows.push({
          Week: 'Week '+week.weekNum,
          Date: week.date,
          Round: rd.round,
          Court: c.court,
          'Team 1': (c.t1||[]).map(id=>pN(id)).join(' & '),
          'Team 2': (c.t2||[]).map(id=>pN(id)).join(' & '),
          'Sitting Out': (rd.sitting||[]).map(id=>pN(id)).join(', ')
        });
      });
    });
  });
  if(schedRows.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(schedRows), sideName+' Schedule');

  const today = td();
  XLSX.writeFile(wb, LC.exportPrefix+'_'+sideName+'_'+today+'.xlsx');
  toast('Exported! Check your Downloads ✓');
}

function downloadRosterTemplate(){
  if(typeof XLSX === 'undefined'){ toast('Excel library not loaded'); return; }
  var aoa = [
    ['Name', 'Email', 'Phone'],
    ['Alex Smith',  'alex@example.com',   '850-555-0101'],
    ['Jordan Lee',  'jordan@example.com', ''],
    ['Sam Rivera',  'sam@example.com',    '850-555-0103']
  ];
  var ws = XLSX.utils.aoa_to_sheet(aoa);
  var wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Roster');
  XLSX.writeFile(wb, 'KotB_Roster_Template.xlsx');
}

// ─── PIN SYSTEM ───
// --- PDF EXPORT (Schedule / Standings) - mirrors the 4v4 pattern ---
function _sideFullLabel(){ return SIDE==='kings' ? 'King of the Beach (Kings)' : 'Queen of the Beach (Queens)'; }
function _sideColor(){ return SIDE==='kings' ? [26,58,107] : [107,33,168]; }

function exportPdf(includeSchedule, includeStandings){
  const ns = window.jspdf;
  if(!ns || !ns.jsPDF){ toast('PDF library not loaded'); return; }
  const doc = new ns.jsPDF({unit:'pt', format:'letter'});
  if(typeof doc.autoTable !== 'function'){ toast('PDF table plugin missing'); return; }
  const sideName = SIDE==='kings' ? 'Kings' : 'Queens';
  const sideFull = _sideFullLabel();
  const col = _sideColor();
  const today = td();
  const generatedStr = new Date().toLocaleString();
  let kindParts = [];

  // Page 1 header
  doc.setFontSize(16); doc.setFont('helvetica','bold');
  doc.text(sideFull, 40, 50);
  doc.setFontSize(10); doc.setFont('helvetica','normal');
  doc.text('Generated: ' + generatedStr, 40, 66);
  let y = 84;

  if(includeSchedule){
    doc.setFontSize(14); doc.setFont('helvetica','bold');
    doc.text('Season Schedule', 40, y); y += 12;
    const weeks = Object.values(D[SIDE].weeks||{}).filter(w=>w && w.weekNum).sort((a,b)=>a.weekNum-b.weekNum);
    if(!weeks.length){
      doc.setFontSize(10); doc.setFont('helvetica','italic');
      doc.text('(no schedule generated yet)', 40, y+14); y += 30;
    } else {
      weeks.forEach(w=>{
        const rounds = Object.values(w.rounds||[]).filter(Boolean).sort((a,b)=>(a.round||0)-(b.round||0));
        let tag = '';
        if(w.skipped) tag = '  (skipped)';
        else if(w.cancelled) tag = '  (cancelled)';
        const weekHdr = 'Week ' + w.weekNum + (w.date ? '  -  ' + w.date : '') + tag;
        // Week header strip (colored)
        doc.autoTable({
          head: [[weekHdr]], body: [], startY: y, theme:'plain',
          headStyles:{fontSize:11, fontStyle:'bold', fillColor:col, textColor:[255,255,255]},
          margin:{left:40, right:40}, tableWidth:'auto'
        });
        y = doc.lastAutoTable.finalY + 4;
        // Build match rows for the night
        let body = [];
        if(!rounds.length){
          body = [['-','-','(no schedule generated for this week)','','']];
        } else {
          rounds.forEach(rd=>{
            const courts = Object.values(rd.courts||[]).filter(Boolean).sort((a,b)=>(a.court||0)-(b.court||0));
            const sitting = Object.values(rd.sitting||[]).map(id=>pN(id)).filter(Boolean).join(', ');
            if(!courts.length){
              body.push([rd.round||'', '-', '(no courts)', '', sitting]);
            } else {
              courts.forEach((c,ci)=>{
                body.push([
                  ci===0 ? (rd.round||'') : '',
                  c.court||'',
                  (c.t1||[]).map(id=>pN(id)).join(' & '),
                  (c.t2||[]).map(id=>pN(id)).join(' & '),
                  ci===0 ? sitting : ''
                ]);
              });
            }
          });
        }
        doc.autoTable({
          head: [['Round','Court','Team 1','Team 2','Sitting Out']],
          body: body, startY: y, theme:'striped',
          headStyles:{fontSize:10, fontStyle:'bold', fillColor:col, textColor:[255,255,255]},
          bodyStyles:{fontSize:9},
          margin:{left:40, right:40},
          columnStyles:{0:{halign:'center', cellWidth:46}, 1:{halign:'center', cellWidth:46}}
        });
        y = doc.lastAutoTable.finalY + 14;
      });
    }
    kindParts.push('Schedule');
  }

  if(includeStandings){
    if(includeSchedule) doc.addPage();
    let sy = 50;
    doc.setFontSize(16); doc.setFont('helvetica','bold');
    doc.text(sideFull, 40, sy); sy += 16;
    doc.setFontSize(14);
    doc.text('Standings', 40, sy); sy += 12;
    doc.setFontSize(10); doc.setFont('helvetica','normal');
    doc.text('Generated: ' + generatedStr, 40, sy+4); sy += 22;

    const players = Object.values(D[SIDE].players||{}).filter(p=>p && p.name);
    const rows = players.map(p=>({name:p.name, s:calcStats(p.id)})).sort((a,b)=>b.s.diff-a.s.diff);
    if(!rows.length){
      doc.setFont('helvetica','italic');
      doc.text('(no players yet)', 40, sy);
    } else {
      const body = rows.map((r,i)=>[
        i+1, r.name, r.s.gp, r.s.w, r.s.l, r.s.pct, r.s.pf, r.s.pa,
        r.s.gp>0 ? pm(r.s.diff) : '-'
      ]);
      doc.autoTable({
        head: [['Rank','Player','GP','W','L','Win%','PF','PA','+/-']],
        body: body, startY: sy, theme:'striped',
        headStyles:{fontSize:10, fontStyle:'bold', fillColor:col, textColor:[255,255,255]},
        bodyStyles:{fontSize:9},
        margin:{left:40, right:40},
        columnStyles:{0:{halign:'center'},2:{halign:'center'},3:{halign:'center'},4:{halign:'center'},5:{halign:'center'},6:{halign:'center'},7:{halign:'center'},8:{halign:'center'}}
      });
    }
    kindParts.push('Standings');
  }

  if(!kindParts.length) return;
  const kind = kindParts.length===2 ? 'Full' : kindParts[0];
  doc.save(LC.exportPrefix + '_' + sideName + '_' + kind + '_' + today + '.pdf');
  toast('PDF exported! Check your Downloads.');
}

function runExportPdf(){
  const includeSchedule  = !!($('kotb-exp-schedule')  && $('kotb-exp-schedule').checked);
  const includeStandings = !!($('kotb-exp-standings') && $('kotb-exp-standings').checked);
  if(!includeSchedule && !includeStandings){ toast('Pick at least one section'); return; }
  exportPdf(includeSchedule, includeStandings);
}

let _pinEntry='',_pinAction=null;
let _scoreUnlocked=false;
// Gate for every scoring action. Callers pass a thunk that repeats the exact call they
// were about to make, and the PIN dispatch runs it once the PIN is correct. Without the
// thunk the first tap of a session opened the PIN pad, returned false, and the coach's
// input was gone: the score looked recorded because the unlock toast reads like success,
// but nothing was ever written. Same _pendingX shape the other PIN actions use.
function _scoreGate(replay){
  if(_scoreUnlocked) return true;
  _pendingScoreAction = (typeof replay === 'function') ? replay : null;
  _pinAction='score';_pinEntry='';updatePinDots();
  $('pin-error').textContent='';
  $('pin-modal-title').textContent='Admin PIN: Scoring';
  $('pin-modal').classList.add('on');
  return false;
}
function promptCancelNight(){_pinAction='cancel';_pinEntry='';updatePinDots();$('pin-error').textContent='';$('pin-modal-title').textContent='Admin PIN: Cancel Night';$('pin-modal').classList.add('on');}
// ─── LEAGUE ADMIN SESSION (PIN verified by the worker) ───
// The pad posts the PIN to /auth/league-admin-session and unlocks only on ok. The
// session {token, scope, expiresAt} lives in sessionStorage, keyed per scope, and is
// re-checked with /auth/league-admin-check on load before anything unlocks.
const LA_WORKER = 'https://courtsense-email-worker.markmcnees-479.workers.dev';
const LA_KEY = 'cs_admin_session:';
const LA_MSG_RATE = 'Too many attempts. Try again in 15 minutes.';
const LA_MSG_NET = "Can't reach CourtSense right now. Try again in a moment.";
function laClear(scope){ try{ sessionStorage.removeItem(LA_KEY+scope); }catch(e){} }
function laGet(scope){
  let s = null;
  try{ s = JSON.parse(sessionStorage.getItem(LA_KEY+scope) || 'null'); }catch(e){ s = null; }
  if(s && typeof s.token === 'string' && typeof s.expiresAt === 'number' && s.expiresAt > Date.now()) return s;
  laClear(scope);
  return null;
}
// The database takes a league change only from this session, and a chat post only from the
// signed-in player (league-pass.js).
CSLeaguePass.init({
  scope: LA_SCOPE,
  leagueToken: function(){ const s = laGet(LA_SCOPE); return s ? s.token : ''; },
  accountToken: function(){ return window.CourtSenseAuth ? CourtSenseAuth.getSessionToken() : ''; }
});
// Resolves 'ok', 'bad', 'rate' or 'net'. Only 'ok' stores a session.
async function laVerifyPin(scope, pin){
  let r, res;
  try{
    r = await fetch(LA_WORKER+'/auth/league-admin-session', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ scope: scope, pin: pin })
    });
  }catch(e){ return 'net'; }
  if(r.status === 429) return 'rate';
  if(r.status >= 500) return 'net';
  try{ res = await r.json(); }catch(e){ return 'net'; }
  if(res && res.ok === true && typeof res.token === 'string' && typeof res.expiresAt === 'number'){
    try{ sessionStorage.setItem(LA_KEY+scope, JSON.stringify({ token: res.token, scope: res.scope || scope, expiresAt: res.expiresAt })); }catch(e){}
    await CSLeaguePass.warm('league');
    return 'ok';
  }
  return 'bad';
}
// True only when the worker confirms the stored session still covers this scope.
// A rejected session is cleared; a network failure keeps it and stays locked.
async function laRestore(scope){
  const s = laGet(scope);
  if(!s) return false;
  let res;
  try{
    const r = await fetch(LA_WORKER+'/auth/league-admin-check', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ token: s.token, scope: scope })
    });
    res = await r.json();
  }catch(e){ return false; }
  if(res && res.ok === true){ await CSLeaguePass.warm('league'); return true; }
  laClear(scope);
  return false;
}

// ─── LINK PLAYER ACCOUNTS (Admin tab) ───
// Each roster player can be linked to a CourtSense account, so later features (weather
// votes, marking yourself out) know who is who. The links live in the worker only
// (league_links), and every call carries the league admin session token. A stale or
// missing session opens the PIN pad and retries the same call. Names only: no email or
// phone is ever sent here.
let _lnRows=null, _lnSide=null, _lnSig='', _lnLoading=false, _lnFind=null, _lnResults=[], _lnPending=null, _lnTimer=null;
async function lnCall(path, body){
  const s=laGet(LA_SCOPE);
  if(!s) return { status:401, j:null };
  try{
    const r=await fetch(LA_WORKER+path, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify(Object.assign({ token:s.token, scope:LA_SCOPE }, body))
    });
    let j=null; try{ j=await r.json(); }catch(e){}
    return { status:r.status, j:j };
  }catch(e){ return { status:0, j:null }; }
}
// Runs a links call; on 401 asks for the PIN and replays it.
async function lnRun(path, body, onOk){
  const res=await lnCall(path, body);
  if(res.status===401){
    laClear(LA_SCOPE);
    // Chain, so two calls that both hit an expired session both replay after one PIN.
    const prev=_lnPending;
    _lnPending=function(){ if(prev) prev(); lnRun(path, body, onOk); };
    _pinAction='links';_pinEntry='';updatePinDots();$('pin-error').textContent='';
    $('pin-modal-title').textContent='Admin PIN: Link Accounts';$('pin-modal').classList.add('on');
    return;
  }
  if(res.status===0){ toast(LA_MSG_NET); return; }
  if(!res.j || res.j.ok!==true){ toast((res.j && res.j.error) || 'Something went wrong. Try again.'); return; }
  onOk(res.j);
}
function lnRosterSig(){
  const P=D[SIDE].players||{};
  return Object.keys(P).sort().map(k=>k+':'+((P[k]&&P[k].name)||'')).join('|');
}
// Called on every planner refresh. Loads only when the side or the roster changed, and
// never while a search box is open, so typing is not interrupted by live updates.
function renderLinkAccounts(){
  if(!$('linklist')) return;
  if(_lnLoading || _lnFind) return;
  if(_lnRows && _lnSide===SIDE && _lnSig===lnRosterSig()) return;
  lnReload();
}
function lnReload(){
  if(!$('linklist')) return;
  const side=SIDE;
  _lnLoading=true; _lnFind=null;
  if(_lnSide!==side){ _lnRows=null; $('linklist').innerHTML='<p style="font-size:13px;color:var(--gray);">Loading...</p>'; }
  lnRun('/league/links/list', { sub:side }, function(j){
    if(side!==SIDE) return;
    _lnRows=Array.isArray(j.rows)?j.rows:[]; _lnSide=side; _lnSig=lnRosterSig();
    drawLinks();
  }).finally(function(){ _lnLoading=false; });
}
function drawLinks(){
  const el=$('linklist'); if(!el) return;
  const rows=_lnRows||[];
  const nSug=rows.filter(r=>!r.linked&&r.suggest).length;
  const nLinked=rows.filter(r=>r.linked).length;
  if($('linkcnt')) $('linkcnt').textContent=rows.length?(nLinked+' of '+rows.length+' linked'):'';
  lnCoverage(nLinked, rows.length, 'players');
  const all=$('link-confirm-all');
  if(all){ all.disabled=!nSug; all.textContent=nSug?('Confirm all suggestions ('+nSug+')'):'Confirm all suggestions'; }
  if(!rows.length){ el.innerHTML='<p style="font-size:13px;color:var(--gray);">No players on this roster yet.</p>'; return; }
  el.innerHTML=rows.map(function(r){
    const id=escAttr(r.rosterId);
    let status, acts;
    if(r.linked){
      status='Linked: '+esc(r.linked.name);
      acts='<button class="btn btn-g btn-sm" onclick="lnUnlink(\''+id+'\')">Unlink</button>';
    } else if(r.suggest){
      status='Suggested: '+esc(r.suggest.name);
      acts='<button class="btn btn-a btn-sm" onclick="lnConfirm(\''+id+'\')">Confirm</button><button class="btn btn-g btn-sm" onclick="lnOpenFind(\''+id+'\')">Find</button>';
    } else {
      status='Not linked';
      acts='<button class="btn btn-g btn-sm" onclick="lnOpenFind(\''+id+'\')">Find</button>';
    }
    let html='<div class="pitem"><div style="flex:1;min-width:0;"><div class="pname2">'+esc(r.label)+'</div>'
      +'<div style="font-size:12px;color:var(--gray);margin-top:2px;">'+status+'</div></div>'
      +'<div class="pacts">'+acts+'</div></div>';
    if(_lnFind===r.rosterId){
      html+='<div style="margin:-2px 0 10px;padding:10px;border:1.5px solid var(--sand-border);border-radius:10px;">'
        +'<div style="display:flex;gap:8px;"><input class="inp" id="ln-q" placeholder="Type a name" style="flex:1;" oninput="lnSearch(this.value)">'
        +'<button class="btn btn-g btn-sm" onclick="lnCloseFind()">Cancel</button></div>'
        +'<div id="ln-res" style="margin-top:8px;"></div></div>';
    }
    return html;
  }).join('');
  if(_lnFind && $('ln-q')) $('ln-q').focus();
}
// Under 75% linked, a weather vote can be decided by a few people: say so.
function lnCoverage(n, m, who){
  const el=$('link-warn'); if(!el) return;
  if(m>0 && n/m<0.75){
    el.textContent='Only '+n+' of '+m+' '+who+' are linked. Weather votes may be decided by a small group.';
    el.style.display='block';
  } else { el.textContent=''; el.style.display='none'; }
}
function lnRow(id){ return (_lnRows||[]).filter(r=>r.rosterId===id)[0]||null; }
function lnOpenFind(id){ _lnFind=id; _lnResults=[]; drawLinks(); }
function lnCloseFind(){ _lnFind=null; _lnResults=[]; drawLinks(); }
function lnSearch(v){
  clearTimeout(_lnTimer);
  const q=String(v||'').trim();
  if(q.length<2){ _lnResults=[]; lnDrawResults(q.length?'Keep typing...':''); return; }
  _lnTimer=setTimeout(function(){
    lnRun('/league/links/search', { q:q }, function(j){
      _lnResults=Array.isArray(j.results)?j.results:[];
      lnDrawResults(_lnResults.length?'':'No accounts match that name.');
    });
  }, 300);
}
function lnDrawResults(note){
  const box=$('ln-res'); if(!box) return;
  if(note){ box.innerHTML='<div style="font-size:13px;color:var(--gray);">'+esc(note)+'</div>'; return; }
  box.innerHTML=_lnResults.map(function(x,i){
    return '<button class="btn btn-g btn-sm" style="margin:0 6px 6px 0;text-align:left;" onclick="lnPick('+i+')">'+esc(x.name)+lnMetaHtml(x)+'</button>';
  }).join('');
}
// The small gray line that tells same-name accounts apart: account key, the month it
// joined, and where it is already linked in this league. Parts with no data are left out.
const LN_SUB_LABEL={kings:'Kings',queens:'Queens',rec:'Rec',comp:'Comp'};
function lnMetaHtml(x){
  const parts=['id '+x.accountId];
  if(x.joined) parts.push('joined '+x.joined);
  if(Array.isArray(x.linkedIn)&&x.linkedIn.length) parts.push('already linked ('+x.linkedIn.map(s=>LN_SUB_LABEL[s]||s).join(', ')+')');
  return '<div style="font-size:11px;font-weight:400;color:var(--gray);margin-top:2px;">'+esc(parts.join(' · '))+'</div>';
}

// ─── LEAGUE SETTINGS AND SCOREKEEPERS (Admin tab) ───
// Start time, venue and director email for weather calls, plus who may open a weather
// poll. Stored in the worker only (league_settings), per side, through the same league
// admin token and PIN replay as the link card. The director email never comes back to
// the page: only a masked form, shown as the placeholder.
let _stSide=null, _stLoading=false, _stPresets=[], _stSkResults=[], _stSkTimer=null;
function renderLeagueSettings(){
  if(!$('st-time')) return;
  if(_stLoading || _stSide===SIDE) return;
  stLoad();
}
function stLoad(){
  const side=SIDE;
  _stLoading=true;
  lnRun('/league/settings/get', { sub:side }, function(j){
    if(side!==SIDE) return;
    _stSide=side; stFill(j);
  }).finally(function(){ _stLoading=false; });
}
function stFill(j){
  _stPresets=Array.isArray(j.venuePresets)?j.venuePresets:[];
  $('st-time').value=j.startTime||'';
  const v=j.venue||null;
  const opts=['<option value="">Not set</option>']
    .concat(_stPresets.map(p=>'<option value="'+esc(p.key)+'">'+esc(p.name)+'</option>'))
    .concat(['<option value="custom">Custom</option>']);
  $('st-venue').innerHTML=opts.join('');
  $('st-venue').value=v?(v.key==='custom'?'custom':v.key):'';
  $('st-vname').value=(v&&v.key==='custom')?v.name:'';
  $('st-vlat').value=(v&&v.key==='custom')?String(v.lat):'';
  $('st-vlon').value=(v&&v.key==='custom')?String(v.lon):'';
  stVenueChange();
  // Where the weather check reads its forecast, so a mistyped custom venue stands out.
  const fa=$('st-farea');
  if(fa){ fa.textContent=v&&v.forecastCity?('Forecast area: '+v.forecastCity):''; fa.style.display=v&&v.forecastCity?'block':'none'; }
  $('st-email').value='';
  $('st-email').placeholder=j.directorEmailMasked||'Not set';
  stDrawScorekeepers(Array.isArray(j.scorekeepers)?j.scorekeepers:[]);
}
function stVenueChange(){ $('st-custom').style.display=$('st-venue').value==='custom'?'block':'none'; }
function stSave(){
  const body={ sub:SIDE, startTime:$('st-time').value||'', venueKey:$('st-venue').value };
  if(body.venueKey==='custom') body.venueCustom={ name:$('st-vname').value.trim(), lat:$('st-vlat').value.trim(), lon:$('st-vlon').value.trim() };
  // A blank email box means leave it as it is; Clear is the only way to remove it.
  const e=$('st-email').value.trim();
  if(e) body.directorEmail=e;
  lnRun('/league/settings/set', body, function(j){ stFill(j); toast('Settings saved'); });
}
function stClearEmail(){
  if(!confirm('Clear the director email? Cancel notices will have no one to go to until you add one.')) return;
  lnRun('/league/settings/set', { sub:SIDE, directorEmail:'' }, function(j){ stFill(j); toast('Director email cleared'); });
}
function stDrawScorekeepers(list){
  const el=$('st-sk'); if(!el) return;
  if(!list.length){ el.innerHTML='<p style="font-size:13px;color:var(--gray);">No scorekeepers yet.</p>'; return; }
  el.innerHTML=list.map(function(s){
    return '<div class="pitem"><div style="flex:1;min-width:0;"><div class="pname2">'+esc(s.name)+'</div>'
      +lnMetaHtml({ accountId:s.accountId, joined:s.joined })+'</div>'
      +'<div class="pacts"><button class="btn btn-g btn-sm" onclick="stSkRemove(\''+escAttr(s.accountId)+'\')">Remove</button></div></div>';
  }).join('');
}
function stSkSearch(v){
  clearTimeout(_stSkTimer);
  const box=$('st-sk-res'); const q=String(v||'').trim();
  if(q.length<2){ _stSkResults=[]; if(box) box.innerHTML=q.length?'<div style="font-size:13px;color:var(--gray);">Keep typing...</div>':''; return; }
  _stSkTimer=setTimeout(function(){
    lnRun('/league/links/search', { q:q }, function(j){
      _stSkResults=Array.isArray(j.results)?j.results:[];
      const b=$('st-sk-res'); if(!b) return;
      b.innerHTML=_stSkResults.length?_stSkResults.map(function(x,i){
        return '<button class="btn btn-g btn-sm" style="margin:0 6px 6px 0;text-align:left;" onclick="stSkAdd('+i+')">'+esc(x.name)+lnMetaHtml(x)+'</button>';
      }).join(''):'<div style="font-size:13px;color:var(--gray);">No accounts match that name.</div>';
    });
  }, 300);
}
function stSkAdd(i){
  const x=_stSkResults[i]; if(!x) return;
  lnRun('/league/settings/scorekeeper', { sub:SIDE, accountId:x.accountId, on:true }, function(j){
    _stSkResults=[]; $('st-sk-q').value=''; $('st-sk-res').innerHTML='';
    stDrawScorekeepers(Array.isArray(j.scorekeepers)?j.scorekeepers:[]);
    toast('Scorekeeper added');
  });
}
function stSkRemove(id){
  if(!confirm('Remove this scorekeeper?')) return;
  lnRun('/league/settings/scorekeeper', { sub:SIDE, accountId:id, on:false }, function(j){
    stDrawScorekeepers(Array.isArray(j.scorekeepers)?j.scorekeepers:[]);
    toast('Scorekeeper removed');
  });
}
function lnPick(i){
  const x=_lnResults[i]; if(!x || !_lnFind) return;
  lnSet(_lnFind, x.accountId, 'manual');
}
function lnConfirm(id){
  const r=lnRow(id); if(!r || !r.suggest) return;
  lnSet(id, r.suggest.accountId, 'confirm');
}
function lnUnlink(id){
  const r=lnRow(id); if(!r || !r.linked) return;
  if(!confirm('Unlink '+r.label+' from '+r.linked.name+'?')) return;
  lnSet(id, null, 'manual');
}
function lnSet(id, accountId, via){
  lnRun('/league/links/set', { sub:SIDE, rosterId:id, accountId:accountId, via:via }, function(){
    toast(accountId?'Linked':'Unlinked');
    _lnFind=null; _lnResults=[];
    lnReload();
  });
}
function lnConfirmAll(){
  const n=(_lnRows||[]).filter(r=>!r.linked&&r.suggest).length;
  if(!n) return;
  if(!confirm('Link '+n+' player'+(n===1?'':'s')+' to their suggested account'+(n===1?'':'s')+'? Check the suggestions first; you can unlink any of them later.')) return;
  lnRun('/league/links/confirm-all', { sub:SIDE }, function(j){
    toast('Linked '+(j.linked||0)+' player'+(j.linked===1?'':'s'));
    lnReload();
  });
}

// ─── WEATHER POLL ───
// The worker runs the poll (league_polls); these cards only show it and act on it.
// Admin card (Admin tab): open the poll, watch the count, undo a weather cancel, all with
// the league admin token and the same PIN replay as the cards above. Player card (top of
// Standings): appears only while a poll is open or a call was made for tonight or later;
// signed-in voters vote here, everyone else sees the count. Times come from the worker
// already in Eastern 12-hour form.
const POLL_LEAGUE={kings:'Kings',queens:'Queens'};
let _authReady=Promise.resolve();
let _ap={side:null,data:null,test:null,loading:false};
let _pc={side:null,data:null,at:0,timer:null,loading:false};
function pollNeeds(e){ return Math.ceil(e*3/5); }
function pollCountsLine(c){
  if(!c) return '';
  return c.cast+' of '+c.eligible+' voted (needs '+pollNeeds(c.eligible)+'). Cancel '+c.cancel+', Play '+c.play+'.';
}
// The worker says 'tonight' or the date (Eastern), so the device clock never decides.
function pollPhrase(d){ return d.nightPhrase||d.dateLabel||''; }
function pollWhen(d){ const n=pollPhrase(d); return n==='tonight'?n:('on '+n); }

function renderPollAdmin(){
  if(!$('poll-admin')) return;
  if(_ap.loading || _ap.side===SIDE) return;
  apLoad();
}
function apLoad(){
  const side=SIDE;
  _ap.loading=true;
  lnRun('/league/poll/status', { sub:side }, function(j){
    if(side!==SIDE) return;
    _ap.side=side; _ap.data=j; apDraw();
    // The latest test poll for this league, shown under the real controls.
    lnRun('/league/poll/test-status', { sub:side }, function(t){ if(side!==SIDE) return; _ap.test=t; apDraw(); });
  }).finally(function(){ _ap.loading=false; });
}
function apRefresh(){ _ap.side=null; apLoad(); }
function apDraw(){
  const el=$('poll-admin'); if(!el) return;
  const d=_ap.data; if(!d){ el.innerHTML=''; return; }
  const gray=t=>'<p style="font-size:13px;color:var(--gray);margin-top:6px;">'+esc(t)+'</p>';
  const line=t=>'<p style="font-size:14px;margin-bottom:6px;">'+esc(t)+'</p>';
  const refresh='<button class="btn btn-g btn-sm" onclick="apRefresh()">Refresh</button>';
  let html='';
  if(!d.poll){
    if(!d.night){ html=gray((d.canOpen&&d.canOpen.reason)||'There is no upcoming league night to poll.'); }
    else {
      html=line('Next night: '+d.night.dateLabel+'.');
      html+=(d.canOpen&&d.canOpen.reason)?gray(d.canOpen.reason):'<button class="btn btn-a btn-sm" onclick="apOpen()">Open weather poll</button>';
    }
  } else if(d.status==='open'){
    html=line('Poll open. Closes '+d.closesLabel+'.')+line(pollCountsLine(d.counts))+refresh;
  } else if(d.status==='closing'){
    html=line('Voting closed. Making the call now.')+refresh;
  } else if(d.status==='undone'){
    html=line('Cancellation undone. Back on.');
  } else if(d.decision==='cancel'){
    html=line('Canceled by weather vote.'+(d.makeupLabel?(' Makeup '+d.makeupLabel+'.'):''))
      +'<button class="btn btn-d btn-sm" onclick="apUndo()">Undo cancellation</button>';
  } else {
    html=line('Playing '+pollWhen(d)+'. '+d.counts.cancel+' cancel, '+d.counts.play+' play.');
  }
  el.innerHTML=html+apTestHtml();
}
// Test polls: a dry run for the director. Same flow, but only the given email and the
// director are emailed, every email says TEST, and nothing in the league changes.
function apTestHtml(){
  const t=_ap.test&&_ap.test.test;
  let line='';
  if(t){
    if(t.status==='open') line='Test poll: open, closes '+t.closesLabel+'. '+t.counts.cast+' of '+t.counts.eligible+' voted.';
    else if(t.status==='closing') line='Test poll: voting closed, making the call now.';
    else if(t.status==='undone') line='Test poll: cancel undone. Back on.';
    else if(t.decision) line='Test poll: decided '+t.decision+'.'+(t.decision==='cancel'&&t.makeupWouldLabel?(' Would make up '+t.makeupWouldLabel+'.'):'');
  }
  return '<div style="margin-top:14px;padding-top:12px;border-top:1px solid #00000014;">'
    +(line?'<p style="font-size:13px;color:var(--gray);margin-bottom:8px;">'+esc(line)+'</p>':'')
    +'<button class="btn btn-g btn-sm" onclick="apTest()">Send a test poll</button></div>';
}
function apTest(){
  const email=String(prompt('Send the test poll to which email?','')||'').trim();
  if(!email) return;
  if(!/^\S+@\S+\.\S+$/.test(email)){ toast("That email doesn't look right."); return; }
  const dir=!!(_ap.test&&_ap.test.directorSet);
  if(!confirm('Send a test poll to '+email+(dir?' and the director':'')+'? It closes in 20 minutes. Nothing in the league changes.')) return;
  lnRun('/league/poll/test-open', { sub:SIDE, testEmail:email }, function(j){ toast(j.existing?'A test poll is already running.':'Test poll sent. Check your email.'); apRefresh(); });
}
function apOpen(){
  const d=_ap.data; if(!d||!d.night) return;
  if(!confirm('Open a weather poll for '+(POLL_LEAGUE[SIDE]||SIDE)+' on '+d.night.dateLabel+'? Every eligible voter gets an email.')) return;
  lnRun('/league/poll/open', { sub:SIDE }, function(j){ toast('Weather poll open. '+j.eligibleCount+' voters emailed.'); apRefresh(); pcLoad(); });
}
function apUndo(){
  const d=_ap.data; if(!d||!d.poll) return;
  if(!confirm('Undo the weather cancellation? League goes back on, the makeup week is removed, and everyone is emailed.')) return;
  lnRun('/league/poll/undo', { sub:SIDE, n:d.poll.nightKey }, function(){ toast('Cancellation undone'); apRefresh(); pcLoad(); });
}

function pcToken(){
  try{ return (window.CourtSenseAuth&&CourtSenseAuth.getSessionToken&&CourtSenseAuth.getSessionToken())||null; }catch(e){ return null; }
}
async function pcFetch(path, body){
  try{
    const r=await fetch(LA_WORKER+path, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
    let j=null; try{ j=await r.json(); }catch(e){}
    return { status:r.status, j:j };
  }catch(e){ return { status:0, j:null }; }
}
// Standings refreshes on every live update, so only ask the worker when the side changed
// or the last answer is over 30 seconds old.
function pcMaybeLoad(){
  if(!$('poll-player') || _pc.loading) return;
  if(_pc.side===SIDE && Date.now()-_pc.at<30000) return;
  pcLoad();
}
async function pcLoad(){
  if(!$('poll-player')) return;
  const side=SIDE;
  _pc.loading=true;
  try{
    await Promise.race([_authReady, new Promise(function(r){ setTimeout(r, 6000); })]);
    const body={ scope:LA_SCOPE, sub:side };
    const tok=pcToken(); if(tok) body.sessionToken=tok;
    const res=await pcFetch('/league/poll/status', body);
    if(side!==SIDE) return;
    _pc.side=side; _pc.at=Date.now();
    _pc.data=(res.j&&res.j.ok===true)?res.j:null;
    pcDraw(); pcSchedule();
  } finally { _pc.loading=false; }
}
// While a poll is open, refresh every 60 seconds, and only while the page is visible.
function pcSchedule(){
  if(_pc.timer){ clearInterval(_pc.timer); _pc.timer=null; }
  if(_pc.data && _pc.data.status==='open'){
    _pc.timer=setInterval(function(){ if(document.visibilityState==='visible') pcLoad(); }, 60000);
  }
}
function pcDraw(){
  const el=$('poll-player'); if(!el) return;
  const d=_pc.data;
  const league=POLL_LEAGUE[SIDE]||SIDE;
  const card=b=>'<div class="card" style="border:2px solid #d4a843;"><div class="ctitle"><span class="bar" style="background:#d4a843;"></span>Weather check</div>'+b+'</div>';
  const p=t=>'<p style="font-size:14px;margin-bottom:6px;">'+esc(t)+'</p>';
  const gray=t=>'<p style="font-size:13px;color:var(--gray);margin-top:6px;">'+esc(t)+'</p>';
  if(!d){ el.innerHTML=''; return; }
  if(!d.poll){
    if(d.you&&d.you.scorekeeper&&d.night){
      el.innerHTML=card(p('Next night: '+d.night.dateLabel+'.')+((d.canOpen&&d.canOpen.reason)?gray(d.canOpen.reason):'<button class="btn btn-a btn-sm" onclick="pcOpen()">Open weather poll</button>'));
    } else el.innerHTML='';
    return;
  }
  if(d.status==='open'){
    let b=p('Weather check for '+league+' '+pollWhen(d)+'. Vote by '+d.closesLabel+'.');
    if(d.you&&d.you.eligible){
      const on=v=>d.you.vote===v;
      b+='<div style="display:flex;gap:8px;margin:8px 0;">'
        +'<button class="btn btn-sm" style="flex:1;background:#b42318;color:#fff;'+(on('cancel')?'outline:3px solid #d4a843;':'opacity:'+(d.you.vote?'.55':'1')+';')+'" onclick="pcVote(\'cancel\')">'+(on('cancel')?'&#10003; ':'')+'Cancel '+esc(pollPhrase(d))+'</button>'
        +'<button class="btn btn-sm" style="flex:1;background:#1e7e34;color:#fff;'+(on('play')?'outline:3px solid #d4a843;':'opacity:'+(d.you.vote?'.55':'1')+';')+'" onclick="pcVote(\'play\')">'+(on('play')?'&#10003; ':'')+'Let\'s play</button></div>';
      b+=gray(pollCountsLine(d.counts));
    } else if(d.you){
      b+=gray(pollCountsLine(d.counts))+gray('Only linked players can vote. Ask the league director to link your account.');
    } else {
      b+=gray(pollCountsLine(d.counts))+gray('Check your email for your vote link, or sign in to vote.');
    }
    el.innerHTML=card(b);
    return;
  }
  if(d.status==='closing'){ el.innerHTML=card(p('Voting closed. Making the call now.')); return; }
  if(d.status==='undone'){ el.innerHTML=card(p('League is back on '+pollWhen(d)+'.'+(d.firstServe?(' First serve '+d.firstServe+'.'):''))); return; }
  if(d.decision==='cancel'){ el.innerHTML=card(p('Canceled by weather vote.'+(d.makeupLabel?(' Makeup '+d.makeupLabel+'.'):''))); return; }
  el.innerHTML=card(p('League is on '+pollWhen(d)+'.'+(d.firstServe?(' First serve '+d.firstServe+'.'):'')));
}
async function pcVote(v){
  const tok=pcToken(); if(!tok){ toast('Sign in to vote.'); return; }
  const res=await pcFetch('/league/poll/vote-app', { sessionToken:tok, scope:LA_SCOPE, sub:SIDE, v:v });
  if(!res.j||res.j.ok!==true){ toast((res.j&&res.j.error)||'Could not save your vote. Try again.'); }
  await pcLoad();
}
async function pcOpen(){
  const d=_pc.data; if(!d||!d.night) return;
  const tok=pcToken(); if(!tok){ toast('Sign in first.'); return; }
  if(!confirm('Open a weather poll for '+(POLL_LEAGUE[SIDE]||SIDE)+' on '+d.night.dateLabel+'? Every eligible voter gets an email.')) return;
  const res=await pcFetch('/league/poll/open', { sessionToken:tok, scope:LA_SCOPE, sub:SIDE });
  if(res.j&&res.j.ok===true) toast('Weather poll open. '+res.j.eligibleCount+' voters emailed.');
  else toast((res.j&&res.j.error)||'Could not open the poll. Try again.');
  await pcLoad();
}
document.addEventListener('visibilitychange', function(){
  if(document.visibilityState==='visible' && _pc.data && _pc.data.status==='open') pcLoad();
});

// ─── YOUR NIGHTS (self-absence) ───
// A signed-in player linked to roster entries on this side marks them out for an
// upcoming night, or back in, until the night locks (first score) or first serve. The
// worker holds the record and writes weeks/{wid}/out, which the Score tab reads to mark
// their slots Sub for everyone.
let _oc={side:null,data:null,at:0,loading:false,reauth:false};
function ocMaybeLoad(){
  if(_oc.loading) return;
  if(_oc.side===SIDE && Date.now()-_oc.at<30000) return;
  ocLoad();
}
async function ocLoad(){
  const side=SIDE;
  _oc.loading=true;
  try{
    await Promise.race([_authReady, new Promise(function(r){ setTimeout(r, 6000); })]);
    const tok=pcToken();
    // Signed in from before player sessions: a current player, but no verified session
    // token. The card asks them to sign in again instead of staying hidden.
    if(!tok){ _oc.side=side; _oc.at=Date.now(); _oc.data=null; _oc.reauth=ocNeedsReauth(); ocDraw(); return; }
    _oc.reauth=false;
    const res=await pcFetch('/league/absence/mine', { sessionToken:tok, scope:LA_SCOPE, sub:side });
    if(side!==SIDE) return;
    _oc.side=side; _oc.at=Date.now();
    _oc.data=(res.j&&res.j.ok===true)?res.j:null;
    ocDraw();
    scorerOutCheck();
  } finally { _oc.loading=false; }
}
function ocNeedsReauth(){
  try{
    const A=window.CourtSenseAuth;
    return !!(A&&A.currentPlayer&&A.currentPlayer()&&A.isVerified&&!A.isVerified());
  }catch(e){ return false; }
}
// Ends the old-style sign-in and opens the login form. logout() fires the onLogout hook
// (which reloads this card) and the login form; after signing in, lcOnLogin reloads it.
function ocSignInAgain(){
  const A=window.CourtSenseAuth; if(!A) return;
  try{ A.logout(); }catch(e){}
  try{ A.showLogin(); }catch(e){}
}
function ocDraw(){
  const el=$('out-player'); if(!el) return;
  if(_oc.side===SIDE&&!_oc.data&&_oc.reauth){
    el.innerHTML='<div class="card"><div class="ctitle"><span class="bar"></span>Your nights</div>'
      +'<p style="font-size:13px;color:var(--gray);margin-bottom:10px;">'+esc('Sign in again to mark yourself out for a night.')+'</p>'
      +'<button class="btn btn-p btn-sm" onclick="ocSignInAgain()">Sign in</button></div>';
    return;
  }
  const d=_oc.side===SIDE?_oc.data:null;
  if(!d||!Array.isArray(d.entries)||!d.entries.length||!Array.isArray(d.nights)||!d.nights.length){ el.innerHTML=''; return; }
  const many=d.entries.length>1;
  let h='<div class="card"><div class="ctitle"><span class="bar"></span>Your nights</div>'
    +'<p style="font-size:13px;color:var(--gray);margin-bottom:10px;">Can\'t make a night? Mark yourself out and your games show as Sub for everyone.</p>';
  d.nights.forEach(function(n){
    h+='<div style="padding:8px 0;border-top:1px solid var(--sand-border);">'
      +'<div style="font-weight:700;font-size:14px;">'+esc(n.dateLabel||n.date||'')+(n.firstServe?('<span style="font-weight:400;color:var(--gray);">, first serve '+esc(n.firstServe)+'</span>'):'')+'</div>';
    d.entries.forEach(function(e){
      const isOut=!!(n.out&&n.out[e.rosterId]);
      const label=n.cutoffPassed?'Locked':(isOut?'Back in':"I'm out");
      const style=n.cutoffPassed?'background:var(--gray-lighter);color:var(--gray);cursor:not-allowed;':(isOut?'background:#1e7e34;color:#fff;':'background:#b42318;color:#fff;');
      h+='<div style="display:flex;align-items:center;gap:8px;margin-top:6px;">'
        +'<span style="flex:1;font-size:13px;">'+(many?esc(e.name)+': ':'')+(isOut?'<strong style="color:#b42318;">Out</strong>':'Playing')+'</span>'
        +'<button class="btn btn-sm" style="'+style+'"'+(n.cutoffPassed?' disabled':'')
        +' onclick="ocSet(\''+esc(n.wid)+'\',\''+esc(e.rosterId)+'\','+(!isOut)+')">'+esc(label)+'</button></div>';
    });
    h+='</div>';
  });
  el.innerHTML=h+'</div>';
}
async function ocSet(wid, rosterId, out){
  const d=_oc.data; if(!d) return;
  const n=(d.nights||[]).filter(function(x){ return x.wid===wid; })[0]; if(!n||n.cutoffPassed) return;
  const tok=pcToken(); if(!tok){ toast('Sign in again'); return; }
  const before=Object.assign({}, n.out||{});
  n.out=Object.assign({}, n.out||{}); if(out) n.out[rosterId]=true; else delete n.out[rosterId];
  ocDraw();
  const res=await pcFetch('/league/absence/set', { sessionToken:tok, scope:LA_SCOPE, sub:_oc.side, wid:wid, rosterId:rosterId, out:out });
  if(res.j&&res.j.ok===true&&res.j.night){
    const i=d.nights.indexOf(n); if(i>=0) d.nights[i]=res.j.night;
    ocDraw();
    toast(out?"You're marked out":"You're back in");
    return;
  }
  n.out=before; ocDraw();
  toast((res.j&&res.j.error)||'Could not save. Try again.');
  if(res.status===409) ocLoad();
}
// Today's date in Tallahassee, as YYYY-MM-DD to match week.date. Used only for the
// out-tonight pop-up and chip, so a device in another time zone agrees with the league.
// Falls back to the device date if the browser cannot format the zone.
function easternToday(){
  try{
    const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
    const g=function(t){ return (p.find(function(x){ return x.type===t; })||{}).value||''; };
    const s=g('year')+'-'+g('month')+'-'+g('day');
    return /^\d{4}-\d{2}-\d{2}$/.test(s)?s:td();
  }catch(e){ return td(); }
}
// The out list for liveWeek when this device should see it: the week is tonight and the
// viewer is a signed-in scorekeeper or has scoring unlocked. Otherwise null.
function outTonightIds(){
  if(!liveWeek) return null;
  const week=((D[SIDE]||{}).weeks||{})[liveWeek];
  if(!week||week.date!==easternToday()) return null;
  const sk=(_oc.side===SIDE&&_oc.data&&_oc.data.scorekeeper===true)||(_pc.side===SIDE&&_pc.data&&_pc.data.you&&_pc.data.you.scorekeeper===true);
  if(!_scoreUnlocked&&!sk) return null;
  const out=weekOut(liveWeek);
  return Object.keys(out).filter(function(id){ return out[id]; }).sort();
}
// Fills and opens the out-tonight modal. The pop-up and the chip both land here.
function showOutModal(ids){
  if(!$('out-modal')||!$('out-body')) return;
  if(!ids){ const out=weekOut(liveWeek); ids=Object.keys(out).filter(function(id){ return out[id]; }).sort(); }
  if(!ids.length) return;
  const names=ids.map(function(id){ return pN(id); }).filter(function(x){ return x!=='?'; });
  $('out-body').textContent=ids.length+' player'+(ids.length===1?'':'s')+' out tonight: '+names.join(', ')+'. Their games are marked Sub. Line up fillers before first serve.';
  $('out-modal').classList.add('on');
}
// "Out tonight (n)" chip beside the round pills. Same audience as the pop-up, hidden at
// zero, and a tap always reopens the list (no show-once).
function renderOutChip(){
  const el=$('out-chip'); if(!el) return;
  const ids=outTonightIds();
  el.innerHTML=(ids&&ids.length)?`<button class="rpill out-chip" onclick="showOutModal()">Out tonight (${ids.length})</button>`:'';
}
// Scorer pop-up: on tonight's week, for a device with scoring unlocked or a signed-in
// scorekeeper, list who is out. Once per night per device, and again if the list changes.
function scorerOutCheck(){
  if(tab!=='score'||!liveWeek) return;
  renderOutChip();
  const ids=outTonightIds();
  if(!ids||!ids.length||!$('out-modal')) return;
  const key='kotb_outseen_'+SIDE+'_'+liveWeek, val=ids.join(',');
  let seen=null; try{ seen=localStorage.getItem(key); }catch(e){}
  if(seen===val) return;
  try{ localStorage.setItem(key, val); }catch(e){}
  showOutModal(ids);
}

let _pinBusy=false;
function pinTap(v){
  if(_pinBusy)return;
  if(v==='back')_pinEntry=_pinEntry.slice(0,-1);
  else if(v==='clear')_pinEntry='';
  else if(_pinEntry.length<4)_pinEntry+=v;
  updatePinDots();$('pin-error').textContent='';
  if(_pinEntry.length===4){
    _pinBusy=true;
    laVerifyPin(LA_SCOPE,_pinEntry).then(function(result){
      _pinBusy=false;
      if(result==='ok'){ _pinUnlocked(); return; }
      if(result==='bad'){
        $('pin-error').textContent='Incorrect PIN';
        setTimeout(()=>{_pinEntry='';updatePinDots();$('pin-error').textContent='';},700);
        return;
      }
      // Rate limit or no connection: say so, clear the dots, stay locked.
      $('pin-error').textContent=(result==='rate')?LA_MSG_RATE:LA_MSG_NET;
      _pinEntry='';updatePinDots();
    });
  }
}
// Runs the action the pad was opened for, exactly as the old in-page check did.
function _pinUnlocked(){
  $('pin-modal').classList.remove('on');
  _pinEntry='';updatePinDots();
  if(_pinAction==='clearschedule'){ doClearSchedule(_editCourtCtx.wid); }
  else if(_pinAction==='genschedule') doGenScheduleAction();
  else if(_pinAction==='genseason') doGenSeasonAction();
  else if(_pinAction==='editcourt'){ openEditCourtModal(); }
  else if(_pinAction==='cancel') doCancelNight();
  else if(_pinAction==='uncancel') doUncancelNight();
  else if(_pinAction==='closeseason') doCloseSeason();
  else if(_pinAction==='unlockweek') doUnlockWeek();
  else if(_pinAction==='addplayer') _doAddPlayer();
  else if(_pinAction==='planner') _openPlanner();
  else if(_pinAction==='score'){
    // Unlock first, so the replayed call passes the gate instead of reopening it.
    _scoreUnlocked=true;
    scorerOutCheck();
    const replay=_pendingScoreAction; _pendingScoreAction=null;
    // A replayed action reports its own outcome, so the coach sees the real save
    // feedback rather than an unlock message that reads like a save confirmation.
    if(replay) replay();
    else toast('Scoring unlocked for this session');
  }
  else if(_pinAction==='boarddelete'){ doBoardDelete(); }
  else if(_pinAction==='links'){ const retry=_lnPending; _lnPending=null; if(retry) retry(); }
}
function _openPlanner(){
  const t=window._pendingTab;
  if(!t)return;
  document.querySelectorAll('.tab').forEach(x=>x.classList.remove('on'));
  document.querySelectorAll('.pane').forEach(x=>x.classList.remove('on'));
  t.classList.add('on');
  tab='planner';
  $('pane-planner').classList.add('on');
  refreshTab('planner');
  window._pendingTab=null;
}
function updatePinDots(){for(let i=0;i<4;i++){const d=$('pd'+i);if(d)d.classList.toggle('filled',i<_pinEntry.length);}}
// The makeup week for a cancel, the same rule the worker uses: the latest date across
// every week (any state) plus 7 days, then another 7 while that date is a skip date or a
// week already has it, at most 52 steps. The key is w{max weekNum + 1}, or the next one
// not already taken, so an existing week is never overwritten. null when no date is found.
function kotbMakeupPlan(weeks, skipDates){
  const W=weeks||{};
  const addDays=function(ymd,n){ const p=ymd.split('-').map(Number); const d=new Date(Date.UTC(p[0],p[1]-1,p[2]+n,12)); return d.getUTCFullYear()+'-'+String(d.getUTCMonth()+1).padStart(2,'0')+'-'+String(d.getUTCDate()).padStart(2,'0'); };
  const dates=Object.values(W).map(w=>w&&w.date).filter(d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d));
  if(!dates.length) return null;
  const taken=new Set(dates), skips=Array.isArray(skipDates)?skipDates.map(String):[];
  let d=addDays(dates.slice().sort()[dates.length-1],7), date=null;
  for(let i=0;i<52;i++){ if(skips.indexOf(d)<0&&!taken.has(d)){ date=d; break; } d=addDays(d,7); }
  if(!date) return null;
  let max=0;
  Object.keys(W).forEach(k=>{ const n=W[k]&&typeof W[k].weekNum==='number'?W[k].weekNum:0; if(n>max) max=n; });
  let num=max+1;
  while(Object.prototype.hasOwnProperty.call(W,'w'+num)) num++;
  return {key:'w'+num, num, date};
}
function doCancelNight(){
  if(!liveWeek)return;
  // Side and week are pinned for the whole run, in case the header is tapped meanwhile.
  const side=SIDE, wid=liveWeek;
  const week=((D[side]||{}).weeks||{})[wid];
  if(!week)return;
  // The same refusals the worker's cancel makes.
  if(week.cancelled){ toast('This night is already cancelled'); return; }
  if(week.locked===true){ alert('Week '+week.weekNum+' is locked, so it cannot be cancelled.\n\nUnlock the week first if it really was rained out.'); return; }
  const nRes=weekResultCount(wid, side);
  if(nRes>0){ alert('Week '+week.weekNum+' has '+nRes+' recorded result'+(nRes===1?'':'s')+', so it cannot be cancelled.\n\nDelete those results first if the night really was rained out.'); return; }
  const plan=kotbMakeupPlan(D[side].weeks, (D[side].config||{}).skipDates);
  if(!plan){ alert('No open date was found for a makeup night, so nothing was changed.\n\nCheck the skip dates in League Settings.'); return; }
  if(!confirm('Are you sure? This will mark the night as cancelled and add a makeup night on '+fD(plan.date)+'. You can undo this with Uncancel Night.'))return;
  if(!db){ alert('Not connected, so nothing was changed.\n\nCheck your connection and try again.'); return; }
  // One atomic multi-path update: the cancel flag, the makeup link and the new week land
  // together or not at all.
  const updates={};
  updates[side+'/weeks/'+wid+'/cancelled']=true;
  updates[side+'/weeks/'+wid+'/cancelMakeupId']=plan.key;
  updates[side+'/weeks/'+plan.key]={id:plan.key,weekNum:plan.num,date:plan.date,skipped:false,cancelled:false};
  return CSLeaguePass.run('league', function(){ return db.ref(DB_ROOT).update(updates); })
    .then(function(){ toast('Night cancelled. Makeup night added for '+fD(plan.date)+'.'); })
    .catch(function(err){ _fbWriteFailed('save', side+'/weeks/'+wid, err); });
}

function promptUncancelNight(){_pinAction='uncancel';_pinEntry='';updatePinDots();$('pin-modal').style.display='flex';}

function doUncancelNight(){
  if(!liveWeek)return;
  const week=D[SIDE].weeks[liveWeek];
  if(!week||!week.cancelled)return;
  const makeupId=week.cancelMakeupId;
  fbDel(SIDE+'/weeks/'+liveWeek+'/cancelled');
  fbDel(SIDE+'/weeks/'+liveWeek+'/cancelMakeupId');
  if(makeupId)fbDel(SIDE+'/weeks/'+makeupId);
  toast('Night restored!');
}

// ─── LEAGUE CHAT (login-gated message board, scoped to active SIDE) ───
// Path: tally_kotb/<side>/messages/$id = { authorKey, authorName, text, createdAt }.
// The board listener attaches only while the modal is open and detaches on close,
// kept to the messages child so it never collides with the app's main .on('value').
const LC_MAX = 2000;
let _lcPid = null;            // logged-in player id (authorKey)
let _lcName = '';             // logged-in display name (authorName)
let _lcOpen = false;          // board modal open?
let _lcRef = null;            // active scoped messages ref
let _lcMsgs = {};             // current messages snapshot
let _lcSide = null;           // side the listener is currently bound to
let _lcPendingDelId = null;   // message id awaiting PIN-confirmed delete
let _lcPendingOpen = false;   // open the board once login resolves

function esc(s){
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => (
    {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]
  ));
}
// For a value going into a single-quoted inline handler attribute. JS-escape the RAW
// string first, then HTML-escape the result. The parser decodes the entities back
// before the handler runs, so the function receives the exact original text. Escaping
// the already-escaped string instead would break on any apostrophe, which is what a
// season named Spring '26 used to do to the View Standings button.
function escAttr(s){
  return esc(String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/'/g, "\\'"));
}
function lcDisplayNameOf(p){
  p = p || {};
  if(typeof p.displayName === 'string' && p.displayName.trim()) return p.displayName.trim();
  const n = p.name;
  if(n && typeof n === 'object'){
    const full = ((n.first||'')+' '+(n.last||'')).trim();
    if(full) return full;
  }
  if(typeof n === 'string' && n.trim()) return n.trim();
  return 'Player';
}
function lcFmtDateTime(ms){
  const n = (typeof ms === 'number' && isFinite(ms)) ? ms : null;
  if(n == null) return 'Unknown date';
  try { return new Date(n).toLocaleString('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}); }
  catch(e){ return 'Unknown date'; }
}
function lcSideLabel(){ return SIDE==='kings' ? 'Kings' : 'Queens'; }

function lcOnLogin(player){
  _lcPid = player.id;
  _lcName = player.displayName || lcDisplayNameOf(player);
  if(_lcPendingOpen){ _lcPendingOpen = false; openLeagueChat(); }
  else if(_lcOpen){ $('lc-as').textContent = _lcName ? ('Posting as ' + _lcName) : ''; }
  pcLoad(); // the weather poll card shows the signed-in player's vote
  ocLoad();
  snLoad();
}
function lcOnLogout(){
  _lcPid = null; _lcName = '';
  if(_lcOpen) closeLeagueChat();
  pcLoad();
  ocLoad();
  snLoad();
}

// ─── TEXT ALERTS NUDGE ───
// A dismissible card for a signed-in player whose texts are off and who may get them
// (smsNudge from /auth/contact-status: not high school, not under 18, never dismissed).
// It only links to the text alerts card in the CourtSense profile, where the consent is
// given. Dismissed is stored by the worker, so it never comes back on any device.
async function snLoad(){
  const el=$('sms-nudge'); if(!el) return;
  const tok=pcToken();
  if(!tok){ el.innerHTML=''; return; }
  const res=await pcFetch('/auth/contact-status', { sessionToken:tok });
  if(pcToken()!==tok) return; // signed out or switched while asking
  el.innerHTML=snCardHtml(res.j);
}
// Pure: the card for a contact-status answer, or '' for none.
function snCardHtml(j){
  if(!j||j.ok!==true||j.smsNudge!==true) return '';
  return '<div class="card" id="sms-nudge-card"><div class="ctitle"><span class="bar"></span>Get text alerts</div>'
    +'<p style="font-size:13px;color:var(--gray);margin-bottom:10px;">Get text alerts for cancellations and game times.</p>'
    +'<div style="display:flex;gap:8px;flex-wrap:wrap;">'
    +'<a class="btn btn-p btn-sm" href="/community/profile/?tab=settings#sms-card">Turn on text alerts</a>'
    +'<button class="btn btn-g btn-sm" onclick="snDismiss()">No thanks</button></div></div>';
}
async function snDismiss(){
  const el=$('sms-nudge'); if(el) el.innerHTML='';
  const tok=pcToken(); if(!tok) return;
  await pcFetch('/auth/sms-nudge-dismiss', { sessionToken:tok });
}

function openLeagueChat(){
  if(!_lcPid){
    _lcPendingOpen = true;
    if(window.CourtSenseAuth){ toast('Log in to read and post in League Chat.'); CourtSenseAuth.showLogin(); }
    else toast('Login unavailable, refresh the page');
    return;
  }
  _lcOpen = true;
  $('lc-title').textContent = lcSideLabel() + ' League Chat';
  $('lc-as').textContent = _lcName ? ('Posting as ' + _lcName) : '';
  $('lc-text').value = ''; if($('lc-err')) $('lc-err').textContent='';
  lcUpdateCount();
  $('lc-modal').classList.add('on');
  lcAttach();
}
function closeLeagueChat(){
  _lcOpen = false;
  lcDetach();
  $('lc-modal').classList.remove('on');
}
function lcAttach(){
  lcDetach();
  _lcSide = SIDE;
  _lcRef = db.ref(DB_ROOT+'/'+_lcSide+'/messages');
  _lcRef.on('value', _lcOnValue, e=>{ console.warn('league chat read failed', e); });
}
function lcDetach(){
  if(_lcRef){ _lcRef.off('value', _lcOnValue); _lcRef = null; }
  _lcMsgs = {};
}
function _lcOnValue(snap){ _lcMsgs = snap.val() || {}; lcRenderList(); }

function lcUpdateCount(){
  const el = $('lc-count'); if(!el) return;
  const len = ($('lc-text').value || '').length;
  el.textContent = len + '/' + LC_MAX;
  el.classList.toggle('over', len > LC_MAX);
}
function lcRenderList(){
  const list = $('lc-list'); if(!list) return;
  const rows = Object.keys(_lcMsgs||{}).map(id=>({id, m:_lcMsgs[id]}))
    .filter(x=>x.m && typeof x.m==='object')
    .sort((a,b)=>(b.m.createdAt||0)-(a.m.createdAt||0));
  if(!rows.length){
    list.innerHTML = '<div class="empty"><div class="etxt">No messages yet. Start the conversation.</div></div>';
    return;
  }
  list.innerHTML = rows.map(({id, m})=>{
    const author = esc(m.authorName || 'Player');
    const when   = esc(lcFmtDateTime(m.createdAt));
    const text   = esc(m.text || '');
    return '<div class="lc-msg"><div class="lc-msg-top"><span class="lc-author">'+author+'</span>'
      + '<span class="lc-date">'+when+'</span></div>'
      + '<div class="lc-text">'+text+'</div>'
      + '<button class="lc-del" onclick="delBoardMsg(\''+id+'\')">Delete</button>'
      + '</div>';
  }).join('');
}
function postBoardMsg(){
  const ta = $('lc-text'); const err = $('lc-err'); if(err) err.textContent='';
  if(!_lcPid){ if(err) err.textContent='Please log in to post.'; return; }
  const text = (ta.value || '').trim();
  if(!text) return;
  if(text.length > LC_MAX){ if(err) err.textContent='Message must be '+LC_MAX+' characters or fewer.'; return; }
  const btn = $('lc-post'); if(btn) btn.disabled = true;
  const side = _lcSide || SIDE;
  // Write-confirmed: clear/toast only after the write resolves; error on catch.
  CSLeaguePass.run('account', function(){
    return db.ref(DB_ROOT+'/'+side+'/messages').push().set({
      authorKey: _lcPid,
      authorName: _lcName,
      text: text,
      createdAt: Date.now()
    });
  })
  .then(()=>{ ta.value=''; lcUpdateCount(); toast('Posted'); })
  .catch(e=>{ console.error('league chat post failed', e); if(err) err.textContent=(window.CourtSenseAuth && CourtSenseAuth.getSessionToken()) ? "Couldn't post. Try again." : "Couldn't post. Reload the page, or sign out and in again."; })
  .finally(()=>{ if(btn) btn.disabled = false; });
}
// Delete: a player's own post deletes without a PIN; anyone else's post routes
// through the existing admin PIN flow (_pinAction='boarddelete'). The database checks
// the same two things: the author, or the league admin.
function delBoardMsg(id){
  const m = (_lcMsgs||{})[id];
  if(m && m.authorKey === _lcPid){
    if(!confirm('Delete your message?')) return;
    doBoardDeleteById(id,'account');
    return;
  }
  _lcPendingDelId = id;
  _pinAction='boarddelete'; _pinEntry=''; updatePinDots();
  $('pin-error').textContent=''; $('pin-modal-title').textContent='Admin PIN';
  $('pin-modal').classList.add('on');
}
function doBoardDelete(){
  const id = _lcPendingDelId; _lcPendingDelId = null;
  if(!id) return;
  doBoardDeleteById(id,'league');
}
function doBoardDeleteById(id,need){
  const side = _lcSide || SIDE;
  CSLeaguePass.run(need, function(){ return db.ref(DB_ROOT+'/'+side+'/messages/'+id).remove(); })
    .then(()=>toast('Deleted'))
    .catch(e=>{ console.error('league chat delete failed', e); toast("Couldn't delete. Try again."); });
}

document.addEventListener('DOMContentLoaded',()=>{
  initTabs();
  initFB();
  // A session the worker still honors restores the scoring unlock silently. Every other
  // admin action keeps its own PIN prompt, as before.
  laRestore(LA_SCOPE).then(function(ok){ if(ok) _scoreUnlocked=true; });
});
