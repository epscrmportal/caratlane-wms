/* Polish layer: landmarks, page titles, offline banner, error safety-net, small input guards. Presentation only. */
(function(){
  'use strict';
  function $(s){ return document.querySelector(s); }
  var BASE='CaratLane WMS';

  function landmarks(){
    var main=$('.main'); if(main&&!main.getAttribute('role')){ main.setAttribute('role','main'); if(!main.id) main.id='main-content'; main.tabIndex=-1; }
    var nav=$('.sidebar-nav'); if(nav&&!nav.getAttribute('aria-label')){ nav.setAttribute('role','navigation'); nav.setAttribute('aria-label','Main menu'); }
    var s=$('#sync-status'); if(s&&!s.getAttribute('role')){ s.setAttribute('role','status'); s.setAttribute('aria-live','polite'); }
    var t=$('#topbar-title'); if(t&&!t.getAttribute('role')){ t.setAttribute('role','heading'); t.setAttribute('aria-level','2'); }
    if(!$('.skip-link')&&main){ var a=document.createElement('a'); a.className='skip-link'; a.href='#'+main.id; a.textContent='Skip to main content';
      a.addEventListener('click',function(e){ e.preventDefault(); main.focus(); }); document.body.insertBefore(a,document.body.firstChild); }
  }
  function syncNavState(){
    var tabs=document.querySelectorAll('.ntab');
    for(var i=0;i<tabs.length;i++){ if(tabs[i].classList.contains('active')) tabs[i].setAttribute('aria-current','page'); else tabs[i].removeAttribute('aria-current'); }
    var t=$('#topbar-title'); var txt=t&&t.textContent.trim();
    var want=txt?txt+' · '+BASE:BASE; if(document.title!==want) document.title=want;
  }
  function tableScope(){
    var ths=document.querySelectorAll('thead th:not([scope])');
    for(var i=0;i<ths.length;i++) ths[i].setAttribute('scope','col');
  }

  function netBanner(){
    var b=document.getElementById('net-banner');
    if(!b){ b=document.createElement('div'); b.id='net-banner'; b.setAttribute('role','alert'); b.textContent='You are offline — changes may not save until the connection returns.'; document.body.insertBefore(b,document.body.firstChild); }
    b.classList.toggle('show',navigator.onLine===false);
  }

  var errCount=0,lastErr=0;
  var IGNORE=/ResizeObserver|Script error|Non-Error promise rejection|AbortError|extension:/i;
  function onFault(msg){
    msg=String(msg||''); if(IGNORE.test(msg)) return;
    var now=Date.now(); if(errCount>=3||now-lastErr<15000) return;
    errCount++; lastErr=now;
    try{ if(typeof toast==='function') toast('Something went wrong on this screen. If it repeats, refresh the page.','w'); }catch(e){}
  }
  window.addEventListener('error',function(e){ onFault(e&&e.message); });
  window.addEventListener('unhandledrejection',function(e){ var r=e&&e.reason; onFault(r&&r.message||r); });

  window.addEventListener('beforeunload',function(e){
    try{ if(typeof offlineQueue!=='undefined'&&offlineQueue&&offlineQueue.length){ e.preventDefault(); e.returnValue=''; } }catch(x){}
  });
  document.addEventListener('wheel',function(e){
    var a=document.activeElement; if(a&&a.tagName==='INPUT'&&a.type==='number'&&a===e.target) a.blur();
  },{passive:true});
  document.addEventListener('click',function(e){ var t=e.target; if(t&&t.id==='toast') t.className=''; });

  var pending=null;
  function run(){ pending=null; try{ landmarks(); syncNavState(); tableScope(); }catch(e){} }
  function schedule(){ if(!pending) pending=setTimeout(run,150); }
  function init(){
    run(); netBanner();
    window.addEventListener('online',netBanner); window.addEventListener('offline',netBanner);
    new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
  window.__polish={onFault:onFault};
})();
