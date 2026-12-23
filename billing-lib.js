/*
  CaratLane WMS — billing sheet builder (pure functions, no screen code).
  Turns the WMS dispatch records of one month into the rows of the standard
  "CaratLane_<Month>_Dispatch_with_Invoice_Amount" sheet:
  ORDER NO, SHIPPER, DATE, AWB, NAME, DEST, PCS, VENDOR, WEIGHT, PRO, REMARKS, PINCODE, Mode, Items,
  Invoice Amount, FOV Charges.
  Invoice Amount = qty x WMS unit price (before GST). FOV = ₹50 when the invoice amount is ₹5,000 or more.
  WEIGHT = higher of actual and volumetric weight. REMARKS are left empty for the person to fill
  (RTO, ODA, re-dispatch notes need a human decision).
*/
(function(root){
  'use strict';
  var MONTHS=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  function num(x){ var n=parseFloat(x); return isNaN(n)?null:n; }
  function parseDetail(d){
    d=String(d||''); var o={};
    var m=d.match(/AWB:\s*([^\s·]+)/i); o.awb=m?m[1].trim():'';
    m=d.match(/Courier:\s*([^·]+?)\s*(?:·|$)/i); o.courier=m?m[1].trim():'';
    m=d.match(/To:\s*(.+?),\s*(\d{6})\s*(?:·|$)/i); if(m){ o.name=m[1].trim(); o.pincode=m[2]; } else { m=d.match(/To:\s*([^·]+?)\s*(?:·|$)/i); o.name=m?m[1].trim().replace(/[\s,]+$/,''):''; o.pincode=''; }
    m=d.match(/Weight:\s*([\d.]+)\s*kg/i); o.weight=m?parseFloat(m[1]):null;
    m=d.match(/·\s*(\d+)\s*SKUs?/i); o.skuCount=m?parseInt(m[1],10):null;
    return o;
  }
  function parseItems(it){
    if(typeof it==='string'){ try{ it=JSON.parse(it); }catch(e){ it=[]; } }
    return Array.isArray(it)?it:[];
  }
  // month: 1..12, year: 4-digit. Uses the record's created_at (real date) in India time.
  function istParts(iso){
    var t=new Date(iso); if(isNaN(t)) return null;
    var d=new Date(t.getTime()+330*60000);
    return {y:d.getUTCFullYear(),m:d.getUTCMonth()+1,d:d.getUTCDate()};
  }
  function modeOf(method,courier){
    var s=(String(method||'')+' '+String(courier||'')).toLowerCase();
    return /air/.test(s)?'Air':'Road';
  }
  function vendorOf(courier,awb){
    var c=String(courier||'').trim(); var a=String(awb||'');
    if(/^SF/i.test(a)) return 'SHADOWFAX';
    if(/^SPBP/i.test(a)) return 'EKART';
    return c.toUpperCase();
  }
  // Dispatches added by hand (re-sent RTO parcels and similar) have no scan-to-dispatch record of their own.
  function isManual(h){ return /^DSP-/.test(String(h.id||'')); }
  function build(opts){
    var hist=opts.history||[], prices=opts.prices||{}, cities=opts.cities||{}, orderPin=opts.orderPin||{}, assume=opts.assume||null, remarkMap=opts.remarks||{}, extra=opts.extraRows||[], svc=opts.gati||{}, y=opts.year, mo=opts.month;
    var packed={};   // order -> last 'dispatched' (packed) record
    var byAwb={};    // order|awb -> packed record, so a re-sent order never lends its new record to the old AWB
    hist.forEach(function(h){ if(h.type==='dispatched' && !h.voided){ if(!isManual(h)||!packed[h.order_id]) packed[h.order_id]=h; if(h.awb) byAwb[h.order_id+'|'+h.awb]=h; } });
    var seen={}, rows=[], missingPrice={}, assumed={}, noCity=0, noPin=0, noPinOrders=[], noCityNames={};
    hist.filter(function(h){ return h.type==='dispatch' && !h.voided; })
      .sort(function(a,b){ return String(a.created_at).localeCompare(String(b.created_at)); })
      .forEach(function(h){
        var p=istParts(h.created_at); if(!p||p.y!==y||p.m!==mo) return;
        var d=parseDetail(h.detail); var pk=byAwb[h.order_id+'|'+d.awb]||packed[h.order_id]||{};
        var awb=d.awb||pk.awb||''; var key=h.order_id+'|'+awb; if(seen[key]) return; seen[key]=1;
        var its=parseItems(pk.items), tot=0, pcs=0, parts=[];
        var agg={}; its.forEach(function(i){ if(!i||!i.sku) return; agg[i.sku]=(agg[i.sku]||0)+(parseInt(i.qty,10)||0); });
        Object.keys(agg).forEach(function(sku){
          var q=agg[sku]; parts.push(sku+' x'+q); pcs+=q;
          var pr=prices[sku]; if(pr==null&&assume&&assume.match.test(sku)){ pr=assume.price; assumed[sku]=assumed[sku]||{price:pr,qty:0}; assumed[sku].qty+=q; } if(pr==null){ missingPrice[sku]=1; pr=0; } tot+=q*pr;
        });
        var act=num(pk.actual_weight), vol=num(pk.vol_weight);
        var w=(act!=null||vol!=null)?Math.max(act||0,vol||0):(d.weight!=null?d.weight:null);
        var vendor=vendorOf(d.courier||pk.courier_partner,awb);
        var city=cities[d.name]||''; if(!city){ noCity++; noCityNames[d.name||('order '+h.order_id+' (no store name)')]=1; }
        var pin=d.pincode||pk.pincode||orderPin[h.order_id]||''; if(!pin){ noPin++; noPinOrders.push(h.order_id); }
        rows.push({orderNo:h.order_id, date:p.y+'-'+('0'+p.m).slice(-2)+'-'+('0'+p.d).slice(-2), awb:awb, name:d.name, dest:city,
          pcs:1, vendor:vendor, weight:w==null?null:Math.round(w*100)/100, remarks:'', pincode:pin, mode:modeOf(pk.shipping_method,d.courier||pk.courier_partner),
          items:parts.join('; '), invoice:Math.round(tot*100)/100, units:pcs});
        var last=rows[rows.length-1];
        var saved=remarkMap[h.order_id+'|'+awb]||remarkMap[h.order_id+'|'];
        if(saved) last.remarks=saved; else if(/^GATI/.test(last.vendor)&&(svc[last.pincode]==='1'||svc[last.pincode]==='2')) last.remarks='ODA LOCATION 750';
      });
    var manual=[], noItems=[], known={}; rows.forEach(function(x){ if(x.awb) known[x.awb]=1; }); extra.forEach(function(x){ if(x.awb) known[x.awb]=1; });
    hist.forEach(function(h){
      if(h.type!=='dispatched'||h.voided||!isManual(h)||!h.awb||known[h.awb]) return;
      var c=istParts(h.created_at), m=String(h.ts||'').match(/^(\d{1,2})\s+([A-Za-z]{3})/), mi=m?MONTHS.indexOf(m[2].charAt(0).toUpperCase()+m[2].slice(1,3).toLowerCase())+1:0;
      if(!c||!mi) return; var yr=mi>c.m?c.y-1:c.y; if(yr!==y||mi!==mo) return; known[h.awb]=1;
      var again=/^DSP-RECONNECT/.test(h.id), tot=0, parts=[];
      parseItems(h.items).forEach(function(i){ var q=parseInt(i.qty,10)||0, p=prices[i.sku]; parts.push(i.sku+' x'+q);
        if(p==null&&assume&&assume.match.test(i.sku)){ p=assume.price; assumed[i.sku]=assumed[i.sku]||{price:p,qty:0}; assumed[i.sku].qty+=q; } if(p==null){ missingPrice[i.sku]=1; p=0; } tot+=q*p; });
      if(!parts.length) noItems.push(h.order_id);
      var nm=String(h.recipient_name||'').replace(/[\s,]+$/,''), city=cities[nm]||'', pin=h.pincode||orderPin[h.order_id]||'', a=num(h.actual_weight), v=num(h.vol_weight);
      if(!city){ noCity++; noCityNames[nm||('order '+h.order_id+' (no store name)')]=1; } if(!pin){ noPin++; noPinOrders.push(h.order_id); }
      manual.push(h.order_id);
      rows.push({orderNo:h.order_id+(again?' RECONNECT':''),date:yr+'-'+('0'+mi).slice(-2)+'-'+('0'+m[1]).slice(-2),awb:h.awb,name:nm,dest:city,pcs:1,vendor:vendorOf(h.courier_partner,h.awb).replace(/ SUF$/,''),
        weight:a==null&&v==null?null:Math.round(Math.max(a||0,v||0)*100)/100,remarks:remarkMap[h.order_id+' RECONNECT|'+h.awb]||remarkMap[h.order_id+'|'+h.awb]||(again?'RE-DISPATCH OF RTO PARCEL':''),pincode:pin,
        mode:modeOf(h.shipping_method,h.courier_partner),items:parts.join('; '),invoice:parts.length?Math.round(tot*100)/100:null,units:0});
    });
    extra.forEach(function(x){ rows.push({orderNo:x.orderNo,date:x.date,awb:x.awb,name:x.name,dest:x.dest,pcs:x.pcs||1,vendor:x.vendor,weight:x.weight,remarks:x.remarks||'',pincode:x.pincode,mode:x.mode||'Road',items:x.items,invoice:x.invoice==null?null:x.invoice,units:0,extra:true}); });
    return {rows:rows, missingPrice:Object.keys(missingPrice), manual:manual, noItems:noItems, assumed:assumed, rowsWithoutCity:noCity, rowsWithoutPin:noPin, noPinOrders:noPinOrders, noCityNames:Object.keys(noCityNames)};
  }
  var api={parseDetail:parseDetail,build:build,MONTHS:MONTHS,vendorOf:vendorOf};

  // ── Excel file (ExcelJS), same layout as the standing billing-department file ──
  var HEAD=['ORDER NO','SHIPPER','DATE','AWB','NAME','DEST','PCS','VENDOR','WEIGHT','PRO','REMARKS','PINCODE','Mode','Items','Invoice Amount (₹)','FOV Charges (₹)'];
  var WIDTHS=[10,12,13,16,38,18,6,35,10,13,32.86,10,8.71,48,16,15];
  var MON=['January','February','March','April','May','June','July','August','September','October','November','December'];
  function thin(){ var s={style:'thin',color:{argb:'FF999999'}}; return {top:s,left:s,bottom:s,right:s}; }
  async function make(ExcelJS,res,prices){
    var asm=res.assumed||{}, asmKeys=Object.keys(asm).sort(), asmVal=asmKeys.reduce(function(a,k){ return a+asm[k].price*asm[k].qty; },0);
    var wb=new ExcelJS.Workbook(); var ws=wb.addWorksheet('Bhiwandi Dispatch',{views:[{state:'frozen',ySplit:1}]});
    ws.columns=WIDTHS.map(function(w){ return {width:w}; });
    var hr=ws.addRow(HEAD); hr.eachCell(function(c){ c.font={name:'Calibri',size:11,bold:true}; c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFFFFF00'}}; c.alignment={horizontal:'center',vertical:'middle',wrapText:true}; c.border=thin(); });
    res.rows.forEach(function(x,i){
      var n=i+2, p=x.date.split('-');
      var awbVal=/^\d{1,15}$/.test(x.awb)?Number(x.awb):x.awb;
      var row=ws.addRow([x.orderNo,'CARATLANE',new Date(Date.UTC(+p[0],+p[1]-1,+p[2])),awbVal,x.name,x.dest,x.pcs,x.vendor,x.weight,'NON DOX',x.remarks||null,/^\d+$/.test(x.pincode)?Number(x.pincode):(x.pincode||null),x.mode,x.items,(x.invoice==null?null:x.invoice),{formula:'IF(O'+n+'="","",IF(O'+n+'>=5000,50,0))'}]);
      row.getCell(3).numFmt='DD-MM-YYYY'; row.getCell(15).numFmt='#,##0.00'; row.getCell(16).numFmt='#,##0';
      row.eachCell({includeEmpty:true},function(c){ c.font={name:'Calibri',size:11}; });
    });
    var last=res.rows.length+1;
    ws.addRow([]);
    var tr=ws.addRow(['TOTAL']); tr.getCell(15).value={formula:'SUM(O2:O'+last+')'}; tr.getCell(16).value={formula:'SUM(P2:P'+last+')'};
    tr.getCell(15).numFmt='#,##0.00'; tr.getCell(16).numFmt='#,##0'; tr.eachCell(function(c){ c.font={name:'Calibri',size:11,bold:true}; });
    var label=MON[res.month-1];
    [ 'Invoice amount = quantity x unit price per SKU, as on the WMS proforma invoice (before GST). Andheri office pickups are not WMS orders, so they are not on this sheet unless added by hand.',
      'FOV charges: ₹50 per order where the invoice amount is ₹5,000 or more; nil below ₹5,000.',
      'WEIGHT = higher of actual and volumetric weight (kg) from the WMS packing record. '+label+' rows are taken from the WMS dispatch records.',
      'REMARKS: "RTO CHARGES" = parcel returned, bill the RTO; "ODA LOCATION 750" = ODA pincode, ODA charge ₹750; "RE-DISPATCH OF RTO PARCEL" = returned parcel sent again, bill as a fresh shipment. ODA and RE-DISPATCH remarks are filled from the WMS where it knows them; the rest are entered by hand.'
    ].concat(asmKeys.length?['ASSUMED PRICES, PLEASE CONFIRM: '+asmKeys.length+' SKU(s) have no price in the WMS and are charged at an assumed unit price: '+asmKeys.map(function(k){ return k+' x'+asm[k].qty+' at ₹'+asm[k].price; }).join('; ')+'. They make up ₹'+asmVal.toLocaleString('en-IN')+' of the invoice amount total.']:[]).forEach(function(t){ ws.addRow([t]); });
    var up=wb.addWorksheet('Unit Prices'); up.columns=[{width:18},{width:14},{width:60}];
    var today=new Date(); up.addRow(['Unit prices used (WMS SKU price list, as on '+('0'+today.getDate()).slice(-2)+'-'+('0'+(today.getMonth()+1)).slice(-2)+'-'+today.getFullYear()+')']).getCell(1).font={bold:true,size:12};
    up.addRow([]); var uh=up.addRow(['SKU','Unit price (₹)','Note']); uh.eachCell(function(c){ c.font={bold:true}; });
    var skus={}; res.rows.forEach(function(x){ String(x.items).split('; ').forEach(function(p){ var m=p.match(/^(?:.*: )?(.+) x\d+$/); if(m) skus[m[1]]=1; /* saved rows may start with a note such as "RTO of October shipment: " */ }); });
    Object.keys(skus).sort().forEach(function(s){ var a=asm[s]; up.addRow([s,a?a.price:prices[s]!=null?prices[s]:null,a?'ASSUMED — no price in the WMS; rate of other UNI-GS sizes used. Please confirm':prices[s]!=null?null:'NOT IN WMS PRICE LIST — value counted as 0; fill the price and amounts']); });
    return await wb.xlsx.writeBuffer();
  }
  api.make=make; api.HEAD=HEAD;
  if(typeof module!=='undefined'&&module.exports) module.exports=api; else root.BillingLib=api;
})(typeof window!=='undefined'?window:this);
