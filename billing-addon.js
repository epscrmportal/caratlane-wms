/*
  CaratLane WMS — "Billing sheet" button on the Finance page.
  Builds CaratLane_<Month>_Dispatch_with_Invoice_Amount.xlsx (sheets "Bhiwandi Dispatch" + "Unit Prices")
  from the WMS dispatch records, in the standing billing-department layout. Read-only: it never changes data.
  Left for a person to fill: REMARKS (RTO / ODA / re-dispatch), Andheri office pickups (MIS), re-dispatched
  reconnect rows, blank pincodes and unknown destination cities — all are listed in the warning box.
*/
(function(){
  'use strict';
  var MN=['January','February','March','April','May','June','July','August','September','October','November','December'];
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function $(id){ return document.getElementById(id); }
  function toastMsg(m,t){ try{ if(typeof toast==='function') toast(m,t||'s'); }catch(e){} }
  function loadScript(src,test){
    return new Promise(function(res,rej){
      if(test()) return res();
      var s=document.createElement('script'); s.src=src; s.onload=function(){ res(); }; s.onerror=function(){ rej(new Error('Could not load '+src)); };
      document.head.appendChild(s);
    });
  }
  function canUse(){ try{ var r=(typeof currentProfile!=='undefined'&&currentProfile&&currentProfile.role)||''; return r==='admin'||r==='supervisor'; }catch(e){ return false; } }
  function monthsWithDispatches(){
    var now=new Date(new Date().getTime()+330*60000), y=now.getUTCFullYear(), m=now.getUTCMonth()+1, out=[];
    for(var k=0;k<7;k++){ out.push(y*100+m); m--; if(m===0){ m=12; y--; } }
    return out;
  }
  // Used only for UNI-GS SKUs with no WMS price. Other UNI-GS sizes were billed at 995 on earlier sheets; the
  // screen and the workbook both say which SKUs were charged this way, because some sizes were never billed before.
  var ASSUME={match:/^UNI-GS-/,price:995};
  function priceMap(){ var p={}; try{ (SKUS||[]).forEach(function(s){ if(s.price!=null) p[s.sku]=Number(s.price); }); }catch(e){} return p; }
  // Read the prices straight from the price list: this card can appear before the app has loaded its own copy,
  // which would make every price look missing.
  async function freshPrices(){
    var rows=await pageAll(function(){ return supa.from('skus').select('sku,price').order('sku',{ascending:true}); }), p={};
    rows.forEach(function(s){ if(s.sku&&s.price!=null) p[s.sku]=Number(s.price); });
    return Object.keys(p).length?p:priceMap();
  }
  function cityMap(){ return window.STORE_CITIES||{}; }
  function guessCity(name,cities){
    name=String(name||'').replace(/[\s,]+$/,'');
    if(cities[name]) return cities[name];
    var m=String(name||'').match(/^CL-ST-([A-Za-z]+)-/i); var by=window.STORE_CITY_BY_CODE||{};
    return m&&by[m[1].toUpperCase()]||'';
  }
  async function pageAll(make){
    var all=[], from=0, step=1000;
    for(;;){ var r=await make().range(from,from+step-1); if(r.error) throw r.error; all=all.concat(r.data||[]); if(!r.data||r.data.length<step) break; from+=step; }
    return all;
  }
  async function compute(ym){
    if(typeof supa==='undefined'||!supa) throw new Error('Not connected');
    var y=Math.floor(ym/100), mo=ym%100;
    var from=new Date(Date.UTC(y,mo-1,1)-330*60000-86400000).toISOString(), to=new Date(Date.UTC(y,mo,1)-330*60000+86400000).toISOString();
    var disp=await pageAll(function(){ return supa.from('history').select('id,type,order_id,detail,created_at,voided').eq('type','dispatch').gte('created_at',from).lt('created_at',to).order('created_at',{ascending:true}).order('id',{ascending:true}); });
    var ids=[]; disp.forEach(function(h){ if(ids.indexOf(h.order_id)<0) ids.push(h.order_id); });
    var packed=[], pins={}, noPin=[];
    // dispatches added by hand (re-sent RTO parcels) have no scan record, so fetch them on their own
    var man=await pageAll(function(){ return supa.from('history').select('id,type,order_id,ts,awb,pincode,recipient_name,actual_weight,vol_weight,courier_partner,shipping_method,items,created_at,voided').eq('type','dispatched').like('id','DSP-%').gte('created_at',from).order('id',{ascending:true}); });
    man.forEach(function(h){ if(ids.indexOf(h.order_id)<0) ids.push(h.order_id); });
    for(var i=0;i<ids.length;i+=80){
      var part=ids.slice(i,i+80);
      var p=await supa.from('history').select('id,type,order_id,awb,pincode,actual_weight,vol_weight,courier_partner,shipping_method,items,created_at,voided').eq('type','dispatched').in('order_id',part).order('created_at',{ascending:true});
      if(p.error) throw p.error; packed=packed.concat(p.data||[]);
      var o=await supa.from('orders').select('id,pincode,customer_name').in('id',part);
      if(!o.error) (o.data||[]).forEach(function(x){ if(x.pincode) pins[x.id]=x.pincode; else if(x.customer_name) noPin.push(x); });
    }
    // an order saved without a pincode uses the one on that store's other orders, if they all agree
    if(noPin.length){
      var nm=noPin.map(function(x){ return x.customer_name; }).filter(function(v,i,a){ return a.indexOf(v)===i; });
      var s=await supa.from('orders').select('customer_name,pincode').in('customer_name',nm).not('pincode','is',null), by={};
      if(!s.error) (s.data||[]).forEach(function(x){ if(/^\d{6}$/.test(x.pincode)) (by[x.customer_name]=by[x.customer_name]||{})[x.pincode]=1; });
      noPin.forEach(function(x){ var k=Object.keys(by[x.customer_name]||{}); if(k.length===1) pins[x.id]=k[0]; });
    }
    packed=packed.filter(function(h){ return !/^DSP-/.test(h.id); }).concat(man);
    var cities={};
    man.forEach(function(h){ var n=String(h.recipient_name||'').replace(/[\s,]+$/,''), c=guessCity(n,cityMap()); if(c) cities[n]=c; });
    disp.forEach(function(h){ var d=BillingLib.parseDetail(h.detail); if(d.name&&!cities[d.name]){ var c=guessCity(d.name,cityMap()); if(c) cities[d.name]=c; } });
    var ev=[]; try{ var e=await supa.from('order_events').select('event_type,detail').eq('order_id','BILLING-'+y+'-'+('0'+mo).slice(-2)).in('event_type',['billing_remark','billing_extra_row']).order('id',{ascending:true}); ev=e.data||[]; }catch(x){}
    var rm={}, ex=[]; ev.forEach(function(v){ var d=typeof v.detail==='string'?JSON.parse(v.detail):(v.detail||{}); if(v.event_type==='billing_remark'&&d.orderNo) rm[d.orderNo+'|'+(d.awb||'')]=d.remark; else if(v.event_type==='billing_extra_row'&&d.row) ex.push(d.row); });
    // remark saved without an AWB applies to that order's row
    Object.keys(rm).forEach(function(k){ if(/\|$/.test(k)) return; var o=k.split('|')[0]; if(!rm[o+'|']) rm[o+'|']=rm[k]; });
    var gati={}; try{ var sv=await fetch('serviceability.json').then(function(x){ return x.json(); }); gati=sv.gati||{}; }catch(x){}
    var prices=await freshPrices();
    var r=BillingLib.build({history:disp.concat(packed),prices:prices,assume:ASSUME,cities:cities,orderPin:pins,remarks:rm,extraRows:ex,gati:gati,year:y,month:mo});
    r.year=y; r.month=mo; r.prices=prices; return r;
  }
  function totals(r){ var inv=0,fov=0; r.rows.forEach(function(x){ inv+=x.invoice; if(x.invoice>=5000) fov+=50; }); return {inv:inv,fov:fov}; }
  function fmtINR(n){ return '₹'+Number(n).toLocaleString('en-IN',{maximumFractionDigits:2}); }
  var renderSeq=0;
  async function render(){
    var seq=++renderSeq;
    var box=$('bill-sheet-out'); if(!box) return;
    var sel=$('bill-sheet-month'); if(!sel||!sel.value){ box.innerHTML='<div style="font-size:11px;color:var(--t2)">No dispatch records yet.</div>'; return; }
    box.innerHTML='<div style="font-size:11px;color:var(--t2)">Reading the dispatch records…</div>';
    var r; try{ r=await compute(Number(sel.value)); }catch(e){ if(seq!==renderSeq) return; box.innerHTML='<div style="font-size:11px;color:var(--danger,#b91c1c)">Could not read the dispatch records: '+esc(e&&e.message||e)+'</div>'; return; }
    if(seq!==renderSeq) return; // another month was picked while this one was loading
    var t=totals(r), w=[];
    var as=r.assumed||{}, ak=Object.keys(as).sort(), av=ak.reduce(function(a,k){ return a+as[k].price*as[k].qty; },0);
    if(ak.length) w.push('<b>Price assumed, please confirm:</b> '+ak.length+' UNI-GS SKU(s) have no price in the WMS, so ₹'+ASSUME.price+' each was used (the rate of other UNI-GS sizes on earlier sheets): '+esc(ak.join(', '))+'. That is '+fmtINR(av)+' of the total, and the Excel says so too. Set the real prices on the Inventory page.');
    if(r.missingPrice.length) w.push(r.missingPrice.length+' SKU(s) have no price in the WMS, so their value shows as 0: '+esc(r.missingPrice.join(', ')));
    if((r.manual||[]).length) w.push(r.manual.length+' shipment(s) added by hand, such as re-sent RTO parcels, are included: '+esc(r.manual.join(', ')));
    if((r.noItems||[]).length) w.push('<b>Needs filling in:</b> '+esc(r.noItems.join(', '))+' has no items in the WMS, so its invoice amount is blank');
    if(r.rowsWithoutPin) w.push(r.rowsWithoutPin+' row(s) have no pincode — fill them in the sheet. Orders: '+esc((r.noPinOrders||[]).slice(0,12).join(', '))+((r.noPinOrders||[]).length>12?' and '+(r.noPinOrders.length-12)+' more':''));
    if(r.rowsWithoutCity) w.push(r.rowsWithoutCity+' row(s) have an unknown destination city — fill DEST in the sheet. <details style="display:inline"><summary style="cursor:pointer;display:inline;color:var(--gold)">Show the '+(r.noCityNames||[]).length+' stores</summary>'+esc((r.noCityNames||[]).join(' · '))+'</details>');
    var nr=r.rows.filter(function(x){ return x.remarks; }).length, ne=r.rows.filter(function(x){ return x.extra; }).length; w.push(nr+' row(s) carry remarks (RTO / ODA / re-dispatch)'+(ne?', including '+ne+' saved earlier-month or reconnected rows':'')+'. Andheri office pickups are not on this sheet.');
    box.innerHTML='<div style="display:flex;gap:16px;flex-wrap:wrap;font-size:12px;margin:6px 0"><span><b>'+r.rows.length+'</b> dispatches</span><span>Invoice total <b>'+fmtINR(t.inv)+'</b></span><span>FOV <b>'+fmtINR(t.fov)+'</b></span></div>'+
      '<ul style="margin:4px 0 8px 16px;padding:0;font-size:11px;color:var(--t2)">'+w.map(function(x){ return '<li>'+x+'</li>'; }).join('')+'</ul>'+
      '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:0 0 8px"><input type="text" id="bill-rm-order" placeholder="Order no" style="width:130px;font-size:11px"><input type="text" id="bill-rm-text" placeholder="Remark, e.g. RTO CHARGES" style="flex:1;min-width:180px;font-size:11px"><button class="btn-sm" id="bill-rm-save">Save remark</button></div>'+
      '<button class="btn-sm" id="bill-sheet-go"'+(r.rows.length?'':' disabled')+'><i class="ti ti-file-spreadsheet"></i> Download billing sheet (Excel)</button>';
    var go=$('bill-sheet-go'); if(go) go.onclick=function(){ download(r); };
    var sv=$('bill-rm-save'); if(sv) sv.onclick=async function(){
      var o=($('bill-rm-order').value||'').trim(), t=($('bill-rm-text').value||'').trim();
      if(!o||!t){ toastMsg('Enter the order number and the remark','w'); return; }
      var row=r.rows.filter(function(x){ return x.orderNo===o; })[0]; if(!row){ toastMsg('That order is not on this month\'s sheet','w'); return; }
      try{ var res=await supa.from('order_events').insert({order_id:'BILLING-'+r.year+'-'+('0'+r.month).slice(-2),event_type:'billing_remark',actor:(typeof currentProfile!=='undefined'&&currentProfile&&currentProfile.full_name)||null,detail:{month:r.year+'-'+('0'+r.month).slice(-2),orderNo:o,awb:row.awb,remark:t}}); if(res.error) throw res.error; toastMsg('Remark saved'); render(); }catch(e){ toastMsg('Could not save: '+(e&&e.message||e),'e'); }
    };
  }
  async function download(r){
    var go=$('bill-sheet-go'); if(go){ go.disabled=true; }
    try{
      await loadScript('https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js',function(){ return window.ExcelJS; });
      var buf=await BillingLib.make(window.ExcelJS,r,r.prices);
      var blob=new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
      var a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download='CaratLane_'+MN[r.month-1]+'_Dispatch_with_Invoice_Amount.xlsx';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(function(){ URL.revokeObjectURL(a.href); },3000);
      toastMsg('Billing sheet downloaded','s');
    }catch(e){ toastMsg('Could not build the sheet: '+(e&&e.message||e),'e'); }
    if(go) go.disabled=false;
  }
  function inject(){
    if($('bill-sheet-card')) return;
    var anchor=$('monthly-billing-summary'); if(!anchor||!anchor.parentNode) return;
    if(!canUse()) return;
    var ms=monthsWithDispatches(); var card=document.createElement('div'); card.id='bill-sheet-card'; card.style.cssText='margin:0 0 12px;padding:10px 12px;border:0.5px solid var(--b);border-radius:8px';
    card.innerHTML='<div class="stitle" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><span><i class="ti ti-file-spreadsheet"></i> Billing sheet for the billing department</span>'+
      '<select id="bill-sheet-month" style="font-size:11px;padding:4px 8px;border:0.5px solid var(--b);border-radius:4px">'+ms.map(function(m){ return '<option value="'+m+'"'+'>'+MN[m%100-1]+' '+Math.floor(m/100)+'</option>'; }).join('')+'</select></div><div id="bill-sheet-out"></div>';
    anchor.parentNode.insertBefore(card,anchor.nextSibling);
    $('bill-sheet-month').onchange=render; render();
  }
  function start(){ inject(); setInterval(inject,3000); }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',start); else start();
})();
