// Deco Hogar Perú · servicio de la página (Cloudflare Pages, modo avanzado)
// Comprobantes de pago + opiniones de clientes (sin cuentas) con aprobación.
// Requiere un KV enlazado con el nombre PROOFS. Para el panel de moderación agrega
// la variable secreta ADMIN_KEY. Con AUTOPUBLICAR = si las opiniones se publican al instante;
// si no, esperan tu aprobación en /admin.html.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname, m = request.method;
    try {
      if (p === '/api/health') return J({ ok: true, kv: !!env.PROOFS, admin: !!env.ADMIN_KEY, auto: String(env.AUTOPUBLICAR || '').toLowerCase() === 'si', enlaces: Object.keys(env).filter((k) => k !== 'ASSETS') });
      if (p === '/api/upload' && m === 'POST') return subir(request, env, url);
      let r = p.match(/^\/api\/p\/([a-f0-9]{32})$/);
      if (r && m === 'GET') return ver(r[1], env);
      r = p.match(/^\/api\/photo\/([a-f0-9]{32})$/);
      if (r && m === 'GET') return foto(r[1], env);
      if (p === '/api/reviews' && m === 'GET') return opiniones(env, url);
      if (m === 'POST') {
        if (!mismoOrigen(request, url)) return J({ error: 'origen' }, 403);
        if (p === '/api/rphoto') return subirFoto(request, env);
        if (p === '/api/review') return nuevaOpinion(request, env);
        if (p === '/api/admin/review') return adminAccion(request, env);
      }
      if (p === '/api/admin/reviews' && m === 'GET') return adminLista(request, env);
      if (p.startsWith('/api/')) return J({ error: 'no-encontrado' }, 404);
    } catch (e) {
      return J({ error: 'servidor' }, 500);
    }
    return env.ASSETS.fetch(request);
  }
};

/* ---------- utilidades ---------- */
function J(o, s = 200, h = {}) {
  return new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...h } });
}
function mismoOrigen(request, url) {
  const org = request.headers.get('origin');
  if (!org) return true;
  try { return new URL(org).host === url.host; } catch (e) { return false; }
}
const enc = new TextEncoder();
const hex = (u8) => [...u8].map((b) => b.toString(16).padStart(2, '0')).join('');
const rnd = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));
async function sha(s) { return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))); }
function igual(a, b) { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; }
async function json(request) { try { return await request.json(); } catch (e) { return {}; } }
const limpia = (s, n) => String(s || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
// límite de envíos por IP: max veces en la ventana de 'horas'
async function limite(env, request, clave, max, horas = 1) {
  const ip = request.headers.get('cf-connecting-ip') || 'x';
  const k = 'rl:' + clave + ':' + ip + ':' + Math.floor(Date.now() / (3600000 * horas));
  const n = parseInt((await env.PROOFS.get(k)) || '0', 10);
  if (n >= max) return false;
  await env.PROOFS.put(k, String(n + 1), { expirationTtl: 3600 * horas * 2 });
  return true;
}

/* ---------- opiniones ---------- */
async function subirFoto(request, env) {
  if (!env.PROOFS) return J({ error: 'sin-almacenamiento' }, 501);
  if (!(request.headers.get('content-type') || '').startsWith('image/jpeg')) return J({ error: 'tipo' }, 415);
  if (!(await limite(env, request, 'ph', 6))) return J({ error: 'limite' }, 429);
  const buf = await request.arrayBuffer();
  if (buf.byteLength < 1000 || buf.byteLength > 1800000) return J({ error: 'tamano' }, 413);
  const b = new Uint8Array(buf, 0, 3);
  if (!(b[0] === 255 && b[1] === 216 && b[2] === 255)) return J({ error: 'tipo' }, 415);
  const id = rnd(16);
  await env.PROOFS.put('ph:' + id, buf, { expirationTtl: 31536000, metadata: { t: Date.now() } });
  return J({ id });
}
async function nuevaOpinion(request, env) {
  if (!env.PROOFS) return J({ error: 'sin-almacenamiento' }, 501);
  const b = await json(request);
  if (b.website) return J({ ok: true, published: false }); // campo trampa para robots
  const nombre = limpia(b.name, 40), distrito = limpia(b.district, 40);
  const e = Math.round(+b.rating), t = limpia(b.text, 600);
  if (nombre.length < 2) return J({ error: 'nombre' }, 400);
  if (distrito.length < 3) return J({ error: 'distrito' }, 400);
  if (!(e >= 1 && e <= 5)) return J({ error: 'estrellas' }, 400);
  if (t.length < 10) return J({ error: 'texto' }, 400);
  if (/https?:|www\.|\.com\b|\.pe\b|\.net\b/i.test(t + ' ' + nombre + ' ' + distrito)) return J({ error: 'enlaces' }, 400);
  if (b.consent !== true) return J({ error: 'permiso' }, 400);
  const foto = /^[a-f0-9]{32}$/.test(b.photo || '') ? b.photo : '';
  if (!foto) return J({ error: 'foto' }, 400);
  const existe = await env.PROOFS.list({ prefix: 'ph:' + foto, limit: 1 });
  if (!existe.keys.length) return J({ error: 'foto' }, 400);
  if (!(await limite(env, request, 'op', 3, 24))) return J({ error: 'limite' }, 429);
  const auto = String(env.AUTOPUBLICAR || '').toLowerCase() === 'si';
  const id = String(9999999999999 - Date.now()).padStart(13, '0') + '-' + rnd(3);
  const o = { id, n: nombre, d: distrito, e, t, i: foto, f: new Date().toISOString().slice(0, 10), s: auto ? 'o' : 'p' };
  await env.PROOFS.put('rv:' + id, JSON.stringify(o), { metadata: { s: o.s } });
  return J({ ok: true, published: auto });
}
async function opiniones(env, url) {
  if (!env.PROOFS) return J({ reviews: [] }, 200, { 'cache-control': 'public, max-age=60' });
  const l = await env.PROOFS.list({ prefix: 'rv:', limit: 300 });
  const ok = l.keys.filter((k) => k.metadata && k.metadata.s === 'o').slice(0, 30);
  const out = [];
  for (const k of ok) {
    const o = await env.PROOFS.get(k.name, 'json');
    if (o) out.push({ n: o.n, e: o.e, t: o.t, d: o.d, f: o.f, i: o.i ? url.origin + '/api/photo/' + o.i : '' });
  }
  return J({ reviews: out }, 200, { 'cache-control': 'public, max-age=60' });
}
async function foto(id, env) {
  if (!env.PROOFS) return new Response('No disponible', { status: 501 });
  const b = await env.PROOFS.get('ph:' + id, 'arrayBuffer');
  if (!b) return new Response('No encontrado', { status: 404 });
  return new Response(b, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'public, max-age=86400' } });
}

/* ---------- moderación (solo la dueña/el dueño) ---------- */
async function admin(request, env) {
  if (!env.ADMIN_KEY || !env.PROOFS) return false;
  if (!(await limite(env, request, 'adm', 40))) return false;
  const k = request.headers.get('x-admin-key') || '';
  return igual(await sha(k), await sha(env.ADMIN_KEY));
}
async function adminLista(request, env) {
  if (!(await admin(request, env))) return J({ error: 'no-autorizado' }, 401);
  const l = await env.PROOFS.list({ prefix: 'rv:', limit: 300 });
  const out = [];
  for (const k of l.keys) { const o = await env.PROOFS.get(k.name, 'json'); if (o) out.push(o); }
  out.sort((a, b) => (a.s === b.s ? (a.id < b.id ? -1 : 1) : a.s === 'p' ? -1 : 1));
  return J({ reviews: out });
}
async function adminAccion(request, env) {
  if (!(await admin(request, env))) return J({ error: 'no-autorizado' }, 401);
  const b = await json(request);
  const key = 'rv:' + String(b.id || '').replace(/[^0-9a-f-]/g, '');
  const o = await env.PROOFS.get(key, 'json');
  if (!o) return J({ error: 'no-encontrado' }, 404);
  if (b.action === 'delete') {
    await env.PROOFS.delete(key);
    if (o.i) await env.PROOFS.delete('ph:' + o.i);
    return J({ ok: true });
  }
  if (b.action !== 'approve' && b.action !== 'reject') return J({ error: 'accion' }, 400);
  o.s = b.action === 'approve' ? 'o' : 'x';
  await env.PROOFS.put(key, JSON.stringify(o), { metadata: { s: o.s } });
  return J({ ok: true });
}

/* ---------- comprobantes de pago ---------- */
async function subir(request, env, url) {
  if (!env.PROOFS) return J({ error: 'sin-almacenamiento' }, 501);
  if (!mismoOrigen(request, url)) return J({ error: 'origen' }, 403);
  if (!(request.headers.get('content-type') || '').startsWith('image/jpeg')) return J({ error: 'tipo' }, 415);
  if (!(await limite(env, request, 'up', 8))) return J({ error: 'limite' }, 429);
  const buf = await request.arrayBuffer();
  if (buf.byteLength < 1000 || buf.byteLength > 2500000) return J({ error: 'tamano' }, 413);
  const b = new Uint8Array(buf, 0, 3);
  if (!(b[0] === 255 && b[1] === 216 && b[2] === 255)) return J({ error: 'tipo' }, 415);
  const id = crypto.randomUUID().replace(/-/g, '');
  await env.PROOFS.put('p:' + id, buf, { expirationTtl: 5184000, metadata: { o: (request.headers.get('x-order') || '').slice(0, 40), t: Date.now() } });
  return J({ url: url.origin + '/api/p/' + id });
}
async function ver(id, env) {
  if (!env.PROOFS) return new Response('No disponible', { status: 501 });
  const b = await env.PROOFS.get('p:' + id, 'arrayBuffer');
  if (!b) return new Response('No encontrado o vencido', { status: 404, headers: { 'cache-control': 'no-store' } });
  return new Response(b, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=3600', 'x-robots-tag': 'noindex, nofollow', 'content-disposition': 'inline; filename="comprobante.jpg"' } });
}
