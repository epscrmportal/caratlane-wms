/* Shipmozo extra-charge import helpers (pure functions, no DOM).
   Reads the Weight Discrepancy export (CSV / pasted table / spreadsheet rows)
   and turns each line into {awb, billedWeightKg, extraAmount, appliedOn, status}.
   Column names are matched loosely because Shipmozo can rename headers. */
(function(root){
  'use strict';

  // ── CSV / TSV text → array of rows (arrays of strings) ──────────────
  function parseDelimited(text){
    text=String(text==null?'':text).replace(/^\uFEFF/,'');
    const firstLine=text.split(/\r?\n/).find(l=>l.trim())||'';
    const delim=(firstLine.split('\t').length>firstLine.split(',').length)?'\t':',';
    const rows=[]; let row=[], cur='', q=false;
    for(let i=0;i<text.length;i++){
      const c=text[i];
      if(q){
        if(c==='"'){ if(text[i+1]==='"'){ cur+='"'; i++; } else q=false; }
        else cur+=c;
      }else if(c==='"') q=true;
      else if(c===delim){ row.push(cur); cur=''; }
      else if(c==='\n'||c==='\r'){ if(c==='\r'&&text[i+1]==='\n') i++; row.push(cur); cur=''; if(row.some(x=>String(x).trim()!=='')) rows.push(row); row=[]; }
      else cur+=c;
    }
    row.push(cur); if(row.some(x=>String(x).trim()!=='')) rows.push(row);
    return rows;
  }

  const norm=s=>String(s==null?'':s).toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();

  // ── find which column is which ──────────────────────────────────────
  const RULES=[
    ['awb',       [/\bawb\b/, /tracking (id|no|number)/, /waybill/]],
    ['excessAmt', [/(excess|extra|additional|differ\w*|discrepancy|penalty).*(charge|charges|amount|fee)/, /^(charges?|amount)( rs| inr)?$/]],
    ['billedWt',  [/(charged|courier|revised|new|final) (wt|weight)/, /billed (wt|weight)/]],
    ['excessWt',  [/excess (wt|weight)/, /extra (wt|weight)/]],
    ['date',      [/dispute date/, /(created|updated|raised|charged|discrepancy|applied) (on|date|at)/, /^date$/]],
    ['status',    [/dispute status/, /^status$/]],
    ['order',     [/(order|ref) id/, /^order$/, /reference/]],
  ];
  function detectColumns(headers){
    const h=headers.map(norm); const map={}; const used=new Set();
    RULES.forEach(([key,pats])=>{
      for(let i=0;i<h.length;i++){
        if(used.has(i)) continue;
        if(pats.some(p=>p.test(h[i]))){ map[key]=i; used.add(i); break; }
      }
    });
    return map;
  }

  // ── value parsers ───────────────────────────────────────────────────
  function parseMoney(v){ const m=String(v==null?'':v).replace(/,/g,'').match(/-?\d+(\.\d+)?/); return m?parseFloat(m[0]):null; }
  function parseWeightKg(v){
    const s=String(v==null?'':v).replace(/,/g,'').toLowerCase();
    const m=s.match(/(\d+(\.\d+)?)\s*(kg|kgs|g|gm|gms|gram|grams)?/); if(!m) return null;
    let n=parseFloat(m[1]); const u=m[3]||'kg';
    if(u!=='kg'&&u!=='kgs') n=n/1000;
    return +n.toFixed(3);
  }
  const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  // → 'YYYY-MM-DD' or null. Handles "23 Dec 2026 | 12:16 AM", "23-12-2026", "2026-12-23", "23/12/2026", Excel serials
  function parseDateISO(v){
    if(v==null||v==='') return null;
    if(typeof v==='number'&&v>30000&&v<80000){ const d=new Date(Math.round((v-25569)*86400000)); return d.toISOString().slice(0,10); }
    if(v instanceof Date&&!isNaN(v)) return v.getFullYear()+'-'+String(v.getMonth()+1).padStart(2,'0')+'-'+String(v.getDate()).padStart(2,'0');
    const s=String(v).trim(); let m;
    if((m=s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');
    if((m=s.match(/(\d{1,2})\s+([A-Za-z]{3,})\.?,?\s+(\d{4})/))){ const mo=MONTHS.indexOf(m[2].toLowerCase().slice(0,3)); if(mo>=0) return m[3]+'-'+String(mo+1).padStart(2,'0')+'-'+m[1].padStart(2,'0'); }
    if((m=s.match(/(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2}|\d{4})(?!\d)/))){ // day first (India)
      let dd=+m[1], mm=+m[2], yy=m[3].length===2?2000+(+m[3]):+m[3];
      if(mm>12&&dd<=12){ const t=dd; dd=mm; mm=t; }
      if(mm<1||mm>12||dd<1||dd>new Date(Date.UTC(yy,mm,0)).getUTCDate()) return null;
      return yy+'-'+String(mm).padStart(2,'0')+'-'+String(dd).padStart(2,'0');
    }
    return null;
  }
  const AWB_RE=/^[A-Za-z0-9]{8,24}$/;
  function cleanAwb(v){ const s=String(v==null?'':v).trim().replace(/\s+/g,''); return s; }

  // ── rows → charge candidates ────────────────────────────────────────
  // rows: array of arrays (first non-empty row containing "awb" is the header)
  // The on-screen table (copied from the Weight Discrepancy page) keeps several values in one cell,
  // e.g. "Tracking Info" = "Shadowfax 2Kg AWB: SF… Status: Delivered".
  function extractFromPageTable(rows){
    const hi=rows.findIndex(r=>r.some(c=>/tracking info/i.test(String(c))) && r.some(c=>/excess/i.test(String(c))));
    if(hi<0) return null;
    const H=rows[hi].map(norm); const ci=re=>H.findIndex(x=>re.test(x));
    const cDate=ci(/dispute date/), cTrack=ci(/tracking info/), cCourier=ci(/courier wt/), cExcess=ci(/excess/), cOrder=ci(/order details/), cStatus=ci(/dispute status/);
    const charges=[]; const seen=new Set();
    for(let i=hi+1;i<rows.length;i++){
      const r=rows[i]; const tr=String(r[cTrack]||''); const m=tr.match(/AWB\s*(?:No\.?|Number)?\s*:?\s*((?=[A-Za-z0-9]*\d)[A-Za-z0-9]{8,24})\b/i); if(!m) continue;
      const awb=m[1]; if(seen.has(awb)) continue; seen.add(awb);
      const cw=String(r[cCourier]||''); const ex=String(r[cExcess]||''); const od=String(r[cOrder]||'');
      const billed=(cw.match(/Charged Wt:?\s*([\d.,]+\s*(?:kg|g)?)/i)||[])[1];
      const amt=(ex.match(/Excess charge:?\s*([^\n]+)/i)||[])[1];
      const ew=(ex.match(/Excess Wt:?\s*([\d.,]+\s*(?:kg|g)?)/i)||[])[1];
      const ref=(od.match(/Ref\.? ID:?\s*([A-Za-z0-9\-]+)/i)||[])[1];
      charges.push({awb,orderRef:(ref&&ref!=='--')?ref:'',billedWeightKg:billed?parseWeightKg(billed):null,excessWeightKg:ew?parseWeightKg(ew):null,extraAmount:amt?parseMoney(amt):null,appliedOn:cDate>=0?parseDateISO(r[cDate]):null,status:cStatus>=0?String(r[cStatus]||'').replace(/\s+/g,' ').trim():''});
    }
    return {charges};
  }
  function extractCharges(rows){
    const pt=extractFromPageTable(rows); if(pt&&pt.charges.length) return pt;
    let hi=rows.findIndex(r=>r.some(c=>/awb|tracking/i.test(String(c))));
    if(hi<0) return {error:'Could not find an AWB column in this file. Use the Export button on Shipmozo\'s Weight Discrepancy page.', charges:[]};
    const cols=detectColumns(rows[hi]);
    if(cols.awb==null) return {error:'No AWB column found.', charges:[]};
    if(cols.excessAmt==null&&cols.excessWt==null&&cols.billedWt==null) return {error:'No charge or weight columns found — is this the Weight Discrepancy export?', charges:[]};
    const charges=[]; const seen=new Set(); let skipped=0;
    for(let i=hi+1;i<rows.length;i++){
      const r=rows[i]; const awb=cleanAwb(r[cols.awb]); if(!awb) continue; if(!AWB_RE.test(awb)){ skipped++; continue; }
      if(seen.has(awb)) continue; seen.add(awb);
      const amt=cols.excessAmt!=null?parseMoney(r[cols.excessAmt]):null;
      charges.push({
        awb,
        orderRef: cols.order!=null?String(r[cols.order]||'').trim():'',
        billedWeightKg: cols.billedWt!=null?parseWeightKg(r[cols.billedWt]):null,
        excessWeightKg: cols.excessWt!=null?parseWeightKg(r[cols.excessWt]):null,
        extraAmount: amt,
        appliedOn: cols.date!=null?parseDateISO(r[cols.date]):null,
        status: cols.status!=null?String(r[cols.status]||'').trim():''
      });
    }
    return {charges, skipped, cols, headers:rows[hi]};
  }

  // Which parcels are new, already known, or not booked from this WMS?
  // book: {orderId: {awb,...}}  disc: {awb: {status}}
  function classify(charges, book, disc){
    const byAwb={}; Object.values(book||{}).forEach(b=>{ if(b&&b.awb) byAwb[b.awb]=b; });
    const fresh=[], known=[], foreign=[], incomplete=[];
    charges.forEach(c=>{
      if(disc&&disc[c.awb]){ known.push(c); return; }
      const b=byAwb[c.awb];
      if(!(c.extraAmount>=0)||!(c.billedWeightKg>0)){ incomplete.push(Object.assign({orderId:b&&b.orderId},c)); return; }
      if(!b){ foreign.push(c); return; }
      fresh.push(Object.assign({orderId:b.orderId},c));
    });
    return {fresh,known,foreign,incomplete};
  }

  // ≤500-character comment for Shipmozo's dispute box
  function shortComment(o){
    // o: {deadKg, l,w,h, volKg, appliedKg, billedKg, extra}
    const t=[];
    t.push('Dead weight '+o.deadKg+' kg (scale photo on file).');
    if(o.l&&o.w&&o.h) t.push('Box '+o.l+' x '+o.w+' x '+o.h+' cm'+(o.volKg!=null&&!isNaN(o.volKg)?' = '+o.volKg+' kg volumetric':'')+'; length, breadth and height tape-measure photos attached.');
    t.push(o.appliedKg?('The '+o.appliedKg+' kg applied weight was correct.'):'The declared weight and size are correct.');
    t.push('Courier charged '+o.billedKg+' kg with no image or proof of re-weighing.');
    t.push('Please reject the excess weight'+(o.extra!=null?' and refund Rs '+Number(o.extra).toFixed(2):'')+'. Parcel photo with label and AWB attached.');
    let s=t.join(' ');
    if(s.length>500){ const cut=s.lastIndexOf('. ',497); s=(cut>250?s.slice(0,cut+1):s.slice(0,497)+'...'); }
    return s;
  }

  const api={parseDelimited,detectColumns,parseMoney,parseWeightKg,parseDateISO,extractCharges,classify,shortComment};
  if(typeof module!=='undefined'&&module.exports) module.exports=api; else root.SZImport=api;
})(typeof window!=='undefined'?window:globalThis);
