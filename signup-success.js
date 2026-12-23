// Sign-up success card: play, invite, follow. ONE place for the words and links, shown only on
// a sign-up's success screen, never on the form.
//   Adult version (age 'adult', and 'unknown' too): "You're in. Now bring your crew.", Find a
//   game near you, Invite a friend, and the follow line with Instagram, Facebook and YouTube.
//   Minor version (age 'minor' only): "You're in.", Find a game near you, and the team news
//   follow line. No invite button and no share text anywhere in its markup.
// Find a game links to /pickup/?src=success-<page>; the shared link is /pickup/?src=share-<page>
// (signup-source.js keeps share- tags as a sign-up source and never stores success- tags).
// The worker's fans "You're all set" page renders the same card from src/signup-success.ts and
// loads this file only to wire Invite (wire). A check keeps the two word for word.
// Nothing here is sent anywhere: no fetch, no cookie, no storage but the one sessionStorage flag.
(function(){
  var PICKUP = 'https://courtsense.app/pickup/';
  var TAG_RE = /^[a-z0-9-]{1,30}$/;
  var COPY = {
    adultTitle: "You're in. Now bring your crew.",
    minorTitle: "You're in.",
    find: 'Find a game near you',
    invite: 'Invite a friend',
    copied: 'Link copied',
    shareLead: "I'm finding volleyball games on CourtSense. Always free for players: ",
    adultFollow: 'Follow CourtSense for new features and games near you:',
    minorFollow: 'Follow CourtSense for team news and new features:'
  };
  var SOCIAL = [
    ['Instagram', 'https://instagram.com/courtsense.app'],
    ['Facebook', 'https://facebook.com/courtsenseapp'],
    ['YouTube', 'https://youtube.com/@courtsenseapp']
  ];
  var CSS = '.cs-ss{margin:16px 0 0;padding:18px;border-radius:14px;background:#fff;border:1px solid #d9ceba;text-align:left;font-family:Barlow,-apple-system,"Segoe UI",sans-serif;color:#111827;}'
    + '.cs-ss-title{font-family:"Bebas Neue",Barlow,sans-serif;font-size:24px;letter-spacing:1px;line-height:1.15;color:#082A4F;margin:0 0 12px;}'
    + '.cs-ss-actions{display:flex;flex-wrap:wrap;gap:8px;}'
    + '.cs-ss-btn{flex:1 1 180px;display:block;width:auto;box-sizing:border-box;min-height:44px;margin:0;padding:11px 14px;border:0;border-radius:10px;font-family:Barlow,sans-serif;font-size:15px;font-weight:600;line-height:1.3;text-align:center;text-decoration:none;cursor:pointer;}'
    + '.cs-ss-find{background:#082A4F;color:#fff;}.cs-ss-invite{background:#217F7F;color:#fff;}'
    + '.cs-ss-note{min-height:18px;margin:6px 0 0;font-size:13px;font-weight:600;color:#217F7F;}'
    + '.cs-ss-follow{margin:12px 0 6px;font-size:14px;color:#374151;}'
    + '.cs-ss-social{display:flex;flex-wrap:wrap;gap:16px;}.cs-ss-social a{color:#082A4F;font-weight:600;text-decoration:underline;}';
  var FLAG = 'cs_just_signed_up', TTL = 600000;

  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function tag(page){ return TAG_RE.test(String(page)) ? String(page) : 'site'; }
  function findUrl(page){ return PICKUP + '?src=success-' + tag(page); }
  function shareUrl(page){ return PICKUP + '?src=share-' + tag(page); }
  function shareText(page){ return COPY.shareLead + shareUrl(page); }
  // Only a known minor gets the minor version; unknown is treated as an adult.
  function isMinor(age){ return age === 'minor'; }

  function html(page, age){
    var minor = isMinor(age);
    return '<div class="cs-ss" data-page="' + esc(tag(page)) + '" data-age="' + (minor ? 'minor' : 'adult') + '">'
      + '<div class="cs-ss-title">' + esc(minor ? COPY.minorTitle : COPY.adultTitle) + '</div>'
      + '<div class="cs-ss-actions"><a class="cs-ss-btn cs-ss-find" href="' + esc(findUrl(page)) + '">' + esc(COPY.find) + '</a>'
      + (minor ? '' : '<button type="button" class="cs-ss-btn cs-ss-invite">' + esc(COPY.invite) + '</button>')
      + '</div>'
      + (minor ? '' : '<div class="cs-ss-note" role="status" aria-live="polite"></div>')
      + '<div class="cs-ss-follow">' + esc(minor ? COPY.minorFollow : COPY.adultFollow) + '</div>'
      + '<div class="cs-ss-social">' + SOCIAL.map(function(s){ return '<a href="' + esc(s[1]) + '" target="_blank" rel="noopener">' + esc(s[0]) + '</a>'; }).join('') + '</div>'
      + '</div>';
  }

  function injectStyle(){
    try {
      if(document.getElementById('cs-ss-style')) return;
      var s = document.createElement('style');
      s.id = 'cs-ss-style';
      s.textContent = CSS;
      (document.head || document.body).appendChild(s);
    } catch(e){}
  }

  // Copies the share link; says "Link copied", or shows the link to copy by hand.
  function copyLink(url, note){
    var say = function(t){ if(note) note.textContent = t; };
    function legacy(){
      var ok = false;
      try {
        var ta = document.createElement('textarea');
        ta.value = url; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        ok = !!document.execCommand('copy');
        document.body.removeChild(ta);
      } catch(e){ ok = false; }
      say(ok ? COPY.copied : url);
      return ok ? 'copied' : 'shown';
    }
    var nav = window.navigator;
    if(nav && nav.clipboard && typeof nav.clipboard.writeText === 'function'){
      return Promise.resolve().then(function(){ return nav.clipboard.writeText(url); })
        .then(function(){ say(COPY.copied); return 'copied'; }, legacy);
    }
    return Promise.resolve(legacy());
  }

  // Invite a friend: the Web Share sheet when there is one, else copy the link.
  function invite(page, note){
    var nav = window.navigator;
    if(nav && typeof nav.share === 'function'){
      return Promise.resolve().then(function(){ return nav.share({ text: shareText(page) }); })
        .then(function(){ return 'shared'; }, function(e){ return e && e.name === 'AbortError' ? 'cancelled' : copyLink(shareUrl(page), note); });
    }
    return copyLink(shareUrl(page), note);
  }

  // Wires the Invite button inside a card already on the page (this page's or the worker's).
  function wire(root, page){
    if(!root || !root.querySelector) return root;
    var b = root.querySelector('.cs-ss-invite'), note = root.querySelector('.cs-ss-note');
    if(b && !b._csSsWired){
      b._csSsWired = true;
      b.addEventListener('click', function(){ invite(page, note); });
    }
    return root;
  }

  // Puts the card in el (a success screen's own slot) and shows it.
  function render(el, opts){
    if(!el) return null;
    var o = opts || {};
    injectStyle();
    el.innerHTML = html(o.page, o.age);
    el.hidden = false;
    if(el.classList) el.classList.remove('hidden');
    if(el.style && el.style.display === 'none') el.style.display = '';
    wire(el, o.page);
    return el;
  }

  // A sign-up that sends the player on to another page (pickup, partners) leaves a flag for
  // this tab; the page they land on shows the card once, within 10 minutes.
  // Someone who answered under 18 gets the minor card there too: the flag ends in m.
  function markJustSignedUp(now, age){ try { sessionStorage.setItem(FLAG, String(now || Date.now()) + (isMinor(age) ? 'm' : '')); } catch(e){} }
  function takeJustSignedUp(now){
    var raw = null;
    try { raw = sessionStorage.getItem(FLAG); if(raw !== null) sessionStorage.removeItem(FLAG); } catch(e){ return false; }
    var t = Number(String(raw).replace(/m$/, '')), n = now || Date.now();
    return raw !== null && t > 0 && t <= n && n - t <= TTL;
  }
  function showOnce(el, page, age){
    var minor = false;
    try { minor = /m$/.test(sessionStorage.getItem(FLAG) || ''); } catch(e){}
    if(!el || !takeJustSignedUp()) return false;
    render(el, { page: page, age: minor ? 'minor' : age });
    return true;
  }

  window.csSignupSuccess = {
    COPY: COPY, SOCIAL: SOCIAL, CSS: CSS,
    html: html, render: render, wire: wire, invite: invite,
    findUrl: findUrl, shareUrl: shareUrl, shareText: shareText,
    markJustSignedUp: markJustSignedUp, takeJustSignedUp: takeJustSignedUp, showOnce: showOnce
  };
})();
