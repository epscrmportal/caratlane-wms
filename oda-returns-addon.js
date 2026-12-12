/* ═══════════════════════════════════════════════════════════════════
   CaratLane WMS add-on (7 Dec 2026)
   1) ODA approval gate on the Dispatch page
      - Packed orders whose pincode can only be reached as ODA are
        highlighted and listed in a banner at the top of Dispatch.
      - Such an order can't be scanned out (Proforma Invoice), can't take
        an AWB scan and can't be confirmed manually until a supervisor or
        admin clicks "Approve ODA" (after CaratLane's approval).
      - Picking Gati/Movin by hand on a pincode that is ODA for that
        courier also needs the approval, even if another courier was
        non-ODA there.
      - Approvals live in the oda_approvals table
        (caratlane-oda-approvals.sql). Only admin/supervisor can write it.
   2) Returns: "Date received" field (saved on the record and in the log);
      Original Order ID and AWB are saved too. Grade A items are put back
      into the bin that already holds the most of the same SKU (or the
      SKU's assigned bin if it has no stock), stock qty is updated, and
      the supervisor gets a put-away list saying which shelf to keep each
      item on. Grade B/C stay out of sellable stock (SOP §4.3).
   4) Items not dispatched (out of stock at pick, or short in the box) are
      shown on dispatch cards, the dispatch Print note and the Proforma.
   5) Pick screen: if a Monte Carlo unisex sweater size is out of stock, the
      picker can swap the line to the grey Male/Female sweater of that size.
   3) GRN documents panel on Inventory (GRN register CSV + any GRN as
      PDF) so the CaratLane view-only login can download GRNs.
   ═══════════════════════════════════════════════════════════════════ */
(function(){
  'use strict';
  const ODA_RATE=750, ODA_RATE_HILL=1200;   // ₹ — J&K (18/19xxxx) and Arunachal (790–792xxx) = 1200
  const APPROVER_ROLES=['admin','supervisor'];
  let odaApprovals={};          // order_id -> row
  let odaState='idle';          // idle | loading | ok | missing | error
  let odaLoadedAt=0, odaLoading=null;

  function _role(){ try{ return (currentProfile&&currentProfile.role)||''; }catch(e){ return ''; } }
  function _me(){ try{ return (currentProfile&&(currentProfile.full_name||currentProfile.email))||'unknown'; }catch(e){ return 'unknown'; } }
  function _canApprove(){ return APPROVER_ROLES.includes(_role()); }
  function _esc(s){ return (typeof esc==='function')?esc(String(s==null?'':s)):String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function _toast(m,t){ try{ toast(m,t||'w'); }catch(e){ console.warn(m); } }
  function _sound(k){ try{ dispatchScanSound(k); }catch(e){} }
  function _isHill(pin){ return /^(18|19)/.test(pin)||/^79[0-2]/.test(pin); }
  function _orderById(id){ try{ return orders.find(o=>o.id===id)||null; }catch(e){ return null; } }
  function _packedById(id){ try{ return history.find(h=>h.id===id)||null; }catch(e){ return null; } }

  // ── ODA rule ────────────────────────────────────────────────────────
  // needs approval when the pincode has NO non-ODA courier option
  // (Shree Maruti ✓ / Gati DIRECT / Movin Serviceable) but Gati or Movin
  // can deliver it as ODA. If a courier is given and it is Gati/Movin and
  // that courier is ODA for this pincode, approval is needed regardless.
  function odaCheck(pin,courier){
    if(typeof svcInfo!=='function') return {needs:false,known:false};
    const i=svcInfo(pin);
    if(!i) return {needs:false,known:false};
    const g=i.gati, m=i.movin, s=i.sm;
    const nonOda=(s.ok===true)||(g.ok&&!g.oda)||(m.ok&&!m.oda);
    const odaOpts=[g.ok&&g.oda?g.txt:null, m.ok&&m.oda?m.txt:null].filter(Boolean);
    let needs=!nonOda && odaOpts.length>0, hint=odaOpts.join(' / ');
    const c=String(courier||'').toLowerCase();
    if(c){
      if(/gati/.test(c) && g.ok && g.oda){ needs=true; hint=g.txt; }
      else if(/movin/.test(c) && m.ok && m.oda){ needs=true; hint=m.txt; }
      else if(/gati/.test(c) && g.ok && !g.oda){ needs=false; }
      else if(/movin/.test(c) && m.ok && !m.oda){ needs=false; }
      else if(/maruti|\bsm\b/.test(c) && s.ok===true){ needs=false; }
    }
    return {needs, known:true, pin:i.pin, hint, charge:_isHill(i.pin)?ODA_RATE_HILL:ODA_RATE};
  }

  // ── Approvals store ─────────────────────────────────────────────────
  async function loadOdaApprovals(force){
    if(!force && odaState==='ok' && Date.now()-odaLoadedAt<20000) return odaApprovals;
    if(odaLoading) return odaLoading;
    odaLoading=(async()=>{
      odaState='loading';
      try{
        const {data,error}=await supa.from('oda_approvals').select('*');
        if(error) throw error;
        const m={}; (data||[]).forEach(r=>{ m[r.order_id]=r; });
        odaApprovals=m; odaState='ok'; odaLoadedAt=Date.now();
      }catch(e){
        const msg=String((e&&(e.message||e.code))||e);
        odaState=/does not exist|42P01|schema cache|Could not find the table/i.test(msg)?'missing':'error';
        if(odaState==='missing') odaApprovals={};
        console.warn('oda_approvals load failed:',msg);
      }finally{ odaLoading=null; }
      return odaApprovals;
    })();
    return odaLoading;
  }

  // Returns null when OK to dispatch, else a message explaining the block.
  async function odaBlockReason(orderId,pin,courier){
    try{ if(typeof loadServiceability==='function') await loadServiceability(); }catch(e){}
    const c=odaCheck(pin,courier);
    if(!c.needs) return null;
    await loadOdaApprovals(true);
    if(odaApprovals[orderId]) return null;
    if(odaState==='missing') return `Order ${orderId} is ODA (${c.hint}) — ODA approvals aren't set up yet. Ask the admin to run caratlane-oda-approvals.sql in Supabase.`;
    if(odaState==='error') return `Order ${orderId} is ODA (${c.hint}) — couldn't check the ODA approval (connection issue). Try again.`;
    return `Order ${orderId} is ODA (${c.hint}, ₹${c.charge}) — waiting for CaratLane approval. A supervisor must click "Approve ODA" on the Dispatch page before it can be dispatched.`;
  }
  window.odaCheck=odaCheck; window.odaBlockReason=odaBlockReason; window.loadOdaApprovals=loadOdaApprovals;

  async function approveOda(orderId){
    if(!_canApprove()){ _toast('Only a supervisor or admin can approve ODA orders','w'); return; }
    const ord=_orderById(orderId);
    const c=odaCheck(ord&&ord.pincode);
    const ref=await uxPrompt(`Approve ODA dispatch for order ${orderId}${c.pin?` (pincode ${c.pin}${c.hint?', '+c.hint:''}, ODA charge ₹${c.charge})`:''}.\n\nOnly approve after CaratLane has confirmed. Enter the approval reference (e.g. "Gulam mail 7 Dec").`,{title:'Approve ODA',confirmText:'Approve ODA',placeholder:'CaratLane approval reference',required:true});
    if(ref==null) return;
    const row={order_id:orderId,pincode:c.pin||(ord&&ord.pincode)||null,courier_hint:c.hint||null,charge:c.charge||null,reference:String(ref).trim(),approved_by:_me(),approved_at:new Date().toISOString()};
    try{
      const {error}=await supa.from('oda_approvals').upsert(row,{onConflict:'order_id'});
      if(error) throw error;
      odaApprovals[orderId]=row;
      try{ logAudit('ODA_APPROVED','orders',orderId,null,row); }catch(e){}
      try{ logOrderEvent(orderId,'oda_approved',_me(),{reference:row.reference,charge:row.charge}); }catch(e){}
      _toast(`ODA approved for ${orderId} — it can now be dispatched`,'s');
    }catch(e){
      const msg=String((e&&e.message)||e);
      if(/does not exist|42P01|schema cache|Could not find the table/i.test(msg)) _toast('ODA approvals table missing — run caratlane-oda-approvals.sql in Supabase first','w');
      else if(/row-level security|permission|policy/i.test(msg)) _toast('Not allowed — only supervisor/admin logins can approve ODA','w');
      else _toast('Could not save ODA approval: '+msg,'w');
      return;
    }
    refreshOdaUi();
  }
  async function revokeOda(orderId){
    if(!_canApprove()){ _toast('Only a supervisor or admin can change ODA approvals','w'); return; }
    if(!(await uxConfirm(`Remove the ODA approval for ${orderId}? It will be blocked from dispatch again until re-approved.`,{title:'Remove ODA approval',confirmText:'Remove approval',danger:true}))) return;
    try{
      const {error}=await supa.from('oda_approvals').delete().eq('order_id',orderId);
      if(error) throw error;
      const old=odaApprovals[orderId]; delete odaApprovals[orderId];
      try{ logAudit('ODA_APPROVAL_REMOVED','orders',orderId,old||null,null); }catch(e){}
      try{ logOrderEvent(orderId,'oda_approval_removed',_me(),{}); }catch(e){}
      _toast(`ODA approval removed for ${orderId}`,'w');
    }catch(e){ _toast('Could not remove approval: '+((e&&e.message)||e),'w'); return; }
    refreshOdaUi();
  }
  window.approveOda=approveOda; window.revokeOda=revokeOda;

  // ── UI ──────────────────────────────────────────────────────────────
  function injectCss(){
    if(document.getElementById('oda-addon-css')) return;
    const st=document.createElement('style'); st.id='oda-addon-css';
    st.textContent=`
      .oda-entry{border-left:4px solid #e8a400!important;background:#fff8e1!important}
      .oda-entry.oda-ok{border-left-color:#2e7d32!important;background:#f1f8e9!important}
      .oda-tag{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px;font-size:10px;line-height:1.4}
      .oda-pill{display:inline-block;padding:2px 7px;border-radius:4px;font-weight:700;font-size:10px}
      .oda-pill.wait{background:#e8a400;color:#fff}
      .oda-pill.ok{background:#2e7d32;color:#fff}
      .oda-btn{padding:4px 9px;border-radius:5px;border:1px solid #2e7d32;background:#2e7d32;color:#fff;cursor:pointer;font-size:10px;font-weight:600}
      .oda-btn.ghost{background:transparent;color:#8a6d00;border-color:#c9a227}
      #oda-banner{margin-bottom:10px}
      #oda-banner .oda-box{background:#fff3cd;border:1px solid #e8a400;border-radius:8px;padding:9px 12px;font-size:11px;color:#6b5200;line-height:1.6}
      #oda-banner a{color:#6b5200;font-weight:700;text-decoration:underline;cursor:pointer;margin-right:6px}
      #oda-detail-note{margin:8px 0;padding:8px 10px;border-radius:6px;font-size:11px;line-height:1.5}
      #oda-detail-note.wait{background:#fff3cd;border:1px solid #e8a400;color:#6b5200}
      #oda-detail-note.ok{background:#e8f5e9;border:1px solid #2e7d32;color:#1b5e20}
      #inv-grn-panel{margin-bottom:14px}
      #inv-grn-panel summary{list-style:none}
      .grn-dl-btn{padding:6px 11px;border-radius:6px;border:1px solid var(--b);background:var(--s2);color:var(--t);cursor:pointer;font-size:11px;font-weight:600;white-space:nowrap}
      .grn-dl-btn:hover{border-color:var(--gold)}
      .nd-box{margin:6px 0;padding:6px 9px;border-radius:6px;background:#fdecea;border:1px solid #e57373;color:#8e1c12;font-size:11px;line-height:1.5}
      .nd-box .nd-why{color:#a0473d;font-size:10px}
      #rt-log .rt-recv{display:inline-block;margin-top:3px;font-size:10px;color:var(--t2)}
      .rt-plan{margin:0 0 10px;border:1px solid var(--b);border-radius:8px;padding:8px 10px;font-size:11px;background:var(--s2)}
      .rt-plan-h{font-weight:700;margin-bottom:5px}
      .rt-plan-row{padding:3px 0;line-height:1.5}
      .rt-plan-row.a b{color:#2e6b1f}
      .rt-plan-row.bad b{color:#a33}
      .rt-plan-row.hold b{color:#8a6d00}
      .rt-plan-sub{font-size:10px;color:var(--t2)}
      .rt-pa{max-width:640px!important;width:94vw}
      .rt-pa table{width:100%;font-size:12px}
      .rt-pa tr.hold td{color:#8a6d00}
    `;
    document.head.appendChild(st);
  }
  function _awaitingPacked(){
    try{ return history.filter(h=>h.type==='packed'); }catch(e){ return []; }
  }
  function tagHtml(orderId,c){
    const ap=odaApprovals[orderId];
    if(ap){
      return `<div class="oda-tag" onclick="event.stopPropagation()"><span class="oda-pill ok">ODA approved</span><span>by ${_esc(ap.approved_by)} · ${_esc(new Date(ap.approved_at).toLocaleDateString('en-IN',{day:'2-digit',month:'short'}))}${ap.reference?' · '+_esc(ap.reference):''}</span>${_canApprove()?`<button class="oda-btn ghost" onclick="event.stopPropagation();revokeOda('${_esc(orderId)}')">Remove</button>`:''}</div>`;
    }
    return `<div class="oda-tag" onclick="event.stopPropagation()"><span class="oda-pill wait">ODA — needs CaratLane approval</span><span>${_esc(c.hint)} · ₹${c.charge}</span>${_canApprove()?`<button class="oda-btn" onclick="event.stopPropagation();approveOda('${_esc(orderId)}')"><i class="ti ti-check"></i> Approve ODA</button>`:'<span style="color:#8a6d00">Supervisor must approve before dispatch</span>'}</div>`;
  }
  function decoratePackedList(){
    const list=document.getElementById('dispatch-packed-list'); if(!list) return;
    list.querySelectorAll('.hist-entry').forEach(entry=>{
      const idEl=entry.querySelector('.hist-id'); if(!idEl) return;
      const p=_packedById(idEl.textContent.trim()); if(!p) return;
      const ord=_orderById(p.orderId);
      const c=odaCheck(ord&&ord.pincode);
      entry.classList.remove('oda-entry','oda-ok');
      const old=entry.querySelector('.oda-tag'); if(old) old.remove();
      if(!c.needs) return;
      entry.classList.add('oda-entry'); if(odaApprovals[p.orderId]) entry.classList.add('oda-ok');
      const body=entry.querySelector('.hist-body')||entry;
      body.insertAdjacentHTML('afterend',tagHtml(p.orderId,c));
    });
  }
  function renderOdaBanner(){
    const page=document.getElementById('page-dispatch'); if(!page) return;
    let host=document.getElementById('oda-banner');
    if(!host){ host=document.createElement('div'); host.id='oda-banner'; const ref=document.getElementById('dispatch-sameday-alert'); if(ref&&ref.parentNode===page) ref.insertAdjacentElement('afterend',host); else page.insertBefore(host,page.firstChild); }
    const pending=[];
    _awaitingPacked().forEach(p=>{ const ord=_orderById(p.orderId); const c=odaCheck(ord&&ord.pincode); if(c.needs&&!odaApprovals[p.orderId]) pending.push({p,c}); });
    if(odaState==='missing'){ host.innerHTML=`<div class="oda-box"><b>ODA approvals not set up.</b> Run <span class="mono">caratlane-oda-approvals.sql</span> in Supabase — until then ODA orders can't be dispatched.</div>`; return; }
    if(!pending.length){ host.innerHTML=''; return; }
    host.innerHTML=`<div class="oda-box"><i class="ti ti-alert-triangle"></i> <b>${pending.length} ODA order${pending.length>1?'s':''} waiting for CaratLane approval</b> — can't be dispatched until a supervisor approves:<br>${pending.map(x=>`<a onclick="selectDispatchOrder('${_esc(x.p.id)}')">${_esc(x.p.orderId)}</a><span style="font-size:10px">(${_esc(x.c.pin)}, ₹${x.c.charge})</span>`).join(' ')}</div>`;
  }
  async function updateDetailNote(){
    const detail=document.getElementById('disp-detail-content'); if(!detail) return;
    const sel=document.getElementById('disp-order-select');
    const btn=document.querySelector('#disp-order-detail button[onclick*="confirmCourierDispatch"]');
    let note=document.getElementById('oda-detail-note');
    const p=sel&&sel.value?_packedById(sel.value):null;
    if(!p){ if(note) note.remove(); if(btn) btn.disabled=false; return; }
    const pinEl=document.getElementById('disp-pincode'), cEl=document.getElementById('disp-courier');
    const pin=(pinEl&&pinEl.value)||((_orderById(p.orderId)||{}).pincode)||'';
    const c=odaCheck(pin,cEl&&cEl.value);
    if(!c.needs){ if(note) note.remove(); if(btn){ btn.disabled=false; btn.title=''; } return; }
    if(!note){ note=document.createElement('div'); note.id='oda-detail-note'; detail.insertAdjacentElement('afterend',note); }
    const ap=odaApprovals[p.orderId];
    note.className=ap?'ok':'wait';
    note.innerHTML=ap
      ?`<b>ODA approved</b> by ${_esc(ap.approved_by)}${ap.reference?' — '+_esc(ap.reference):''}. ${_esc(c.hint)} · ODA charge ₹${c.charge}.`
      :`<b>ODA order — CaratLane approval needed.</b> ${_esc(c.hint)} · ODA charge ₹${c.charge}. Dispatch is blocked until a supervisor approves.${_canApprove()?` <button class="oda-btn" onclick="approveOda('${_esc(p.orderId)}')">Approve ODA</button>`:''}`;
    if(btn){ btn.disabled=!ap; btn.title=ap?'':'Blocked — ODA approval needed'; }
  }
  function refreshOdaUi(){ try{ decoratePackedList(); renderOdaBanner(); updateDetailNote(); }catch(e){ console.warn('ODA UI refresh failed',e); } }

  // ── Wrap existing functions (window-level, like guardOnce does) ─────
  function wrap(name,make){
    const orig=window[name];
    if(typeof orig!=='function'||orig.__odaWrapped) return;
    const w=make(orig); w.__odaWrapped=true; window[name]=w;
  }
  wrap('renderPackedOrdersList',orig=>function(){
    const r=orig.apply(this,arguments);
    try{ decoratePackedList(); renderOdaBanner(); }catch(e){}
    try{ decorateNotDispatched('dispatch-packed-list','packed'); }catch(e){}
    if(odaState!=='ok'||Date.now()-odaLoadedAt>20000) loadOdaApprovals().then(()=>{ try{ decoratePackedList(); renderOdaBanner(); updateDetailNote(); }catch(e){} });
    return r;
  });
  wrap('loadDispatchOrder',orig=>function(){
    const r=orig.apply(this,arguments);
    setTimeout(updateDetailNote,0); setTimeout(updateDetailNote,400);
    return r;
  });
  wrap('markLeftWarehouse',orig=>async function(packed){
    try{
      const ord=packed&&_orderById(packed.orderId);
      if(ord && ord.status!=='left_warehouse' && ord.status!=='dispatched'){
        const why=await odaBlockReason(ord.id,ord.pincode,null);
        if(why){ _sound('error'); _toast('⛔ '+why,'w'); refreshOdaUi(); return; }
      }
    }catch(e){ console.warn('ODA check failed',e); }
    return orig.apply(this,arguments);
  });
  wrap('handleAwbStickerScan',orig=>async function(barcode){
    try{
      const pending=(typeof _awbPendingOrder!=='undefined')?_awbPendingOrder:null;
      if(pending){
        const ord=_orderById(pending.orderId);
        let courier=null;
        try{ courier=detectCourierFromAwb(String(barcode||'').trim(),(typeof _awbScanCourier!=='undefined')?_awbScanCourier:''); }catch(e){}
        const why=ord?await odaBlockReason(ord.id,ord.pincode,courier):null;
        if(why){ _sound('error'); _toast('⛔ AWB not applied. '+why,'w'); refreshOdaUi(); return; }
      }
    }catch(e){ console.warn('ODA check failed',e); }
    return orig.apply(this,arguments);
  });
  wrap('confirmCourierDispatch',orig=>async function(){
    try{
      const pkdId=(document.getElementById('disp-order-select')||{}).value;
      const p=pkdId&&_packedById(pkdId);
      if(p){
        const pin=((document.getElementById('disp-pincode')||{}).value||'').trim()||((_orderById(p.orderId)||{}).pincode)||'';
        const courier=((document.getElementById('disp-courier')||{}).value||'').trim();
        const why=await odaBlockReason(p.orderId,pin,courier);
        if(why){ _toast('⛔ '+why,'w'); refreshOdaUi(); return; }
      }
    }catch(e){ console.warn('ODA check failed',e); }
    return orig.apply(this,arguments);
  });
  document.addEventListener('input',e=>{ const id=e.target&&e.target.id; if(id==='disp-pincode'||id==='disp-courier') updateDetailNote(); },true);

  // ── Returns: date received ──────────────────────────────────────────
  function _todayIso(){ const d=new Date(); d.setMinutes(d.getMinutes()-d.getTimezoneOffset()); return d.toISOString().slice(0,10); }
  function _fmtDate(iso){ const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(iso||''); if(!m) return iso||''; return new Date(+m[1],+m[2]-1,+m[3]).toLocaleDateString('en-IN',{day:'2-digit',month:'short',year:'numeric'}); }
  function injectReturnDate(){
    if(document.getElementById('rt-received-date')) return;
    const awb=document.getElementById('rt-awb'); if(!awb) return;
    const row=awb.closest('.frow'); if(!row) return;
    const div=document.createElement('div'); div.className='frow';
    div.innerHTML=`<label for="rt-received-date">Date received at warehouse</label><input type="date" id="rt-received-date" max="${_todayIso()}" value="${_todayIso()}">`;
    row.insertAdjacentElement('afterend',div);
  }
  function _recvOf(h){
    if(h&&h.receivedDate) return h.receivedDate;
    const it=(h&&h.items||[]).find(i=>i&&i.receivedDate); if(it) return it.receivedDate;
    const m=/Received:\s*([0-9]{2} [A-Za-z]{3} [0-9]{4})/.exec((h&&h.detail)||''); return m?m[1]:null;
  }
  window.returnReceivedDate=_recvOf;
  // Grade A returns go back to the bin that already holds the most of the
  // same SKU (so like stock stays together). If the SKU has no stock
  // anywhere, its assigned bin is used. Grade B/C are not added to
  // sellable stock (SOP §4.3): B is held for CaratLane, C goes to CL QC.
  function returnBinFor(sku){
    let locs=[]; try{ locs=getSkuLocations(sku)||[]; }catch(e){}
    if(locs.length){
      const best=locs.slice().sort((x,y)=>(y.qty||0)-(x.qty||0))[0];
      return {rack:best.rack,shelf:best.shelf,here:best.qty||0,why:'with the rest of this SKU'};
    }
    let l={}; try{ l=liveLoc(sku)||{}; }catch(e){}
    if(l.rack==null||l.rack===''||l.shelf==null||l.shelf==='') return null;
    return {rack:l.rack,shelf:l.shelf,here:0,why:'SKU\'s assigned bin (no stock there right now)'};
  }
  function _binTxt(b){ return b?`Rack ${b.rack} · Shelf ${b.shelf}`:'No bin set'; }
  function returnPlan(list){
    const bySku={};
    (list||[]).forEach(i=>{
      const k=i.sku+'|'+i.grade;
      if(!bySku[k]) bySku[k]={sku:i.sku,name:i.name,variant:i.variant,grade:i.grade,qty:0};
      bySku[k].qty+=Number(i.qty)||0;
    });
    return Object.values(bySku).map(x=>{
      if(x.grade==='A'){ const b=returnBinFor(x.sku); return Object.assign(x,{bin:b,where:b?_binTxt(b):'No bin set — assign one in Inventory first',stockBefore:((inv[x.sku]||{}).qty)||0}); }
      return Object.assign(x,{bin:null,where:x.grade==='B'?'Returns hold area — keep for CaratLane decision (not added to stock)':'Segregate for CaratLane QC (not added to stock)'});
    });
  }
  function renderReturnPlanPreview(){
    const host=document.getElementById('rt-items-list'); if(!host) return;
    let box=document.getElementById('rt-putaway-preview');
    let list=[]; try{ list=rtItemsList; }catch(e){}
    if(!list.length){ if(box) box.remove(); return; }
    if(!box){ box=document.createElement('div'); box.id='rt-putaway-preview'; host.insertAdjacentElement('afterend',box); }
    const plan=returnPlan(list);
    box.innerHTML=`<div class="rt-plan"><div class="rt-plan-h"><i class="ti ti-map-pin"></i> Where these will go</div>${plan.map(x=>`<div class="rt-plan-row ${x.grade==='A'?(x.bin?'a':'bad'):'hold'}"><span class="mono">${_esc(x.sku)}</span> × ${x.qty} → <b>${_esc(x.where)}</b>${x.grade==='A'&&x.bin?` <span class="rt-plan-sub">(${x.bin.here} already there · ${_esc(x.bin.why)})</span>`:''}</div>`).join('')}</div>`;
  }
  wrap('renderRtItemsList',orig=>function(){ const r=orig.apply(this,arguments); try{ renderReturnPlanPreview(); }catch(e){} return r; });

  function showPutawayDialog(rid,plan,saved){
    const ov=document.createElement('div'); ov.className='ux-overlay rt-pa-ov';
    const rows=plan.map(x=>x.grade==='A'
      ?`<tr><td class="mono">${_esc(x.sku)}</td><td>${_esc(x.name||'')} ${_esc(x.variant||'')}</td><td style="text-align:center"><b>${x.qty}</b></td><td><b style="font-size:13px">${_esc(_binTxt(x.bin))}</b><div class="rt-plan-sub">now ${x.binAfter} on this shelf · total in WMS ${x.stockBefore} → ${x.stockAfter}</div></td></tr>`
      :`<tr class="hold"><td class="mono">${_esc(x.sku)}</td><td>${_esc(x.name||'')} ${_esc(x.variant||'')} <span class="pill p-g${x.grade}">Grade ${x.grade}</span></td><td style="text-align:center"><b>${x.qty}</b></td><td>${_esc(x.where)}</td></tr>`).join('');
    ov.innerHTML=`<div class="ux-dialog rt-pa" role="dialog" aria-modal="true" aria-labelledby="rt-pa-t">
      <div class="ux-dlg-head"><div class="ux-dlg-icon"><i class="ti ti-building-warehouse"></i></div><div class="ux-dlg-title" id="rt-pa-t">Put-away — return ${_esc(rid)}</div></div>
      <div class="ux-dlg-msg">${saved?'Stock is updated in the WMS. Now physically keep each item here:':'<b style="color:#a33">⚠ Stock change did NOT sync to the server — check connection before putting away.</b>'}</div>
      <div class="tw"><table><thead><tr><th>SKU</th><th>Item</th><th>Qty</th><th>Keep at</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="ux-dlg-actions"><button type="button" class="btn-primary" id="rt-pa-ok"><i class="ti ti-check"></i> Done — items kept on these shelves</button></div></div>`;
    document.body.appendChild(ov);
    const ok=ov.querySelector('#rt-pa-ok');
    ok.onclick=()=>{ ov.remove(); try{ logAudit('RETURN_PUTAWAY_CONFIRMED','history',rid,null,{by:_me(),lines:plan.map(x=>({sku:x.sku,qty:x.qty,grade:x.grade,bin:x.bin?(x.bin.rack+'-'+x.bin.shelf):x.where}))}); }catch(e){} _toast('Put-away confirmed for '+rid,'s'); };
    setTimeout(()=>ok.focus(),30);
  }

  let _rtBusy=false;
  window.processReturn=async function(){
    if(_rtBusy){ _toast('Still saving — please wait','w'); return; }
    let list=[]; try{ list=rtItemsList; }catch(e){}
    if(!list.length){ _toast('Add at least one item to process','w'); return; }
    injectReturnDate();
    const awb=((document.getElementById('rt-awb')||{}).value||'').trim();
    if(!awb){ _toast('Enter AWB / tracking number','w'); return; }
    const dEl=document.getElementById('rt-received-date');
    const recv=(dEl&&dEl.value)||'';
    if(!recv){ _toast('Enter the date the return was received','w'); return; }
    if(recv>_todayIso()){ _toast('Date received can\'t be in the future','w'); return; }
    const orderId=((document.getElementById('rt-orderid')||{}).value||'').trim();
    const rtype=(document.getElementById('rt-type')||{}).value||'';
    const plan=returnPlan(list);
    const noBin=plan.filter(x=>x.grade==='A'&&!x.bin);
    if(noBin.length){ _toast(`No bin set for ${noBin.map(x=>x.sku).join(', ')} — assign its bin in Inventory first, then process the return`,'w'); return; }
    _rtBusy=true;
    try{
      plan.filter(x=>x.grade==='A').forEach(x=>{
        addStockAtLocation(x.sku,x.bin.rack,x.bin.shelf,x.qty);
        const l=(inv[x.sku].locations||[]).find(l=>l.rack===x.bin.rack&&String(l.shelf)===String(x.bin.shelf));
        x.binAfter=l?l.qty:x.qty; x.stockAfter=inv[x.sku].qty;
      });
      const g=k=>list.filter(i=>i.grade===k).reduce((a,i)=>a+(Number(i.qty)||0),0);
      const gA=g('A'),gB=g('B'),gC=g('C');
      const pa=plan.filter(x=>x.grade==='A').map(x=>`${x.sku}×${x.qty}→${x.bin.rack}-${x.bin.shelf}`).join(', ');
      const rid=newId('RET');
      const items=list.map(i=>{
        const x=plan.find(p=>p.sku===i.sku&&p.grade===i.grade);
        return Object.assign({},i,{receivedDate:recv,putaway:i.grade==='A'?(x.bin.rack+'-'+x.bin.shelf):(i.grade==='B'?'HOLD-CL':'CL-QC')});
      });
      const rec={id:rid,type:'return',ts:ts(),orderId:orderId||null,awb,receivedDate:recv,items,
        detail:`Received: ${_fmtDate(recv)} · ${orderId?'Order: '+orderId+' · ':''}AWB: ${awb} · ${rtype} · Grade A:${gA} B:${gB} C:${gC} · ${gA} units restocked${pa?' · Put away: '+pa:''}`};
      history.push(rec);
      const r1=await saveInv();
      const r2=await saveHist();
      const saved=!(r1&&r1.success===false)&&!(r2&&r2.success===false);
      list.length=0; renderRtItemsList(); renderRtLog();
      ['rt-awb','rt-orderid'].forEach(id=>{ const e=document.getElementById(id); if(e) e.value=''; });
      if(dEl) dEl.value=_todayIso();
      try{ logAudit('RETURN_PROCESSED','history',rid,null,{orderId,awb,receivedDate:recv,gradeA:gA,gradeB:gB,gradeC:gC,putaway:pa}); }catch(e){}
      if(!saved && typeof uxPersistentAlert==='function') uxPersistentAlert(`Return ${rid} was recorded on this device but did not sync to the server. Don't re-enter it — refresh when the connection is back and check the stock.`,{title:'Return not synced'});
      _toast(`Return ${rid} processed · ${gA} Grade-A unit(s) added to stock`,saved?'s':'w');
      showPutawayDialog(rid,plan,saved);
    }finally{ _rtBusy=false; }
  };

  wrap('renderRtLog',orig=>function(){
    const r=orig.apply(this,arguments);
    try{
      const el=document.getElementById('rt-log'); if(!el) return r;
      el.querySelectorAll('.hist-entry').forEach(entry=>{
        const idEl=entry.querySelector('.hist-id'); if(!idEl||entry.querySelector('.rt-recv')) return;
        const h=history.find(x=>x.id===idEl.textContent.trim());
        const d=_recvOf(h);
        const body=entry.querySelector('.hist-body');
        if(body&&d&&!/^Received:/.test(h.detail||'')) body.insertAdjacentHTML('beforeend',`<div class="rt-recv"><i class="ti ti-calendar"></i> Received ${_esc(/^\d{4}-/.test(d)?_fmtDate(d):d)}</div>`);
      });
    }catch(e){}
    return r;
  });

  // ── GRN downloads on the Inventory page (7 Dec 2026) ───────────────
  // The CaratLane login (packaging_viewer) can only open Dashboard, Rack
  // View, Inventory and Order Status, so the GRN Register (Reports page)
  // and per-GRN Print/PDF (Inbound page) were unreachable for them. This
  // puts a read-only copy of both on Inventory, for every role.
  function _grnList(){ try{ return history.filter(h=>h.type==='grn'); }catch(e){ return []; } }
  function _grnUnits(g){ return (g.items||[]).reduce((a,i)=>a+(Number(i.qty)||0),0); }
  function renderGrnDocs(){
    const body=document.getElementById('inv-grn-body'); if(!body) return;
    const q=((document.getElementById('inv-grn-q')||{}).value||'').toLowerCase().trim();
    const all=_grnList().slice().reverse();
    const list=q?all.filter(g=>[g.id,g.asn,g.carrier,g.ts,(g.items||[]).map(i=>i.sku).join(' ')].join(' ').toLowerCase().includes(q)):all;
    const cnt=document.getElementById('inv-grn-count'); if(cnt) cnt.textContent=all.length;
    body.innerHTML=list.length?`<div class="tw"><table><thead><tr><th>GRN</th><th>Date</th><th>ASN</th><th>Carrier</th><th>SKUs</th><th>Units</th><th></th></tr></thead><tbody>${list.slice(0,300).map(g=>`<tr${g.voided?' style="opacity:.55"':''}><td class="mono">${_esc(g.id)}${g.voided?' <span class="pill p-out">VOIDED</span>':''}</td><td style="font-size:11px">${_esc(g.ts||'')}</td><td style="font-size:11px">${_esc(g.asn||'—')}</td><td style="font-size:11px">${_esc(g.carrier||'—')}</td><td>${new Set((g.items||[]).map(i=>i.sku)).size}</td><td>${_grnUnits(g)}</td><td><button type="button" class="grn-dl-btn" onclick="printGRN('${_esc(g.id)}')"><i class="ti ti-file-download"></i> View / PDF</button></td></tr>`).join('')}</tbody></table></div>${list.length>300?`<div style="font-size:10px;color:var(--t2);margin-top:4px">Showing latest 300 — search to find older GRNs.</div>`:''}`
      :`<div class="empty">${q?'No GRN matches that search':'No GRNs yet'}</div>`;
  }
  window.renderGrnDocs=renderGrnDocs;
  function injectGrnPanel(){
    if(document.getElementById('inv-grn-panel')) return;
    const page=document.getElementById('page-inventory'); if(!page) return;
    const tb=page.querySelector('.tb');
    const d=document.createElement('details'); d.id='inv-grn-panel'; d.className='panel';
    d.innerHTML=`<summary class="ph" style="cursor:pointer"><i class="ti ti-file-check"></i> GRN documents (<span id="inv-grn-count">0</span>) — download GRN register or any GRN as PDF</summary>
      <div class="pb">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
          <button type="button" class="grn-dl-btn" onclick="downloadGRNRegister()"><i class="ti ti-download"></i> Download GRN Register (CSV — all GRNs)</button>
          <input type="text" id="inv-grn-q" placeholder="Search GRN no., ASN, carrier or SKU…" oninput="renderGrnDocs()" style="flex:1;min-width:200px">
        </div>
        <div id="inv-grn-body"></div>
      </div>`;
    if(tb&&tb.parentNode===page) tb.insertAdjacentElement('afterend',d); else page.insertBefore(d,page.firstChild);
    d.addEventListener('toggle',()=>{ if(d.open) renderGrnDocs(); });
    const cnt=document.getElementById('inv-grn-count'); if(cnt) cnt.textContent=_grnList().length;
  }
  wrap('renderInv',orig=>function(){ const r=orig.apply(this,arguments); try{ injectGrnPanel(); const c=document.getElementById('inv-grn-count'); if(c) c.textContent=_grnList().length; const d=document.getElementById('inv-grn-panel'); if(d&&d.open) renderGrnDocs(); }catch(e){} return r; });

  // ── Items NOT dispatched, shown on dispatch cards / Print / Proforma (9 Dec 2026) ──
  // Two sources: (1) the "OUT OF STOCK at pick — sent without: …" note the
  // pick screen writes on the order, (2) anything still on the order that
  // the packed/dispatched record doesn't contain (a short that was never
  // marked). Lines that were never on the WMS order can't be known here.
  function _parseOos(notes){
    const out=[];
    String(notes||'').replace(/OUT OF STOCK at pick — sent without: (.*?) · marked by ([^,|]+), ([^|]+)/g,(m,list,by,at)=>{
      list.split(/, (?=[A-Z0-9][A-Z0-9-]* x\d)/).forEach(part=>{
        const mm=/^([A-Z0-9][A-Z0-9-]*) x(\d+)(?: \((.*)\))?$/.exec(part.trim());
        if(mm) out.push({sku:mm[1],qty:+mm[2],reason:'Out of stock at pick',note:mm[3]||'',by:by.trim(),at:at.trim()});
      });
      return m;
    });
    return out;
  }
  function notDispatchedFor(orderId,rec){
    const o=_orderById(orderId); if(!o) return [];
    const list=_parseOos(o.notes);
    if(rec&&Array.isArray(rec.items)){
      const sent={}; rec.items.forEach(i=>{ sent[i.sku]=(sent[i.sku]||0)+(+i.qty||0); });
      const want={}; (o.items||[]).forEach(i=>{ want[i.sku]=(want[i.sku]||0)+(+i.qty||0); });
      Object.keys(want).forEach(k=>{ const d=want[k]-(sent[k]||0); if(d>0) list.push({sku:k,qty:d,reason:'Short — on the order but not in the box'}); });
    }
    return list;
  }
  window.notDispatchedFor=notDispatchedFor;
  function _skuLabel(sku){ try{ const x=SKUS.find(z=>z.sku===sku); return x?`${x.sub} — ${x.variant}`:''; }catch(e){ return ''; } }
  function _ndHtmlApp(list){
    return `<div class="nd-box"><b><i class="ti ti-alert-triangle"></i> Not dispatched in this order (${list.reduce((a,x)=>a+x.qty,0)} unit${list.reduce((a,x)=>a+x.qty,0)>1?'s':''}):</b> ${list.map(x=>`<span class="mono">${_esc(x.sku)}</span> × ${x.qty} <span class="nd-why">(${_esc(x.reason)}${x.note?' — '+_esc(x.note):''})</span>`).join('; ')}</div>`;
  }
  function _ndHtmlPrint(list){
    return `<div style="border:2px solid #c0392b;background:#fdecea;color:#7b1d14;border-radius:6px;padding:8px 10px;margin:10px 0;font-size:12px;line-height:1.5">
      <div style="font-weight:700;margin-bottom:4px">NOT DISPATCHED in this order — ${list.reduce((a,x)=>a+x.qty,0)} unit(s) pending</div>
      <table style="width:100%;border-collapse:collapse;margin:0;font-size:11px"><thead><tr><th style="text-align:left;border:1px solid #e3b4ae;padding:4px;background:#f8d7d3">SKU</th><th style="text-align:left;border:1px solid #e3b4ae;padding:4px;background:#f8d7d3">Item</th><th style="text-align:center;border:1px solid #e3b4ae;padding:4px;background:#f8d7d3">Qty</th><th style="text-align:left;border:1px solid #e3b4ae;padding:4px;background:#f8d7d3">Reason</th></tr></thead><tbody>
      ${list.map(x=>`<tr><td style="border:1px solid #e3b4ae;padding:4px;font-family:monospace">${_esc(x.sku)}</td><td style="border:1px solid #e3b4ae;padding:4px">${_esc(_skuLabel(x.sku))}</td><td style="border:1px solid #e3b4ae;padding:4px;text-align:center">${x.qty}</td><td style="border:1px solid #e3b4ae;padding:4px">${_esc(x.reason)}${x.note?' — '+_esc(x.note):''}</td></tr>`).join('')}
      </tbody></table></div>`;
  }
  function decorateNotDispatched(listId,type){
    const el=document.getElementById(listId); if(!el) return;
    el.querySelectorAll('.hist-entry').forEach(entry=>{
      const idEl=entry.querySelector('.hist-id'); if(!idEl||entry.querySelector('.nd-box')) return;
      const rec=_packedById(idEl.textContent.trim()); if(!rec||rec.type!==type) return;
      const list=notDispatchedFor(rec.orderId,rec); if(!list.length) return;
      const body=entry.querySelector('.hist-body')||entry;
      const first=body.firstElementChild;
      if(first) first.insertAdjacentHTML('afterend',_ndHtmlApp(list)); else body.insertAdjacentHTML('afterbegin',_ndHtmlApp(list));
    });
  }
  wrap('renderDispatchCompletedLog',orig=>function(){ const r=orig.apply(this,arguments); try{ decorateNotDispatched('disp-dispatch-log','dispatched'); }catch(e){} return r; });
  wrap('_pfiLabelHtml',orig=>function(o,packed,disp){
    let html=orig.apply(this,arguments);
    try{
      const list=notDispatchedFor(o&&o.id,disp||packed);
      if(list.length) html=html.replace('<div class="totals">',_ndHtmlPrint(list)+'<div class="totals">');
    }catch(e){}
    return html;
  });
  wrap('printDispatch',orig=>function(dispatchId){
    let list=[];
    try{ const d=history.find(h=>h.id===dispatchId&&h.type==='dispatched'); if(d) list=notDispatchedFor(d.orderId,d); }catch(e){}
    if(!list.length) return orig.apply(this,arguments);
    const realOpen=window.open; let done=false;
    window.open=function(){
      const w=realOpen.apply(window,arguments);
      try{
        if(w&&w.document){
          const dw=w.document.write.bind(w.document);
          w.document.write=function(h){
            let s=String(h);
            if(!done&&s.includes('</table>')){ s=s.replace('</table>','</table>'+_ndHtmlPrint(list)); done=true; }
            else if(!done&&s.includes('</body>')){ s=s.replace('</body>',_ndHtmlPrint(list)+'</body>'); done=true; }
            return dw(s);
          };
        }
      }catch(e){}
      return w;
    };
    try{ return orig.apply(this,arguments); } finally{ window.open=realOpen; }
  });

  // ── Monte Carlo (unisex) sweater out of stock → allow grey Male/Female of the same size (10 Dec 2026) ──
  // On the pick screen, a UNI-MC-U-<size> line that can't be filled from stock
  // gets "Use Male <size>" / "Use Female <size>" buttons for grey sweaters of
  // that size that are in stock. The picker chooses; the order line is swapped
  // (merged if the order already has that SKU) and the swap is logged.
  let __subTarget=null;
  wrap('unisexTwinSku',orig=>function(sku){
    if(__subTarget&&__subTarget.from===sku) return __subTarget.to;
    return orig.apply(this,arguments);
  });
  // Where to pick a SKU from: the shelf the pick screen would send the picker to.
  function _binOf(sku){
    try{ const l=(getPickLocations(sku,[])||[])[0]; if(l) return {txt:fmtLoc(`${l.rack}-${l.shelf}`),code:`${l.rack}-${l.shelf}`,qty:l.avail!=null?l.avail:l.qty}; }catch(e){}
    try{ const l=liveLoc(sku); if(l&&l.rack!=null) return {txt:fmtLoc(`${l.rack}-${l.shelf}`),code:`${l.rack}-${l.shelf}`,qty:((inv[sku]||{}).qty)||0}; }catch(e){}
    return null;
  }
  function _gendTwins(sku){
    const m=/^UNI-MC-U-(\w+)$/.exec(sku||''); if(!m) return [];
    const out=[];
    [['M','Male'],['F','Female']].forEach(([g,label])=>{
      const t=`UNI-GS-${g}-${m[1]}`;
      let ok=false; try{ ok=SKUS.some(s=>s.sku===t); }catch(e){}
      const q=((inv[t]||{}).qty)||0;
      if(ok&&q>0) out.push({sku:t,label,qty:q,where:_binOf(t)});
    });
    return out;
  }
  wrap('pickUnisexBtn',orig=>function(ctx,exp,pq,done,ex){
    const r=orig.apply(this,arguments);
    if(r||done||ex||pq>0||!exp) return r;
    const have=((inv[exp.sku]||{}).qty)||0;
    if(have>=exp.qty) return r;
    const tw=_gendTwins(exp.sku); if(!tw.length) return r;
    return tw.map(t=>`<button class="btn-sm" title="${_esc(exp.sku)} has ${have} in stock — swap this line to ${_esc(t.sku)} (${t.qty} in stock)" onclick="substituteUnisexToGendered('${ctx}','${_esc(exp.sku)}','${t.sku}')"><i class="ti ti-replace"></i>Use ${t.label} ${_esc(exp.variant||'')}${t.where?` · <b>${_esc(t.where.txt)}</b>`:''}</button> `).join('');
  });
  window.substituteUnisexToGendered=async function(ctx,sku,to){
    const realDlg=window.uxDialog;
    window.uxDialog=function(opts){
      try{
        const s=SKUS.find(x=>x.sku===to)||{};
        const w=_binOf(to);
        opts=Object.assign({},opts,{message:`${sku} (Monte Carlo unisex) is not available in the warehouse. Replace this line with ${s.sub||to} — ${s.variant||''} (same size)?\n\nPick it from: ${w?w.txt+' ('+w.code+', '+w.qty+' in stock)':'location not set — check Inventory'}\n\nOnly do this if CaratLane is fine with the grey sweater for this person.`});
      }catch(e){}
      return realDlg.call(this,opts);
    };
    __subTarget={from:sku,to};
    let swapped=false;
    try{ await substitutePickLine(ctx,sku); const c=_pickCtx(ctx); swapped=!!(c&&c.order.items.some(i=>i.sku===to)&&!c.order.items.some(i=>i.sku===sku)); }
    finally{ __subTarget=null; window.uxDialog=realDlg; }
    if(swapped){ const w=_binOf(to); if(w) setTimeout(()=>toast(`Pick ${to} from ${w.txt} (${w.code})`,'s'),600); }
  };

  // ── Add product: make sure a new SKU really reaches the shared catalog (11 Dec 2026) ──
  // addSKU sent the in-memory field "shortCode" (and abcPct) to the skus
  // table, which has no such columns, so Supabase rejected the row without
  // any error shown. The SKU then existed only in the browser that added it
  // (UNI-MC-U-46 was missing for every other login). Send only real columns
  // and tell the user if the save fails.
  window.addSKU=async function(skuObj){
    if(SKUS.find(s=>s.sku===skuObj.sku)){toast('SKU already exists','w');return false;}
    SKUS.push(skuObj);
    if(!inv[skuObj.sku]) inv[skuObj.sku]={qty:0,rack:skuObj.rack,shelf:skuObj.shelf};
    await assignShortCodes();
    const row={sku:skuObj.sku,cat:skuObj.cat,sub:skuObj.sub,variant:skuObj.variant,rack:skuObj.rack,shelf:skuObj.shelf,
      short_code:skuObj.shortCode!=null?skuObj.shortCode:null,price:skuObj.price!=null?skuObj.price:null};
    try{
      const {error}=await supa.from('skus').upsert(row,{onConflict:'sku'});
      if(error) throw error;
      await saveInv();
      try{ logAudit('SKU_ADDED','skus',skuObj.sku,null,row); }catch(e){}
      toast('SKU '+skuObj.sku+' added successfully','s');
      return true;
    }catch(e){
      console.error('addSKU error:',e);
      toast('SKU '+skuObj.sku+' NOT saved to the server ('+(e.message||e)+') — other logins will not see it. Ask an admin.','w');
      return true;
    }
  };

  // ── Inbound GRN log was blank (12 Dec 2026) ──
  // The GRN log is drawn once when the Inbound page opens. If the page opens
  // before GRN history has finished downloading (on login, refresh, or when
  // Inbound is the page the app reopens on) it showed "No GRNs created yet"
  // and was never redrawn. Redraw it whenever history finishes loading.
  function _ibActive(){ const p=document.getElementById('page-inbound'); return !!(p&&p.classList.contains('active')); }
  function _redrawIb(){ try{ if(_ibActive()&&typeof renderIbLog==='function') renderIbLog(); }catch(e){} }
  wrap('loadHist',orig=>async function(){
    const r=await orig.apply(this,arguments);
    _redrawIb();
    return r;
  });
  wrap('nav',orig=>function(tab){
    const r=orig.apply(this,arguments);
    if(tab==='inbound'){ setTimeout(_redrawIb,1500); setTimeout(_redrawIb,5000); }
    return r;
  });
  (function waitHist(n){
    try{ if(Array.isArray(history)&&history.some(h=>h.type==='grn')){ _redrawIb(); return; } }catch(e){}
    if(n<60) setTimeout(()=>waitHist(n+1),1000);
  })(0);

  function init(){ injectCss(); injectReturnDate(); injectGrnPanel(); }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',init); else init();
})();
