// First-party sign-up source. A link such as courtsense.app/pickup/?src=fb-orlando
// (a Facebook group post) tells CourtSense where a new player came from. This script
// reads src once, keeps the FIRST one seen for 30 days in this browser's localStorage,
// and takes src out of the address bar so a copied link does not carry it. auth.js
// sends it with a new account (signupSource, signupSourceAt) and the worker stores it
// once. No cookie, no third party, nothing sent until an account is made. fbclid and
// every other parameter are left alone.
//
// A visit with no usable src and none stored keeps one general word instead (google,
// facebook, instagram, other, direct or unknown), apart from the tag, for the same 30
// days, first one wins. The word is all that is kept: never the address the visitor came
// from, its path, search words or click ids. A real src always wins, even a later one.
// The demo pages keep no word: they never touch the browser's storage.
(function(){
  var KEY = 'cs_signup_source';
  var TTL = 30 * 86400000;
  var RE = /^[a-z0-9-]{1,40}$/;
  // The worker sets labels with these prefixes itself, so a link may not use them.
  var RESERVED = /^(?:path|ref)-/;
  var REF_KEY = 'cs_signup_ref';
  var REF_WORDS = ['google', 'facebook', 'instagram', 'other', 'direct', 'unknown'];

  // The tag as the worker keeps it: lowercase, underscores to hyphens. '' when not usable.
  function cleanTag(src){
    var tag = String(src).toLowerCase().replace(/_/g, '-');
    return RE.test(tag) && !RESERVED.test(tag) ? tag : '';
  }

  // The stored first visit, or null when missing, malformed or older than 30 days.
  function stored(now){
    try {
      var raw = localStorage.getItem(KEY);
      if(!raw) return null;
      var v = JSON.parse(raw);
      if(v && typeof v.src === 'string' && RE.test(v.src) && typeof v.at === 'number' && v.at <= now && now - v.at <= TTL) return v;
      localStorage.removeItem(KEY);
    } catch(e){}
    return null;
  }

  // The query string without any src parameter; every other part kept byte for byte.
  function withoutSrc(search){
    var parts = String(search || '').replace(/^\?/, '').split('&').filter(function(p){ return p && p.split('=')[0] !== 'src'; });
    return parts.length ? '?' + parts.join('&') : '';
  }

  // The stored general word, or '' when missing, malformed or older than 30 days.
  function storedRef(now){
    try {
      var raw = localStorage.getItem(REF_KEY);
      if(!raw) return '';
      var v = JSON.parse(raw);
      if(v && REF_WORDS.indexOf(v.ref) >= 0 && typeof v.at === 'number' && v.at <= now && now - v.at <= TTL) return v.ref;
      localStorage.removeItem(REF_KEY);
    } catch(e){}
    return '';
  }

  // One general word for this visit. Only the host of the referring page is looked at, on
  // whole domain names, so notgoogle.com and google.com.example.net are both 'other'.
  function refWord(){
    var from = '', host = '', ua = '';
    try { from = document.referrer || ''; } catch(e){}
    if(!from){
      // Facebook and Instagram open links in their own browser and often hide the referrer.
      try { ua = navigator.userAgent || ''; } catch(e){}
      if(/\bInstagram\b/.test(ua)) return 'instagram';
      if(/\bFB(?:AN|AV|_IAB)\b/.test(ua)) return 'facebook';
      return 'direct';
    }
    try { host = new URL(from).hostname.toLowerCase(); } catch(e){}
    if(/(?:^|\.)courtsense\.app$/.test(host)) return 'unknown';
    if(/(?:^|\.)google\.(?:com|[a-z]{2}|com?\.[a-z]{2})$/.test(host)) return 'google';
    if(/(?:^|\.)(?:facebook|fb)\.com$/.test(host)) return 'facebook';
    if(/(?:^|\.)instagram\.com$/.test(host)) return 'instagram';
    return 'other';
  }

  function captureRef(){
    try { if(/^\/demo(?:\/|$)/.test(location.pathname)) return; } catch(e){}
    var now = Date.now();
    if(stored(now) || storedRef(now)) return;
    try { localStorage.setItem(REF_KEY, JSON.stringify({ ref: refWord(), at: now })); } catch(e){}
  }

  function capture(){
    var search = '', src = null;
    try { search = location.search || ''; src = new URLSearchParams(search).get('src'); } catch(e){ return; }
    if(src === null) return;
    var now = Date.now(), tag = cleanTag(src);
    // success- tags come from the sign-up success card's Find a game button: the person
    // already has an account, so the tag is never kept as a source (it would credit a later
    // sign-up in this browser to it). share- tags, from Invite a friend, are kept.
    if(tag && tag.indexOf('success-') !== 0 && !stored(now)){
      try { localStorage.setItem(KEY, JSON.stringify({ src: tag, at: now })); } catch(e){}
    }
    try { history.replaceState(history.state, '', location.pathname + withoutSrc(search) + location.hash); } catch(e){}
  }

  capture();
  captureRef();
  window.csSignupSource = {
    // { signupSource, signupSourceAt } for a new account, or null.
    get: function(){ var v = stored(Date.now()); return v ? { signupSource: v.src, signupSourceAt: v.at } : null; },
    // The general word for a visit with no real tag, or '' when there is a real tag or nothing.
    ref: function(){ var now = Date.now(); return stored(now) ? '' : storedRef(now); },
    _withoutSrc: withoutSrc
  };
})();
