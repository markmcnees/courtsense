/*
 * Demo data for /demo/profile/. Loaded after demo-sandbox.js and pickup-fixtures.js, so the
 * profile reads the same made-up Sandport players and upcoming games as /demo/pickup/, with
 * Jamie Rally signed in. This file adds what only the profile shows: Jamie's settings, a
 * rating history from pickup games and last season's Queens league, her text alert choices,
 * and phone alerts on this device. Every person, park and number here is made up. Saves stay
 * in this tab; nothing is sent, texted or emailed.
 */
(function(){
  'use strict';
  var demo = window.csDemo;
  if (!demo || !demo.player) return;
  var DAY = 86400000;
  function nk(n){ return String(n).toLowerCase().trim().replace(/[.#$/[\]]/g, '').replace(/\s+/g, '_'); }
  var seed = 7311;
  function rnd(){ seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }

  // ── Jamie's profile and email choices ──
  var ME = demo.player;
  ME.profile = {
    skillLevel: 'A', dominantHand: 'Right', usualSide: 'Left', preferredSide: 'Left',
    usualDefense: 'Defend', preferredDefense: 'Split', indoorExperience: true, grassExperience: true
  };
  ME.notifyWeather = true;
  ME.notifyChanged = false;

  // ── her rating history: newest last, ending at her current rating ──
  var PICKUP = ['Abby Ace', 'Brooke Bump', 'Carlos Cross', 'Dana Dink', 'Eli Endline', 'Faye Float', 'Gabe Grip', 'Hana Hustle', 'Ivan Island', 'Jules Jump', 'Kai Kill', 'Lola Line', 'Max Mintonette'];
  var QUEENS = ['Abby Ace', 'Brooke Bump', 'Dana Dink', 'Faye Float', 'Hana Hustle', 'Jules Jump', 'Lola Line'];
  function pick(list, not){ var l = list.filter(function(n){ return not.indexOf(n) < 0; }); return l[Math.floor(rnd() * l.length)]; }
  var games = [];
  // The fall Queens league: ten games over four Monday nights, ending four weeks ago.
  [[49, 3], [42, 3], [35, 2], [28, 2]].forEach(function(n){
    for (var i = 0; i < n[1]; i++) games.push({ source: 'league_queens', at: Date.now() - n[0] * DAY + i * 20 * 60000, list: QUEENS });
  });
  // Pickup, about twice a week.
  for (var j = 0; j < 16; j++) games.push({ source: 'pickup', at: Date.now() - Math.round(75 - j * 4.6) * DAY - 5 * 3600000, list: PICKUP });
  games.sort(function(a, b){ return a.at - b.at; });
  var NOW_RATING = 1560, steps = [], sum = 0;
  games.forEach(function(g, k){
    // A good last few weeks: four wins in her last five games.
    var LAST = [true, true, false, true, true];
    g.won = k >= games.length - LAST.length ? LAST[k - (games.length - LAST.length)] : rnd() < 0.5;
    g.change = (g.won ? 1 : -1) * (7 + Math.floor(rnd() * 12));
    sum += g.change;
  });
  var r = NOW_RATING - sum, peak = 0, peakAt = 0, history = {};
  games.forEach(function(g, k){
    var partner = pick(g.list, ['Jamie Rally']), o1 = pick(g.list, [partner]), o2 = pick(g.list, [partner, o1]);
    var to = g.source === 'pickup' ? 21 : 15, lose = to - 3 - Math.floor(rnd() * 6);
    var before = r; r += g.change;
    if (r > peak){ peak = r; peakAt = g.at; }
    history['hdemo' + String(k + 1).padStart(2, '0')] = {
      timestamp: g.at, source: g.source, partner: partner, opponent1: o1, opponent2: o2,
      score: g.won ? to : lose, opponentScore: g.won ? lose : to,
      ratingBefore: before, ratingAfter: r, ratingChange: g.change, rdBefore: 70, rdAfter: 66, won: g.won
    };
  });
  var tree = demo.tree();
  var ratings = tree.tally_kotb_pickup.ratings;
  ratings[nk(ME.name)] = {
    name: ME.name, rating: NOW_RATING, rd: 62, vol: 0.06, gamesPlayed: games.length,
    peakRating: peak, peakRatingDate: peakAt, lastUpdated: games[games.length - 1].at, history: history
  };
  tree.tally_kotb_pickup.players[ME.id] = Object.assign({}, tree.tally_kotb_pickup.players[ME.id], { profile: ME.profile, notifyWeather: true, notifyChanged: false });
  demo.seedTree(tree);

  // ── private settings the worker keeps: text alerts, gender, height and reach ──
  var contact = {
    smsConsent: true, last4: '0142', gender: 'F', clubLinked: true, clubInvites: true,
    smsTypes: { polls: true, pickup: true, league: true, club: false, tournament: true },
    physical: { height: '5\'9"', reach: '7\'4"', blockJumpTouch: '9\'2"', approachJumpTouch: '9\'5"', sharePhysical: false }
  };
  function copy(v){ return JSON.parse(JSON.stringify(v)); }
  demo.route('POST', /\/auth\/contact-status$/, function(){ return Object.assign({ ok: true, hsBlocked: false, needsAdultConfirm: false }, copy(contact)); });
  demo.route('POST', /\/auth\/contact$/, function(q){
    var b = q.body;
    if (b.smsTypes && typeof b.smsTypes === 'object') Object.keys(b.smsTypes).forEach(function(t){ if (t in contact.smsTypes) contact.smsTypes[t] = b.smsTypes[t] === true; });
    if (b.smsConsent === false){ contact.smsConsent = false; contact.last4 = null; }
    if (b.smsConsent === true){
      var digits = String(b.phone || '').replace(/\D/g, '');
      if (digits.length < 10 || b.adultConfirmed !== true) return { ok: false, error: 'Enter a 10 digit cell number and confirm you are 18 or older.' };
      contact.smsConsent = true; contact.last4 = digits.slice(-4);
    }
    if (typeof b.clubInvites === 'boolean') contact.clubInvites = b.clubInvites;
    if (typeof b.gender === 'string') contact.gender = b.gender;
    ['height', 'reach', 'blockJumpTouch', 'approachJumpTouch'].forEach(function(k){ if (typeof b[k] === 'string') contact.physical[k] = b[k]; });
    if (typeof b.sharePhysical === 'boolean') contact.physical.sharePhysical = b.sharePhysical;
    return { ok: true };
  });

  // ── her badges, as the worker's /pickup/badges/mine answers for 14 games played and 6 hosted ──
  demo.route('POST', /\/pickup\/badges\/mine$/, function(){
    return {
      ok: true, shown: true, founding: false, coach: [],
      earned: [
        { id: 'host5', name: 'Host 5', why: 'Hosted 5 games' },
        { id: 'host1', name: 'First Host', why: 'Hosted a game' },
        { id: 'regular10', name: 'Regular 10', why: 'Played 10 games' },
        { id: 'rated', name: 'Rated', why: 'Played 5 rated games' },
        { id: 'game1', name: 'First Game', why: 'Played a pickup game' }
      ],
      next: [
        { id: 'regular25', name: 'Regular 25', have: 14, need: 25, unit: 'games' },
        { id: 'host10', name: 'Host 10', have: 6, need: 10, unit: 'games hosted' },
        { id: 'weekly', name: 'Weekly Host', have: 2, need: 4, unit: 'weeks in a row' },
        { id: 'faces', name: 'New Faces', have: 3, need: 5, unit: 'new players' }
      ]
    };
  });

  // ── phone alerts on this device: on, and nothing is ever sent ──
  var pushOn = true;
  window.CourtSensePush = {
    status: function(){ return Promise.resolve({ supported: true, needsInstall: false, permission: pushOn ? 'granted' : 'default', signedIn: true, configured: true, subscribed: pushOn, count: pushOn ? 1 : 0, hsBlocked: false }); },
    subscribe: function(){ pushOn = true; return Promise.resolve({ ok: true }); },
    unsubscribe: function(){ pushOn = false; return Promise.resolve({ ok: true }); },
    sendTest: function(){ return Promise.resolve({ ok: false, error: 'Test alerts send in the live version.' }); },
    needsInstall: function(){ return false; }
  };
})();
