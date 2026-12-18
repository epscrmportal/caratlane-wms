// Shipmozo pickup manifest — Dispatch page section.
// Lists every Shipmozo parcel booked on a chosen day, grouped by courier, and prints
// a sheet with a signature block so the pickup person can sign for the parcels.
// Read-only: it only reads order_events / orders / history. Nothing is written.
(function () {
  'use strict';
  var CARD_ID = 'smm-card';

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function cleanCourier(c) {
    var t = String(c || '');
    t = t.replace(/^[sS]?hipmozo *- */, '').replace(/ *[0-9.]+ *kg/ig, '').replace(/ +(Surface|Air)$/i, '');
    return t.trim() || 'Courier';
  }
  // IST calendar day (YYYY-MM-DD) of an ISO timestamp
  function istDay(iso) {
    var d = new Date(new Date(iso).getTime() + 330 * 60000);
    return d.toISOString().slice(0, 10);
  }
  function todayIst() { return istDay(new Date().toISOString()); }
  function dmy(day) { var p = day.split('-'); return p[2] + '-' + p[1] + '-' + p[0]; }

  var rowsCache = [];

  async function load(day) {
    if (typeof supa === 'undefined' || !supa) throw new Error('Not connected');
    // Window of the IST day, with a day of margin each side, then filter exactly.
    var from = new Date(new Date(day + 'T00:00:00Z').getTime() - 330 * 60000 - 86400000).toISOString();
    var to = new Date(new Date(day + 'T00:00:00Z').getTime() - 330 * 60000 + 2 * 86400000).toISOString();
    var r = await supa.from('order_events').select('order_id,event_type,detail,created_at')
      .in('event_type', ['shipmozo_booked', 'shipmozo_cancelled', 'dispatch_confirmed'])
      .gte('created_at', from).lte('created_at', to).order('created_at', { ascending: true });
    if (r.error) throw r.error;
    var last = {}, confirmed = {};
    (r.data || []).forEach(function (e) {
      var d = typeof e.detail === 'string' ? JSON.parse(e.detail) : (e.detail || {});
      if (e.event_type === 'shipmozo_booked') { if (d.awb) last[e.order_id] = { e: e, d: d }; }
      else if (e.event_type === 'shipmozo_cancelled') { delete last[e.order_id]; }
      else if (e.event_type === 'dispatch_confirmed') { confirmed[e.order_id] = true; }
    });
    var list = Object.keys(last).map(function (id) { return last[id]; })
      .filter(function (x) { return istDay(x.e.created_at) === day; });
    var ids = list.map(function (x) { return x.e.order_id; });
    var O = {}, H = {};
    if (ids.length) {
      var o = await supa.from('orders').select('id,customer_name,address,pincode,phone').in('id', ids);
      (o.data || []).forEach(function (x) { O[x.id] = x; });
      var h = await supa.from('history').select('order_id,detail,voided').eq('type', 'dispatch').in('order_id', ids);
      (h.data || []).forEach(function (x) { if (!x.voided) H[x.order_id] = x.detail || ''; });
    }
    return list.map(function (x) {
      var id = x.e.order_id, o2 = O[id] || {}, dt = H[id] || '';
      var w = /Weight: *([0-9.]+) *kg/i.exec(dt);
      var pc = x.d.pincode || o2.pincode || '';
      return {
        order: id, awb: x.d.awb, courier: cleanCourier(x.d.courier),
        name: o2.customer_name || '', pin: pc, weight: w ? w[1] : '',
        dispatched: !!H[id] || !!confirmed[id], time: x.e.created_at
      };
    }).sort(function (a, b) { return a.courier.localeCompare(b.courier) || a.order.localeCompare(b.order); });
  }

  function tableHtml(rows) {
    if (!rows.length) return '<div style="padding:10px;color:var(--t2)">No Shipmozo parcels booked on this day.</div>';
    var h = '<table style="width:100%;border-collapse:collapse;font-size:11px"><thead><tr>' +
      ['#', 'Courier', 'AWB', 'Order', 'Consignee', 'Pincode', 'Wt (kg)', 'Dispatched'].map(function (t) {
        return '<th style="text-align:left;padding:6px;border-bottom:0.5px solid var(--b);color:var(--t2)">' + t + '</th>';
      }).join('') + '</tr></thead><tbody>';
    rows.forEach(function (r, i) {
      h += '<tr><td style="padding:5px 6px;border-bottom:0.5px solid var(--b)">' + (i + 1) + '</td>' +
        '<td style="padding:5px 6px;border-bottom:0.5px solid var(--b)">' + esc(r.courier) + '</td>' +
        '<td style="padding:5px 6px;border-bottom:0.5px solid var(--b);font-family:monospace">' + esc(r.awb) + '</td>' +
        '<td style="padding:5px 6px;border-bottom:0.5px solid var(--b)">' + esc(r.order) + '</td>' +
        '<td style="padding:5px 6px;border-bottom:0.5px solid var(--b)">' + esc(r.name) + '</td>' +
        '<td style="padding:5px 6px;border-bottom:0.5px solid var(--b)">' + esc(r.pin) + '</td>' +
        '<td style="padding:5px 6px;border-bottom:0.5px solid var(--b)">' + esc(r.weight) + '</td>' +
        '<td style="padding:5px 6px;border-bottom:0.5px solid var(--b)">' + (r.dispatched ? 'Yes' : '<b style="color:#b45309">Not yet</b>') + '</td></tr>';
    });
    return h + '</tbody></table>';
  }

  function printHtml(day, rows) {
    var by = {};
    rows.forEach(function (r) { (by[r.courier] = by[r.courier] || []).push(r); });
    var body = '';
    var n = 0;
    Object.keys(by).sort().forEach(function (c) {
      body += '<h3>' + esc(c) + ' &mdash; ' + by[c].length + ' parcel' + (by[c].length > 1 ? 's' : '') + '</h3>' +
        '<table><thead><tr><th>#</th><th>AWB</th><th>Order</th><th>Consignee</th><th>Pincode</th><th>Wt (kg)</th><th>Picked &#10003;</th></tr></thead><tbody>';
      by[c].forEach(function (r) {
        n++;
        body += '<tr><td>' + n + '</td><td class="m">' + esc(r.awb) + '</td><td>' + esc(r.order) + '</td><td>' + esc(r.name) +
          '</td><td>' + esc(r.pin) + '</td><td>' + esc(r.weight) + '</td><td class="b"></td></tr>';
      });
      body += '</tbody></table>';
    });
    var sum = Object.keys(by).sort().map(function (c) { return esc(c) + ': ' + by[c].length; }).join(' &nbsp;|&nbsp; ');
    return '<!doctype html><html><head><meta charset="utf-8"><title>Shipmozo Pickup Manifest ' + dmy(day) + '</title><style>' +
      '@page{size:A4;margin:12mm}body{font-family:Arial,sans-serif;font-size:12px;color:#111}' +
      'h2{margin:0 0 2px}h3{margin:16px 0 4px;font-size:13px}.sub{color:#444;margin-bottom:8px}' +
      'table{width:100%;border-collapse:collapse}th,td{border:1px solid #888;padding:5px 6px;text-align:left}' +
      'th{background:#eee}.m{font-family:monospace}.b{width:60px}' +
      '.sig{margin-top:28px;display:flex;gap:30px;page-break-inside:avoid}.sig div{flex:1}' +
      '.line{border-bottom:1px solid #000;height:34px;margin-bottom:4px}' +
      '</style></head><body>' +
      '<h2>EPS Worldwide Integrated Logistics Pvt Ltd &mdash; Bhiwandi Warehouse</h2>' +
      '<div class="sub"><b>Shipmozo Pickup Manifest</b> &nbsp;|&nbsp; Date: <b>' + dmy(day) + '</b> &nbsp;|&nbsp; Total parcels: <b>' + rows.length + '</b><br>' + sum + '</div>' +
      body +
      '<p style="margin-top:14px">I confirm that I have received the above <b>' + rows.length + '</b> parcel(s) in good condition for pickup.</p>' +
      '<div class="sig"><div><div class="line"></div>Pickup person name</div><div><div class="line"></div>Mobile / Vehicle no.</div>' +
      '<div><div class="line"></div>Signature &amp; time</div><div><div class="line"></div>EPS handover (name &amp; sign)</div></div>' +
      '<script>window.onload=function(){setTimeout(function(){window.print()},300)}<\/script></body></html>';
  }

  async function refresh() {
    var day = document.getElementById('smm-date').value || todayIst();
    var box = document.getElementById('smm-body');
    var cnt = document.getElementById('smm-count');
    box.innerHTML = '<div style="padding:10px;color:var(--t2)">Loading…</div>';
    try {
      rowsCache = await load(day);
      box.innerHTML = tableHtml(rowsCache);
      cnt.textContent = rowsCache.length + ' parcel' + (rowsCache.length === 1 ? '' : 's');
    } catch (e) {
      rowsCache = [];
      box.innerHTML = '<div style="padding:10px;color:var(--red,#f87171)">Could not load: ' + esc(e.message || e) + '</div>';
    }
  }

  function printNow() {
    var day = document.getElementById('smm-date').value || todayIst();
    if (!rowsCache.length) { if (typeof _toast === 'function') _toast('No Shipmozo parcels to print for this day', 'e'); return; }
    var w = window.open('', '_blank');
    if (!w) { if (typeof _toast === 'function') _toast('Allow pop-ups to print the manifest', 'e'); return; }
    w.document.open(); w.document.write(printHtml(day, rowsCache)); w.document.close();
  }

  function ensure() {
    var page = document.getElementById('page-dispatch');
    if (!page || document.getElementById(CARD_ID)) return;
    var card = document.createElement('div');
    card.id = CARD_ID;
    card.className = 'panel';
    card.style.cssText = 'margin-bottom:14px';
    card.innerHTML =
      '<div class="ph"><i class="ti ti-truck-delivery"></i>Shipmozo Pickup Manifest</div><div class="pb">' +
      '<div style="font-size:10px;color:var(--t2);margin-bottom:8px;line-height:1.5">All Shipmozo parcels booked on the chosen day, grouped by courier. Print it, get the pickup person to sign, and keep it as the pickup record.</div>' +
      '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:10px">' +
      '<label for="smm-date" style="font-size:10px;font-weight:600;color:var(--t2)">Date:</label>' +
      '<input type="date" id="smm-date" style="padding:6px 9px;font-size:11px;border:0.5px solid var(--b);border-radius:4px">' +
      '<button class="btn-primary" id="smm-print"><i class="ti ti-printer"></i>Print manifest (with signature)</button>' +
      '<span id="smm-count" style="font-size:11px;color:var(--t2)"></span></div>' +
      '<div id="smm-body" style="overflow-x:auto"></div></div>';
    var log = document.getElementById('disp-dispatch-log');
    // Place the card INSIDE the Dispatch page (never outside it), just above the Dispatched orders list.
    var anchor = log;
    while (anchor && anchor.parentElement !== page) anchor = anchor.parentElement;
    if (anchor) {
      var prev = anchor.previousElementSibling, n = 0;
      while (prev && n < 3 && (prev.classList.contains('sep') || prev.classList.contains('stitle') || prev.id === 'dispatch-log-search')) { anchor = prev; prev = prev.previousElementSibling; n++; }
      page.insertBefore(card, anchor);
    } else page.appendChild(card);
    document.getElementById('smm-date').value = todayIst();
    document.getElementById('smm-print').onclick = printNow;
    document.getElementById('smm-date').onchange = refresh;
    refresh();
  }

  function hookNav() {
    if (typeof window.nav !== 'function' || window.nav.__smm) return;
    var orig = window.nav;
    var wrapped = function (p) {
      var r = orig.apply(this, arguments);
      if (p === 'dispatch') setTimeout(function () { ensure(); var c = document.getElementById(CARD_ID); if (c && document.getElementById('smm-date')) refresh(); }, 50);
      return r;
    };
    wrapped.__smm = true;
    window.nav = wrapped;
  }

  hookNav();
  setTimeout(hookNav, 1500);
  setTimeout(ensure, 1500);
})();
