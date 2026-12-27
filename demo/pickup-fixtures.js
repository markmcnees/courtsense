/*
 * Demo data for /demo/pickup/ and /demo/pickup/poll/. Every person, park and city here is made
 * up: Sandport, FL does not exist, and no name belongs to a real player. Loaded right after
 * demo-sandbox.js. It signs in the demo player (Jamie R.), seeds the in-memory database and
 * answers the worker's read routes. Writes stay in this tab, and a reload starts over.
 */
(function(){
  'use strict';
  var demo = window.csDemo;
  if (!demo) return;
  var DAY = 86400000;
  function ymd(offset){
    var d = new Date(Date.now() + offset * DAY);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function startMs(offset, hhmm){ return new Date(ymd(offset) + 'T' + hhmm + ':00').getTime(); }
  function nk(n){ return String(n).toLowerCase().trim().replace(/[.#$/[\]]/g, '').replace(/\s+/g, '_'); }

  // ── people (all made up) ──
  var PEOPLE = [
    ['demo_jamie', 'Jamie Rally', 1560],
    ['demo_abby', 'Abby Ace', 1640],
    ['demo_brooke', 'Brooke Bump', 1520],
    ['demo_carlos', 'Carlos Cross', 1710],
    ['demo_dana', 'Dana Dink', 1480],
    ['demo_eli', 'Eli Endline', 1590],
    ['demo_faye', 'Faye Float', 1450],
    ['demo_gabe', 'Gabe Grip', 1760],
    ['demo_hana', 'Hana Hustle', 1530],
    ['demo_ivan', 'Ivan Island', 1610],
    ['demo_jules', 'Jules Jump', 1380],
    ['demo_kai', 'Kai Kill', 1820],
    ['demo_lola', 'Lola Line', 1500],
    ['demo_max', 'Max Mintonette', 1420]
  ];
  var byId = {};
  PEOPLE.forEach(function(p){ byId[p[0]] = { id: p[0], name: p[1], key: nk(p[1]), rating: p[2] }; });
  var ME = byId.demo_jamie;
  demo.player = { id: ME.id, displayName: ME.name, name: ME.name, nameKey: ME.key, city: 'Sandport', state: 'FL', skillLevel: 'A' };

  // The demo player is signed in, and Open games measure from Sandport.
  var AREA = { areaKey: 'sandport-fl', city: 'Sandport', state: 'FL' };
  var CENTER = { lat: 29.95, lng: -85.42 };
  demo.storage.localStorage.setItem('kotb_identity_v1', JSON.stringify({ name: ME.name, key: ME.key, setAt: Date.now() }));
  demo.storage.localStorage.setItem('cs_pickup_area', JSON.stringify({ areaKey: AREA.areaKey, city: AREA.city, state: AREA.state, at: Date.now() }));

  // ── parks (made up) ──
  var COURTS = [
    { id: 'pelican-point-park-sandport-fl', name: 'Pelican Point Park', city: 'Sandport', state: 'FL', areaKey: AREA.areaKey, surface: 'sand', nets: 4, lat: 29.951, lon: -85.418, status: 'live', mine: false, confirmed: true },
    { id: 'driftwood-beach-courts-sandport-fl', name: 'Driftwood Beach Courts', city: 'Sandport', state: 'FL', areaKey: AREA.areaKey, surface: 'sand', nets: 6, lat: 29.944, lon: -85.431, status: 'live', mine: false, confirmed: true },
    { id: 'gull-lake-fields-sandport-fl', name: 'Gull Lake Fields', city: 'Sandport', state: 'FL', areaKey: AREA.areaKey, surface: 'grass', nets: 3, lat: 29.962, lon: -85.409, status: 'live', mine: false, confirmed: true }
  ];
  var courtById = {};
  COURTS.forEach(function(c){ courtById[c.id] = c; });

  // ── games ──
  function rsvps(list){
    var out = {};
    list.forEach(function(x, i){
      var p = byId[x[0]];
      out[p.key] = { name: p.name, status: x[1], position: x[2] || (i + 1), respondedAt: Date.now() - (list.length - i) * 3600000, accountId: p.id };
    });
    return out;
  }
  function game(id, o){
    var g = {
      id: id, name: o.name, date: ymd(o.day), startTime: o.start, endTime: o.end, location: courtById[o.court].name, courtId: o.court,
      court: null, courts: o.courts || [1, 2], description: o.desc || '', slots: o.slots, minSlots: o.min,
      rsvpDeadline: startMs(o.day, o.start) - 2 * 3600000, startMs: startMs(o.day, o.start),
      eligibility: o.elig || { baseMode: 'open', includeList: [], excludeList: [], excludeAccountIds: [] },
      hostName: byId[o.host].name, hostId: o.host, gameType: { vibe: o.vibe || 'fun', format: o.format || '2s' },
      wideningTiers: [], status: 'open', recurringGroupId: null, createdAt: Date.now() - 3 * DAY, rsvps: rsvps(o.rsvps)
    };
    return g;
  }
  var INVITES = {
    'invdemo1': game('invdemo1', { name: 'Sandport sand 2s', day: 2, start: '09:00', end: '12:00', court: 'pelican-point-park-sandport-fl', courts: [1, 2], slots: 8, min: 4, host: 'demo_jamie',
      desc: 'Friendly 2s, all levels. Bring water and sunscreen.', rsvps: [['demo_jamie', 'confirmed'], ['demo_abby', 'confirmed'], ['demo_eli', 'confirmed'], ['demo_lola', 'confirmed']] }),
    'invdemo2': game('invdemo2', { name: 'Intermediate and up 2s', day: 3, start: '17:30', end: '20:00', court: 'driftwood-beach-courts-sandport-fl', courts: [3, 4], slots: 8, min: 4, host: 'demo_carlos', vibe: 'competitive',
      elig: { baseMode: 'ratingMin', ratingMin: 1500, includeList: [], excludeList: [], excludeAccountIds: [] },
      desc: 'Competitive games to 21. Intermediate (A) and up.', rsvps: [['demo_carlos', 'confirmed'], ['demo_gabe', 'confirmed'], ['demo_kai', 'confirmed'], ['demo_ivan', 'confirmed'], ['demo_hana', 'confirmed']] }),
    'invdemo3': game('invdemo3', { name: 'Sunset 4s', day: 1, start: '18:00', end: '20:00', court: 'driftwood-beach-courts-sandport-fl', courts: [1], slots: 8, min: 8, host: 'demo_abby', format: '4s',
      desc: 'One court, 4s. Full, so new players join the waitlist.', rsvps: [['demo_abby', 'confirmed'], ['demo_brooke', 'confirmed'], ['demo_carlos', 'confirmed'], ['demo_dana', 'confirmed'], ['demo_eli', 'confirmed'], ['demo_faye', 'confirmed'], ['demo_hana', 'confirmed'], ['demo_ivan', 'confirmed'], ['demo_jamie', 'waitlist', 1], ['demo_max', 'waitlist', 2]] }),
    'invdemo4': game('invdemo4', { name: 'Morning 2s', day: 4, start: '08:00', end: '10:00', court: 'pelican-point-park-sandport-fl', courts: [3], slots: 8, min: 6, host: 'demo_dana',
      desc: 'Needs 6 to play. Tell a friend.', rsvps: [['demo_dana', 'confirmed'], ['demo_jamie', 'confirmed'], ['demo_jules', 'confirmed']] }),
    'invdemo5': game('invdemo5', { name: 'Grass 4s at Gull Lake', day: 5, start: '10:00', end: '12:00', court: 'gull-lake-fields-sandport-fl', courts: [1, 2], slots: 12, min: 8, host: 'demo_kai', format: '4s',
      desc: 'Grass 4s, two nets. All levels welcome.', rsvps: [['demo_kai', 'confirmed'], ['demo_lola', 'confirmed'], ['demo_max', 'confirmed'], ['demo_faye', 'confirmed'], ['demo_brooke', 'confirmed'], ['demo_gabe', 'confirmed']] })
  };

  // ── the in-memory database ──
  var players = {}, ratings = {};
  PEOPLE.forEach(function(p){
    var x = byId[p[0]];
    players[x.id] = { displayName: x.name, city: 'Sandport', state: 'FL' };
    ratings[x.key] = { name: x.name, rating: x.rating, rd: 90, gamesPlayed: 12 + (x.rating % 17) };
  });
  demo.seedTree({
    tally_kotb_pickup: {
      invites: INVITES,
      players: players,
      ratings: ratings,
      groups: {
        grpdemo1: { id: 'grpdemo1', name: 'Sandport Tuesday crew', members: { abby_ace: 'Abby Ace', eli_endline: 'Eli Endline', jamie_rally: 'Jamie Rally', lola_line: 'Lola Line' }, createdBy: 'demo_jamie' }
      }
    }
  });

  // ── worker read routes ──
  var R = demo.route;
  R('GET', /^\/pickup\/courts\/areas$/, function(){ return { ok: true, areas: [{ areaKey: AREA.areaKey, city: AREA.city, state: AREA.state, center: CENTER }] }; });
  R('GET', /^\/pickup\/courts$/, function(q){ return { ok: true, courts: q.query.get('area') === AREA.areaKey ? COURTS : [] }; });
  R('GET', /^\/pickup\/game-areas$/, function(){
    var games = {};
    var tree = demo.tree();
    var inv = (tree.tally_kotb_pickup && tree.tally_kotb_pickup.invites) || {};
    Object.keys(inv).forEach(function(id){
      var c = courtById[inv[id].courtId];
      games[id] = { areaKey: AREA.areaKey, center: c ? { lat: c.lat, lng: c.lon } : CENTER };
      if (c) games[id].courtId = c.id;
    });
    return { ok: true, games: games };
  });
  R('POST', /^\/pickup\/display-labels$/, function(q){
    var items = Array.isArray(q.body.items) ? q.body.items : [];
    return { ok: true, labels: items.map(function(it){ var n = String((it && it.name) || '').trim().split(/\s+/); return n[0] ? n[0] + (n[1] ? ' ' + n[1].charAt(0) + '.' : '') : ''; }) };
  });
  // Who a host can invite, seat or leave out, by the worker's rules (pickup-invite-more.ts,
  // handleInviteCandidates): never the host, and no one already on every game asked about.
  R('POST', /^\/pickup\/invite-candidates$/, function(q){
    var b = q.body || {}, purpose = b.purpose === undefined ? 'invite' : b.purpose;
    if (['invite', 'seat', 'exclude'].indexOf(purpose) < 0) return { __status: 400, body: { ok: false, code: 'bad_request', error: 'Unknown purpose.' } };
    var tree = demo.tree(), inv = (tree.tally_kotb_pickup && tree.tally_kotb_pickup.invites) || {};
    var ids = Array.isArray(b.inviteIds) ? b.inviteIds : [];
    if (ids.some(function(id){ return !inv[id]; })) return { __status: 404, body: { ok: false, code: 'not_found', error: 'That game is not available.' } };
    function onGame(g, p){
      var r = (g.rsvps || {})[p.key], el = g.eligibility || {}, inc = [].concat(el.includeList || []);
      if (purpose === 'invite' && inc.some(function(n){ return nk(n) === p.key; })) return true;
      return !!r && (r.status === 'confirmed' || r.status === 'waitlist');
    }
    return { ok: true, players: PEOPLE.map(function(x){ return byId[x[0]]; }).filter(function(p){
      return p.id !== ME.id && (purpose === 'exclude' || !ids.length || !ids.every(function(id){ return onGame(inv[id], p); }));
    }).map(function(p){ return { playerId: p.id, name: p.name }; }).sort(function(x, y){ return x.name.localeCompare(y.name); }) };
  });
  R('*', /^\/pickup\/join-request\/mine$/, function(){ return { ok: true, status: null }; });
  R('*', /^\/pickup\/join-requests$/, function(){ return { ok: true, requests: [] }; });
  R('*', /^\/pickup\/places$/, function(){ return { ok: true, places: [] }; });
  R('*', /^\/pickup\/poll\/open-list$/, function(){ return { ok: true, polls: [] }; });
  // ── the poll (Abby's "Next sand game"), answered the way the worker answers ──
  // A small copy of the worker's poll view (src/pickup-poll.ts pollView and mineRow) for this
  // poll's settings: one fixed place, invited players only, one game, the first time to reach
  // the minimum becomes the game. hs-demo-sandbox-check compares it with the worker's own.
  var POLL_ID = 'ppdemosand01';
  var DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function nthSunday(y, month, n){ var first = new Date(Date.UTC(y, month - 1, 1)).getUTCDay(); return 1 + ((7 - first) % 7) + (n - 1) * 7; }
  function nyEpoch(date, time){
    var d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date), t = /^(\d{2}):(\d{2})$/.exec(time);
    var y = +d[1], mo = +d[2], da = +d[3], h = +t[1], mi = +t[2];
    var local = (mo * 100 + da) * 10000 + h * 100 + mi;
    var start = (3 * 100 + nthSunday(y, 3, 2)) * 10000 + 200, end = (11 * 100 + nthSunday(y, 11, 1)) * 10000 + 200;
    return Date.UTC(y, mo - 1, da, h, mi) + (local >= start && local < end ? 4 : 5) * 3600000;
  }
  function eastern(ms){
    var y = new Date(ms - 5 * 3600000).getUTCFullYear();
    var off = ms >= Date.UTC(y, 2, nthSunday(y, 3, 2), 7) && ms < Date.UTC(y, 10, nthSunday(y, 11, 1), 6) ? 4 : 5;
    var d = new Date(ms - off * 3600000);
    return { month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay(), hour: d.getUTCHours(), minute: d.getUTCMinutes() };
  }
  function clock12(h, m){ return (h % 12 === 0 ? 12 : h % 12) + ':' + String(m).padStart(2, '0') + ' ' + (h >= 12 ? 'PM' : 'AM'); }
  function dateShort(ms){ var p = eastern(ms); return DAY_SHORT[p.weekday] + ', ' + MON_SHORT[p.month - 1] + ' ' + p.day; }
  function dateTime(ms){ var p = eastern(ms); return dateShort(ms) + ' at ' + clock12(p.hour, p.minute); }
  function fmt12h(hhmm){ var m = /^(\d{2}):(\d{2})$/.exec(hhmm); return clock12(+m[1], +m[2]); }
  function optLabel(o){ return dateShort(nyEpoch(o.date, '12:00')) + ', ' + fmt12h(o.startTime) + (o.endTime ? ' to ' + fmt12h(o.endTime) : ''); }
  function pollOpt(day, start, end){ var d = ymd(day); return { date: d, startTime: start, endTime: end, startMs: nyEpoch(d, start) }; }
  var POLL = {
    status: 'open', outcome: null, pollId: POLL_ID, organizerId: 'demo_abby', organizerName: 'Abby Ace', title: 'Next sand game',
    description: 'Pick every time that works. Six players makes a game.', locationMode: 'fixed', location: 'Pelican Point Park', areaKey: AREA.areaKey,
    options: { o1: pollOpt(6, '09:00', '11:00'), o2: pollOpt(6, '16:00', '18:00'), o3: pollOpt(7, '09:00', '11:00') },
    optionOrder: ['o1', 'o2', 'o3'], minPlayers: 6, capacity: 8, mode: 'auto', audience: 'invited', games: 'one',
    expiresAt: nyEpoch(ymd(5), '20:00'), createdAt: Date.now() - DAY, recipients: {}
  };
  ['demo_abby', 'demo_jamie', 'demo_brooke', 'demo_eli', 'demo_lola', 'demo_hana', 'demo_ivan'].forEach(function(id){ POLL.recipients[id] = { name: byId[id].name, key: byId[id].key }; });
  var T0 = Date.now() - 20 * 3600000;
  var VOTES = {
    demo_abby: { opts: { o1: T0, o2: T0 } },
    demo_brooke: { opts: { o1: T0 + 600000, o3: T0 + 600000 } },
    demo_eli: { opts: { o1: T0 + 1200000 } },
    demo_lola: { opts: { o2: T0 + 1800000 } },
    demo_hana: { opts: { o2: T0 + 2400000 } },
    demo_ivan: { opts: { o2: T0 + 3000000 } }
  };
  function picksOf(v){ var o = (v && v.opts) || {}; return Object.keys(o).filter(function(k){ return POLL.options[k] && typeof o[k] === 'number'; }); }
  function order(){ return POLL.optionOrder.slice().sort(function(a, b){ return (POLL.options[a].startMs - POLL.options[b].startMs) || (POLL.optionOrder.indexOf(a) - POLL.optionOrder.indexOf(b)); }); }
  function votersOn(o){
    return Object.keys(VOTES).filter(function(aid){ return POLL.recipients[aid] && VOTES[aid].opts && typeof VOTES[aid].opts[o] === 'number'; })
      .map(function(aid){ return { aid: aid, at: VOTES[aid].opts[o] }; });
  }
  function lists(){
    var people = [], pos = {}, byOption = {};
    POLL.optionOrder.forEach(function(o){
      var l = votersOn(o).sort(function(a, b){ return (a.aid === POLL.organizerId ? -1 : b.aid === POLL.organizerId ? 1 : 0) || (a.at - b.at) || (a.aid < b.aid ? -1 : a.aid > b.aid ? 1 : 0); });
      byOption[o] = l.map(function(x){
        if (!(x.aid in pos)){ pos[x.aid] = people.length; people.push({ label: POLL.recipients[x.aid].name, isOrganizer: x.aid === POLL.organizerId, pending: false }); }
        return pos[x.aid];
      });
    });
    return { people: people, byOption: byOption };
  }
  function answers(){
    var voted = 0, none = 0, r = Object.keys(POLL.recipients);
    r.forEach(function(aid){ var v = VOTES[aid]; if (!v) return; if (picksOf(v).length) voted++; else if (typeof v.declinedAll === 'number') none++; });
    return { votedCount: voted, noneCount: none, notAnsweredCount: r.length - voted - none };
  }
  function noneVoters(){
    return Object.keys(POLL.recipients).filter(saidNone).sort(function(a, b){ return (VOTES[a].declinedAll - VOTES[b].declinedAll) || (a < b ? -1 : 1); })
      .map(function(a){ return { label: POLL.recipients[a].name }; });
  }
  function saidNone(aid){ var v = VOTES[aid]; return !!v && typeof v.declinedAll === 'number' && !picksOf(v).length; }
  function lastMs(){ var l = 0; POLL.optionOrder.forEach(function(o){ var x = POLL.options[o]; var e = nyEpoch(x.date, x.endTime); l = Math.max(l, e > x.startMs ? e : x.startMs + 2 * 3600000); }); return l; }
  function mySug(aid){ return Object.assign(aid === POLL.organizerId ? { pendingSuggestions: [] } : {}, POLL.recipients[aid] ? { mySuggestions: [], suggestionsLeft: 3, canSuggest: Date.now() < POLL.expiresAt && POLL.optionOrder.length < 10 } : {}); }
  function settings(){ return { audience: 'invited', games: 'one', closeRule: null, full: false, myVotePending: false }; }
  demo.pollView = function(aid, now){
    var w = lists(), open = now < POLL.expiresAt, isOrg = aid === POLL.organizerId;
    var v = Object.assign({}, mySug(aid), settings(), {
      ok: true, pollId: POLL_ID, status: 'open', open: open, ended: !open && lastMs() <= now, lastMs: lastMs(), outcome: null,
      title: POLL.title, description: POLL.description, organizerName: POLL.organizerName, isOrganizer: isOrg, isRecipient: !!POLL.recipients[aid],
      mode: POLL.mode, minPlayers: POLL.minPlayers, capacity: POLL.capacity, locationMode: 'fixed', location: POLL.location,
      expiresAt: POLL.expiresAt, closesLabel: dateTime(POLL.expiresAt),
      options: order().map(function(o){ var x = POLL.options[o]; return { id: o, date: x.date, startTime: x.startTime, endTime: x.endTime || '', location: POLL.location, label: optLabel(x), dateShort: dateShort(x.startMs), startMs: x.startMs, areaKey: POLL.areaKey, count: votersOn(o).length, ready: false, voters: w.byOption[o] || [] }; }),
      people: w.people, myPicks: picksOf(VOTES[aid]), recipientCount: Object.keys(POLL.recipients).length
    }, answers(), isOrg ? { noneVoters: noneVoters() } : {}, {
      myNone: saidNone(aid), game: null, inviteId: null
    });
    v.weekly = null;
    return v;
  };
  demo.pollMineRow = function(aid, now){
    var w = lists(), isOrg = aid === POLL.organizerId, isR = !!POLL.recipients[aid];
    var row = Object.assign({
      id: POLL_ID, title: POLL.title, status: 'open', open: now < POLL.expiresAt, ended: !(now < POLL.expiresAt) && lastMs() <= now, lastMs: lastMs(), outcome: null,
      mode: POLL.mode, expiresAt: POLL.expiresAt, closesLabel: dateTime(POLL.expiresAt), role: isOrg ? 'organizer' : 'recipient', isRecipient: isR, minPlayers: POLL.minPlayers,
      options: order().map(function(o){ var x = POLL.options[o]; return { id: o, label: optLabel(x), date: x.date, startTime: x.startTime, count: votersOn(o).length, ready: false, voters: w.byOption[o] || [] }; }),
      people: w.people, inviteId: null
    }, answers(), mySug(aid), settings());
    if (isOrg) row.noneVoters = noneVoters();
    if (isR){ row.myNone = saidNone(aid); row.myPicks = picksOf(VOTES[aid]); }
    return row;
  };
  demo.pollState = function(){ return JSON.parse(JSON.stringify({ s: POLL, votes: VOTES })); };
  demo.storage.localStorage.setItem('courtsenseAuth', JSON.stringify({ sessionToken: new Array(65).join('d'), playerId: ME.id, displayName: ME.name }));
  function pollAuth(b){ return b && b.p === POLL_ID && typeof b.sessionToken === 'string'; }
  R('POST', /^\/pickup\/poll\/info$/, function(q){ return pollAuth(q.body) ? demo.pollView(ME.id, Date.now()) : { __status: 404, body: { ok: false, code: 'not_found', error: 'That poll could not be found.' } }; });
  R('POST', /^\/pickup\/poll\/vote$/, function(q){
    if (!pollAuth(q.body)) return { __status: 404, body: { ok: false, code: 'not_found', error: 'That poll could not be found.' } };
    var now = Date.now(), prev = (VOTES[ME.id] && VOTES[ME.id].opts) || {};
    if (q.body.none === true) VOTES[ME.id] = { declinedAll: now };
    else {
      var opts = {};
      (Array.isArray(q.body.picks) ? q.body.picks : []).forEach(function(o){ if (POLL.options[o]) opts[o] = typeof prev[o] === 'number' ? prev[o] : now; });
      VOTES[ME.id] = { opts: opts };
    }
    return demo.pollView(ME.id, now);
  });
  R('POST', /^\/pickup\/poll\/mine$/, function(){ return { ok: true, polls: [demo.pollMineRow(ME.id, Date.now())] }; });
  // Hosting badges beside a host's name.
  R('GET', /^\/pickup\/badges\/hosts$/, function(){ return { ok: true, hosts: { demo_abby: 'Host 10', demo_carlos: 'Weekly Host', demo_dana: 'First Host', demo_gabe: 'Host 5', demo_jamie: 'Host 5' } }; });
  R('GET', /^\/pickup\/forecast$/, function(){ return { ok: false, code: 'demo_mode' }; });
  // A game joined or left, sign-ups and the like: nothing is sent, the page carries on.
  R('POST', /^\/pickup\/(game\/joined|game\/left|game\/cancel|series\/joined|spot-filled-notify|offer-notify|ask-notify|ask-answered-notify|invite-notify|series-changed|partner-accept-notify|game-area)$/, function(){ return { ok: true, demo: true }; });
})();
