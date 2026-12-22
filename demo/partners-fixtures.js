/*
 * Demo data for /demo/partners/. Every tournament, club, park and person here is made up:
 * Sandport, FL does not exist, and no name belongs to a real player. Loaded after
 * demo-sandbox.js and partner-board-kit.js (the worker's own board code). It signs in the demo
 * player (Jamie Rally), keeps the raw tournaments, teams and ratings in memory, and answers
 * GET /pickup/partner-board by running the worker's buildBoard on them, so the board reads
 * exactly as the live one would. Requests and messages stay in this tab; nothing is sent.
 */
(function(){
  'use strict';
  var demo = window.csDemo, kit = window.csDemoPartnerKit;
  if (!demo || !kit) return;
  var DAY = 86400000;
  function ymd(offset){
    var d = new Date(Date.now() + offset * DAY);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function nk(n){ return String(n).toLowerCase().trim().replace(/[.#$/[\]]/g, '').replace(/\s+/g, '_'); }

  // ── people (all made up, the same cast as /demo/pickup/) ──
  var PEOPLE = [
    ['demo_jamie', 'Jamie Rally', 1560, 'woman'], ['demo_abby', 'Abby Ace', 1640, 'woman'], ['demo_brooke', 'Brooke Bump', 1520, 'woman'],
    ['demo_carlos', 'Carlos Cross', 1710, 'man'], ['demo_dana', 'Dana Dink', 1480, 'woman'], ['demo_eli', 'Eli Endline', 1590, 'man'],
    ['demo_faye', 'Faye Float', 1450, 'woman'], ['demo_gabe', 'Gabe Grip', 1760, 'man'], ['demo_hana', 'Hana Hustle', 1530, 'woman'],
    ['demo_ivan', 'Ivan Island', 1610, 'man'], ['demo_jules', 'Jules Jump', 1380, 'woman'], ['demo_kai', 'Kai Kill', 1820, 'man'],
    ['demo_lola', 'Lola Line', 1500, 'woman'], ['demo_max', 'Max Mintonette', 1420, 'man'], ['demo_nina', 'Nina Net', 1670, 'woman'],
    ['demo_omar', 'Omar Overpass', 1550, 'man']
  ];
  var byId = {}, ratings = {}, accounts = {};
  PEOPLE.forEach(function(p){
    byId[p[0]] = { id: p[0], name: p[1], key: nk(p[1]) };
    ratings[nk(p[1])] = { name: p[1], playerId: p[0], rating: p[2], rd: 90, gamesPlayed: 14 };
    accounts[p[0]] = { displayName: p[1], nameKey: nk(p[1]), gender: p[3] };
  });
  var ME = byId.demo_jamie;
  demo.player = { id: ME.id, displayName: ME.name, name: ME.name, nameKey: ME.key, city: 'Sandport', state: 'FL' };
  var TOKEN = new Array(65).join('d');
  demo.storage.localStorage.setItem('courtsenseAuth', JSON.stringify({ sessionToken: TOKEN, playerId: ME.id, displayName: ME.name }));
  demo.storage.localStorage.setItem('kotb_identity_v1', JSON.stringify({ name: ME.name, key: ME.key, setAt: Date.now() }));
  demo.storage.localStorage.setItem('cs_pickup_area', JSON.stringify({ areaKey: 'sandport-fl', city: 'Sandport', state: 'FL', at: Date.now() }));

  // ── tournaments (made up) ──
  var D1 = ymd(9), D2 = ymd(10), D3 = ymd(16), D4 = ymd(23);
  function divs(list){ var o = {}; list.forEach(function(id){ o[id] = { id: id }; }); return o; }
  function ids(list){ var o = {}; list.forEach(function(id){ o[id] = true; }); return o; }
  function pool(list){
    var o = {};
    list.forEach(function(x, i){
      var p = byId[x[0]], needs = {};
      x[1].forEach(function(did){ var day = did.slice(0, 10); needs[day] = needs[day] || { day: day, divIds: {} }; needs[day].divIds[did] = true; });
      o['pk' + (i + 1)] = { name: p.name, accountId: p.id, needs: needs };
    });
    return o;
  }
  var TOURNAMENTS = {
    trndemosunset: {
      id: 'trndemosunset', name: 'Sandport Sunset Open', startDate: D1, endDate: D2, days: [D1, D2], format: '2v2', surface: 'sand',
      location: 'Driftwood Beach Courts, Sandport', organizer: 'Sandport Beach Club', areaKey: 'sandport-fl',
      divisions: divs([D1 + '-womens-a', D1 + '-womens-aa', D1 + '-mens-a', D1 + '-mens-aa', D2 + '-coed-bb', D2 + '-womens-open']),
      pool: pool([['demo_jamie', [D1 + '-womens-a', D1 + '-womens-aa']], ['demo_brooke', [D1 + '-womens-a']], ['demo_eli', [D1 + '-mens-a', D2 + '-coed-bb']],
        ['demo_lola', [D1 + '-womens-a']], ['demo_omar', [D1 + '-mens-aa']], ['demo_faye', [D2 + '-coed-bb']]])
    },
    trndemokingtide: {
      id: 'trndemokingtide', name: 'King Tide Grass Classic', startDate: D3, endDate: D3, days: [D3], format: '4v4', surface: 'grass',
      location: 'Gull Lake Fields, Sandport', organizer: 'Sandport Grass League', areaKey: 'sandport-fl',
      divisions: divs([D3 + '-coed-a', D3 + '-coed-bb']),
      pool: pool([['demo_max', [D3 + '-coed-bb']], ['demo_jules', [D3 + '-coed-bb']], ['demo_ivan', [D3 + '-coed-a']]])
    },
    trndemopelican: {
      id: 'trndemopelican', name: 'Pelican Point Doubles', startDate: D4, endDate: D4, days: [D4], format: '2v2', surface: 'sand',
      location: 'Pelican Point Park, Sandport', organizer: 'Sandport Beach Club', areaKey: 'sandport-fl',
      divisions: divs([D4 + '-womens-bb', D4 + '-mens-bb', D4 + '-coed-a']),
      pool: pool([['demo_dana', [D4 + '-womens-bb']], ['demo_hana', [D4 + '-womens-bb', D4 + '-coed-a']], ['demo_carlos', [D4 + '-coed-a']]])
    }
  };
  function member(id, at){ var o = {}; o[id] = { display: byId[id].name, joinedAt: at }; return o; }
  function members(list){ var o = {}; list.forEach(function(id, i){ o[id] = { display: byId[id].name, joinedAt: Date.now() - (10 - i) * DAY }; }); return o; }
  var TEAMS = {
    trndemosunset: {
      tmdemo1: { day: D1, divIds: ids([D1 + '-womens-aa']), size: 2, status: 'forming', members: member('demo_nina', Date.now() - 3 * DAY),
        needs: { position: 'defender', ratingMin: 1550, note: 'Blocker looking for a steady defender. Two practices before the event.' } },
      tmdemo2: { day: D1, divIds: ids([D1 + '-mens-a']), size: 2, status: 'complete', members: members(['demo_gabe', 'demo_kai']) },
      tmdemo3: { day: D1, divIds: ids([D1 + '-womens-a']), size: 2, status: 'complete', members: members(['demo_abby', 'demo_hana']) }
    },
    trndemokingtide: {
      tmdemo4: { day: D3, divIds: ids([D3 + '-coed-a']), size: 4, status: 'forming', members: members(['demo_carlos', 'demo_nina']),
        needs: { gender: 'man', note: 'Two spots left. Fun team, we play to win.' } }
    }
  };
  // Opaque refs, as the worker hands them out: 22 characters, never an id. Each is a hash of
  // its row alone, so the same row has the same ref on every page load.
  function fnv(str, seed){ var h = (2166136261 ^ seed) >>> 0; for (var i = 0; i < str.length; i++){ h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(36).padStart(7, '0'); }
  function refOf(kind, tid, id){ var k = kind + '|' + tid + '|' + id; return (fnv(k, 1) + fnv(k, 2) + fnv(k, 3) + fnv(k, 4)).slice(0, 22); }
  demo.partnerInput = function(){
    return {
      tournaments: JSON.parse(JSON.stringify(TOURNAMENTS)), invites: {}, ratings: JSON.parse(JSON.stringify(ratings)), today: ymd(0),
      teams: JSON.parse(JSON.stringify(TEAMS)), accounts: JSON.parse(JSON.stringify(accounts))
    };
  };
  demo.partnerBoard = function(onlyId){
    var input = demo.partnerInput();
    input.onlyId = onlyId || undefined;
    input.refOf = refOf;
    return kit['partner-board-core'].buildBoard(input);
  };
  // Jamie's own rows (her free agent entry), so the board offers no Ask to team up on herself.
  function selfRefs(){
    var out = {};
    Object.keys(TOURNAMENTS).forEach(function(tid){
      var p = TOURNAMENTS[tid].pool || {}, mine = [];
      Object.keys(p).forEach(function(pk){ if (p[pk].accountId === ME.id) mine.push(refOf('fa', tid, pk)); });
      Object.keys(TEAMS[tid] || {}).forEach(function(tm){ if (TEAMS[tid][tm].members[ME.id]) mine.push(refOf('team', tid, tm)); });
      if (mine.length) out[tid] = mine;
    });
    return out;
  }
  var sent = {};
  function me(){
    return { ok: true, display: ME.name, adult: true, hsBlocked: false, partnerEmails: true, teamsEnabled: true, configured: true,
      selfRefs: selfRefs(), registeredIn: {}, requests: openRequests(), sentRefs: JSON.parse(JSON.stringify(sent)), teamThreads: {} };
  }

  var R = demo.route;
  R('GET', /^\/pickup\/partner-board$/, function(q){ return { ok: true, generatedAt: Date.now(), tournaments: demo.partnerBoard(q.query.get('t') || '') }; });
  R('GET', /^\/pickup\/courts\/areas$/, function(){ return { ok: true, areas: [{ areaKey: 'sandport-fl', city: 'Sandport', state: 'FL', center: { lat: 29.95, lng: -85.42 } }] }; });
  R('POST', /^\/partners\/me$/, function(q){
    var out = me();
    if (q.body && q.body.tid){ out.pool = {}; out.teamDays = {}; }
    return out;
  });
  // ── conversations: Jamie's requests, kept in this tab ──
  var core = kit['partner-board-core'], short = core.displayName;
  // A conversation's id is built from the row it is with, so its link still opens after the
  // page loads again (every load starts the demo over; the note typed before is not kept).
  var THREADS = {}, teamN = 0;
  // Which row a ref names: a free agent (an invite to team up) or a forming team (an ask to join).
  function target(tid, ref){
    var t = TOURNAMENTS[tid]; if (!t) return null;
    var p = t.pool || {}, found = null;
    Object.keys(p).forEach(function(pk){ if (refOf('fa', tid, pk) === ref) found = { kind: 'fa', acct: p[pk].accountId, name: p[pk].name }; });
    Object.keys(TEAMS[tid] || {}).forEach(function(tm){ if (refOf('team', tid, tm) === ref) found = { kind: 'team', teamId: tm, team: TEAMS[tid][tm] }; });
    return found;
  }
  function names(ids){ return ids.map(function(a){ return short(byId[a].name); }); }
  // The worker's requestView (src/partner-messaging.ts) for the requests the demo holds: invites
  // and asks, sent by Jamie or to her, open, maybe, answered, ignored or withdrawn.
  // demo-pages-check compares it with the worker's own.
  demo.partnerRequestView = function(r, acct){
    var nameOf = function(a){ return short(byId[a] ? byId[a].name : '') || 'A player'; };
    var side = r.from === acct ? 'from' : 'to', mine = side === 'from';
    var kind = r.type === 'ask' ? 'ask' : r.added && r.teamId ? 'team_add' : r.teamId ? 'team_invite' : 'invite';
    var otherAccts = r.type === 'ask' ? (mine ? Object.keys(TEAMS[r.tid][r.teamId].members).filter(function(a){ return a !== r.from; }) : [r.from])
      : (mine ? (r.to ? [r.to] : []) : [r.from]);
    var otherNames = otherAccts.map(nameOf);
    var seen = r.status === 'ignored' && r.ignoredSide !== side ? (r.lastNote ? 'maybe' : 'pending') : r.status;
    var open = seen === 'pending' || seen === 'maybe';
    var turn = r.turn === 'from' ? 'from' : 'to';
    var yourTurn = open && r.status !== 'ignored' && turn === side;
    var waitingOn = otherNames.length ? otherNames.join(' + ') : 'them';
    var maybeBy = r.lastNoteBy ? (r.lastNoteBy === acct ? 'You' : nameOf(r.lastNoteBy)) : 'They';
    var asked = r.type === 'ask' ? (r.from === acct ? 'You asked to join this team' : nameOf(r.from) + ' wants to join your team')
      : r.from === acct ? 'You asked ' + nameOf(r.to || '') + ' to team up'
        : mine ? nameOf(r.from) + ' asked ' + nameOf(r.to || '') + ' to join your team' : nameOf(r.from) + ' wants to team up';
    var label = yourTurn && seen === 'maybe' ? maybeBy + ' said maybe' : asked;
    var by = r.respondedBy === acct ? 'You' : r.respondedBy ? nameOf(r.respondedBy) : 'They';
    var bySide = !!r.respondedBy && (r.respondedSide || 'to') === side;
    var state;
    if (open) state = seen === 'maybe' ? (yourTurn ? maybeBy + ' said maybe' : 'Waiting on ' + waitingOn) : (yourTurn ? 'Waiting for an answer' : 'No reply yet');
    else if (seen === 'ignored') state = (r.respondedBy === acct ? 'You' : by) + ' ignored this request';
    else if (mine && !bySide) state = seen === 'accepted' ? 'Accepted' : seen === 'declined' ? 'Declined' : seen === 'withdrawn' ? 'Withdrawn' : 'Expired';
    else state = seen === 'accepted' ? by + ' said yes' : seen === 'declined' ? by + ' said no thanks' : seen === 'withdrawn' ? 'Withdrawn' : 'Expired';
    return { mine: mine, kind: kind, status: seen, open: open, yourTurn: yourTurn, label: label, state: state, note: seen === 'maybe' && r.lastNote ? r.lastNote : (r.text || ''), waitingOn: waitingOn };
  };
  R('POST', /^\/partners\/message$/, function(q){
    var b = q.body || {}, x = target(b.tid, b.ref), now = Date.now();
    if (!x) return { __status: 404, body: { ok: false, code: 'not_found', error: 'That player is no longer on the board.' } };
    var id = 'thd' + b.ref, text = String(b.text || '').trim().slice(0, 500);
    var r = x.kind === 'team'
      ? { type: 'ask', from: ME.id, tid: b.tid, teamId: x.teamId, div: Object.keys(x.team.divIds)[0], status: 'pending', turn: 'to', text: text, at: now }
      : { type: 'invite', from: ME.id, to: x.acct, tid: b.tid, div: b.div, status: 'pending', turn: 'to', text: text, at: now };
    var parts = [ME.id].concat(x.kind === 'team' ? Object.keys(x.team.members) : [x.acct]);
    THREADS[id] = { tid: b.tid, div: r.div, parts: parts, req: r, messages: text ? [{ id: 'm1', from: ME.id, text: text, at: now }] : [] };
    (sent[b.tid] = sent[b.tid] || []).push(b.ref);
    return { ok: true, threadId: id, linksRemoved: false, request: { kind: demo.partnerRequestView(r, ME.id).kind }, delivered: true, created: true, display: x.kind === 'team' ? names(Object.keys(x.team.members)).join(' + ') : short(x.name) };
  });
  function threadView(id){
    var th = THREADS[id], t = TOURNAMENTS[th.tid], d = core.divIdParts(th.div), v = demo.partnerRequestView(th.req, ME.id);
    return { ok: true, threadId: id, tid: th.tid, tournamentName: t.name, div: th.div, divLabel: core.isAdult(d) ? core.divLabel(d) : '', kind: th.req.type === 'ask' ? 'team' : 'person',
      people: names(th.parts.filter(function(a){ return a !== ME.id; })),
      messages: th.messages.map(function(m){ return { id: m.id, mine: m.from === ME.id, from: m.from === 'system' ? 'CourtSense' : short(byId[m.from].name), text: m.text, at: m.at, kind: m.from === 'system' ? 'system' : (m.kind || 'msg'), answer: m.answer }; }),
      requests: [{ id: 'rq' + id, type: th.req.type, kind: v.kind, status: v.status, at: th.req.at, canRespond: v.yourTurn, canWithdraw: v.open && th.req.from === ME.id, yourTurn: v.yourTurn, waitingOn: v.waitingOn,
        mine: v.mine, from: short(byId[th.req.from].name), note: v.note, label: v.label, state: v.state }],
      team: myTeamOn(th.tid, th.div.slice(0, 10)), teamsEnabled: true };
  }
  function rebuild(id){
    if (THREADS[id] || !/^thd[A-Za-z0-9]{22}$/.test(id)) return;
    var ref = id.slice(3);
    Object.keys(TOURNAMENTS).forEach(function(tid){
      var x = target(tid, ref);
      if (!x || THREADS[id]) return;
      var div = x.kind === 'team' ? Object.keys(x.team.divIds)[0] : null;
      if (!div){ var p = TOURNAMENTS[tid].pool, pk = Object.keys(p).filter(function(k){ return refOf('fa', tid, k) === ref; })[0], n = p[pk].needs; div = Object.keys(n[Object.keys(n).sort()[0]].divIds)[0]; }
      var r = x.kind === 'team'
        ? { type: 'ask', from: ME.id, tid: tid, teamId: x.teamId, div: div, status: 'pending', turn: 'to', text: '', at: Date.now() }
        : { type: 'invite', from: ME.id, to: x.acct, tid: tid, div: div, status: 'pending', turn: 'to', text: '', at: Date.now() };
      THREADS[id] = { tid: tid, div: div, parts: [ME.id].concat(x.kind === 'team' ? Object.keys(x.team.members) : [x.acct]), req: r, messages: [] };
    });
  }
  R('POST', /^\/partners\/thread$/, function(q){
    var id = String((q.body || {}).threadId || '');
    rebuild(id);
    return THREADS[id] ? threadView(id) : { __status: 404, body: { ok: false, code: 'thread_not_found', error: 'That conversation is not available.' } };
  });
  R('POST', /^\/partners\/reply$/, function(q){
    var b = q.body || {}; rebuild(String(b.threadId || ''));
    var th = THREADS[String(b.threadId || '')], text = String(b.text || '').trim().slice(0, 500);
    if (!th || !text) return { __status: 400, body: { ok: false, code: 'empty', error: 'Write a short message first.' } };
    th.messages.push({ id: 'm' + (th.messages.length + 1), from: ME.id, text: text, at: Date.now() });
    return { ok: true, linksRemoved: false };
  });
  R('POST', /^\/partners\/team\/withdraw$/, function(q){
    var rid = String((q.body || {}).reqId || ''), id = rid.slice(2);
    rebuild(id);
    var th = THREADS[id];
    if (!th || rid.indexOf('rq') !== 0) return { __status: 404, body: { ok: false, code: 'not_found', error: 'That request is not available.' } };
    th.req.status = 'withdrawn';
    var ref = id.slice(3);
    sent[th.tid] = (sent[th.tid] || []).filter(function(x){ return x !== ref; });
    return { ok: true, status: 'withdrawn' };
  });
  // Open requests for /partners/me, newest first, as the worker's openRequestsFor lists them.
  function openRequests(){
    var out = {};
    Object.keys(THREADS).forEach(function(id){
      var th = THREADS[id], r = th.req, v = demo.partnerRequestView(r, ME.id);
      if (!v.open) return;
      var d = core.divIdParts(r.div);
      (out[r.tid] = out[r.tid] || []).push({ id: 'rq' + id, threadId: id, kind: v.kind, status: v.status, divLabel: d && core.isAdult(d) ? core.divLabel(d) : '', at: r.respondedAt || r.at,
        label: v.label, state: v.state, note: v.note, yourTurn: v.yourTurn, canRespond: v.yourTurn, canWithdraw: r.from === ME.id, waitingOn: v.waitingOn });
    });
    Object.keys(out).forEach(function(k){ out[k].sort(function(x, y){ return y.at - x.at; }); });
    return out;
  }
  // The team a conversation shows: Jamie's own team that day, as the worker's threadView finds it.
  function myTeamOn(tid, day){
    var id = Object.keys(TEAMS[tid] || {}).filter(function(tm){ var t = TEAMS[tid][tm]; return t.day === day && t.status !== 'disbanded' && t.members[ME.id]; })[0];
    if (!id) return null;
    var t = TEAMS[tid][id], ms = names(Object.keys(t.members)).sort();
    return { ref: refOf('team', tid, id), members: ms, size: t.size, need: Math.max(0, t.size - ms.length), status: t.status, mine: true };
  }

  // Waiting for Jamie: Brooke asks her to team up in Women's A at the Sunset Open, so the
  // Yes / Maybe / No / Ignore answer can be filmed. It is there again on every page load.
  var INCOMING = 'thd' + 'brookeinvitesjamie0001';
  THREADS[INCOMING] = { tid: 'trndemosunset', div: D1 + '-womens-a', parts: ['demo_brooke', ME.id],
    req: { type: 'invite', from: 'demo_brooke', to: ME.id, tid: 'trndemosunset', div: D1 + '-womens-a', status: 'pending', turn: 'to', at: Date.now() - 3 * 3600000,
      text: 'Saw you on the board for Women\'s A. I like to block and you are a defender, so it could work well. Want to team up for the Sunset Open?' },
    messages: [{ id: 'm1', from: 'demo_brooke', text: 'Saw you on the board for Women\'s A. I like to block and you are a defender, so it could work well. Want to team up for the Sunset Open?', at: Date.now() - 3 * 3600000 }] };

  // Yes / Maybe / No / Ignore, by the worker's rules (handlePartnersTeamRespond).
  R('POST', /^\/partners\/team\/respond$/, function(q){
    var b = q.body || {}, answer = String(b.answer || '');
    if (['yes', 'maybe', 'no', 'ignore'].indexOf(answer) < 0) return { __status: 400, body: { ok: false, code: 'bad_request', error: 'Answer yes, maybe, no or ignore.' } };
    var rid = String(b.reqId || ''), id = rid.slice(2), th = rid.indexOf('rq') === 0 ? THREADS[id] : null;
    if (!th || (b.tid && b.tid !== th.tid)) return { __status: 404, body: { ok: false, code: 'not_found', error: 'That request is not available.' } };
    var r = th.req, side = r.from === ME.id ? 'from' : 'to', now = Date.now();
    var note = answer === 'ignore' ? '' : String(b.text || '').trim().slice(0, 500);
    if (answer === 'maybe' && !note) return { __status: 400, body: { ok: false, code: 'text_required', error: 'Add your question or condition for a maybe.' } };
    if (r.status === 'ignored' && r.ignoredSide === side) return { __status: 409, body: { ok: false, code: 'not_open', error: 'That request was already answered.' } };
    if (r.status !== 'ignored' && r.status !== 'pending' && r.status !== 'maybe') return { __status: 409, body: { ok: false, code: 'not_open', error: 'That request was already answered.' } };
    var turn = r.turn === 'from' ? 'from' : 'to', yourTurn = r.status !== 'ignored' && turn === side;
    if (!yourTurn && !(r.status !== 'ignored' && side === 'to' && (answer === 'yes' || answer === 'no'))) return { __status: 409, body: { ok: false, code: 'not_your_turn', error: 'This one is waiting on their answer. You will hear when they reply.' } };
    function say(fallback){
      th.messages.push(note ? { id: 'm' + (th.messages.length + 1), from: ME.id, text: note, at: now, kind: 'answer', answer: answer } : { id: 'm' + (th.messages.length + 1), from: 'system', text: fallback, at: now });
    }
    if (answer === 'ignore'){
      r.status = 'ignored'; r.ignoredSide = side; r.respondedAt = now; r.respondedBy = ME.id; r.respondedSide = side;
      return { ok: true, status: 'ignored', threadId: id };
    }
    if (answer === 'no' || answer === 'maybe'){
      r.status = answer === 'no' ? 'declined' : 'maybe'; r.respondedAt = now; r.respondedBy = ME.id; r.respondedSide = side;
      if (answer === 'maybe'){ r.turn = side === 'to' ? 'from' : null; r.lastNote = note; r.lastNoteBy = ME.id; r.maybes = (r.maybes || 0) + 1; }
      say(ME.name + ' said no thanks.');
      return { ok: true, status: r.status, threadId: id };
    }
    // Yes: the two of them become a team, complete in a 2s division.
    var day = r.div.slice(0, 10);
    if (busyOn(r.tid, day)[ME.id] || busyOn(r.tid, day)[r.from]) return { __status: 409, body: { ok: false, code: 'already_on_team', error: 'One of you is already on a team that day.' } };
    var t = TOURNAMENTS[r.tid], size = t.format === '4v4' ? 4 : t.format === '3v3' ? 3 : 2;
    teamN++;
    var teamId = 'tmjamie' + teamN, mem = {};
    mem[r.from] = { display: byId[r.from].name, joinedAt: now }; mem[ME.id] = { display: ME.name, joinedAt: now };
    TEAMS[r.tid][teamId] = { day: day, divIds: ids([r.div]), size: size, status: size <= 2 ? 'complete' : 'forming', members: mem };
    r.status = 'accepted'; r.respondedAt = now; r.respondedBy = ME.id; r.respondedSide = side; r.teamId = teamId;
    say(ME.name + ' said yes.');
    th.messages.push({ id: 'm' + (th.messages.length + 1), from: 'system', text: short(ME.name) + ' is on the team.', at: now + 1 });
    var need = Math.max(0, size - 2);
    return { ok: true, status: 'accepted', complete: need === 0, need: need, threadId: id };
  });

  // Post your team: search, start, leave. Teams live in memory like everything else.
  function busyOn(tid, day){
    var out = {};
    Object.keys(TEAMS[tid] || {}).forEach(function(tm){ var t = TEAMS[tid][tm]; if (t.day === day && t.status !== 'disbanded') Object.keys(t.members || {}).forEach(function(a){ out[a] = true; }); });
    return out;
  }
  R('POST', /^\/partners\/search$/, function(q){
    var b = q.body || {}, t = TOURNAMENTS[b.tid], d = core.divIdParts(String(b.div || '')), nq = String(b.q || '').toLowerCase().trim();
    if (nq.length < 2) return { __status: 400, body: { ok: false, code: 'too_short', error: 'Type at least 2 letters of their name.' } };
    if (!t || !d) return { __status: 404, body: { ok: false, code: 'not_found', error: 'That tournament is not on the board.' } };
    var busy = busyOn(b.tid, d.day), inPool = {};
    Object.keys(t.pool || {}).forEach(function(pk){ inPool[t.pool[pk].accountId] = true; });
    var hits = PEOPLE.map(function(p){ return byId[p[0]]; })
      .filter(function(p){ return p.id !== ME.id && !busy[p.id] && (' ' + p.name.toLowerCase()).indexOf(' ' + nq) >= 0; })
      .sort(function(a, b2){ return a.name.localeCompare(b2.name); }).slice(0, 8);
    return { ok: true, results: hits.map(function(p){ var h = { ref: refOf('add', b.tid, p.id), display: short(p.name) }; if (inPool[p.id]) h.hint = 'In the pool'; return h; }) };
  });
  R('POST', /^\/partners\/team\/start$/, function(q){
    var b = q.body || {}, t = TOURNAMENTS[b.tid], d = core.divIdParts(String(b.div || ''));
    if (!t || !d || !t.divisions[b.div]) return { __status: 400, body: { ok: false, code: 'bad_division', error: 'Pick one of the divisions this tournament lists.' } };
    if (busyOn(b.tid, d.day)[ME.id]) return { __status: 409, body: { ok: false, code: 'already_on_team', error: 'You are already on a team that day. Leave it first to post a new one.' } };
    var size = t.format === '4v4' ? 4 : t.format === '3v3' ? 3 : 2, guests = Array.isArray(b.guests) ? b.guests : [], adds = Array.isArray(b.addRefs) ? b.addRefs : [];
    if (1 + guests.length + adds.length > size) return { __status: 409, body: { ok: false, code: 'team_full', error: 'That is more people than this team has spots. Teams here are ' + size + 's.' } };
    teamN++;
    var id = 'tmjamie' + teamN, now = Date.now(), gs = {};
    guests.forEach(function(g, i){ gs['g' + (i + 1)] = { name: String(g.name || '').trim().slice(0, 40), lastName: String(g.lastName || '').trim().slice(0, 40), gender: g.gender === 'woman' || g.gender === 'man' ? g.gender : 'unknown', addedAt: now + i }; });
    var needs = b.needs && typeof b.needs === 'object' ? JSON.parse(JSON.stringify(b.needs)) : null;
    var tm = { day: d.day, divIds: ids([b.div]), size: size, status: 'forming', members: member(ME.id, now), guests: gs };
    if (needs) tm.needs = needs;
    if (1 + guests.length >= size) tm.status = 'complete';
    (TEAMS[b.tid] = TEAMS[b.tid] || {})[id] = tm;
    var invites = adds.map(function(ref){
      var p = PEOPLE.map(function(x){ return byId[x[0]]; }).filter(function(x){ return refOf('add', b.tid, x.id) === ref; })[0];
      if (!p) return { ok: false, error: 'That invite did not go out.' };
      // Their board row reads Request sent, as live.
      Object.keys(t.pool || {}).forEach(function(pk){ if (t.pool[pk].accountId === p.id) (sent[b.tid] = sent[b.tid] || []).push(refOf('fa', b.tid, pk)); });
      return { ok: true, display: short(p.name) };
    });
    return { ok: true, teamRef: refOf('team', b.tid, id), status: tm.status, size: size, need: Math.max(0, size - 1 - guests.length), invites: invites };
  });
  R('POST', /^\/partners\/leave$/, function(q){
    var b = q.body || {}, out = null;
    Object.keys(TEAMS[b.tid] || {}).forEach(function(tm){
      if (refOf('team', b.tid, tm) === b.teamRef && TEAMS[b.tid][tm].members[ME.id]){ delete TEAMS[b.tid][tm].members[ME.id]; TEAMS[b.tid][tm].status = Object.keys(TEAMS[b.tid][tm].members).length ? 'forming' : 'disbanded'; out = { ok: true }; }
    });
    return out || { __status: 404, body: { ok: false, code: 'not_found', error: 'That team is not available.' } };
  });
  R('POST', /^\/partners\/prefs$/, function(q){ return { ok: true, partnerEmails: (q.body || {}).partnerEmails !== false }; });
})();
