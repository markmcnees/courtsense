// Feature video cards. A page holds a plain link to a file in /videos/:
//   <a class="cs-fv" href="/videos/pickup.mp4" data-fv="...">...</a>
// This script styles the card and, when it is tapped, plays the video in its place. The video
// is not fetched until the tap. Without this script the link simply opens the video.
// data-fv-guest hides the card from someone already signed in, who came to use the page.
(function(){
  var CSS = '.cs-fv{display:flex;align-items:center;gap:14px;box-sizing:border-box;width:100%;max-width:560px;margin:14px 0;padding:10px;border-radius:14px;background:#082A4F;color:#fff;text-decoration:none;text-align:left;font-family:Barlow,-apple-system,"Segoe UI",sans-serif;}'
    + '.cs-fv[hidden]{display:none;}'
    + '.cs-fv-pic{position:relative;flex:0 0 72px;width:72px;height:128px;border-radius:8px;overflow:hidden;background:#0f2347;}'
    + '.cs-fv-pic img{display:block;width:100%;height:100%;object-fit:cover;}'
    + '.cs-fv-pic::after{content:"";position:absolute;left:50%;top:50%;width:40px;height:40px;margin:-20px 0 0 -20px;border-radius:50%;background:#F2B22E;}'
    + '.cs-fv-pic::before{content:"";position:absolute;z-index:1;left:50%;top:50%;margin:-8px 0 0 -4px;border-style:solid;border-width:8px 0 8px 13px;border-color:transparent transparent transparent #082A4F;}'
    + '.cs-fv-t{display:block;font-family:"Bebas Neue",Barlow,sans-serif;font-size:24px;letter-spacing:1px;line-height:1.1;color:#fff;}'
    + '.cs-fv-s{display:block;margin-top:4px;font-size:15px;line-height:1.35;color:#cfe0ee;}'
    + '.cs-fv:focus-visible{outline:3px solid #F2B22E;outline-offset:3px;}'
    + '.cs-fv-play{display:block;width:100%;max-width:360px;aspect-ratio:9/16;max-height:82vh;margin:14px auto;border-radius:14px;background:#0f2347;}';
  var st = document.createElement('style');
  st.textContent = CSS;
  document.head.appendChild(st);

  function signedIn(){ try { return !!localStorage.getItem('courtsenseAuth'); } catch(e){ return false; } }
  function hideForMembers(){
    if(!signedIn()) return;
    var c = document.querySelectorAll('.cs-fv[data-fv-guest]');
    for(var i = 0; i < c.length; i++) c[i].hidden = true;
  }
  if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hideForMembers);
  else hideForMembers();

  document.addEventListener('click', function(ev){
    var a = ev.target && ev.target.closest ? ev.target.closest('a.cs-fv') : null;
    if(!a || ev.defaultPrevented || ev.button || ev.metaKey || ev.ctrlKey || ev.shiftKey) return;
    ev.preventDefault();
    var img = a.querySelector('img'), v = document.createElement('video');
    v.className = 'cs-fv-play';
    v.controls = true;
    v.setAttribute('playsinline', '');
    v.setAttribute('aria-label', a.getAttribute('data-fv') || 'CourtSense video');
    if(img) v.poster = img.src;
    v.src = a.getAttribute('href');
    a.parentNode.replaceChild(v, a);
    v.focus();
    var p = v.play();
    if(p && p.catch) p.catch(function(){});
  });
})();
