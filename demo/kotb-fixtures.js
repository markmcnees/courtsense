/*
 * Demo data for /demo/kotb/. Every league, park and person here is made up: Sandport, FL
 * does not exist, and no name belongs to a real player. Loaded after demo-sandbox.js. It seeds
 * the in-memory database with a Kings and a Queens league (eight players a side), three
 * scored weeks, tonight's week with two rounds scored, and the ratings those games give.
 * The admin PIN on the demo is 1234 and is checked here, not by the worker. Scores, roster
 * changes and the season planner all stay in this tab; nothing is sent.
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
  function nk(n){ return String(n).toLowerCase().trim().replace(/[.#$/[\]]/g, '').replace(/\s+/g, '_'); }

  // A fixed seed, so every visit shows the same season.
  var seed = 20261;
  function rnd(){ seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }

  // ── players (all made up) ──
  var SIDES = {
    kings: [['k1', 'Carlos Cross', 0.70], ['k2', 'Gabe Grip', 0.80], ['k3', 'Kai Kill', 0.85], ['k4', 'Eli Endline', 0.55],
      ['k5', 'Ivan Island', 0.60], ['k6', 'Max Mintonette', 0.45], ['k7', 'Omar Overpass', 0.50], ['k8', 'Theo Tool', 0.40]],
    queens: [['q1', 'Abby Ace', 0.75], ['q2', 'Nina Net', 0.70], ['q3', 'Brooke Bump', 0.50], ['q4', 'Hana Hustle', 0.55],
      ['q5', 'Dana Dink', 0.40], ['q6', 'Faye Float', 0.35], ['q7', 'Lola Line', 0.50], ['q8', 'Jules Jump', 0.40]]
  };

  // Circle method: across seven rounds every player partners every other player once.
  function roundsFor(ids, n){
    var out = [], ring = ids.slice(1);
    for (var r = 0; r < n; r++){
      var line = [ids[0]].concat(ring), pairs = [];
      for (var i = 0; i < 4; i++) pairs.push([line[i], line[7 - i]]);
      out.push({ round: r + 1, courts: [{ court: 1, t1: pairs[0], t2: pairs[1] }, { court: 2, t1: pairs[2], t2: pairs[3] }], sitting: [] });
      ring.unshift(ring.pop());
    }
    return out;
  }

  var ROUNDS = 6, WEEKS = 8, PLAYED = 3, TONIGHT_SCORED = 2;
  var tree = { demo_kotb: {}, tally_kotb_pickup: { ratings: {} } };
  var ratings = tree.tally_kotb_pickup.ratings;
  var ts = 0;

  Object.keys(SIDES).forEach(function(side, sideIx){
    var list = SIDES[side], players = {}, skill = {}, weeks = {}, results = {}, ids = [];
    list.forEach(function(p){ players[p[0]] = { id: p[0], name: p[1], active: true }; skill[p[0]] = p[2]; ids.push(p[0]); });
    var courts = sideIx === 0 ? [1, 2] : [3, 4];
    var rounds = roundsFor(ids, ROUNDS).map(function(rd){
      rd.courts.forEach(function(c, i){ c.court = courts[i]; });
      return rd;
    });
    var games = {};
    for (var w = 0; w < WEEKS; w++){
      var wid = 'w' + (w + 1), date = ymd((w - PLAYED) * 7);
      // Each week shuffles who starts where, so partners and opponents change week to week.
      var order = ids.slice();
      for (var s = order.length - 1; s > 0; s--){ var j = Math.floor(rnd() * (s + 1)); var t = order[s]; order[s] = order[j]; order[j] = t; }
      var wr = roundsFor(order, ROUNDS).map(function(rd){ rd.courts.forEach(function(c, i){ c.court = courts[i]; }); return rd; });
      weeks[wid] = { id: wid, weekNum: w + 1, date: date, absences: null, subs: null, rounds: w <= PLAYED ? wr : null, skipped: false, locked: w < PLAYED ? true : null };
      if (w > PLAYED) continue;
      // Past weeks were scored that evening; tonight's two rounds within the last half hour.
      // Every game of a night keeps that night's date, whatever hour the page is opened.
      var night = new Date(date + 'T00:00:00').getTime();
      ts = w < PLAYED ? night + 18.5 * 3600000 : Math.max(night, Date.now() - 40 * 60000);
      var gap = w < PLAYED ? 4 * 60000 : Math.min(4 * 60000, (Date.now() - ts) / 5);
      wr.forEach(function(rd){
        if (w === PLAYED && rd.round > TONIGHT_SCORED) return;
        rd.courts.forEach(function(c){
          var a = skill[c.t1[0]] + skill[c.t1[1]], b = skill[c.t2[0]] + skill[c.t2[1]];
          var t1wins = rnd() < 0.5 + (a - b) * 0.6;
          var lose = 7 + Math.floor(rnd() * 7);
          var id = 'rdemo' + side[0] + wid + 'r' + rd.round + 'c' + c.court;
          ts += gap;
          results[id] = { id: id, weekId: wid, round: rd.round, court: c.court, t1: c.t1, t2: c.t2, s1: t1wins ? 15 : lose, s2: t1wins ? lose : 15, isForfeit: false, ts: ts };
          [c.t1, c.t2].forEach(function(team, ti){
            var won = (ti === 0) === t1wins;
            team.forEach(function(pid){ var g = games[pid] = games[pid] || { gp: 0, w: 0, diff: 0 }; g.gp++; if (won) g.w++; g.diff += won ? 15 - lose : lose - 15; });
          });
        });
      });
    }
    tree.demo_kotb[side] = {
      config: { dayOfWeek: new Date(Date.now()).getDay(), startDate: ymd(-PLAYED * 7), numWeeks: WEEKS, courts: courts, winScore: 15, skipDates: [] },
      players: players, weeks: weeks, results: results
    };
    // Each player's rating history is these same games, keyed by result as live scoring keys
    // them, and ends at the rating shown.
    list.forEach(function(p){
      var pid = p[0], g = games[pid], mine = Object.keys(results).map(function(k){ return results[k]; })
        .filter(function(x){ return x.t1.concat(x.t2).indexOf(pid) >= 0; }).sort(function(x, y){ return x.ts - y.ts; });
      var steps = mine.map(function(x){
        var one = x.t1.indexOf(pid) >= 0, us = one ? x.s1 : x.s2, them = one ? x.s2 : x.s1, won = us > them;
        return { x: x, team: one ? x.t1 : x.t2, opp: one ? x.t2 : x.t1, us: us, them: them, won: won, change: (won ? 1 : -1) * (4 + Math.abs(us - them)) };
      });
      var rating = Math.round(1450 + p[2] * 400 + g.diff * 0.8), rd = 48 + Math.round(rnd() * 14);
      var at = rating - steps.reduce(function(n, st){ return n + st.change; }, 0), peak = 0, peakAt = 0, history = {};
      steps.forEach(function(st){
        var before = at; at += st.change;
        if (at > peak){ peak = at; peakAt = st.x.ts; }
        history[st.x.id] = {
          timestamp: st.x.ts, source: 'league_' + side, partner: players[st.team.filter(function(q){ return q !== pid; })[0]].name,
          opponent1: players[st.opp[0]].name, opponent2: players[st.opp[1]].name, score: st.us, opponentScore: st.them,
          ratingBefore: before, ratingAfter: at, ratingChange: st.change, rdBefore: rd, rdAfter: rd, won: st.won
        };
      });
      ratings[nk(p[1])] = {
        name: p[1], rating: rating, rd: rd, volatility: 0.06, gamesPlayed: steps.length,
        peakRating: peak, peakRatingDate: peakAt, lastUpdated: ts, history: history
      };
    });
  });
  tree.demo_kotb.court_plan = null;
  demo.seedTree(tree);

  // The admin PIN pad: 1234 opens Score and Admin for this tab.
  var SESSION = 'demo-league-admin';
  demo.route('POST', /\/auth\/league-admin-session$/, function(q){
    var b = q.body;
    if (String(b.pin) !== '1234') return { ok: false, error: 'Wrong PIN' };
    return { ok: true, token: SESSION, scope: b.scope, expiresAt: Date.now() + 8 * 3600000 };
  });
  // The admin cards' reads, answered from this tab: every player linked to a made-up
  // account, the league's night settings, and no weather poll open yet.
  function side(q){ return q.body.sub === 'queens' ? 'queens' : 'kings'; }
  demo.route('POST', /\/league\/links\/list$/, function(q){
    var ps = (demo.tree().demo_kotb[side(q)] || {}).players || {};
    return { ok: true, rows: Object.keys(ps).map(function(id){ return { rosterId: id, label: ps[id].name, linked: { name: ps[id].name } }; }) };
  });
  var VENUES = [{ key: 'pelican', name: 'Pelican Point Park' }, { key: 'driftwood', name: 'Driftwood Beach Courts' }];
  var settings = { kings: { startTime: '18:30', venue: VENUES[0] }, queens: { startTime: '18:30', venue: VENUES[0] } };
  function settingsView(sd){ var st = settings[sd]; return { ok: true, startTime: st.startTime, venue: st.venue, venuePresets: VENUES, directorEmailMasked: null, scorekeepers: [] }; }
  demo.route('POST', /\/league\/settings\/get$/, function(q){ return settingsView(side(q)); });
  demo.route('POST', /\/league\/settings\/set$/, function(q){
    var st = settings[side(q)], b = q.body;
    if (typeof b.startTime === 'string') st.startTime = b.startTime;
    if (b.venueKey !== undefined) st.venue = VENUES.filter(function(v){ return v.key === b.venueKey; })[0] || null;
    return settingsView(side(q));
  });
  var NIGHT = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'short', day: 'numeric' }).format(new Date(Date.now() + 7 * DAY));
  demo.route('POST', /\/league\/poll\/status$/, function(){ return { ok: true, poll: null, night: { dateLabel: NIGHT } }; });
  demo.route('POST', /\/league\/poll\/test-status$/, function(){ return { ok: true, test: null, directorSet: false }; });
  demo.route('POST', /\/auth\/league-admin-check$/, function(q){ return { ok: q.body.token === SESSION }; });
})();
