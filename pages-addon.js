/* Pages addon — clearer Analytics, Reports and Finance pages.
   Presentation + correct counts only; no data is written anywhere.
   - A 'packed' record becomes 'dispatched' in place when its AWB is assigned and keeps its packing time, so
     orders packed = both types, by packing time; orders dispatched = 'dispatched' records, by dispatch time.
   - Analytics: "Orders packed" and "Dispatched" now use the same sources as the Dashboard,
     a 14-day throughput chart, grouped alerts, tidy KPI grid.
   - Reports: the three download bars sit in one tidy row, week-vs-last-week line,
     scrollable product-movement table with sticky header.
   - Finance: rack occupancy as compact tiles instead of 90 long bars. */
(function(){
  'use strict';
  function esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
  function $(id){ return document.getElementById(id); }
  function when(h){
    try{ if(h.createdAt){ var t=+new Date(h.createdAt); if(t) return t; } if(h.created_at){ var t2=+new Date(h.created_at); if(t2) return t2; } if(typeof parseDisplayTs==='function') return parseDisplayTs(h.ts)||0; }catch(e){}
    return 0;
  }
  function dayKey(t){ var d=new Date(t); return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate(); }
  // What one history record counts as, and when. A 'dispatched' record is both a packing (at ts) and a
  // dispatch (at dispatchedAt); hand-added DSP-… records are re-sent parcels, not packed again. The
  // separate 'dispatch' scan log is skipped: it misses early September and repeats some orders.
  function each(h,cb){
    if(!h||h.voided||h.type==='dispatch') return;
    if(h.type==='packed'||h.type==='dispatched'){
      if(!/^DSP-(RECONNECT|VM)/.test(String(h.id))) cb('packed',when(h));
      if(h.type==='dispatched') cb('dispatch',shippedTime(h));
    } else cb(h.type,when(h));
  }
  // one pass over history: totals per kind, and per kind per day for the last 14 days
  function tally(){
    var all={}, day={}, from=new Date(); from.setHours(0,0,0,0); from.setDate(from.getDate()-13); from=+from;
    history.forEach(function(h){
      each(h,function(k,t){ all[k]=(all[k]||0)+1; if(!t||t<from) return; var d=k+'|'+dayKey(t); day[d]=(day[d]||0)+1; });
    });
    return {all:function(k){ return all[k]||0; }, on:function(k,key){ return day[k+'|'+key]||0; }};
  }

  // ───── Analytics ─────
  function kpi(icon,label,val,sub,color){
    return '<div class="pg-kpi"><div class="pg-kl"><i class="ti '+icon+'"></i>'+label+'</div><div class="pg-kv"'+(color?' style="color:'+color+'"':'')+'>'+val+'</div>'+(sub?'<div class="pg-ks">'+sub+'</div>':'')+'</div>';
  }
  function renderKPICards2(T){
    var el=$('kpi-cards'); if(!el) return;
    var tk=dayKey(Date.now());
    var cnt=T.all;
    var packed=cnt('packed'), disp=cnt('dispatch'), picks=cnt('pick'), grns=cnt('grn'), rets=cnt('return'), exc=cnt('exception');
    var inStock=SKUS.filter(function(s){ return (inv[s.sku]||{qty:0}).qty>0; }).length;
    var lowOut=SKUS.filter(function(s){ return (inv[s.sku]||{qty:0}).qty<=3; }).length;
    var td=function(t){ return 'all time · '+T.on(t,tk)+' today'; };
    el.innerHTML=
      kpi('ti-scan','Pick tasks',picks,td('pick'))+
      kpi('ti-box','Orders packed',packed,td('packed'))+
      kpi('ti-truck-delivery','Dispatched',disp,td('dispatch'),'var(--st)')+
      kpi('ti-package-import','GRNs created',grns,td('grn'))+
      kpi('ti-package-export','Returns',rets,td('return'))+
      kpi('ti-alert-circle','Exceptions',exc,'all time',exc?'var(--dt)':'')+
      kpi('ti-check','SKUs in stock',inStock+'<span style="font-size:14px;color:var(--t3)"> / '+SKUS.length+'</span>','',  '')+
      kpi('ti-alert-triangle','Low or out',lowOut,'3 units or fewer',lowOut?'var(--wt)':'');
  }
  function renderAlerts2(){
    var el=$('alerts-panel'); if(!el) return;
    var low=SKUS.filter(function(s){ var q=(inv[s.sku]||{qty:0}).qty; return q<=3&&q>0; });
    var out=SKUS.filter(function(s){ return !(inv[s.sku])||inv[s.sku].qty<=0; });
    var exc=history.filter(function(h){ return h.type==='exception'; }).slice(-5).reverse();
    function group(title,color,bg,items,fmt){
      if(!items.length) return '';
      var first=items.slice(0,5).map(fmt).join(''), rest=items.slice(5).map(fmt).join('');
      return '<div class="pg-ag" style="border-left:3px solid '+color+';background:'+bg+'"><div class="pg-agh" style="color:'+color+'">'+title+' <span>'+items.length+'</span></div>'+first+
        (rest?'<details><summary>Show '+(items.length-5)+' more</summary>'+rest+'</details>':'')+'</div>';
    }
    var line=function(s){ return '<div class="pg-al"><b>'+esc(s.sub||s.sku)+'</b> <span class="mono">'+esc(s.sku)+'</span><span class="pg-aq">'+((inv[s.sku]||{qty:0}).qty)+' left</span></div>'; };
    var html=group('Out of stock','var(--dt)','var(--dbg)',out,function(s){ return '<div class="pg-al"><b>'+esc(s.sub||s.sku)+'</b> <span class="mono">'+esc(s.sku)+'</span></div>'; })+
      group('Low stock','var(--wt)','var(--wbg)',low,line)+
      group('Recent exceptions','var(--wt)','var(--wbg)',exc,function(e){ return '<div class="pg-al">'+esc(e.detail||'')+'</div>'; });
    el.innerHTML=html||'<div class="empty">No active alerts ✓</div>';
  }
  function renderTrend(T){
    var page=$('page-analytics'); if(!page) return;
    var box=$('an-trend');
    if(!box){ box=document.createElement('div'); box.id='an-trend'; box.className='pg-card'; var first=page.querySelector('.fg2'); page.insertBefore(box,first.nextSibling); }
    var days=[], N=14;
    for(var i=N-1;i>=0;i--){ var d=new Date(); d.setHours(12,0,0,0); d.setDate(d.getDate()-i); days.push(d); }
    var packed=days.map(function(d){ return T.on('packed',dayKey(d)); });
    var disp=days.map(function(d){ return T.on('dispatch',dayKey(d)); });
    var mx=Math.max(5,Math.max.apply(null,packed.concat(disp)));
    var W=Math.max(300,Math.min(760,(box.clientWidth||788)-28)),H=170,pl=28,pb=26,bw=(W-pl)/N,gw=Math.min(14,bw/2-3), every=bw<34?2:1; // narrow screens: label every other day, counting back from today
    var svg='<svg viewBox="0 0 '+W+' '+H+'" style="width:100%;height:auto;max-height:200px" role="img" aria-label="Orders packed and dispatched per day, last 14 days">';
    [0,.5,1].forEach(function(f){ var y=H-pb-(H-pb-10)*f; svg+='<line x1="'+pl+'" x2="'+W+'" y1="'+y+'" y2="'+y+'" stroke="var(--b)" stroke-width="1"/><text x="'+(pl-4)+'" y="'+(y+3)+'" text-anchor="end" font-size="9" fill="var(--t3)">'+Math.round(mx*f)+'</text>'; });
    days.forEach(function(d,i){
      var x=pl+i*bw+bw/2, hp=(H-pb-10)*packed[i]/mx, hd=(H-pb-10)*disp[i]/mx;
      svg+='<rect x="'+(x-gw-1)+'" y="'+(H-pb-hp)+'" width="'+gw+'" height="'+hp+'" rx="2" fill="var(--gold)"><title>'+d.toDateString()+': '+packed[i]+' packed</title></rect>';
      svg+='<rect x="'+(x+1)+'" y="'+(H-pb-hd)+'" width="'+gw+'" height="'+hd+'" rx="2" fill="var(--st)"><title>'+d.toDateString()+': '+disp[i]+' dispatched</title></rect>';
      if((N-1-i)%every===0) svg+='<text x="'+x+'" y="'+(H-8)+'" text-anchor="middle" font-size="9" fill="var(--t3)">'+d.getDate()+'/'+(d.getMonth()+1)+'</text>';
    });
    svg+='</svg>';
    var tp=packed.reduce(function(a,b){return a+b;},0), td=disp.reduce(function(a,b){return a+b;},0);
    box.innerHTML='<div class="pg-ch"><div class="stitle" style="margin:0"><i class="ti ti-chart-bar"></i> Throughput — last 14 days</div><div class="pg-leg"><span><i style="background:var(--gold)"></i>Packed '+tp+'</span><span><i style="background:var(--st)"></i>Dispatched '+td+'</span></div></div>'+svg;
  }
  var _ra=window.renderAnalytics;
  function analytics(){ try{ if(_ra) _ra(); }catch(e){ console.warn('renderAnalytics',e); } try{ var T=tally(); renderKPICards2(T); renderAlerts2(); renderTrend(T); }catch(e){ console.warn('pages-addon analytics',e); } }

  // ───── Finance: rack tiles ─────
  function renderRackTiles(){
    var el=$('rack-util-all'); if(!el) return;
    try{
      var used={}; // "A|3" -> true when that shelf holds stock
      SKUS.forEach(function(s){ getSkuLocations(s.sku).forEach(function(l){ if(l.qty>0) used[l.rack+'|'+parseInt(l.shelf)]=true; }); });
      var html='<div class="pg-racks">';
      RACK_LETTERS.forEach(function(r){
        var occ=0, rows='';
        for(var i=1;i<=SHELVES_PER_RACK;i++){
          var o=used[r+'|'+i]; if(o) occ++;
          rows+='<i title="'+r+i+(o?' — in use':' — free')+'" class="'+(o?'on':'')+'"></i>';
        }
        var pct=Math.round(occ/SHELVES_PER_RACK*100);
        html+='<div class="pg-rack"><div class="pg-rh"><b>Rack '+r+'</b><span>'+occ+'/'+SHELVES_PER_RACK+'</span></div><div class="pg-rs">'+rows+'</div><div class="pg-rb"><div style="width:'+pct+'%"></div></div></div>';
      });
      html+='</div>';
      var un=typeof getUnplacedSKUs==='function'?getUnplacedSKUs():[];
      if(un.length) html+='<div style="font-size:11px;color:var(--dt);margin-top:8px"><i class="ti ti-alert-triangle"></i> '+un.length+' item(s) tagged with an invalid shelf number — see Rack View</div>';
      el.innerHTML=html;
    }catch(e){ console.warn('rack tiles',e); }
  }
  var _rf=window.renderFinance;
  function finance(){ try{ if(_rf) _rf(); }catch(e){ console.warn('renderFinance',e); } renderRackTiles(); }

  // ───── Reports ─────
  function tidyReports(){
    var page=$('page-reports'); if(!page) return;
    if(!page.querySelector('.rpt-tools')){
      var wk=$('rpt-week-select'), mo=$('rpt-month-select'); if(!wk||!mo) return;
      var a=wk.parentElement, b=mo.parentElement, c=null;
      Array.prototype.forEach.call(page.children,function(ch){ if(ch.innerHTML&&ch.innerHTML.indexOf('downloadGRNRegister')>-1&&ch.children.length<4) c=ch; });
      if(!a||!b||!c) return;
      var box=document.createElement('div'); box.className='rpt-tools';
      a.parentNode.insertBefore(box,a);
      [a,b,c].forEach(function(x){ x.style.margin='0'; box.appendChild(x); });
    }
  }
  function weekDelta(){
    try{
      var sel=$('rpt-week-select'); if(!sel||!sel.value) return;
      var b=getWeekBounds(sel.value), now=new Date();
      // A week still in progress is compared with the week before only up to the same weekday and time.
      var partial=now>=b.start&&now<=b.end, back=function(d){ var x=new Date(d); x.setDate(x.getDate()-7); return x; };
      var ps=back(b.start), pe=back(partial?now:b.end), C={}, O={};
      history.forEach(function(h){ each(h,function(k,t){ if(!t) return;
        if(t>=+b.start&&t<=+b.end) C[k]=(C[k]||0)+1; else if(t>=+ps&&t<=+pe) O[k]=(O[k]||0)+1; }); });
      var than=partial?'by this point last week':'the week before';
      // more returns is not good news, so that chip is coloured the other way round
      function d(k,label,less){ var c=C[k]||0, o=O[k]||0, diff=c-o, good=less?-diff:diff, col=good>0?'var(--st)':good<0?'var(--dt)':'var(--t2)', ar=diff>0?'▲':diff<0?'▼':'•'; return '<span class="pg-chip"><b>'+label+'</b> '+c+' <em style="color:'+col+'">'+ar+' '+Math.abs(diff)+'</em> <span class="pg-than">vs '+o+' '+than+'</span></span>'; }
      var host=$('rpt-week-kpis'); if(!host) return;
      var line=$('rpt-delta'); if(!line){ line=document.createElement('div'); line.id='rpt-delta'; line.className='pg-chips'; host.parentNode.insertBefore(line,host.nextSibling); }
      var fd=function(x){ return x.toLocaleDateString('en-IN',{weekday:'short',day:'numeric',month:'short'}); };
      line.innerHTML=d('packed','Packed')+d('dispatch','Dispatched')+d('grn','GRNs')+d('return','Returns',true)+
        '<div class="pg-note">'+(partial?'Week in progress: compared with '+fd(ps)+' to '+fd(pe)+', '+pe.toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})+'.':'Compared with the full week '+fd(ps)+' to '+fd(pe)+'.')+'</div>';
    }catch(e){ console.warn('weekDelta',e); }
  }
  var _rr=window.renderReports;
  function reports(){ try{ if(_rr) _rr(); }catch(e){ console.warn('renderReports',e); } tidyReports(); weekDelta(); }

  function install(){
    if(typeof history==='undefined'||typeof SKUS==='undefined'){ return setTimeout(install,400); }
    window.renderAnalytics=analytics; window.renderFinance=finance; window.renderReports=reports;
    // the week selector calls renderReports from an inline handler, which now resolves to the new one
    var active=document.querySelector('.page.active'); var id=active&&active.id;
    if(id==='page-analytics') analytics(); else if(id==='page-finance') finance(); else if(id==='page-reports') reports();
  }
  if(document.readyState==='loading') document.addEventListener('DOMContentLoaded',install); else install();
})();
