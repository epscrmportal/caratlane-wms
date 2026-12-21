/*
  CaratLane WMS — Shipmozo courier tracking on the Order Status page.

  When someone looks up an order in Order Status, this adds a "Courier tracking" card under the
  normal timeline. For parcels booked through Shipmozo it asks Shipmozo (through the same Supabase
  function the booking uses) for the AWB's full status history: booked, picked up, in transit,
  out for delivery, delivered / delivery problem / returning. For parcels sent with Gati, Shree Maruti
  and the other usual couriers it just says so (those are not tracked by Shipmozo).
  Read-only: it never books, changes or cancels anything.
*/
(function(){
  'use strict';
  var FN = 'https://lqpqsrdxcxefxvobmnjc.supabase.co/functions/v1/hyper-function';
  var CACHE = {};            // awb -> {t, res}
  var CACHE_MS = 60000;

  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }

  // ── CSS ────────────────────────────────────────────────────────────
  function injectCss(){
    if(document.getElementById('sztr-style')) return;
    var st=document.createElement('style'); st.id='sztr-style';
    st.textContent=[
      '#sztr-card{margin:0 0 14px 0;padding:14px 16px;border:1px solid #2f3a47;border-radius:10px;background:#1b2129;color:#ecedef}',
      '#sztr-card *{box-sizing:border-box}',
      '#sztr-card .sztr-h{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px}',
      '#sztr-card .sztr-title{font-weight:700;font-size:14px;color:#ecedef}',
      '#sztr-card .sztr-badge{padding:3px 10px;border-radius:999px;font-size:12px;font-weight:700;color:#10151b}',
      '#sztr-card .sztr-meta{font-size:12px;color:#aab3bd}',
      '#sztr-card button{margin-left:auto;padding:5px 12px;border-radius:6px;border:1px solid #D9A94B;background:#D9A94B;color:#10151b;font-weight:700;font-size:12px;cursor:pointer}',
      '#sztr-card button[disabled]{opacity:.6;cursor:default}',
      '#sztr-card .sztr-list{border-left:2px solid #2f3a47;margin:6px 0 0 6px;padding-left:14px}',
      '#sztr-card .sztr-ev{position:relative;padding:0 0 12px 0}',
      '#sztr-card .sztr-ev:before{content:"";position:absolute;left:-21px;top:4px;width:12px;height:12px;border-radius:50%;background:var(--c,#7d8896);border:2px solid #1b2129}',
      '#sztr-card .sztr-st{font-size:13px;font-weight:700;color:#ecedef}',
      '#sztr-card .sztr-sub{font-size:12px;color:#aab3bd;margin-top:1px}',
      '#sztr-card .sztr-note{font-size:13px;color:#cfd5db;line-height:1.5}',
      '#sztr-card .sztr-err{font-size:13px;color:#ffb4a8}',
      '#sztr-card details{margin-top:8px;font-size:12px;color:#aab3bd}',
      '#sztr-card pre{max-height:240px;overflow:auto;white-space:pre-wrap;word-break:break-word;background:#12161c;border:1px solid #2f3a47;border-radius:6px;padding:8px;color:#cfd5db}'
    ].join('\n');
    document.head.appendChild(st);
  }

  // ── status words → stage + colour ──────────────────────────────────
  var STAGES=[
    {k:'delivered',   re:/(?<!\bnot\s)\bdelivered\b(?!\s*(un|not|fail))/i, label:'Delivered', c:'#3fb950', rank:9},
    {k:'rto',         re:/\brto\b|return(ed)?\s*(to)?\s*(origin|shipper|seller)|returning/i, label:'Returning to origin', c:'#f0883e', rank:8},
    {k:'issue',       re:/undeliver|not\s*deliver|ndr|attempt|failed|refus|rejected|lost|damag|hold|exception|misrout/i, label:'Delivery problem', c:'#f85149', rank:7},
    {k:'ofd',         re:/out\s*for\s*delivery|\bofd\b/i, label:'Out for delivery', c:'#58a6ff', rank:6},
    {k:'transit',     re:/transit|received|forward|reverse|reached|arrived|departed|dispatch|hub|bagged|inscan|in-scan|outscan|out-scan|forwarded|connected/i, label:'In transit', c:'#d2a8ff', rank:5},
    {k:'picked',      re:/picked|pick\s*up\s*(done|complete)|pickup\s*(done|complete)|collected/i, label:'Picked up', c:'#79c0ff', rank:4},
    {k:'booked',      re:/manifest|book|creat|pending|schedul|awaiting|placed|new|ready|assigned|generated/i, label:'Booked, awaiting pickup', c:'#d9a94b', rank:2}
  ];
  function stageOf(text){
    var t=String(text||'');
    for(var i=0;i<STAGES.length;i++) if(STAGES[i].re.test(t)) return STAGES[i];
    return {k:'other',label:t||'Status unknown',c:'#7d8896',rank:0};
  }

  // ── read whatever shape Shipmozo returns ───────────────────────────
  function isObj(x){ return x && typeof x==='object' && !Array.isArray(x); }
  function pick(o, re){ for(var k in o){ if(re.test(k) && o[k]!=null && typeof o[k]!=='object' && String(o[k]).trim()!=='') return o[k]; } return ''; }
  function looksLikeEvent(o){
    if(!isObj(o)) return false;
    var hasWhen=false, hasWhat=false;
    for(var k in o){ if(/date|time|scan_?on|created|updated|stamp/i.test(k) && o[k]) hasWhen=true; if(/status|activity|scan|remark|event|description|state|message/i.test(k) && o[k] && typeof o[k]!=='object') hasWhat=true; }
    return hasWhen && hasWhat;
  }
  function findEventArrays(x, out, depth){
    if(depth>6||x==null) return out;
    if(Array.isArray(x)){
      var good=x.filter(looksLikeEvent);
      if(good.length && good.length>=Math.ceil(x.length/2)) out.push(good);
      x.forEach(function(v){ findEventArrays(v,out,depth+1); });
    } else if(isObj(x)){
      for(var k in x) findEventArrays(x[k],out,depth+1);
    }
    return out;
  }
  function parseWhen(v){
    if(v==null||v==='') return null;
    var s=String(v).trim();
    var m=s.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})[ T]*(\d{1,2})?:?(\d{2})?:?(\d{2})?/);   // dd-mm-yyyy [hh:mm[:ss]]
    if(m){ return new Date(+m[3], +m[2]-1, +m[1], +(m[4]||0), +(m[5]||0), +(m[6]||0)); }
    var d=new Date(s); return isNaN(d)?null:d;
  }
  function fmtWhen(d, raw){
    if(!d) return String(raw||'');
    try{ return d.toLocaleString('en-IN',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit',hour12:true}); }catch(e){ return String(raw||''); }
  }
  function normalise(tracking){
    var arrs=findEventArrays(tracking,[],0);
    if(!arrs.length) return {events:[],current:''};
    arrs.sort(function(a,b){ return b.length-a.length; });
    var evs=arrs[0].map(function(o){
      var rawWhen=pick(o,/date|time|scan_?on|created|updated|stamp/i);
      var status=pick(o,/^status$|current_status|activity|^scan$|scan_?(type|detail)|event|description|remark|message|state/i) || pick(o,/status|activity|scan|remark/i);
      var place=pick(o,/location|city|hub|branch|place|station/i);
      var note=pick(o,/remark|description|message|instruction|reason/i);
      if(note===status) note='';
      var d=parseWhen(rawWhen);
      return {d:d, rawWhen:rawWhen, status:String(status), place:String(place), note:String(note)};
    }).filter(function(e){ return e.status; });
    evs.sort(function(a,b){ var x=a.d?a.d.getTime():0, y=b.d?b.d.getTime():0; return y-x; });   // newest first
    // headline current status: use an explicit field if present, else newest event
    var cur=''; (function walk(x,depth){ if(cur||depth>4||x==null) return; if(isObj(x)){ for(var k in x){ if(/^(current_)?status$|order_status|shipment_status/i.test(k) && typeof x[k]!=='object' && x[k]){ cur=String(x[k]); return; } } for(var k2 in x) walk(x[k2],depth+1); } else if(Array.isArray(x)){ x.slice(0,3).forEach(function(v){ walk(v,depth+1); }); } })(tracking,0);
    return {events:evs, current:cur||(evs[0]&&evs[0].status)||''};
  }

  // ── Shipmozo call ──────────────────────────────────────────────────
  async function trackAwb(awb, force){
    var c=CACHE[awb];
    if(!force && c && Date.now()-c.t<CACHE_MS) return c.res;
    var s=await supa.auth.getSession();
    var tok=s&&s.data&&s.data.session&&s.data.session.access_token;
    if(!tok) return {ok:false,error:'Login expired — please log in again'};
    var r;
    try{ r=await fetch(FN,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+tok},body:JSON.stringify({action:'track',awb:String(awb)})}); }
    catch(e){ return {ok:false,error:'Could not reach the server — check internet and try again'}; }
    var res; try{ res=await r.json(); }catch(e){ res={ok:false,error:'Unreadable reply from the server (HTTP '+r.status+')'}; }
    if(res&&res.ok) CACHE[awb]={t:Date.now(),res:res};
    return res;
  }

  // ── which parcel is this order's? ──────────────────────────────────
  function dispatchEntry(orderId){
    var list=[]; try{ list=history; }catch(e){ return null; }
    var want=String(orderId).toLowerCase();
    var rows=list.filter(function(h){ return h && h.orderId && String(h.orderId).toLowerCase()===want && h.awb && !h.voided && (h.courierPartner||h.type==='dispatch'); });
    return rows.length?rows[rows.length-1]:null;   // newest dispatch last in the array? fall back to the first match below
  }
  function latestDispatch(orderId){
    var list=[]; try{ list=history; }catch(e){ return null; }
    var want=String(orderId).toLowerCase(), best=null;
    list.forEach(function(h){ if(h&&h.orderId&&String(h.orderId).toLowerCase()===want&&h.awb&&!h.voided&&(h.courierPartner||h.type==='dispatch')){ if(!best||String(h.dispatchedAt||h.ts)>=String(best.dispatchedAt||best.ts)) best=h; } });
    return best||dispatchEntry(orderId);
  }

  // ── saved status written by the scheduled check (public.shipment_tracking) ──
  async function savedRow(awb){
    try{ var r=await supa.from('shipment_tracking').select('status,stage,events,checked_at,last_error').eq('awb',String(awb)).maybeSingle(); return (r&&r.data)||null; }catch(e){ return null; }
  }
  function ago(iso){
    var t=new Date(iso).getTime(); if(!t) return '';
    var m=Math.max(0,Math.round((Date.now()-t)/60000));
    if(m<2) return 'just now'; if(m<60) return m+' min ago';
    var h=Math.round(m/60); if(h<24) return h+(h===1?' hour':' hours')+' ago';
    var d=Math.round(h/24); return d+(d===1?' day':' days')+' ago';
  }
  function fromSaved(row){
    return {current:row.status||'', events:(Array.isArray(row.events)?row.events:[]).map(function(e){ var d=parseWhen(e.at); return {d:d,rawWhen:e.at,status:String(e.status||''),place:String(e.place||''),note:String(e.note||'')}; }).filter(function(e){ return e.status; })};
  }

  // ── card ───────────────────────────────────────────────────────────
  function card(){ return document.getElementById('sztr-card'); }
  function ensureCard(host){
    var c=card(); if(c) c.remove();
    c=document.createElement('div'); c.id='sztr-card'; host.insertBefore(c,host.firstChild); return c;
  }
  function renderResult(c, entry, res){
    var head='<div class="sztr-h"><span class="sztr-title">🚚 Courier tracking · Shipmozo</span>';
    if(!res||!res.ok){
      c.innerHTML=head+'<button id="sztr-refresh">Retry</button></div><div class="sztr-meta">AWB '+esc(entry.awb)+' · '+esc(entry.courierPartner||'')+'</div><div class="sztr-err" style="margin-top:8px">Could not get tracking: '+esc((res&&res.error)||'no reply')+'</div>';
      wire(c,entry); return;
    }
    var n=res.saved?fromSaved(res.saved):normalise(res.tracking);
    // The courier's headline field can lag behind its scan list (e.g. still "SCHEDULED" after delivery).
    // Show whichever is further along: the headline or the newest scan.
    if(n.events&&n.events.length){ var _ev=n.events[0].status; for(var _i=0;_i<n.events.length;_i++){ if(stageOf(n.events[_i].status).rank>0){ _ev=n.events[_i].status; break; } } if(!n.current||stageOf(_ev).rank>stageOf(n.current).rank) n.current=_ev; }
    var cur=stageOf(n.current);
    var badge='<span class="sztr-badge" style="background:'+cur.c+'">'+esc(cur.k==='other'?(n.current||'Status unknown'):cur.label)+'</span>';
    var html=head+(n.current?badge:'')+'<button id="sztr-refresh">Refresh</button></div>';
    html+='<div class="sztr-meta">AWB '+esc(entry.awb)+' · '+esc(entry.courierPartner||'')+(n.current&&cur.k!=='other'&&n.current!==cur.label?' · courier says: '+esc(n.current):'')+(res.saved?' · last checked '+esc(ago(res.saved.checked_at))+' (auto-checked every ~3 hours)':' · checked just now')+'</div>';
    if(n.events.length){
      html+='<div class="sztr-list" style="margin-top:12px">';
      n.events.forEach(function(e){
        var st=stageOf(e.status);
        html+='<div class="sztr-ev" style="--c:'+st.c+'"><div class="sztr-st">'+esc(e.status)+'</div><div class="sztr-sub">'+esc(fmtWhen(e.d,e.rawWhen))+(e.place?' · '+esc(e.place):'')+'</div>'+(e.note?'<div class="sztr-sub">'+esc(e.note)+'</div>':'')+'</div>';
      });
      html+='</div>';
    } else {
      html+='<div class="sztr-note" style="margin-top:10px">Shipmozo has no scan history for this AWB yet. Updates usually start once the courier picks the parcel up.</div>';
    }
    c.innerHTML=html; wire(c,entry);
  }
  function wire(c,entry){
    var b=c.querySelector('#sztr-refresh'); if(!b) return;
    b.onclick=async function(){ b.disabled=true; b.textContent='Checking…'; var res=await trackAwb(entry.awb,true); if(card()===c) renderResult(c,entry,res); };
  }
  function renderOther(c, entry){
    c.innerHTML='<div class="sztr-h"><span class="sztr-title">🚚 Courier tracking</span></div>'+
      '<div class="sztr-note">Dispatched with <b>'+esc(entry.courierPartner||'another courier')+'</b>, AWB <b>'+esc(entry.awb)+'</b>. '+
      'This parcel was not booked through Shipmozo, so its status is not fetched automatically — check it on that courier’s own tracking site.</div>';
  }

  async function after(oid){
    var host=document.getElementById('os-result'); if(!host) return;
    if(host.querySelector('.empty')) return;                     // not found / loading
    var id=(oid||'').trim(); if(!id) return;
    var order=null; try{ order=orders.find(function(o){ return String(o.id).toLowerCase()===id.toLowerCase(); }); }catch(e){}
    var realId=order?order.id:id;
    var entry=latestDispatch(realId);
    var c=ensureCard(host);
    if(!entry){ c.innerHTML='<div class="sztr-h"><span class="sztr-title">🚚 Courier tracking</span></div><div class="sztr-note">Not dispatched yet — tracking appears here once the parcel has an AWB.</div>'; return; }
    // Courier name on the dispatch record is sometimes wrong (e.g. "Shree Maruti" saved for a Shipmozo parcel),
    // so also recognise Shipmozo-routed parcels by their AWB pattern: Shadowfax SF…, Ekart SPOP/SPBP…, XpressBees 1532…
    var szLabel=/^SF\d/i.test(entry.awb)?'Shadowfax':/^SP(OP|BP)/i.test(entry.awb)?'Ekart':/^1532\d/.test(entry.awb)?'XpressBees':'';
    if(!/shipmozo/i.test(String(entry.courierPartner||'')) && !szLabel){ renderOther(c,entry); return; }
    if(szLabel && !/shipmozo/i.test(String(entry.courierPartner||''))) entry=Object.assign({},entry,{courierPartner:szLabel+' (via Shipmozo)'});
    var row=await savedRow(entry.awb);
    if(card()!==c) return;
    if(row&&row.checked_at&&(row.status||(row.events&&row.events.length))){ renderResult(c,entry,{ok:true,saved:row}); return; }
    c.innerHTML='<div class="sztr-h"><span class="sztr-title">🚚 Courier tracking · Shipmozo</span></div><div class="sztr-note">Getting the latest status from Shipmozo…</div>';
    var res=await trackAwb(entry.awb,false);
    if(card()===c) renderResult(c,entry,res);
  }

  function wrap(){
    if(typeof window.lookupOrderStatus!=='function' || window.lookupOrderStatus.__sztrWrapped) return;
    var orig=window.lookupOrderStatus;
    var w=async function(){
      var out=await orig.apply(this,arguments);
      try{ var inp=document.getElementById('os-order-id'); await after(inp&&inp.value); }catch(e){ console.warn('[sztr]',e); }
      return out;
    };
    w.__sztrWrapped=true; window.lookupOrderStatus=w;
  }
  function start(){ injectCss(); wrap(); }
  window.__szTrack={normalise:normalise,stageOf:stageOf,trackAwb:trackAwb};
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start); else start();
  setInterval(wrap,1500);
})();
// Load the Shipmozo pickup manifest section on the Dispatch page.
(function(){var s=document.createElement('script');s.src='shipmozo-manifest-addon.js';document.body.appendChild(s)})();
