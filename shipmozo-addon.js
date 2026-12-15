/* ═══════════════════════════════════════════════════════════════════
   CaratLane WMS add-on — "Ship via Shipmozo" on the Dispatch page
   -------------------------------------------------------------------
   Adds a box to the "Assign courier & AWB" form:
     1) Get Shipmozo rates   → lists couriers with price + delivery date
     2) Book selected courier → Shipmozo creates the shipment, we get the AWB
     3) The Courier and AWB boxes fill in by themselves; the packer then
        presses the normal "Confirm dispatch & assign AWB" button, so every
        existing check (ODA approval, weight, proforma, order status,
        dispatch log) still runs exactly as before.
   All Shipmozo calls go through /api/shipmozo (api/shipmozo.js) — the
   Shipmozo keys never reach the browser.
   Load AFTER oda-returns-addon.js.
   ═══════════════════════════════════════════════════════════════════ */
(function(){
  'use strict';
  const API='https://lqpqsrdxcxefxvobmnjc.supabase.co/functions/v1/hyper-function';
  const NO_ROLES=['viewer','packaging_viewer'];
  let rates=null;          // last rate list for the selected order
  let picked=null;         // chosen courier
  let busy=false;
  const booked={};         // packedId -> booking result (survives re-selecting the order)

  function $(id){ return document.getElementById(id); }
  function _esc(s){ return (typeof esc==='function')?esc(String(s==null?'':s)):String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function _toast(m,t){ try{ toast(m,t||'w'); }catch(e){ console.warn(m); } }
  function _role(){ try{ return (currentProfile&&currentProfile.role)||''; }catch(e){ return ''; } }
  function _me(){ try{ return (currentProfile&&(currentProfile.full_name||currentProfile.email))||'unknown'; }catch(e){ return 'unknown'; } }
  function _packed(){ const id=($('disp-order-select')||{}).value; try{ return history.find(h=>h.id===id)||null; }catch(e){ return null; } }
  function _inr(n){ return '₹'+(Number(n)||0).toLocaleString('en-IN',{maximumFractionDigits:2}); }

  async function call(body){
    const s=await supa.auth.getSession();
    const tok=s&&s.data&&s.data.session&&s.data.session.access_token;
    if(!tok) return {ok:false,error:'Login expired — please log in again'};
    let r;
    try{
      r=await fetch(API,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+tok},body:JSON.stringify(body)});
    }catch(e){ return {ok:false,error:'Could not reach the server — check internet and try again'}; }
    if(r.status===404) return {ok:false,error:'Shipmozo is not set up on the server yet (api/shipmozo is not deployed)'};
    try{ return await r.json(); }catch(e){ return {ok:false,error:'Unreadable reply from the server (HTTP '+r.status+')'}; }
  }

  // ── order → what Shipmozo needs ─────────────────────────────────────
  function skuInfo(sku){ try{ return SKUS.find(s=>s.sku===sku)||null; }catch(e){ return null; } }
  function buildItems(p){
    return (p.items||[]).map(i=>{
      const m=skuInfo(i.sku);
      return {sku:i.sku,qty:i.qty||1,price:(m&&m.price)||0,name:m?[m.sub,m.variant].filter(Boolean).join(' '):i.sku};
    });
  }
  function orderAmount(items){ return items.reduce((a,i)=>a+i.price*i.qty,0); }

  // ── panel ───────────────────────────────────────────────────────────
  function ensurePanel(){
    let box=$('szm-box'); if(box) return box;
    const anchor=$('disp-courier'); if(!anchor) return null;
    const row=anchor.closest('.frow'); if(!row||!row.parentNode) return null;
    box=document.createElement('div'); box.id='szm-box'; box.className='frow';
    box.style.cssText='border:0.5px solid var(--b);border-radius:8px;padding:10px 12px;margin-bottom:12px;background:var(--ibg,#f6f8fb)';
    box.innerHTML=
      '<div class="stitle" style="margin-bottom:6px"><i class="ti ti-truck-delivery"></i> Ship via Shipmozo <span style="font-weight:400;font-size:10px;color:var(--t2)">(optional — or fill Courier &amp; AWB below by hand)</span></div>'+
      '<div id="szm-booked" style="display:none"></div>'+
      '<div id="szm-form">'+
        '<div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-bottom:6px">'+
          '<div><label for="szm-l" style="font-size:10px">Length (cm)</label><input type="number" id="szm-l" min="1" step="0.1"></div>'+
          '<div><label for="szm-w" style="font-size:10px">Width (cm)</label><input type="number" id="szm-w" min="1" step="0.1"></div>'+
          '<div><label for="szm-h" style="font-size:10px">Height (cm)</label><input type="number" id="szm-h" min="1" step="0.1"></div>'+
        '</div>'+
        '<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:6px;margin-bottom:6px">'+
          '<div><label for="szm-city" style="font-size:10px">City (auto if blank)</label><input type="text" id="szm-city" placeholder="auto from pincode"></div>'+
          '<div><label for="szm-state" style="font-size:10px">State (auto if blank)</label><input type="text" id="szm-state" placeholder="auto from pincode"></div>'+
          '<div><label for="szm-ewb" style="font-size:10px">E-way bill (only if asked)</label><input type="text" id="szm-ewb" placeholder="optional"></div>'+
        '</div>'+
        '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">'+
          '<button type="button" class="btn-sm" id="szm-rates-btn"><i class="ti ti-currency-rupee"></i>Get Shipmozo rates</button>'+
          '<span id="szm-msg" style="font-size:10px;color:var(--t2)"></span>'+
        '</div>'+
        '<div id="szm-rates" style="margin-top:8px"></div>'+
        '<button type="button" class="btn-primary" id="szm-book-btn" style="display:none;margin-top:8px;width:100%;justify-content:center"><i class="ti ti-package-export"></i>Book selected courier</button>'+
      '</div>';
    row.parentNode.insertBefore(box,row);
    $('szm-rates-btn').addEventListener('click',getRates);
    $('szm-book-btn').addEventListener('click',book);
    return box;
  }

  function msg(t,kind){
    const m=$('szm-msg'); if(!m) return;
    m.textContent=t||''; m.style.color=kind==='e'?'var(--ct,#b3261e)':(kind==='s'?'var(--st,#1b7a3d)':'var(--t2)');
  }

  function resetPanel(){
    rates=null; picked=null;
    const r=$('szm-rates'); if(r) r.innerHTML='';
    const b=$('szm-book-btn'); if(b) b.style.display='none';
    msg('');
  }

  function fillDims(){
    const p=_packed(); if(!p) return;
    const set=(id,v)=>{ const e=$(id); if(e) e.value=v||''; };
    set('szm-l',p.boxL); set('szm-w',p.boxW); set('szm-h',p.boxH);
    set('szm-city',''); set('szm-state',''); set('szm-ewb','');
  }

  function showBooked(b){
    const el=$('szm-booked'), form=$('szm-form'); if(!el||!form) return;
    if(!b){ el.style.display='none'; el.innerHTML=''; form.style.display='block'; return; }
    form.style.display='none'; el.style.display='block';
    const canCancel=['admin','supervisor'].includes(_role());
    el.innerHTML=
      '<div style="font-size:11px;line-height:1.7">'+
        '<div><b style="color:var(--st,#1b7a3d)"><i class="ti ti-circle-check"></i> Booked with Shipmozo</b></div>'+
        '<div>Courier: <b>'+_esc(b.courier||'—')+'</b> · AWB: <b class="mono">'+_esc(b.awb)+'</b></div>'+
        (b.charge!=null?'<div>Freight: <b>'+_inr(b.charge)+'</b> (incl. GST)'+(b.eta?' · expected '+_esc(b.eta):'')+'</div>':'')+
        (b.pickup&&b.pickup.indexOf('failed')===0?'<div style="color:var(--ct,#b3261e)">Pickup could not be scheduled automatically: '+_esc(b.pickup)+'</div>':'')+
        '<div>Courier and AWB boxes below are filled in — now press <b>Confirm dispatch &amp; assign AWB</b>.</div>'+
      '</div>'+
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">'+
        '<button type="button" class="btn-sm" id="szm-label-btn"><i class="ti ti-printer"></i>Print label</button>'+
        (canCancel?'<button type="button" class="btn-sm" id="szm-cancel-btn" style="color:var(--ct,#b3261e)"><i class="ti ti-x"></i>Cancel Shipmozo booking</button>':'')+
      '</div>';
    $('szm-label-btn').addEventListener('click',()=>openLabel(b));
    const c=$('szm-cancel-btn'); if(c) c.addEventListener('click',()=>cancelBooking(b));
  }

  function applyToForm(b){
    const c=$('disp-courier'), a=$('disp-awb');
    if(c){ c.value='Shipmozo - '+(b.courier||'Courier'); c.dispatchEvent(new Event('input',{bubbles:true})); }
    if(a){ a.value=b.awb; a.dispatchEvent(new Event('input',{bubbles:true})); }
  }

  // ── actions ─────────────────────────────────────────────────────────
  function lane(){
    const p=_packed(); if(!p) return null;
    const pin=(($('disp-pincode')||{}).value||'').trim();
    const kg=parseFloat(($('disp-weight')||{}).value)||0;
    const dims={l:parseFloat(($('szm-l')||{}).value)||0,w:parseFloat(($('szm-w')||{}).value)||0,h:parseFloat(($('szm-h')||{}).value)||0};
    const items=buildItems(p);
    return {p,pin,kg,dims,items,amount:orderAmount(items)};
  }

  async function getRates(){
    if(busy) return;
    const L=lane(); if(!L){ _toast('Pick a packed order first'); return; }
    if(!/^\d{6}$/.test(L.pin)){ msg('Enter a valid 6-digit pincode above first','e'); return; }
    if(!L.kg){ msg('Enter the final weight above first','e'); return; }
    if(!(L.dims.l&&L.dims.w&&L.dims.h)){ msg('Enter the box length, width and height','e'); return; }
    busy=true; msg('Fetching rates…'); $('szm-rates').innerHTML='';
    const r=await call({action:'rates',delivery_pincode:L.pin,weight_g:Math.round(L.kg*1000),dims:L.dims,order_amount:L.amount,order_ref:L.p.orderId});
    busy=false;
    if(!r.ok){ msg(r.error||'Could not get rates','e'); return; }
    if(!r.couriers||!r.couriers.length){ msg('No Shipmozo courier serves '+L.pin+' — use another courier','e'); return; }
    rates=r.couriers; picked=null;
    msg('Pickup from: '+(r.warehouse&&r.warehouse.title||'Shipmozo warehouse')+' ('+(r.warehouse&&r.warehouse.pin||'')+') · cheapest first');
    $('szm-rates').innerHTML=r.couriers.map((c,i)=>
      '<label style="display:flex;gap:8px;align-items:center;padding:6px 8px;border:0.5px solid var(--b);border-radius:6px;margin-bottom:4px;cursor:pointer;font-size:11px;background:#fff">'+
        '<input type="radio" name="szm-pick" value="'+i+'" style="margin:0">'+
        '<span style="flex:1"><b>'+_esc(c.name)+'</b>'+(c.eta?' <span style="color:var(--t2)">· by '+_esc(c.eta)+'</span>':'')+'</span>'+
        '<b>'+_inr(c.total)+'</b></label>').join('');
    $('szm-rates').querySelectorAll('input[name="szm-pick"]').forEach(inp=>inp.addEventListener('change',()=>{
      picked=rates[parseInt(inp.value)]; $('szm-book-btn').style.display='flex';
      $('szm-book-btn').innerHTML='<i class="ti ti-package-export"></i>Book '+_esc(picked.name)+' — '+_inr(picked.total);
    }));
  }

  async function book(){
    if(busy||!picked) return;
    const L=lane(); if(!L) return;
    const name=(($('disp-recip-name')||{}).value||'').trim(), addr=(($('disp-address')||{}).value||'').trim(), phone=(($('disp-phone')||{}).value||'').trim();
    if(!name||!addr||!phone){ msg('Fill recipient name, address and phone above first','e'); return; }
    if(booked[L.p.id]){ _toast('This order already has a Shipmozo booking'); return; }
    if(typeof rateLimit==='function'&&!rateLimit('szbook',4000)){ return; }
    if(!window.confirm('Book '+picked.name+' for '+_inr(picked.total)+'?\n\nThis charges your Shipmozo wallet and creates the AWB.')){ return; }
    busy=true; $('szm-book-btn').disabled=true; msg('Booking with Shipmozo… please wait');
    const r=await call({action:'book',order_ref:L.p.orderId,courier_id:picked.id,pickup_auto:picked.pickup_auto,
      consignee_name:name,address:addr,phone:phone,delivery_pincode:L.pin,city:(($('szm-city')||{}).value||'').trim(),state:(($('szm-state')||{}).value||'').trim(),
      ewaybill:(($('szm-ewb')||{}).value||'').trim(),items:L.items,weight_g:Math.round(L.kg*1000),dims:L.dims,order_amount:L.amount});
    busy=false; const bb=$('szm-book-btn'); if(bb) bb.disabled=false;
    if(!r.ok){
      msg(r.error||'Booking failed','e');
      if(r.needEwaybill) _toast('Shipmozo wants a GST e-way bill number for this value — type it in the E-way bill box and book again');
      if(r.shipmozo_order_id) logEvent(L.p.orderId,'shipmozo_booking_incomplete',{shipmozoOrderId:r.shipmozo_order_id,step:r.step,error:r.error});
      return;
    }
    const b={awb:r.awb,courier:r.courier||picked.name,shipmozoOrderId:r.shipmozo_order_id,charge:picked.total,eta:picked.eta,pickup:r.pickup,label:r.label,packedId:L.p.id,orderId:L.p.orderId};
    booked[L.p.id]=b;
    logEvent(L.p.orderId,'shipmozo_booked',{awb:b.awb,courier:b.courier,shipmozoOrderId:b.shipmozoOrderId,charge:b.charge,pickup:b.pickup,label:b.label,pincode:L.pin});
    applyToForm(b); showBooked(b);
    _toast('Shipmozo booked · AWB '+b.awb+' — now confirm the dispatch','s');
  }

  async function openLabel(b){
    if(b.label){ window.open(b.label,'_blank','noopener'); return; }
    const r=await call({action:'label',awb:b.awb});
    if(r.ok&&r.label){ b.label=r.label; window.open(r.label,'_blank','noopener'); } else _toast(r.error||'Label not available yet');
  }

  async function cancelBooking(b){
    if(!window.confirm('Cancel the Shipmozo booking for AWB '+b.awb+'?\n\nThe AWB will stop working. Use only if the parcel was NOT handed over.')) return;
    const r=await call({action:'cancel',shipmozo_order_id:b.shipmozoOrderId,awb:b.awb});
    if(!r.ok){ _toast(r.error||'Could not cancel'); return; }
    logEvent(b.orderId,'shipmozo_cancelled',{awb:b.awb,shipmozoOrderId:b.shipmozoOrderId});
    delete booked[b.packedId]; showBooked(null); resetPanel();
    if(($('disp-awb')||{}).value===b.awb) $('disp-awb').value='';
    if((($('disp-courier')||{}).value||'').indexOf('Shipmozo')===0) $('disp-courier').value='';
    _toast('Shipmozo booking cancelled','s');
  }

  function logEvent(orderId,type,detail){
    try{ if(typeof logOrderEvent==='function') logOrderEvent(orderId,type,_me(),detail); }catch(e){}
  }

  // After a refresh the in-memory booking is gone — rebuild it from the event
  // trail so the same order cannot be booked (and charged) twice by accident.
  async function restoreFromEvents(p){
    if(!p||booked[p.id]||typeof loadOrderEvents!=='function') return;
    const ev=await loadOrderEvents(p.orderId);
    let last=null;
    for(const e of ev){
      if(e.event_type==='shipmozo_booked') last=e;
      else if(e.event_type==='shipmozo_cancelled'||e.event_type==='dispatch_confirmed') last=null;
    }
    if(!last) return;
    const d=(typeof last.detail==='string')?JSON.parse(last.detail):(last.detail||{});
    if(!d.awb) return;
    if((($('disp-order-select')||{}).value)!==p.id) return;
    const b={awb:d.awb,courier:d.courier,shipmozoOrderId:d.shipmozoOrderId,charge:d.charge,pickup:d.pickup,label:d.label,packedId:p.id,orderId:p.orderId};
    booked[p.id]=b; applyToForm(b); showBooked(b);
  }

  // ── hook into the Dispatch page ─────────────────────────────────────
  function wrap(name,make){
    const orig=window[name];
    if(typeof orig!=='function'||orig.__szWrapped) return;
    const w=make(orig); w.__szWrapped=true; window[name]=w;
  }
  function init(){
    wrap('loadDispatchOrder',orig=>function(){
      const r=orig.apply(this,arguments);
      try{
        if(NO_ROLES.includes(_role())) return r;
        const p=_packed();
        if(!p||!ensurePanel()) return r;
        resetPanel(); fillDims();
        const b=booked[p.id];
        if(b){ showBooked(b); applyToForm(b); } else { showBooked(null); restoreFromEvents(p); }
      }catch(e){ console.warn('Shipmozo panel:',e); }
      return r;
    });
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
})();
