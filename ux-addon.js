/*
  CaratLane WMS — two daily-use helpers (read-only, nothing here changes any data):
  1. Quick find: a search box in the top bar (press "/" to jump to it). Type an order number, AWB or store
     name; pick a result and the Order Status page opens on it.
  2. Daily summary card on the Dashboard: dispatched / packed / picked counts for today, yesterday, last 7 days or
     this month, the open-order picture, and a "Copy as message" button for WhatsApp.
*/
(function(){
  'use strict';
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function $(id){ return document.getElementById(id); }
  function toastMsg(m,t){ try{ if(typeof toast==='function') toast(m,t||'s'); }catch(e){} }
  function role(){ try{ return (currentProfile&&currentProfile.role)||''; }catch(e){ return ''; } }

  // ───────── 1. Quick find ─────────
  function find(q){
    q=String(q||'').trim().toLowerCase(); if(q.length<3) return [];
    var out=[], seen={};
    function add(id,why,extra){ if(!id||seen[id]) return; seen[id]=1; out.push({id:id,why:why,extra:extra||''}); }
    var O=[]; try{ O=orders||[]; }catch(e){}
    O.forEach(function(o){
      if(out.length>=40) return;
      var id=String(o.id||'').toLowerCase(), nm=String(o.customerName||'').toLowerCase(), nt=String(o.notes||'').toLowerCase();
      if(id.indexOf(q)>=0) add(o.id,'Order',o.customerName+' · '+(o.status||''));
      else if(nm.indexOf(q)>=0) add(o.id,'Store',o.customerName+' · '+(o.status||''));
      else if(nt.indexOf(q)>=0) add(o.id,'In notes',o.customerName+' · '+(o.status||''));
    });
    var H=[]; try{ H=history||[]; }catch(e){}
    for(var i=H.length-1;i>=0&&out.length<40;i--){
      var h=H[i]; if(!h||!h.orderId||h.voided) continue;
      var aw=String(h.awb||'').toLowerCase();
      var m=(h.detail||'').match(/AWB:\s*([^\s·]+)/i); if(!aw&&m) aw=m[1].toLowerCase();
      if(aw&&aw.indexOf(q)>=0) add(h.orderId,'AWB',(h.awb||m&&m[1]||'')+' · '+(h.recipientName||''));
    }
    return out.slice(0,10);
  }
  function openOrder(id){
    try{ if(typeof nav==='function') nav('orderstatus'); }catch(e){}
    var inp=$('os-order-id'); if(inp){ inp.value=id; }
    try{ if(typeof lookupOrderStatus==='function') lookupOrderStatus(); }catch(e){}
    closeFind();
  }
  function closeFind(){ var d=$('qf-drop'); if(d) d.style.display='none'; var i=$('qf-input'); if(i) i.blur(); }
  function showFind(){
    var inp=$('qf-input'), d=$('qf-drop'); if(!inp||!d) return;
    var r=find(inp.value);
    if(!inp.value.trim()){ d.style.display='none'; return; }
    d.style.display='block';
    d.innerHTML=r.length?r.map(function(x,i){ return '<div class="qf-row" role="option" tabindex="0" data-id="'+esc(x.id)+'"><b>'+esc(x.id)+'</b><span class="qf-tag">'+esc(x.why)+'</span><div class="qf-sub">'+esc(x.extra)+'</div></div>'; }).join(''):'<div class="qf-empty">'+(inp.value.trim().length<3?'Type at least 3 characters':'Nothing found')+'</div>';
    Array.prototype.forEach.call(d.querySelectorAll('.qf-row'),function(el){
      el.onclick=function(){ openOrder(el.getAttribute('data-id')); };
      el.onkeydown=function(e){ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); openOrder(el.getAttribute('data-id')); } };
    });
  }
  function injectFind(){
    if($('qf-wrap')) return;
    var bar=document.querySelector('.topbar .tr'); if(!bar) return;
    if(!document.getElementById('qf-style')){
      var st=document.createElement('style'); st.id='qf-style';
      st.textContent='#qf-wrap{position:relative}#qf-input{width:190px;font-size:12px;padding:6px 10px;border:0.5px solid var(--b);border-radius:6px;background:var(--s2);color:var(--t)}'+
        '#qf-drop{display:none;position:absolute;right:0;top:34px;width:300px;max-height:340px;overflow:auto;background:var(--s);border:0.5px solid var(--b);border-radius:8px;z-index:10001;box-shadow:0 8px 24px rgba(0,0,0,.18)}'+
        '.qf-row{padding:8px 12px;cursor:pointer;font-size:12px;border-bottom:0.5px solid var(--b)}.qf-row:hover,.qf-row:focus{background:var(--s2);outline:none}.qf-tag{float:right;font-size:10px;color:var(--t3)}.qf-sub{font-size:11px;color:var(--t2);margin-top:2px}.qf-empty{padding:10px 12px;font-size:11px;color:var(--t3)}'+
        '@media(max-width:600px){#qf-input{width:120px}#qf-drop{position:fixed;left:8px;right:8px;top:54px;width:auto}}';
      document.head.appendChild(st);
    }
    var w=document.createElement('div'); w.id='qf-wrap';
    w.innerHTML='<input id="qf-input" type="search" autocomplete="off" placeholder="Find order / AWB / store  ( / )" aria-label="Find an order, AWB or store"><div id="qf-drop" role="listbox"></div>';
    bar.insertBefore(w,bar.firstChild);
    var inp=$('qf-input'); inp.oninput=showFind; inp.onfocus=showFind;
    inp.onkeydown=function(e){
      if(e.key==='Escape'){ closeFind(); }
      else if(e.key==='Enter'){ var r=find(inp.value); if(r.length) openOrder(r[0].id); }
      else if(e.key==='ArrowDown'){ var f=document.querySelector('#qf-drop .qf-row'); if(f){ e.preventDefault(); f.focus(); } }
    };
    document.addEventListener('click',function(e){ if(!e.target.closest||!e.target.closest('#qf-wrap')){ var d=$('qf-drop'); if(d) d.style.display='none'; } });
    document.addEventListener('keydown',function(e){
      if(e.key==='/'&&!/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement||{}).tagName||'')&&!e.ctrlKey&&!e.metaKey){ e.preventDefault(); inp.focus(); inp.select(); }
    });
  }

  // ───────── 2. Daily summary ─────────
  var period='today';
  function startOf(d){ var x=new Date(d); x.setHours(0,0,0,0); return x; }
  function range(p){
    var now=new Date(), t0=startOf(now), DAY=86400000;
    if(p==='yesterday') return [new Date(t0-DAY),t0,'Yesterday'];
    if(p==='week') return [new Date(t0-6*DAY),new Date(+t0+DAY),'Last 7 days'];
    if(p==='month') return [new Date(now.getFullYear(),now.getMonth(),1),new Date(+t0+DAY),'This month'];
    return [t0,new Date(+t0+DAY),'Today'];
  }
  function stamp(h){ try{ return typeof parseDisplayTs==='function'?parseDisplayTs(h.ts):0; }catch(e){ return 0; } }
  function summary(p){
    var r=range(p), a=+r[0], b=+r[1], c={dispatch:0,packed:0,pick:0,grn:0,units:0};
    var H=[]; try{ H=history||[]; }catch(e){}
    H.forEach(function(h){
      if(!h||h.voided) return;
      if(h.type==='dispatched'){ var s=typeof shippedTime==='function'?shippedTime(h):stamp(h); if(s>=a&&s<b) c.dispatch++; if(/^DSP-(RECONNECT|VM)/.test(String(h.id))) return; }
      var t=stamp(h); if(!t||t<a||t>=b) return;
      // 'packed' = waiting for its AWB; the same record becomes 'dispatched' later, keeping its packing time
      if(h.type==='packed'||h.type==='dispatched'){ c.packed++; (h.items||[]).forEach(function(i){ c.units+=parseInt(i.qty,10)||0; }); }
      else if(h.type==='pick') c.pick++;
      else if(h.type==='grn') c.grn++;
    });
    var O=[]; try{ O=orders||[]; }catch(e){}
    var open={unassigned:0,assigned:0,picked:0}, oldest=0, now=Date.now();
    O.forEach(function(o){ if(open.hasOwnProperty(o.status)){ open[o.status]++; var t=+new Date(o.createdAt); if(t&&now-t>oldest) oldest=now-t; } });
    var pq=0; try{ pq=(packingQueue||[]).filter(function(t){ return t.status!=='done'&&t.status!=='packed'&&t.status!=='dispatched'; }).length; }catch(e){}
    return {label:r[2],c:c,open:open,oldestDays:Math.floor(oldest/86400000),pq:pq};
  }
  function msg(s){
    var d=new Date().toLocaleDateString('en-IN',{day:'numeric',month:'short',year:'numeric'});
    return 'EPS Bhiwandi — CaratLane warehouse summary ('+s.label+', as on '+d+')\n'+
      'Dispatched: '+s.c.dispatch+' orders\nPacked: '+s.c.packed+' orders ('+s.c.units+' units)\nPicked: '+s.c.pick+' orders\nGoods received (GRN): '+s.c.grn+'\n'+
      'Open orders now: '+s.open.unassigned+' not yet assigned, '+s.open.assigned+' assigned for picking, '+s.open.picked+' picked and waiting to pack'+(s.oldestDays>=1?'\nOldest open order: '+s.oldestDays+' days old':'');
  }
  // changes whenever orders or movements load or change, so the card never sits on old zeros
  function dataSig(){ var a=0,b=0,st=''; try{ a=(history||[]).length; }catch(e){} try{ var c={}; (orders||[]).forEach(function(o){ c[o.status]=(c[o.status]||0)+1; }); b=(orders||[]).length; st=JSON.stringify(c); }catch(e){} return (a&&b)?a+'|'+b+'|'+st:''; }
  var lastSig=null, waits=0;
  function renderSummary(){
    var el=$('ux-sum'); if(!el) return;
    lastSig=dataSig();
    if(!lastSig){ el.innerHTML='<div class="stitle" style="margin:0"><i class="ti ti-report-analytics"></i> Summary</div><div style="font-size:12px;color:var(--t2);margin-top:6px">'+(++waits>10?'No orders or movements have loaded yet. Check the connection, then refresh the page.':'Loading…')+'</div>'; return; }
    waits=0;
    var s=summary(period);
    var tabs=[['today','Today'],['yesterday','Yesterday'],['week','7 days'],['month','This month']];
    function kpi(n,l){ return '<div style="flex:1;min-width:92px;background:var(--s2);border:0.5px solid var(--b);border-radius:8px;padding:8px 10px"><div style="font-size:20px;font-weight:700;line-height:1.1">'+n+'</div><div style="font-size:11px;color:var(--t2)">'+l+'</div></div>'; }
    el.innerHTML='<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px"><div class="stitle" style="margin:0"><i class="ti ti-report-analytics"></i> Summary</div>'+
      tabs.map(function(t){ return '<button class="btn-sm ux-tab" data-p="'+t[0]+'" aria-pressed="'+(period===t[0])+'" style="'+(period===t[0]?'background:var(--gold);color:#fff;border-color:var(--gold)':'')+'">'+t[1]+'</button>'; }).join('')+
      '<button class="btn-sm" id="ux-copy" style="margin-left:auto"><i class="ti ti-copy"></i> Copy as message</button></div>'+
      '<div style="display:flex;gap:8px;flex-wrap:wrap">'+kpi(s.c.dispatch,'dispatched')+kpi(s.c.packed,'packed')+kpi(s.c.pick,'picked')+kpi(s.c.grn,'goods received')+kpi(s.open.assigned+s.open.unassigned+s.open.picked,'open orders')+'</div>'+
      '<div style="font-size:11px;color:var(--t2);margin-top:6px">Open: '+s.open.unassigned+' not assigned · '+s.open.assigned+' assigned · '+s.open.picked+' picked, to pack'+(s.oldestDays>=1?' · oldest '+s.oldestDays+' days':'')+'</div>';
    Array.prototype.forEach.call(el.querySelectorAll('.ux-tab'),function(b){ b.onclick=function(){ period=b.getAttribute('data-p'); renderSummary(); }; });
    $('ux-copy').onclick=function(){ var t=msg(summary(period)); try{ navigator.clipboard.writeText(t).then(function(){ toastMsg('Summary copied — paste it in WhatsApp'); },function(){ toastMsg('Could not copy — your browser blocked it','w'); }); }catch(e){ toastMsg('Could not copy — your browser blocked it','w'); } };
  }
  function injectSummary(){
    // wait for the login, and never show this internal card to the client login (it used to be added
    // before the role was known, so the client saw it too)
    var host=$('page-dashboard'), old=$('ux-sum');
    if(!host||!role()||role()==='packaging_viewer'){ if(old) old.remove(); return; }
    if($('ux-sum')){ var sig=dataSig(); if(!sig||sig!==lastSig) renderSummary(); return; }
    var after=$('stat-cards'); if(!after||!after.parentNode) return;
    var card=document.createElement('div'); card.id='ux-sum'; card.style.cssText='margin:0 0 14px;padding:12px;border:0.5px solid var(--b);border-radius:10px';
    after.parentNode.insertBefore(card,after.nextSibling); renderSummary();
  }
  function tick(){ injectFind(); injectSummary(); }
  function start(){ tick(); setInterval(tick,3000); setInterval(function(){ if(!document.hidden) renderSummary(); },60000); }
  window.__uxAddon={find:find,summary:summary,msg:msg,renderSummary:renderSummary};
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start); else start();
})();
