/* ═══════════════════════════════════════════════════════════════════
   CaratLane WMS add-on — Shipmozo weight / dimension dispute evidence
   -------------------------------------------------------------------
   Shipmozo's Terms say a weight charge must be disputed from the panel
   within 7 days, with 3 images: (1) the parcel with label + AWB visible,
   (2) length / breadth / height being measured with a tape, (3) the dead
   weight on a weighing machine. This add-on makes sure the WMS captures
   all of it:
     • Dispatch page, inside the Shipmozo box: photo slots for the 3 tape
       measurements + the label/AWB photo (+ optional sealed-parcel photo).
       Booking is blocked until the scale photo and 3 tape photos exist;
       "Confirm dispatch" is blocked for a Shipmozo parcel until the
       label/AWB photo exists.
     • Every Shipmozo booking now also logs the exact weight / dimensions /
       declared value that was sent to Shipmozo (and the packed figures).
     • A "Shipmozo disputes" button (bottom-right): log an extra-weight
       charge, 7-day countdown, mark raised/accepted, and a one-click
       DISPUTE PACK per parcel (facts + every photo + copy-ready summary).
   Photos go to the table public.evidence_photos (append-only).
   Load AFTER shipmozo-addon.js.
   ═══════════════════════════════════════════════════════════════════ */
(function(){
  'use strict';
  const WINDOW_DAYS=7;
  const MAX_PHOTO_CHARS=150000; // keep each stored photo small (free Supabase plan: 500 MB total)
  const NO_ROLES=['viewer','packaging_viewer'];
  const TAPE=['tape_length','tape_breadth','tape_height'];
  const LABEL={tape_length:'Tape on LENGTH',tape_breadth:'Tape on BREADTH',tape_height:'Tape on HEIGHT',label_awb:'Parcel with label & AWB visible',parcel_sealed:'Sealed parcel (optional)',scale:'Dead weight on scale',scale_late:'Dead weight on scale (added at dispatch)'};
  const evCache={};   // orderId -> {kinds:{kind:[rows]}, scale:bool, loaded:true}

  const bookedLocal={};
  (function(){ if(document.getElementById('szev-style')) return; const st=document.createElement('style'); st.id='szev-style'; st.textContent=[
    "#szm-rates label{display:flex!important;flex-direction:row!important;align-items:center!important;justify-content:flex-start!important;gap:8px!important;width:100%!important;box-sizing:border-box!important;background:#fff!important;color:#111!important;border:1px solid #cbd5e1!important;padding:8px 10px!important;margin-bottom:5px!important}",
    "#szm-rates label *{color:#111!important}",
    "#szm-rates label.szhide{display:none!important}",
    "#szm-rates input[type=radio]{order:-2!important;width:16px!important;height:16px!important;min-width:16px!important;flex:none!important;margin:0!important;padding:0!important;appearance:auto!important;-webkit-appearance:radio!important}",
    "#szm-rates label>span{flex:1!important;text-align:left!important}",
    "#szm-rates label>b{flex:none!important;font-size:13px!important}",
    "#szm-rates label[data-szrank='1']{background:#d1fae5!important;border:2px solid #059669!important}",
    "#szm-rates label[data-szrank='2']{background:#dbeafe!important;border:2px solid #2563eb!important}",
    "#szm-rates label[data-szrank='3']{background:#fef3c7!important;border:2px solid #d97706!important}",
    "#szm-rates label[data-szrank]::before{order:-1;flex:none;font-size:10px;font-weight:700;padding:2px 7px;border-radius:10px;color:#fff!important}",
    "#szm-rates label[data-szrank='1']::before{content:'CHEAPEST';background:#059669}",
    "#szm-rates label[data-szrank='2']::before{content:'2nd';background:#2563eb}",
    "#szm-rates label[data-szrank='3']::before{content:'3rd';background:#d97706}",
    "#szm-rates label:has(input:checked){outline:3px solid #111!important}",
    "#szd-panel{--t2:#555;--st:#1b7a3d;--ct:#b3261e;--b:#ccc}"
  ].join(''); document.head.appendChild(st); })();
  function $(id){ return document.getElementById(id); }
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function toastMsg(m,t){ try{ toast(m,t||'w'); }catch(e){ console.warn(m); } }
  function role(){ try{ return (currentProfile&&currentProfile.role)||''; }catch(e){ return ''; } }
  function me(){ try{ return (currentProfile&&(currentProfile.full_name||currentProfile.email))||'unknown'; }catch(e){ return 'unknown'; } }
  function packedRec(){ const id=($('disp-order-select')||{}).value; try{ return history.find(h=>h.id===id)||null; }catch(e){ return null; } }
  function inr(n){ return '₹'+(Number(n)||0).toLocaleString('en-IN',{maximumFractionDigits:2}); }
  function fmtTs(t){ if(!t) return '—'; let d=new Date(t);
    // Old WMS records store e.g. "11 Dec, 02:08 pm" with no year — JS reads that as 2001. Assume the current year (previous year if that lands in the future).
    if(typeof t==='string'&&!/\b(19|20)\d\d\b/.test(t)){ const now=new Date(); d=new Date(t+' '+now.getFullYear()); if(!isNaN(d)&&d.getTime()>now.getTime()+86400000) d=new Date(t+' '+(now.getFullYear()-1)); }
    return isNaN(d)?String(t):d.toLocaleString('en-IN',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'}); }
  function dj(d){ if(!d) return {}; if(typeof d==='string'){ try{ return JSON.parse(d); }catch(e){ return {}; } } return d; }
  function logEv(orderId,type,detail){ try{ if(typeof logOrderEvent==='function') return logOrderEvent(orderId,type,me(),detail); }catch(e){} }

  // Photos are stored as WebP to save space; courier dispute forms want JPG, so convert on download.
  function saveAsJpg(src,name){
    const go=u=>{ const a=document.createElement('a'); a.href=u; a.download=name; document.body.appendChild(a); a.click(); a.remove(); };
    if(!/^data:image\/webp/.test(src)) return go(src);
    const im=new Image();
    im.onload=()=>{ const c=document.createElement('canvas'); c.width=im.width; c.height=im.height; c.getContext('2d').drawImage(im,0,0); go(c.toDataURL('image/jpeg',0.9)); };
    im.onerror=()=>toastMsg('Could not open that photo'); im.src=src;
  }

  // ── evidence storage ────────────────────────────────────────────────
  async function fetchEvidence(orderId){
    const out={kinds:{},scale:false,loaded:true,error:null};
    try{
      const r=await supa.from('evidence_photos').select('id,kind,awb,actor,taken_at').eq('order_id',orderId).order('taken_at',{ascending:true});
      if(r.error) throw r.error;
      (r.data||[]).forEach(x=>{ (out.kinds[x.kind]=out.kinds[x.kind]||[]).push(x); });
    }catch(e){ out.error=(e&&e.message)||'could not load'; }
    try{
      const h=await supa.from('history').select('id').eq('order_id',orderId).not('weight_photo','is',null).limit(1);
      out.scaleHist=!!(h.data&&h.data.length);
    }catch(e){}
    try{ const e=await supa.from('order_events').select('event_type,created_at').eq('order_id',orderId).in('event_type',['shipmozo_booked','shipmozo_cancelled']).order('created_at',{ascending:true}); const l=(e.data||[]).slice(-1)[0]; out.booked=!!(l&&l.event_type==='shipmozo_booked'); }catch(e){ out.booked=false; }
    if(orderId in bookedLocal) out.booked=bookedLocal[orderId];
    out.scale=!!(out.scaleHist||(out.kinds.scale_late||[]).length); evCache[orderId]=out; return out;
  }
  async function saveEvidence(orderId,awb,kind,file){
    if(!file||!file.type||file.type.indexOf('image/')!==0){ toastMsg('Please choose an image'); return false; }
    if(file.size>15*1024*1024){ toastMsg('Photo is too large (max 15 MB)'); return false; }
    let data;
    try{ data=await compressImageFile(file,1000,0.6); if(data&&data.length>MAX_PHOTO_CHARS) data=await compressImageFile(file,800,0.5); }catch(e){ toastMsg('Could not process that photo — try another'); return false; }
    if(!data||data.length>MAX_PHOTO_CHARS){ toastMsg('Photo is still too large after shrinking — retake it with a plainer background'); return false; }
    const r=await supa.from('evidence_photos').insert({order_id:orderId,awb:awb||null,kind,photo:data,actor:me()});
    if(r.error){ toastMsg('Could not save photo: '+(r.error.message||'error')); return false; }
    logEv(orderId,'evidence_photo',{kind,awb:awb||null});
    return true;
  }
  async function fetchPhotos(orderId){
    const out=[];
    try{
      const r=await supa.from('evidence_photos').select('id,kind,awb,actor,taken_at,photo').eq('order_id',orderId).order('taken_at',{ascending:true});
      (r.data||[]).forEach(x=>out.push(x));
    }catch(e){}
    try{
      const h=await supa.from('history').select('id,weight_photo,packer,pack_end_ts,ts').eq('order_id',orderId).not('weight_photo','is',null).limit(1);
      if(h.data&&h.data[0]) out.unshift({id:'scale',kind:'scale',actor:h.data[0].packer,taken_at:h.data[0].pack_end_ts||h.data[0].ts,photo:h.data[0].weight_photo});
    }catch(e){}
    return out;
  }
  function missingBeforeBooking(c){
    const m=[]; if(!c) return ['evidence still loading — wait a moment'];
    if(c.error) return ['evidence table not reachable ('+c.error+')'];
    if(!c.scale) m.push('weighing-scale photo (from packing)');
    TAPE.forEach(k=>{ if(!(c.kinds[k]||[]).length) m.push(LABEL[k]+' photo'); });
    return m;
  }

  // ── photo slots (used on the Dispatch page and in the dispute pack) ─
  function slotRow(orderId,kind,c,required){
    const n=((c&&c.kinds[kind])||[]).length;
    const ok=n>0;
    return '<div style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:11px;flex-wrap:wrap">'+
      '<span style="width:16px;text-align:center;color:'+(ok?'var(--st,#1b7a3d)':(required?'var(--ct,#b3261e)':'var(--t2)'))+'">'+(ok?'✓':(required?'✗':'○'))+'</span>'+
      '<span style="flex:1;min-width:150px">'+esc(LABEL[kind])+(required?'':' <span style="color:var(--t2)">(optional)</span>')+(n>1?' · '+n+' photos':'')+'</span>'+
      '<label class="btn-sm" style="cursor:pointer;margin:0"><i class="ti ti-camera"></i> '+(ok?'Add another':'Take photo')+
      '<input type="file" accept="image/*" capture="environment" data-szev-kind="'+kind+'" style="display:none"></label></div>';
  }
  function slotsHtml(orderId,c){
    const scaleOk=c&&c.scale;
    return '<div style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:11px"><span style="width:16px;text-align:center;color:'+(scaleOk?'var(--st,#1b7a3d)':'var(--ct,#b3261e)')+'">'+(scaleOk?'✓':'✗')+'</span><span style="flex:1">'+esc(LABEL.scale)+' <span style="color:var(--t2)">('+((c&&c.scaleHist)?'taken at packing':'not taken at packing — add it below')+')</span></span></div>'+
      ((c&&c.scaleHist)?'':slotRow(orderId,'scale_late',c,true))+
      TAPE.map(k=>slotRow(orderId,k,c,true)).join('')+
      ((c&&c.booked)?slotRow(orderId,'label_awb',c,true):'<div style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:11px;opacity:.75"><span style="width:16px;text-align:center">⏳</span><span style="flex:1">'+esc(LABEL.label_awb)+' <span style="color:var(--t2)">— available after the Shipmozo booking creates the AWB</span></span></div>')+
      slotRow(orderId,'parcel_sealed',c,false);
  }
  function wireSlots(root,orderId,getAwb,after){
    root.querySelectorAll('input[data-szev-kind]').forEach(inp=>inp.addEventListener('change',async()=>{
      const f=inp.files&&inp.files[0]; if(!f) return;
      const lbl=inp.parentNode;
      lbl.style.opacity='0.5';
      const ok=await saveEvidence(orderId,getAwb(),inp.getAttribute('data-szev-kind'),f);
      inp.value=''; lbl.style.opacity='';
      if(ok){ await fetchEvidence(orderId); toastMsg('Photo saved','s'); }
      if(after) after();
    }));
  }

  // ── Dispatch page box ───────────────────────────────────────────────
  function currentAwb(){ const a=(($('disp-awb')||{}).value||'').trim(); return a||null; }
  async function renderDispatchBox(){
    const p=packedRec(); const host=$('szm-box'); if(!host) return;
    let box=$('szev-box');
    if(!p){ if(box) box.style.display='none'; return; }
    if(!box){
      box=document.createElement('div'); box.id='szev-box';
      box.style.cssText='border:0.5px dashed var(--b);border-radius:6px;padding:8px 10px;margin-bottom:8px;background:rgba(255,255,255,.07)';
      const anchor=$('szm-booked'); host.insertBefore(box,anchor||host.children[1]||null);
    }
    box.style.display='block';
    const oid=p.orderId;
    box.innerHTML='<div style="font-size:11px;font-weight:600;margin-bottom:2px"><i class="ti ti-shield-check"></i> Dispute evidence <span style="font-weight:400;color:var(--t2)">— Shipmozo needs these to refund a weight / size charge</span></div><div style="font-size:10px;color:var(--t2)">Loading…</div>';
    const c=await fetchEvidence(oid);
    if((($('disp-order-select')||{}).value)!==p.id) return;
    const miss=missingBeforeBooking(c);
    box.innerHTML='<div style="font-size:11px;font-weight:600;margin-bottom:2px"><i class="ti ti-shield-check"></i> Dispute evidence <span style="font-weight:400;color:var(--t2)">— Shipmozo needs these to refund a weight / size charge</span></div>'+
      '<div style="font-size:10px;color:var(--t2);margin-bottom:4px">Only for Shipmozo parcels. Measure the sealed parcel with a tape: one photo per side showing the tape and the number — required before booking. The label &amp; AWB photo can only be taken after booking (the AWB is created then) and is required before the parcel can be marked Left Warehouse / dispatched.</div>'+
      (c.error?'<div style="font-size:10px;color:var(--ct,#b3261e)">Photo storage not reachable: '+esc(c.error)+'</div>':'')+
      slotsHtml(oid,c)+
      '<div style="font-size:11px;margin-top:4px;font-weight:600;color:'+((miss.length||(c.booked&&!(c.kinds.label_awb||[]).length))?'var(--ct,#b3261e)':'var(--st,#1b7a3d)')+'">'+(miss.length?'Booking is blocked until: '+esc(miss.join(', ')):(c.booked?((c.kinds.label_awb||[]).length?'All evidence captured ✓ — you can confirm dispatch':'Booked ✓ — now stick the label on the parcel and take the label &amp; AWB photo. Left Warehouse / dispatch stay blocked until then.'):'Ready to book ✓'))+'</div>';
    wireSlots(box,oid,currentAwb,renderDispatchBox);
  }
  function guardBooking(){
    const host=$('szm-box'); if(!host||host.__szevGuard) return; host.__szevGuard=true;
    host.addEventListener('click',e=>{
      const btn=e.target.closest&&e.target.closest('#szm-book-btn'); if(!btn) return;
      const p=packedRec(); if(!p) return;
      const miss=missingBeforeBooking(evCache[p.orderId]);
      if(miss.length){ e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); toastMsg('Add the dispute evidence first — missing: '+miss.join(', ')); }
    },true);
  }

  // ── hooks ───────────────────────────────────────────────────────────
  // ── Shipmozo rate list: show only slabs that fit this parcel, colour the 3 cheapest ──
  function slabKg(txt){ const m=/(\d+(?:\.\d+)?)\s*(kgs?|gms?|g)\b/i.exec(txt||''); if(!m) return null; const v=parseFloat(m[1]); return /^k/i.test(m[2])?v:v/1000; }
  const TIERS=[0.5,1,2,3,5,10,15,20,25,30,50,100];
  function rankRates(labels){ labels.forEach(l=>l.removeAttribute('data-szrank')); let r=0; labels.filter(l=>!l.classList.contains('szhide')).slice(0,3).forEach(l=>l.setAttribute('data-szrank',String(++r))); }
  function processRates(){
    const box=$('szm-rates'); if(!box) return;
    const labels=[].slice.call(box.children).filter(x=>x.tagName==='LABEL');
    if(!labels.length||box.__szdone===labels[0]) return;
    box.__szdone=labels[0];
    const dimsKg=((parseFloat(($('szm-l')||{}).value)||0)*(parseFloat(($('szm-w')||{}).value)||0)*(parseFloat(($('szm-h')||{}).value)||0))/5000;
    const W=Math.round(Math.max(parseFloat(($('disp-weight')||{}).value)||0,dimsKg)*100)/100;
    const base=TIERS.find(t=>t>=W-1e-9)||W;
    let hidden=0;
    labels.forEach(l=>{ const b=l.querySelector('span b'); const nm=b?b.textContent:l.textContent; const s=slabKg(nm); const heavy=/heavy|\bmps\b/i.test(nm)&&W<5; const ok=!heavy&&((s==null)||!(W>0)||(s>=W-1e-9&&s<=base*4+1e-9)); l.classList.toggle('szhide',!ok); if(!ok) hidden++; });
    if(hidden===labels.length){ labels.forEach(l=>l.classList.remove('szhide')); hidden=0; }
    rankRates(labels);
    const old=box.querySelector('.szrates-note'); if(old) old.remove();
    if(hidden){
      const n=document.createElement('div'); n.className='szrates-note'; n.style.cssText='font-size:11px;margin:2px 0 6px;opacity:.85';
      n.innerHTML='Showing options that fit '+esc(W)+' kg · '+hidden+' other weight slab'+(hidden>1?'s':'')+' hidden — <a href="#" style="color:inherit;text-decoration:underline">show all</a>';
      n.querySelector('a').addEventListener('click',e=>{ e.preventDefault(); labels.forEach(l=>l.classList.remove('szhide')); rankRates(labels); n.remove(); });
      box.insertBefore(n,box.firstChild);
    }
  }
  async function shipmozoGateMsg(orderId){
    try{
      const c=await fetchEvidence(orderId);
      if(c.error||!c.booked) return null;
      const miss=missingBeforeBooking(c);
      if(!(c.kinds.label_awb||[]).length) miss.push(LABEL.label_awb+' photo');
      return miss.length?miss:null;
    }catch(e){ return null; }
  }
  function wrap(name,make){
    const orig=window[name];
    if(typeof orig!=='function'||orig.__szevWrapped) return;
    const w=make(orig); w.__szevWrapped=true; window[name]=w;
  }
  function init(){
    wrap('loadDispatchOrder',orig=>function(){
      const r=orig.apply(this,arguments);
      try{ if(!NO_ROLES.includes(role())&&$('szm-box')){ guardBooking(); renderDispatchBox(); } }catch(e){ console.warn('Evidence box:',e); }
      return r;
    });
    wrap('confirmCourierDispatch',orig=>async function(){
      try{
        const courier=(($('disp-courier')||{}).value||'');
        if(/^shipmozo/i.test(courier)){
          const p=packedRec();
          if(p){
            const c=await fetchEvidence(p.orderId);
            if(!c.error&&!(c.kinds.label_awb||[]).length){
              toastMsg('Take the photo of the parcel with the label and AWB visible first (Dispute evidence box) — Shipmozo needs it to fight weight charges');
              try{ renderDispatchBox(); }catch(e){}
              return;
            }
          }
        }
      }catch(e){ console.warn('Evidence gate:',e); }
      return orig.apply(this,arguments);
    });
    // Marking a parcel Left Warehouse (Proforma scan) — gate Shipmozo parcels
    wrap('markLeftWarehouse',orig=>async function(packed){
      try{
        if(packed&&packed.orderId&&!NO_ROLES.includes(role())){
          const miss=await shipmozoGateMsg(packed.orderId);
          if(miss){ toastMsg('⛔ Cannot mark Left Warehouse — order '+packed.orderId+' is a Shipmozo parcel and is missing: '+miss.join(', ')+'. Open it on the Dispatch page, add the photos, then scan again.'); try{ dispatchScanSound('error'); }catch(e){} return; }
        }
      }catch(e){ console.warn('Evidence gate (left warehouse):',e); }
      return orig.apply(this,arguments);
    });
    // Dispatch by AWB-sticker scan skips the Confirm button — gate it too
    wrap('handleAwbStickerScan',orig=>async function(barcode){
      try{
        const pend=(typeof _awbPendingOrder!=='undefined')?_awbPendingOrder:null;
        if(pend&&pend.orderId&&!NO_ROLES.includes(role())){
          const r=await supa.from('order_events').select('event_type,created_at').eq('order_id',pend.orderId).in('event_type',['shipmozo_booked','shipmozo_cancelled']).order('created_at',{ascending:true});
          const evs=r.data||[]; const last=evs.length?evs[evs.length-1].event_type:null;
          if(last==='shipmozo_booked'){
            const c=await fetchEvidence(pend.orderId);
            if(!c.error){
              const miss=missingBeforeBooking(c); if(!(c.kinds.label_awb||[]).length) miss.push(LABEL.label_awb+' photo');
              if(miss.length){ toastMsg('Order '+pend.orderId+' is a Shipmozo parcel — dispute evidence missing: '+miss.join(', ')+'. Add it on the Dispatch page (select this order), then scan the AWB again.'); return; }
            }
          }
        }
      }catch(e){ console.warn('Evidence gate (scan):',e); }
      return orig.apply(this,arguments);
    });
    // Log exactly what was sent to Shipmozo with every booking
    wrap('logOrderEvent',orig=>function(orderId,type,actor,detail){
      if(type==='shipmozo_booked'){
        try{
          const kg=parseFloat(($('disp-weight')||{}).value)||0;
          const sent={weight_kg:kg,weight_g:Math.round(kg*1000),l:parseFloat(($('szm-l')||{}).value)||0,w:parseFloat(($('szm-w')||{}).value)||0,h:parseFloat(($('szm-h')||{}).value)||0};
          const p=packedRec(); const packed=p?{l:p.boxL,w:p.boxW,h:p.boxH,actual:p.actualWeight,vol:p.volWeight,chargeable:p.chargeableWeight,packer:p.packer||null,packedAt:p.packEndTs||p.ts||null}:null;
          detail=Object.assign({},detail||{},{sent,packed,changedFromPacked:!!(packed&&(packed.l!=sent.l||packed.w!=sent.w||packed.h!=sent.h||(packed.chargeable&&Math.abs(packed.chargeable-kg)>0.005)))});
        }catch(e){}
      }
      if(type==='shipmozo_booked'){ bookedLocal[orderId]=true; delete evCache[orderId]; }
      if(type==='shipmozo_cancelled'){ bookedLocal[orderId]=false; delete evCache[orderId]; }
      const rr=orig.call(this,orderId,type,actor,detail);
      if(type==='shipmozo_booked'||type==='shipmozo_cancelled'){ setTimeout(()=>{ try{ renderDispatchBox(); }catch(e){} },300); }
      return rr;
    });
  }

  // ═════════════ Disputes panel ═════════════
  let overlay=null;
  function ensureOverlay(){
    if(overlay) return overlay;
    overlay=document.createElement('div'); overlay.id='szd-overlay';
    overlay.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:9998;display:none;overflow:auto;padding:16px';
    overlay.innerHTML='<div id="szd-panel" style="background:#fff;color:#222;max-width:900px;margin:0 auto;border-radius:10px;padding:14px 16px;font-size:12px"></div>';
    if(!document.getElementById('szd-style')){ const st=document.createElement('style'); st.id='szd-style';
      st.textContent='#szd-panel,#szd-panel div,#szd-panel td,#szd-panel span,#szd-panel label,#szd-panel b,#szd-panel li,#szd-panel p{color:#1f2430}'+
        '#szd-panel th{background:#eef0f4!important;color:#1f2430!important;font-weight:700;font-size:11px;text-transform:uppercase;letter-spacing:.03em}'+
        '#szd-panel td{border-bottom:1px solid #e3e6ec!important}#szd-panel tr:nth-child(even) td{background:#f8f9fb!important}'+
        '#szd-panel input:not([type=checkbox]):not([type=file]),#szd-panel textarea,#szd-panel select{background:#fff!important;color:#1f2430!important;border:1px solid #b9c0cc!important;border-radius:6px;padding:6px 8px}'+
        '#szd-awb,#szd-bw,#szd-amt,#szd-date{width:100%;box-sizing:border-box}'+ // otherwise the four boxes overlap
        '#szd-panel input::placeholder,#szd-panel textarea::placeholder{color:#6b7280!important}'+
        '#szd-panel .btn-sm{background:#1f2430!important;color:#fff!important;border:0;border-radius:6px;padding:6px 10px}'+
        '#szd-panel .btn-primary{color:#1f2430!important}'+
        '#szd-panel a{color:#0b5cad!important}#szd-panel [style*="#b3261e"],#szd-panel [style*="b3261e"]{color:#b3261e!important}'+
        '#szd-panel [style*="#777"]{color:#555!important}#szd-panel [style*="1b7a3d"]{color:#1b7a3d!important}';
      document.head.appendChild(st); }
    overlay.addEventListener('click',e=>{ if(e.target===overlay) closePanel(); });
    document.body.appendChild(overlay); return overlay;
  }
  function closePanel(){ if(overlay) overlay.style.display='none'; }
  function panel(){ ensureOverlay(); overlay.style.display='block'; return $('szd-panel'); }
  const css='padding:5px 6px;border-bottom:0.5px solid #ddd;text-align:left;vertical-align:top';

  function deadlineOf(appliedOn){ const d=new Date(appliedOn+'T00:00:00'); d.setDate(d.getDate()+WINDOW_DAYS); d.setHours(23,59,59,0); return d; }
  function daysLeft(appliedOn){ return Math.ceil((deadlineOf(appliedOn)-new Date())/86400000); }
  function todayStr(){ const d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }

  async function loadShipmozoEvents(types,sinceISO){
    types=types||['shipmozo_booked','shipmozo_cancelled','shipmozo_discrepancy','shipmozo_dispute_raised','shipmozo_discrepancy_accepted'];
    let all=[], from=0; const step=1000;
    for(let guard=0; guard<30; guard++){
      let qb=supa.from('order_events').select('id,order_id,event_type,detail,created_at,actor').in('event_type',types); if(sinceISO) qb=qb.gte('created_at',sinceISO);
      const r=await qb.order('created_at',{ascending:true}).order('id',{ascending:true}).range(from,from+step-1);
      if(r.error) throw r.error;
      const rows=r.data||[]; all=all.concat(rows);
      if(rows.length<step) break; from+=step;
    }
    return all;
  }
  function analyse(evs){
    const book={}; const disc={}; // by orderId / awb
    evs.forEach(e=>{
      const d=dj(e.detail);
      if(e.event_type==='shipmozo_booked') book[e.order_id]=Object.assign({orderId:e.order_id,at:e.created_at,actor:e.actor},d);
      else if(e.event_type==='shipmozo_cancelled') delete book[e.order_id];
      else if(e.event_type==='shipmozo_discrepancy') disc[d.awb]=Object.assign({orderId:e.order_id,loggedAt:e.created_at,status:'open'},d);
      else if(e.event_type==='shipmozo_dispute_raised'&&disc[d.awb]){ disc[d.awb].status='raised'; disc[d.awb].ticket=d.ticket; }
      else if(e.event_type==='shipmozo_discrepancy_accepted'&&disc[d.awb]) disc[d.awb].status='accepted';
    });
    return {book,disc};
  }

  async function openMain(){
    const P=panel(); P.innerHTML='<div style="padding:20px;text-align:center">Loading…</div>';
    let evs; try{ evs=await loadShipmozoEvents(); }catch(e){ P.innerHTML='<div style="color:#b3261e">Could not load: '+esc(e.message||e)+'</div>'; return; }
    const {book,disc}=analyse(evs);
    const bookings=Object.values(book).sort((a,b)=>String(b.at).localeCompare(String(a.at))).slice(0,40);
    const ev={};
    if(bookings.length){
      try{ const r=await supa.from('evidence_photos').select('order_id,kind').in('order_id',bookings.map(b=>b.orderId)); (r.data||[]).forEach(x=>{ (ev[x.order_id]=ev[x.order_id]||{})[x.kind]=1; }); }catch(e){}
    }
    const open=Object.values(disc).filter(d=>d.status==='open').sort((a,b)=>deadlineOf(a.appliedOn)-deadlineOf(b.appliedOn));
    const done=Object.values(disc).filter(d=>d.status!=='open').sort((a,b)=>String(b.loggedAt).localeCompare(String(a.loggedAt))).slice(0,10);
    const dl=n=>n<0?'<b style="color:#b3261e">EXPIRED</b>':'<b style="color:'+(n<=2?'#b3261e':'#1b7a3d')+'">'+n+' day'+(n==1?'':'s')+' left</b>';
    P.innerHTML=
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><div style="font-size:15px;font-weight:700"><i class="ti ti-scale"></i> Shipmozo weight &amp; size disputes</div><button type="button" class="btn-sm" id="szd-close">Close</button></div>'+
      '<div style="font-size:11px;color:#555;margin-bottom:10px">Shipmozo only refunds a weight charge if it is disputed from their panel <b>within '+WINDOW_DAYS+' days</b> of the charge, with the label/AWB photo, tape-measure photos (L, B, H) and the dead-weight photo. After that it is auto-approved.</div>'+
      '<div style="font-weight:600;margin:6px 0">Charges waiting for a dispute decision ('+open.length+')</div>'+
      (open.length?'<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse"><tr style="background:#f3f3f3"><th style="'+css+'">AWB / order</th><th style="'+css+'">Billed vs ours</th><th style="'+css+'">Extra</th><th style="'+css+'">Deadline</th><th style="'+css+'">Action</th></tr>'+
        open.map(d=>{ const b=book[d.orderId]; const ours=b&&b.sent?b.sent.weight_kg:'?'; return '<tr><td style="'+css+'"><b>'+esc(d.awb)+'</b><br>'+esc(d.orderId)+'</td><td style="'+css+'">'+esc(d.billedWeightKg)+' kg vs '+esc(ours)+' kg</td><td style="'+css+'">'+inr(d.extraAmount)+'</td><td style="'+css+'">'+dl(daysLeft(d.appliedOn))+'<br><span style="color:#777">charged '+esc(d.appliedOn)+'</span></td><td style="'+css+'">'+
          (String(d.orderId).indexOf('DIRECT-')===0?'<a class="btn-sm" href="https://panel.shipmozo.com/tools/weight-discrepancy" target="_blank" rel="noopener" style="text-decoration:none">Open in Shipmozo</a> ':'<button type="button" class="btn-sm" data-pack="'+esc(d.orderId)+'">Dispute pack</button> ')+
          '<input type="text" placeholder="Shipmozo ticket no." data-tk="'+esc(d.awb)+'" style="width:130px;font-size:11px"> '+
          '<button type="button" class="btn-sm" data-raised="'+esc(d.awb)+'" data-order="'+esc(d.orderId)+'">Mark raised</button> '+
          '<button type="button" class="btn-sm" data-accept="'+esc(d.awb)+'" data-order="'+esc(d.orderId)+'">Accept charge</button></td></tr>'; }).join('')+'</table></div>':'<div style="color:#777">None logged.</div>')+
      '<div style="font-weight:600;margin:14px 0 6px">Import extra charges from Shipmozo (saves typing, starts the 7-day clocks)</div>'+
      '<div style="font-size:11px;color:#555;margin-bottom:4px">On Shipmozo go to Tools &rarr; Weight Discrepancy &rarr; Export, then upload that file here (CSV or Excel). New charges are matched by AWB.</div>'+
      '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center"><input type="file" id="szd-imp-file" accept=".csv,.tsv,.txt,.xlsx,.xls"> <button type="button" class="btn-sm" id="szd-imp-paste">Paste text instead</button> <a class="btn-sm" href="https://panel.shipmozo.com/tools/weight-discrepancy" target="_blank" rel="noopener" style="text-decoration:none">Open Shipmozo page</a></div>'+
      '<div id="szd-imp-box" style="display:none;margin-top:6px"><textarea id="szd-imp-text" rows="4" style="width:100%;font-size:11px" placeholder="Paste the exported table here"></textarea><button type="button" class="btn-sm" id="szd-imp-read">Read pasted text</button></div>'+
      '<div id="szd-imp-out" style="margin-top:6px"></div>'+
      '<div style="font-weight:600;margin:14px 0 6px">Log an extra weight / size charge from Shipmozo</div>'+
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px;align-items:end">'+
        '<div><label style="font-size:10px">AWB</label><input type="text" id="szd-awb" list="szd-awbs" placeholder="AWB from Shipmozo"><datalist id="szd-awbs">'+bookings.map(b=>'<option value="'+esc(b.awb)+'">').join('')+'</datalist></div>'+
        '<div><label style="font-size:10px">Weight billed (kg)</label><input type="number" id="szd-bw" step="0.01" min="0"></div>'+
        '<div><label style="font-size:10px">Extra amount (₹)</label><input type="number" id="szd-amt" step="0.01" min="0"></div>'+
        '<div><label style="font-size:10px">Charge applied on</label><input type="date" id="szd-date" value="'+todayStr()+'"></div>'+
        '<div><button type="button" class="btn-primary" id="szd-log" style="width:100%;justify-content:center">Start 7-day clock</button></div></div>'+
      '<div id="szd-msg" style="font-size:11px;margin-top:4px"></div>'+
      '<div style="font-weight:600;margin:14px 0 6px">Open a dispute pack</div>'+
      '<div style="display:flex;gap:6px"><input type="text" id="szd-find" placeholder="AWB or order number" style="flex:1"><button type="button" class="btn-sm" id="szd-find-btn">Open</button></div>'+
      '<div style="font-weight:600;margin:14px 0 6px">Recent Shipmozo bookings ('+bookings.length+')</div>'+
      (bookings.length?'<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse"><tr style="background:#f3f3f3"><th style="'+css+'">Booked</th><th style="'+css+'">Order / AWB</th><th style="'+css+'">Courier</th><th style="'+css+'">Sent to Shipmozo</th><th style="'+css+'">Evidence</th><th style="'+css+'"></th></tr>'+
        bookings.map(b=>{ const k=ev[b.orderId]||{}; const t=TAPE.filter(x=>k[x]).length; const s=b.sent; return '<tr><td style="'+css+'">'+fmtTs(b.at)+'</td><td style="'+css+'">'+esc(b.orderId)+'<br><b>'+esc(b.awb)+'</b></td><td style="'+css+'">'+esc(b.courier||'')+'</td><td style="'+css+'">'+(s?esc(s.weight_kg)+' kg · '+esc(s.l)+'×'+esc(s.w)+'×'+esc(s.h)+' cm':'<span style="color:#777">not recorded</span>')+'</td><td style="'+css+'">tape '+t+'/3 · label '+(k.label_awb?'✓':'✗')+'</td><td style="'+css+'"><button type="button" class="btn-sm" data-pack="'+esc(b.orderId)+'">Pack</button></td></tr>'; }).join('')+'</table></div>':'<div style="color:#777">No Shipmozo bookings yet.</div>')+
      (done.length?'<div style="font-weight:600;margin:14px 0 6px">Recently decided</div>'+done.map(d=>'<div style="font-size:11px;color:#555">'+esc(d.awb)+' — '+(d.status==='raised'?'dispute raised'+(d.ticket?' (ticket '+esc(d.ticket)+')':''):'accepted')+' · '+inr(d.extraAmount)+'</div>').join(''):'');
    $('szd-close').onclick=closePanel;
    P.querySelectorAll('[data-pack]').forEach(b=>b.onclick=()=>openPack(b.getAttribute('data-pack')));
    $('szd-find-btn').onclick=()=>{ const q=($('szd-find').value||'').trim(); if(!q) return; const hit=Object.values(book).find(b=>b.awb===q||b.orderId===q); if(hit) openPack(hit.orderId); else $('szd-find').value='', toastMsg('No Shipmozo booking found for "'+q+'"'); };
    P.querySelectorAll('[data-raised]').forEach(b=>b.onclick=async()=>{ const awb=b.getAttribute('data-raised'); const tk=(P.querySelector('[data-tk="'+awb+'"]').value||'').trim(); await logEv(b.getAttribute('data-order'),'shipmozo_dispute_raised',{awb,ticket:tk||null}); toastMsg('Marked as raised','s'); openMain(); });
    P.querySelectorAll('[data-accept]').forEach(b=>b.onclick=async()=>{ if(!window.confirm('Accept this extra charge? It will not be disputed.')) return; await logEv(b.getAttribute('data-order'),'shipmozo_discrepancy_accepted',{awb:b.getAttribute('data-accept')}); openMain(); });
    // ── import from Shipmozo export ──
    const impOut=$('szd-imp-out');
    function showImport(rows){
      if(!window.SZImport){ impOut.innerHTML='<div style="color:#b3261e">Import helper did not load — refresh the page.</div>'; return; }
      const ex=SZImport.extractCharges(rows);
      if(ex.error){ impOut.innerHTML='<div style="color:#b3261e">'+esc(ex.error)+'</div>'; return; }
      const cl=SZImport.classify(ex.charges,book,disc);
      const dlOf=c=>{ const on=c.appliedOn||todayStr(); return daysLeft(on); };
      const row=(c,kind,ix)=>{ const n=dlOf(c); const expired=n<0; return '<tr><td style="'+css+'"><input type="checkbox" data-imp="'+kind+'" data-ix="'+ix+'" '+(expired?'':'checked')+(expired?' disabled':'')+'></td><td style="'+css+'"><b>'+esc(c.awb)+'</b><br>'+esc(c.orderId||c.orderRef||'')+'</td><td style="'+css+'">'+(c.billedWeightKg!=null?esc(c.billedWeightKg)+' kg':'?')+'</td><td style="'+css+'">'+(c.extraAmount!=null?inr(c.extraAmount):'?')+'</td><td style="'+css+'">'+(c.appliedOn?esc(c.appliedOn):'<span style="color:#b3261e">date not found &mdash; counted from today</span>')+'<br>'+(expired?'<b style="color:#b3261e">expired</b>':'<b style="color:'+(n<=2?'#b3261e':'#1b7a3d')+'">'+n+' day'+(n==1?'':'s')+' left</b>')+'</td></tr>'; };
      const th='<tr style="background:#f3f3f3"><th style="'+css+'"></th><th style="'+css+'">AWB / order</th><th style="'+css+'">Billed</th><th style="'+css+'">Extra</th><th style="'+css+'">Charged / deadline</th></tr>';
      let h='<div style="font-size:11px;margin-bottom:4px">Read '+ex.charges.length+' line(s): <b>'+cl.fresh.length+'</b> new from this WMS, <b>'+cl.foreign.length+'</b> booked outside this WMS, '+cl.known.length+' already tracked'+(cl.incomplete.length?', <span style="color:#b3261e">'+cl.incomplete.length+' missing weight/amount (not imported: '+cl.incomplete.slice(0,5).map(c=>esc(c.awb)).join(', ')+')</span>':'')+(ex.skipped?', <span style="color:#b3261e">'+ex.skipped+' row(s) with an unreadable AWB skipped (in Excel, format the AWB column as Text)</span>':'')+'.</div>';
      if(cl.fresh.length) h+='<div style="font-weight:600;font-size:11px">New extra charges</div><div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">'+th+cl.fresh.map((c,i)=>row(c,'fresh',i)).join('')+'</table></div>';
      if(cl.foreign.length) h+='<div style="font-weight:600;font-size:11px;margin-top:6px">Booked directly on Shipmozo (no photos in this WMS &mdash; dispute from the Shipmozo page)</div><div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse">'+th+cl.foreign.map((c,i)=>row(c,'foreign',i)).join('')+'</table></div>';
      if(cl.fresh.length||cl.foreign.length) h+='<button type="button" class="btn-primary" id="szd-imp-go" style="margin-top:6px">Start 7-day clocks for ticked rows</button>';
      else h+='<div style="color:#777;font-size:11px">Nothing new to add.</div>';
      impOut.innerHTML=h;
      const go=$('szd-imp-go'); if(!go) return;
      let busy=false;
      go.onclick=async()=>{
        if(busy) return; busy=true; go.disabled=true; go.textContent='Saving…';
        try{
          const all=[].concat(cl.fresh.map(c=>[c,'fresh']),cl.foreign.map(c=>[c,'foreign']));
          // re-check the database right now so two people importing the same file cannot create duplicates
          let have={}; try{ have=analyse(await loadShipmozoEvents(['shipmozo_discrepancy'])).disc; }catch(e){}
          const sent=[];
          for(const [c,kind] of all){
            const cb=impOut.querySelector('input[data-imp="'+kind+'"][data-ix="'+(kind==='fresh'?cl.fresh:cl.foreign).indexOf(c)+'"]'); if(!cb||!cb.checked||have[c.awb]) continue;
            const on=c.appliedOn||todayStr();
            const detail={awb:c.awb,billedWeightKg:c.billedWeightKg,extraAmount:c.extraAmount==null?0:c.extraAmount,appliedOn:on,deadline:deadlineOf(on).toISOString(),source:'import'};
            if(kind==='foreign'){ detail.external=true; detail.orderRef=c.orderRef||''; }
            await logEv(kind==='foreign'?'DIRECT-'+c.awb:c.orderId,'shipmozo_discrepancy',detail); sent.push(c.awb);
          }
          // logOrderEvent swallows database errors, so confirm what was really saved
          let saved=0; try{ const now=analyse(await loadShipmozoEvents(['shipmozo_discrepancy'])).disc; saved=sent.filter(a=>now[a]).length; }catch(e){ saved=sent.length; }
          if(saved<sent.length) toastMsg('Only '+saved+' of '+sent.length+' were saved — you may not have permission, or the connection failed. Nothing was lost: try again.');
          else toastMsg(sent.length?('Started '+saved+' dispute clock'+(saved==1?'':'s')):'Nothing new to save','s');
        }catch(err){ toastMsg('Import failed: '+(err.message||err)); }
        busy=false; refreshBadge(); openMain();
      };
    }
    async function readFileRows(f){
      const name=(f.name||'').toLowerCase();
      if(/\.xlsx?$/.test(name)){
        await new Promise((res,rej)=>{ try{ if(window.XLSX) return res(); if(typeof loadXLSXLib==='function') loadXLSXLib(res); else rej(new Error('Excel reader not available — save the file as CSV and try again')); }catch(e){ rej(e); } });
        const wb=XLSX.read(await f.arrayBuffer(),{type:'array',cellDates:true}); const ws=wb.Sheets[wb.SheetNames[0]];
        return XLSX.utils.sheet_to_json(ws,{header:1,raw:true,defval:''}); // raw: dates stay real dates (no US m/d/yy guessing)
      }
      return SZImport.parseDelimited(await f.text());
    }
    $('szd-imp-file').onchange=async e=>{ const f=e.target.files&&e.target.files[0]; if(!f) return; try{ showImport(await readFileRows(f)); }catch(err){ impOut.innerHTML='<div style="color:#b3261e">Could not read the file: '+esc(err.message||err)+'</div>'; } };
    $('szd-imp-paste').onclick=()=>{ const b=$('szd-imp-box'); b.style.display=b.style.display==='none'?'block':'none'; };
    $('szd-imp-read').onclick=()=>{ try{ showImport(SZImport.parseDelimited($('szd-imp-text').value||'')); }catch(err){ impOut.innerHTML='<div style="color:#b3261e">'+esc(err.message||err)+'</div>'; } };
    $('szd-log').onclick=async()=>{
      const awb=($('szd-awb').value||'').trim(), bw=parseFloat($('szd-bw').value), amt=parseFloat($('szd-amt').value), on=$('szd-date').value;
      const msg=$('szd-msg'); const bad=t=>{ msg.style.color='#b3261e'; msg.textContent=t; };
      const b=Object.values(book).find(x=>x.awb===awb);
      if(!awb||!b) return bad('That AWB is not a Shipmozo booking made from this WMS.');
      if(!(bw>0)||!(amt>=0)||!on) return bad('Enter the billed weight, the extra amount and the date.');
      if(disc[awb]&&disc[awb].status==='open') return bad('This AWB already has an open charge.');
      await logEv(b.orderId,'shipmozo_discrepancy',{awb,billedWeightKg:bw,extraAmount:amt,appliedOn:on,deadline:deadlineOf(on).toISOString()});
      toastMsg('Logged — dispute deadline '+deadlineOf(on).toLocaleDateString('en-IN'),'s'); openMain();
    };
  }

  // ── Dispute pack ────────────────────────────────────────────────────
  async function openPack(orderId){
    const P=panel(); P.innerHTML='<div style="padding:20px;text-align:center">Building dispute pack…</div>';
    let evs=[]; try{ evs=(typeof loadOrderEvents==='function')?await loadOrderEvents(orderId):[]; }catch(e){}
    let booked=null, disc=null, raised=null;
    evs.forEach(e=>{ const d=dj(e.detail);
      if(e.event_type==='shipmozo_booked') { booked=Object.assign({at:e.created_at,actor:e.actor},d); disc=null; raised=null; }
      else if(e.event_type==='shipmozo_cancelled') booked=null;
      else if(e.event_type==='shipmozo_discrepancy') disc=Object.assign({},d);
      else if(e.event_type==='shipmozo_dispute_raised') raised=d;
    });
    let hist=null; try{ const h=await supa.from('history').select('id,type,box_l,box_w,box_h,actual_weight,vol_weight,chargeable_weight,dispatch_weight,packer,pack_end_ts,ts,awb,dispatched_at').eq('order_id',orderId).in('type',['packed','dispatched']); hist=h.data||[]; }catch(e){ hist=[]; }
    const packed=hist.find(h=>h.type==='packed')||hist[0]||{};
    const photos=await fetchPhotos(orderId);
    const got=k=>photos.filter(p=>p.kind===k);
    const scaleP=got('scale')[0]||got('scale_late')[0];
    const L=packed.box_l, W=packed.box_w, H=packed.box_h;
    const sent=booked&&booked.sent;
    const vol=(sent&&sent.l&&sent.w&&sent.h)?+((sent.l*sent.w*sent.h)/5000).toFixed(2):(L&&W&&H?+((L*W*H)/5000).toFixed(2):null);
    const awb=booked?booked.awb:(packed.awb||'');
    const check=[['Parcel with label & AWB visible',got('label_awb').length>0],['Tape measuring length',got('tape_length').length>0],['Tape measuring breadth',got('tape_breadth').length>0],['Tape measuring height',got('tape_height').length>0],['Dead weight on weighing scale',!!scaleP]];
    const allOk=check.every(c=>c[1]);
    const row=(a,b)=>'<tr><td style="'+css+';width:200px;color:#555">'+a+'</td><td style="'+css+'">'+b+'</td></tr>';
    const when=photos.filter(p=>p.kind!=='scale').map(p=>p.taken_at).sort();
    const summary=
      'Weight dispute — AWB '+awb+' / Order '+orderId+'\n'+
      'Courier: '+(booked&&booked.courier||'—')+' · Shipmozo order: '+(booked&&booked.shipmozoOrderId||'—')+' · Booked: '+fmtTs(booked&&booked.at)+'\n'+
      'Declared to Shipmozo: '+(sent?sent.weight_kg+' kg, '+sent.l+' × '+sent.w+' × '+sent.h+' cm':'—')+(vol!=null?' (volumetric '+vol+' kg at ÷5000)':'')+'\n'+
      (disc?'Billed: '+disc.billedWeightKg+' kg — extra charge '+inr(disc.extraAmount)+' applied '+disc.appliedOn+'\n':'')+
      'Evidence attached: parcel photo with label & AWB'+(got('label_awb')[0]?' ('+fmtTs(got('label_awb')[0].taken_at)+')':' (MISSING)')+'; tape-measure photos for length, breadth and height'+(TAPE.every(k=>got(k).length)?'':' (INCOMPLETE)')+'; dead weight on weighing scale'+(scaleP?' ('+fmtTs(scaleP.taken_at)+', packed by '+(scaleP.actor||'—')+')':' (MISSING)')+'.\n'+
      'Request: please re-check and revert the charged weight to '+(sent?sent.weight_kg+' kg':'the declared weight')+' and refund the extra charge'+(disc?' of '+inr(disc.extraAmount):'')+'.';
    const deadKg=(packed.actual_weight!=null&&packed.actual_weight!=='')?packed.actual_weight:(sent?sent.weight_kg:'?');
    const shortTxt=(window.SZImport?SZImport.shortComment({deadKg:deadKg,l:sent?sent.l:L,w:sent?sent.w:W,h:sent?sent.h:H,volKg:vol,billedKg:disc?disc.billedWeightKg:'(see Shipmozo)',extra:disc?disc.extraAmount:null}):summary).slice(0,500);
    const dlTxt=disc?(function(){ const n=daysLeft(disc.appliedOn); return n<0?'<b style="color:#b3261e">Dispute window EXPIRED</b>':'<b style="color:'+(n<=2?'#b3261e':'#1b7a3d')+'">'+n+' day(s) left to dispute</b> (charged '+esc(disc.appliedOn)+')'; })():'<span style="color:#777">No extra charge logged for this AWB</span>';
    P.innerHTML=
      '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><div style="font-size:15px;font-weight:700"><i class="ti ti-folder-check"></i> Dispute pack — '+esc(orderId)+'</div><div><button type="button" class="btn-sm" id="szp-back">← Disputes</button> <button type="button" class="btn-sm" id="szd-close">Close</button></div></div>'+
      (booked?'':'<div style="background:#fff4e5;padding:6px 8px;border-radius:6px;margin-bottom:8px">No Shipmozo booking is recorded for this order — only the packing data below is available.</div>')+
      '<div style="margin-bottom:8px">'+dlTxt+(raised?' · dispute raised'+(raised.ticket?' (ticket '+esc(raised.ticket)+')':''):'')+'</div>'+
      '<div style="padding:6px 8px;border-radius:6px;margin-bottom:8px;background:'+(allOk?'#e8f5e9':'#fdecea')+'">'+(allOk?'<b>All 3 images Shipmozo asks for are on file ✓</b>':'<b>Missing evidence — Shipmozo may reject the dispute.</b> You can add photos below; they will be stamped with today\'s real time.')+
        '<div style="margin-top:4px">'+check.map(c=>'<span style="display:inline-block;margin-right:12px">'+(c[1]?'✓':'✗')+' '+esc(c[0])+'</span>').join('')+'</div></div>'+
      '<table style="width:100%;border-collapse:collapse">'+
        row('AWB / courier','<b>'+esc(awb||'—')+'</b> · '+esc(booked&&booked.courier||'—'))+
        row('Quoted freight',booked&&booked.charge!=null?inr(booked.charge)+' (incl. GST)':'—')+
        row('Packed by / when',esc(packed.packer||'—')+' · '+fmtTs(packed.pack_end_ts||packed.ts))+
        row('Packed: box &amp; dead weight',(L?esc(L)+' × '+esc(W)+' × '+esc(H)+' cm':'—')+' · actual '+(packed.actual_weight!=null?esc(packed.actual_weight)+' kg':'—')+' · volumetric '+(packed.vol_weight!=null?esc(packed.vol_weight)+' kg':'—'))+
        row('Sent to Shipmozo',sent?esc(sent.weight_kg)+' kg ('+esc(sent.weight_g)+' g) · '+esc(sent.l)+' × '+esc(sent.w)+' × '+esc(sent.h)+' cm'+(vol!=null?' · volumetric '+vol+' kg (÷5000)':'')+(booked.changedFromPacked?' <b style="color:#b3261e">· differs from packed figures</b>':''):'<span style="color:#777">not recorded (booked before this feature)</span>')+
        (disc?row('Courier billed',esc(disc.billedWeightKg)+' kg · extra '+inr(disc.extraAmount)):'')+
      '</table>'+
      '<div style="font-weight:600;margin:12px 0 6px">Photos</div>'+
      '<div id="szp-photos" style="display:flex;flex-wrap:wrap;gap:8px">'+(photos.length?photos.map((p,i)=>'<figure style="margin:0;width:150px"><img data-big="'+i+'" src="'+p.photo+'" style="width:150px;height:110px;object-fit:cover;border-radius:6px;border:0.5px solid #ccc;cursor:zoom-in"><figcaption style="font-size:10px;color:#555">'+esc(LABEL[p.kind]||p.kind)+'<br>'+fmtTs(p.taken_at)+'<br>'+esc(p.actor||'')+'</figcaption></figure>').join(''):'<span style="color:#777">No photos on file.</span>')+'</div>'+
      '<div style="font-weight:600;margin:12px 0 4px">Add missing photos</div><div id="szp-slots"></div>'+
      '<div style="font-weight:600;margin:12px 0 4px">Summary to paste into the Shipmozo dispute</div>'+
      '<textarea id="szp-sum" readonly rows="8" style="width:100%;font-size:11px">'+esc(summary)+'</textarea>'+
      '<div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap"><button type="button" class="btn-primary" id="szp-copy"><i class="ti ti-copy"></i>Copy summary</button><button type="button" class="btn-sm" id="szp-dl"><i class="ti ti-download"></i>Download all photos</button></div>'+
      '<div style="font-weight:600;margin:14px 0 4px">Quick dispute on Shipmozo (500-character comment + the 4 images it asks for)</div>'+
      '<textarea id="szp-short" readonly rows="4" style="width:100%;font-size:11px">'+esc(shortTxt)+'</textarea>'+
      '<div style="font-size:10px;color:#777">'+shortTxt.length+' / 500 characters</div>'+
      '<div style="display:flex;gap:8px;margin-top:6px;flex-wrap:wrap"><button type="button" class="btn-primary" id="szp-copy-short"><i class="ti ti-copy"></i>Copy comment</button><button type="button" class="btn-sm" id="szp-dl4"><i class="ti ti-download"></i>Download the 4 images</button><a class="btn-sm" href="https://panel.shipmozo.com/tools/weight-discrepancy" target="_blank" rel="noopener" style="text-decoration:none"><i class="ti ti-external-link"></i>Open Shipmozo</a></div>';
    $('szd-close').onclick=closePanel; $('szp-back').onclick=openMain;
    const slots=$('szp-slots'); const c=evCache[orderId]||{kinds:{},scale:got('scale').length>0};
    slots.innerHTML=slotsHtml(orderId,c); wireSlots(slots,orderId,()=>awb||null,()=>openPack(orderId)); fetchEvidence(orderId).then(cc=>{ slots.innerHTML=slotsHtml(orderId,cc); wireSlots(slots,orderId,()=>awb||null,()=>openPack(orderId)); });
    P.querySelectorAll('[data-big]').forEach(im=>im.onclick=()=>{ const w=window.open(); if(w){ w.document.write('<img src="'+photos[+im.getAttribute('data-big')].photo+'" style="max-width:100%">'); } });
    $('szp-copy').onclick=async()=>{ try{ await navigator.clipboard.writeText(summary); toastMsg('Summary copied','s'); }catch(e){ $('szp-sum').select(); document.execCommand&&document.execCommand('copy'); toastMsg('Summary selected — press Ctrl+C','s'); } };
    $('szp-copy-short').onclick=async()=>{ try{ await navigator.clipboard.writeText(shortTxt); toastMsg('Comment copied','s'); }catch(e){ $('szp-short').select(); document.execCommand&&document.execCommand('copy'); toastMsg('Comment selected — press Ctrl+C','s'); } };
    $('szp-dl4').onclick=()=>{ const need=['tape_length','tape_breadth','tape_height','label_awb']; const pick=need.map(k=>got(k)[got(k).length-1]).filter(Boolean); if(!pick.length) return toastMsg('No evidence photos for this order'); pick.forEach((ph,i)=>setTimeout(()=>saveAsJpg(ph.photo,(awb||orderId)+'_'+(i+1)+'_'+ph.kind+'.jpg'),i*500)); if(pick.length<4) toastMsg('Only '+pick.length+' of the 4 images exist for this order'); };
    $('szp-dl').onclick=()=>{ if(!photos.length) return toastMsg('No photos to download'); photos.forEach((p,i)=>setTimeout(()=>saveAsJpg(p.photo,(awb||orderId)+'_'+p.kind+'_'+(i+1)+'.jpg'),i*400)); };
  }

  // floating entry button (only for logged-in staff roles)
  function ensureFab(){
    let ok=false; try{ ok=!!currentProfile&&!NO_ROLES.includes(role()); }catch(e){}
    let f=$('szd-fab');
    if(!ok){ if(f) f.remove(); return; }
    if(f) return;
    f=document.createElement('button'); f.type='button'; f.id='szd-fab';
    f.innerHTML='<i class="ti ti-scale"></i>'; f.setAttribute('aria-label','Shipmozo disputes'); f.title='Shipmozo disputes';
    f.style.cssText='position:fixed;right:14px;bottom:14px;z-index:9990;background:#1f2937;color:#fff;border:none;border-radius:50%;width:40px;height:40px;display:flex;align-items:center;justify-content:center;font-size:18px;cursor:pointer;box-shadow:0 2px 8px rgba(0,0,0,.35);opacity:.8';
    f.onclick=openMain; document.body.appendChild(f); refreshBadge();
  }
  // red badge on the button: how many extra charges are waiting, and turns red when a deadline is within 2 days
  async function refreshBadge(){
    const f=$('szd-fab'); if(!f) return;
    try{
      if(document.hidden||typeof supa==='undefined') return;
      const evs=await loadShipmozoEvents(['shipmozo_discrepancy','shipmozo_dispute_raised','shipmozo_discrepancy_accepted'],new Date(Date.now()-45*86400000).toISOString()); // only the last 45 days matter (7-day window)
      const open=Object.values(analyse(evs).disc).filter(d=>d.status==='open'&&daysLeft(d.appliedOn)>=0);
      const urgent=open.some(d=>daysLeft(d.appliedOn)<=2);
      f.innerHTML='<i class="ti ti-scale"></i>'+(open.length?'<span style="position:absolute;top:-4px;right:-4px;background:'+(urgent?'#dc2626':'#d97706')+';color:#fff;border-radius:9px;min-width:18px;height:18px;line-height:18px;text-align:center;font-size:11px;font-weight:700;padding:0 4px">'+open.length+'</span>':''); f.style.opacity=open.length?'1':'.8';
      f.title=open.length?(open.length+' extra charge(s) waiting for a dispute decision'+(urgent?' — a deadline is within 2 days':'')):'No extra charges waiting';
      f.style.outline=urgent?'2px solid #dc2626':'none';
    }catch(e){ /* badge is best-effort */ }
  }

  window.__szEvidence={fetchEvidence,saveEvidence,openMain,openPack,missingBeforeBooking,daysLeft,deadlineOf};
  function start(){ init(); setInterval(refreshBadge,300000); setInterval(ensureFab,3000); setInterval(processRates,400); ensureFab(); }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start); else start();
})();
