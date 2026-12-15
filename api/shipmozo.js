/* ═══════════════════════════════════════════════════════════════════
   Shipmozo server function for the CaratLane WMS  (Vercel serverless)
   -------------------------------------------------------------------
   The browser NEVER sees the Shipmozo keys. The WMS page calls this file
   (POST /api/shipmozo) with the logged-in user's Supabase login token; this
   file checks the token, then talks to Shipmozo with the keys stored in
   Vercel → Project → Settings → Environment Variables:

     SHIPMOZO_PUBLIC_KEY      (Shipmozo panel → Profile)
     SHIPMOZO_PRIVATE_KEY     (Shipmozo panel → Profile)
     SHIPMOZO_WAREHOUSE_ID    (optional – the pickup warehouse id; if left out
                               the default warehouse on the Shipmozo account is used)
     SUPABASE_ANON_KEY        (optional – falls back to the key already public in the WMS)

   Actions (body: {action:'…', …}):
     status   – checks keys + lists the Shipmozo pickup warehouses
     rates    – courier prices for a lane (also tells if the pincode is serviceable)
     book     – push order → assign chosen courier → (schedule pickup) → AWB + label
     label    – fresh label PDF link for an AWB
     track    – tracking for an AWB
     cancel   – cancel a booked shipment (needs the Shipmozo order id + AWB)
   ═══════════════════════════════════════════════════════════════════ */
'use strict';

const BASE = 'https://shipping-api.com/app/api/v1';   // no trailing slash (Shipmozo guide §1)
const SUPA_URL = process.env.SUPABASE_URL || 'https://lqpqsrdxcxefxvobmnjc.supabase.co';
const SUPA_ANON = process.env.SUPABASE_ANON_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxxcHFzcmR4Y3hlZnh2b2JtbmpjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODA1NjU3OTcsImV4cCI6MjA5NjE0MTc5N30.6KhLZw5gu0PqGCAPex6sYAOcYJtz89Xm1abRtUbKnEM';

// Roles that may book a shipment (spends Shipmozo wallet money). Viewers cannot.
const ALLOWED_ROLES = ['admin', 'supervisor', 'packer', 'picker'];
const BOOK_ROLES = ['admin', 'supervisor', 'packer'];

function reply(res, code, body) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) { return {}; }
}

// ── who is calling? (valid Supabase login + a WMS role) ─────────────────
async function authenticate(req) {
  const h = req.headers['authorization'] || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!token) return { ok: false, code: 401, msg: 'Not logged in' };
  try {
    const u = await fetch(`${SUPA_URL}/auth/v1/user`, { headers: { apikey: SUPA_ANON, Authorization: `Bearer ${token}` } });
    if (!u.ok) return { ok: false, code: 401, msg: 'Login expired — please log in again' };
    const user = await u.json();
    const p = await fetch(`${SUPA_URL}/rest/v1/user_profiles?id=eq.${encodeURIComponent(user.id)}&select=role,full_name`,
      { headers: { apikey: SUPA_ANON, Authorization: `Bearer ${token}` } });
    const rows = p.ok ? await p.json() : [];
    const role = rows && rows[0] && rows[0].role;
    if (!role || !ALLOWED_ROLES.includes(role)) return { ok: false, code: 403, msg: 'Your WMS role cannot use Shipmozo' };
    return { ok: true, role, name: (rows[0].full_name || user.email || 'user') };
  } catch (e) {
    return { ok: false, code: 502, msg: 'Could not verify login' };
  }
}

// ── Shipmozo call. Returns {ok, message, data}. Never throws. ───────────
async function sz(method, path, payload) {
  const pub = process.env.SHIPMOZO_PUBLIC_KEY, priv = process.env.SHIPMOZO_PRIVATE_KEY;
  if (!pub || !priv) return { ok: false, message: 'Shipmozo keys are not set up on the server yet (Vercel environment variables)', data: null, notConfigured: true };
  const headers = { 'public-key': pub, 'private-key': priv, 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0 (compatible; EPS-WMS/1.0)' };
  const opt = { method, headers };
  if (method !== 'GET') { headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(payload || {}); }
  try {
    const r = await fetch(BASE + path, opt);
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch (e) { return { ok: false, message: `Shipmozo returned an unreadable reply (HTTP ${r.status}): ${String(text).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)}`, data: null }; }
    // Success is result === "1" (HTTP is usually 200 even on failure) — guide §3
    return { ok: String(j.result) === '1', message: j.message || '', data: j.data, raw: j };
  } catch (e) {
    return { ok: false, message: 'Could not reach Shipmozo: ' + (e.message || e), data: null };
  }
}
function errText(r) {
  const d = r && r.data;
  if (d && typeof d === 'object' && !Array.isArray(d) && d.error) return String(typeof d.error === 'string' ? d.error : JSON.stringify(d.error));
  return r && r.message ? String(r.message) : 'Shipmozo error';
}

// ── helpers ─────────────────────────────────────────────────────────────
const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
const digits = v => String(v == null ? '' : v).replace(/\D/g, '');

async function pickWarehouse(wantedId) {
  const r = await sz('GET', '/get-warehouses');
  if (!r.ok) return { err: errText(r), notConfigured: r.notConfigured };
  const list = Array.isArray(r.data) ? r.data : [];
  const want = wantedId || process.env.SHIPMOZO_WAREHOUSE_ID || '';
  let w = want ? list.find(x => String(x.id) === String(want)) : null;
  if (!w) w = list.find(x => String(x.default || '').toUpperCase() === 'YES') || list[0];
  if (!w) return { err: 'No pickup warehouse found on the Shipmozo account — create one in the Shipmozo panel first' };
  const pin = digits(w.pin_code || w.pincode || w.pin || w.address_pin_code || w.postal_code);
  return { id: String(w.id), title: w.address_title || w.title || w.name || '', pin, list };
}

// pincode → city/state (India Post public API). Returns {city,state} or null.
async function pinToCityState(pin) {
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 6000);
    const r = await fetch(`https://api.postalpincode.in/pincode/${pin}`, { signal: ctl.signal }); clearTimeout(t);
    const j = await r.json();
    const po = j && j[0] && j[0].PostOffice && j[0].PostOffice[0];
    if (!po) return null;
    return { city: po.District || po.Block || po.Name, state: po.State };
  } catch (e) { return null; }
}

// Shipmozo order_id: ≤20 chars, letters/numbers only, unique.
function szOrderId(ref) {
  const clean = String(ref || '').replace(/[^A-Za-z0-9]/g, '');
  if (!clean) return 'WMS' + Date.now();
  if (clean.length <= 20) return clean;
  let h = 0; for (const ch of clean) h = (h * 31 + ch.charCodeAt(0)) >>> 0;      // keeps long ids unique
  return clean.slice(0, 14) + h.toString(36).toUpperCase().padStart(6, '0').slice(-6);
}

function validateLane(b) {
  const out = [];
  if (!/^\d{6}$/.test(String(b.delivery_pincode || ''))) out.push('Delivery pincode must be 6 digits');
  if (!(num(b.weight_g) > 0)) out.push('Weight is required');
  const d = b.dims || {};
  if (!(num(d.l) > 0 && num(d.w) > 0 && num(d.h) > 0)) out.push('Box length, width and height (cm) are required');
  return out;
}

// ── actions ─────────────────────────────────────────────────────────────
const actions = {
  async status() {
    const w = await pickWarehouse();
    if (w.err) return { code: 200, body: { ok: false, configured: !w.notConfigured, error: w.err } };
    return { code: 200, body: { ok: true, configured: true, warehouse: { id: w.id, title: w.title, pin: w.pin }, warehouses: w.list.map(x => ({ id: String(x.id), title: x.address_title || x.title || x.name, default: x.default })) } };
  },

  async rates(b) {
    const bad = validateLane(b); if (bad.length) return { code: 200, body: { ok: false, error: bad.join(' · ') } };
    const w = await pickWarehouse(b.warehouse_id);
    if (w.err) return { code: 200, body: { ok: false, error: w.err } };
    if (!w.pin) return { code: 200, body: { ok: false, error: 'Could not read the pickup pincode of the Shipmozo warehouse' } };
    const r = await sz('POST', '/rate-calculator', {
      pickup_pincode: Number(w.pin), delivery_pincode: Number(b.delivery_pincode),
      payment_type: 'PREPAID', shipment_type: 'FORWARD', order_amount: Math.max(1, Math.round(num(b.order_amount))),
      type_of_package: 'SPS', rov_type: 'ROV_OWNER',
      weight: Math.round(num(b.weight_g)),
      dimensions: [{ no_of_box: '1', length: String(num(b.dims.l)), width: String(num(b.dims.w)), height: String(num(b.dims.h)) }]
    });
    if (!r.ok) return { code: 200, body: { ok: false, error: errText(r) } };
    const list = (Array.isArray(r.data) ? r.data : []).map(c => ({
      id: c.id, name: c.name, eta: c.estimated_delivery || '', total: num(c.total_charges), shipping: num(c.shipping_charges),
      gst: num(c.gst), pickup_auto: String(c.pickups_automatically_scheduled || '').toUpperCase() === 'YES',
      from_zone: c.from_zone, to_zone: c.to_zone
    })).sort((a, z) => a.total - z.total);
    return { code: 200, body: { ok: true, warehouse: { id: w.id, title: w.title, pin: w.pin }, couriers: list, serviceable: list.length > 0 } };
  },

  async book(b, who) {
    if (!BOOK_ROLES.includes(who.role)) return { code: 403, body: { ok: false, error: 'Only admin, supervisor or packer can book a Shipmozo shipment' } };
    const bad = validateLane(b);
    if (!b.courier_id) bad.push('Pick a courier first');
    if (!b.consignee_name) bad.push('Recipient name is required');
    if (!b.address) bad.push('Address is required');
    const phone = digits(b.phone).slice(-10);
    if (phone.length !== 10) bad.push('Phone must be 10 digits');
    if (!Array.isArray(b.items) || !b.items.length) bad.push('Order has no items');
    if (!b.order_ref) bad.push('Order id missing');
    if (bad.length) return { code: 200, body: { ok: false, error: bad.join(' · ') } };

    const w = await pickWarehouse(b.warehouse_id);
    if (w.err) return { code: 200, body: { ok: false, error: w.err } };

    // city / state: use what the screen sent, else look up from pincode
    let city = (b.city || '').trim(), state = (b.state || '').trim();
    if (!city || !state) {
      const cs = await pinToCityState(b.delivery_pincode);
      if (cs) { city = city || cs.city; state = state || cs.state; }
    }
    if (!city || !state) return { code: 200, body: { ok: false, error: 'Could not work out the city/state for this pincode — type them in the City and State boxes', needCityState: true } };

    const orderId = szOrderId(b.order_ref);
    const payload = {
      order_id: orderId,
      order_date: new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10),   // today in IST
      consignee_name: String(b.consignee_name).slice(0, 100),
      consignee_phone: Number(phone),
      consignee_address_line_one: String(b.address).slice(0, 200),
      consignee_pin_code: Number(b.delivery_pincode),
      consignee_city: city, consignee_state: state,
      product_detail: b.items.map(i => ({
        name: String(i.name || i.sku).slice(0, 100), sku_number: String(i.sku), quantity: Math.max(1, Math.round(num(i.qty))),
        unit_price: Math.max(0, num(i.price)), product_category: 'Apparel'
      })),
      payment_type: 'PREPAID',
      weight: Math.round(num(b.weight_g)),
      length: num(b.dims.l), width: num(b.dims.w), height: num(b.dims.h),
      warehouse_id: w.id,
      type_of_package: 'SPS'
    };
    if (b.ewaybill) payload.gst_ewaybill_number = String(b.ewaybill).trim();

    // 1) push order   ("Order is already scheduled" counts as success — guide §5)
    const push = await sz('POST', '/push-order', payload);
    const pd = push.data && !Array.isArray(push.data) ? push.data : {};
    if (!push.ok) return { code: 200, body: { ok: false, step: 'push', error: errText(push), needEwaybill: /e-?way/i.test(errText(push)) } };
    const szId = String(pd.order_id || '');
    if (!szId) return { code: 200, body: { ok: false, step: 'push', error: 'Shipmozo did not return an order id' } };

    // 2) assign the courier chosen on screen
    const asg = await sz('POST', '/assign-courier', { order_id: szId, courier_id: Number(b.courier_id) || b.courier_id });
    if (!asg.ok) return { code: 200, body: { ok: false, step: 'assign', shipmozo_order_id: szId, error: errText(asg) + ' — the order is created at Shipmozo but has no courier yet; try again' } };

    // 3) schedule pickup only where the courier doesn't do it automatically
    let pickup = 'automatic';
    if (!b.pickup_auto) {
      const sp = await sz('POST', '/schedule-pickup', { order_id: szId });
      pickup = sp.ok ? 'scheduled' : 'failed: ' + errText(sp);
    }

    // 4) read back AWB + courier (assign reply shape differs between couriers)
    let awb = '', courier = '', lr = '';
    const ad = asg.data && !Array.isArray(asg.data) ? asg.data : {};
    awb = ad.awb_number || ad.awb || ''; courier = ad.courier_company || ad.courier || ''; lr = ad.lr_number || '';
    if (!awb) {
      const det = await sz('GET', `/get-order-detail/${encodeURIComponent(szId)}`);
      const dd = Array.isArray(det.data) ? det.data[0] : det.data;
      const sd = dd && (Array.isArray(dd.shipping_details) ? dd.shipping_details[0] : dd.shipping_details);
      if (sd) { awb = sd.awb_number || ''; courier = courier || sd.courier_company || ''; lr = lr || sd.lr_number || ''; }
    }
    if (!awb) return { code: 200, body: { ok: false, step: 'awb', shipmozo_order_id: szId, error: 'Courier assigned but the AWB is not visible yet — open the Shipmozo panel or press Book again in a minute' } };

    // 5) label (PDF link)
    let label = '';
    const lb = await sz('GET', `/get-order-label/${encodeURIComponent(awb)}?type_of_label=PDF`);
    if (lb.ok) { const l0 = Array.isArray(lb.data) ? lb.data[0] : lb.data; label = (l0 && (l0.label || l0.url || l0.file)) || ''; }

    return { code: 200, body: { ok: true, shipmozo_order_id: szId, awb, courier, lr_number: lr, pickup, label, city, state, warehouse: w.title } };
  },

  async label(b) {
    if (!b.awb) return { code: 200, body: { ok: false, error: 'AWB required' } };
    const lb = await sz('GET', `/get-order-label/${encodeURIComponent(b.awb)}?type_of_label=PDF`);
    if (!lb.ok) return { code: 200, body: { ok: false, error: errText(lb) } };
    const l0 = Array.isArray(lb.data) ? lb.data[0] : lb.data;
    return { code: 200, body: { ok: true, label: (l0 && (l0.label || l0.url || l0.file)) || '' } };
  },

  async track(b) {
    if (!b.awb) return { code: 200, body: { ok: false, error: 'AWB required' } };
    const t = await sz('GET', `/track-order?awb_number=${encodeURIComponent(b.awb)}`);
    if (!t.ok) return { code: 200, body: { ok: false, error: errText(t) } };
    return { code: 200, body: { ok: true, tracking: t.data } };
  },

  async cancel(b, who) {
    if (!['admin', 'supervisor'].includes(who.role)) return { code: 403, body: { ok: false, error: 'Only admin or supervisor can cancel a Shipmozo shipment' } };
    if (!b.shipmozo_order_id || !b.awb) return { code: 200, body: { ok: false, error: 'Shipmozo order id and AWB required' } };
    const c = await sz('POST', '/cancel-order', { order_id: String(b.shipmozo_order_id), awb_number: String(b.awb) });
    return { code: 200, body: c.ok ? { ok: true } : { ok: false, error: errText(c) } };
  }
};

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return reply(res, 405, { ok: false, error: 'POST only' });
  const auth = await authenticate(req);
  if (!auth.ok) return reply(res, auth.code, { ok: false, error: auth.msg });
  const b = await readBody(req);
  const fn = actions[b.action];
  if (!fn) return reply(res, 400, { ok: false, error: 'Unknown action' });
  try {
    const out = await fn(b, auth);
    // log who did what (never log keys)
    console.log(JSON.stringify({ t: new Date().toISOString(), action: b.action, user: auth.name, order: b.order_ref || b.awb || '', ok: out.body && out.body.ok }));
    return reply(res, out.code, out.body);
  } catch (e) {
    console.error('shipmozo handler error', e);
    return reply(res, 500, { ok: false, error: 'Server error' });
  }
};
module.exports._test = { szOrderId, validateLane };
