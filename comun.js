/* ════════════════════════════════════════════════════════════════
   Sistema de Requerimientos JJC — conexión y sesión (Supabase)
   La clave de abajo es pública por diseño: la seguridad la ponen
   las reglas de la base de datos (cada usuario solo puede hacer lo
   que su rol permite).
   ════════════════════════════════════════════════════════════════ */
const SUPABASE_URL = 'https://wcsljjqropqmgyxjgssf.supabase.co';
const SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Indjc2xqanFyb3BxbWd5eGpnc3NmIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTQ3MjgwNTQsImV4cCI6MjExMDMwNDA1NH0.oBNmLmmvIHsSAQECbxBh41YCw4mum7RiOhX8naLV58I';

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: 'req-jjc-sesion' }
});

const ROLES = {
  solicitante:       'Solicitante',
  administracion:    'Administración',
  costos:            'Costos',
  gerencia_jjc:      'Gerencia JJC',
  gerencia_marcobre: 'Gerencia de Construcción Marcobre',
  almacen:           'Almacén'
};

const $ = id => document.getElementById(id);
const correoDe = usuario => String(usuario || '').trim().toLowerCase() + '@req-jjc.local';
const esCorreoInterno = c => /@req-jjc\.local$/i.test(String(c || ''));

/* Lo que la persona escribe (usuario o correo) → correo de su cuenta */
async function correoParaIngreso(dato) {
  const { data, error } = await sb.rpc('correo_ingreso', { p_dato: String(dato || '').trim() });
  if (error) throw error;
  return data;
}

/* Traduce los mensajes de error al español */
function mensajeError(e) {
  const m = String(e?.message || e || '');
  if (/invalid login credentials/i.test(m)) return 'Usuario o contraseña incorrectos.';
  if (/banned/i.test(m)) return 'Tu cuenta está desactivada. Habla con el administrador.';
  if (/rate limit|too many/i.test(m)) return 'Demasiados intentos. Espera unos minutos.';
  if (/failed to fetch|network/i.test(m)) return 'Sin conexión. Revisa tu internet e intenta de nuevo.';
  if (/password should be|weak/i.test(m)) return 'La contraseña es muy débil. Usa al menos 10 caracteres.';
  if (/same.*password|different from the old/i.test(m)) return 'La contraseña nueva debe ser distinta de la anterior.';
  if (/email.*not.*confirmed/i.test(m)) return 'El correo de la cuenta no está confirmado. Habla con el administrador.';
  return m || 'Ocurrió un error inesperado.';
}

/* Perfil del usuario con sesión, o null */
async function perfilActual() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const { data, error } = await sb.from('perfiles').select('*').eq('id', session.user.id).maybeSingle();
  if (error || !data || !data.activo) return null;
  return data;
}

/* Para páginas internas: si no hay sesión, manda a la pantalla de ingreso */
async function exigirSesion({ soloAdmin = false } = {}) {
  const p = await perfilActual();
  if (!p) {
    await sb.auth.signOut().catch(() => {});
    location.replace('/?volver=' + encodeURIComponent(location.pathname + location.search));
    return new Promise(() => {});
  }
  if (soloAdmin && !p.es_admin) {
    location.replace('/');
    return new Promise(() => {});
  }
  return p;
}

async function salir() {
  await sb.auth.signOut().catch(() => {});
  location.replace('/');
}

function aviso(texto, tipo = 'ok') {
  let caja = $('avisos');
  if (!caja) { caja = document.createElement('div'); caja.id = 'avisos'; document.body.appendChild(caja); }
  const t = document.createElement('div');
  t.className = 'aviso ' + tipo;
  t.textContent = texto;
  caja.appendChild(t);
  setTimeout(() => t.remove(), 4500);
}

const escapar = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ════ Catálogo SAP guardado en el equipo (búsqueda instantánea) ════
   Se descarga una vez y se vuelve a bajar solo cuando Almacén carga una matriz nueva. */
let _catalogo = null;
function _bd() {
  return new Promise((ok, mal) => {
    const r = indexedDB.open('req-jjc', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result); r.onerror = () => mal(r.error);
  });
}
async function _bdLeer(k) {
  try { const db = await _bd(); return await new Promise(ok => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => ok(q.result); q.onerror = () => ok(null); }); }
  catch { return null; }
}
async function _bdGuardar(k, v) {
  try { const db = await _bd(); await new Promise(ok => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = ok; t.onerror = ok; }); }
  catch { /* sin almacenamiento local: se usa solo en memoria */ }
}
const normTxt = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
function _leerTexto(txt) {
  return (typeof txt === 'string' && txt ? txt.split('\n') : []).map(l => {
    const [codigo, descripcion, unidad] = l.split('\t');
    return { codigo: codigo || '', descripcion: descripcion || '', unidad: unidad || '', n: normTxt(descripcion) };
  }).filter(x => x.codigo && x.descripcion);
}
function catalogoLocal() {
  if (_catalogo) return _catalogo;
  _catalogo = (async () => {
    const { data: ver, error } = await sb.rpc('catalogo_version');
    if (error) throw error;
    const esperado = Number(String(ver).split('|').pop()) || 0;      // la versión trae cuántos códigos debe haber
    const completo = l => l.length > 0 && (!esperado || l.length >= esperado * 0.99);
    const g = await _bdLeer('catalogo');
    if (g && g.ver === ver) {
      const l = _leerTexto(g.txt);
      if (completo(l)) return l;                                      // copia del equipo, verificada
    }
    const { data: txt, error: e2 } = await sb.rpc('catalogo_compacto');
    if (e2) throw e2;
    const l = _leerTexto(txt);
    if (!completo(l)) throw new Error(`Catálogo incompleto (${l.length} de ${esperado})`);
    _bdGuardar('catalogo', { ver, txt });
    return l;
  })();
  _catalogo.catch(e => { console.warn('Catálogo en el equipo no disponible:', e); _catalogo = null; });
  return _catalogo;
}
/* Cuántas letras separan a de b (cambiada, sobrante, faltante o dos invertidas); max+1 si son más de max */
function _distancia(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const m = a.length, n = b.length;
  let pp = null, p = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const c = [i]; let fila = i;
    for (let j = 1; j <= n; j++) {
      let v = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (pp && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, pp[j - 2] + 1);
      c.push(v); if (v < fila) fila = v;
    }
    if (fila > max) return max + 1;
    pp = p; p = c;
  }
  return Math.min(p[n], max + 1);
}
const _palabrasDe = new WeakMap();
function _vocabulario(lista) {
  let v = _palabrasDe.get(lista);
  if (!v) { v = new Set(); for (const x of lista) for (const w of x.n.split(/[^a-z0-9ñ/."]+/)) if (w.length >= 3) v.add(w); v = [...v]; _palabrasDe.set(lista, v); }
  return v;
}
/* Busca por inicio de código o por palabras (en cualquier orden; acepta * como comodín).
   Si no encuentra nada, corrige letras cambiadas («lisotn» → «liston») y deja de lado
   las palabras que no aparecen en ninguna descripción («liston de material»). */
function buscarEnCatalogo(lista, texto, max = 40) {
  const t = normTxt(texto).replace(/[*%]/g, ' ').trim();
  if (!t) return { res: [], total: 0 };
  if (/^\d+$/.test(t)) { const r = lista.filter(x => x.codigo.startsWith(t)); return { res: r.slice(0, max), total: r.length }; }
  const pal = t.split(/\s+/).filter(Boolean);
  const ordenar = (r, p0) => r.sort((a, b) => (b.n.startsWith(p0) - a.n.startsWith(p0)) || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0));
  let r = lista.filter(x => pal.every(p => x.n.includes(p)));
  if (r.length) return { res: ordenar(r, pal[0]).slice(0, max), total: r.length };

  // Plan B: cada palabra con sus variantes más parecidas; las que no existen se omiten
  const voc = _vocabulario(lista), grupos = [], corregidas = [], omitidas = [];
  for (const p of pal) {
    if (lista.some(x => x.n.includes(p))) { grupos.push({ p, vars: [p] }); continue; }
    const tope = p.length >= 7 ? 2 : p.length >= 4 ? 1 : 0;
    let mejor = tope + 1, vars = [];
    if (tope) for (const w of voc) {
      const d = _distancia(p, w, tope);
      if (d < mejor) { mejor = d; vars = [w]; } else if (d === mejor && d <= tope) vars.push(w);
    }
    if (vars.length) { grupos.push({ p, vars: vars.slice(0, 15), corr: vars[0] }); }
    else omitidas.push(p);
  }
  // si juntas no dan resultados, se van dejando de lado las palabras del final («liston de material» → «liston de»)
  let usados = grupos.slice();
  const filtrar = gs => lista.filter(x => gs.every(g => g.vars.some(v => x.n.includes(v))));
  r = usados.length ? filtrar(usados) : [];
  while (!r.length && usados.length > 1) { omitidas.push(usados.pop().p); r = filtrar(usados); }
  if (!r.length) return { res: [], total: 0 };
  usados.filter(g => g.corr).forEach(g => corregidas.push(`«${g.p}» → «${g.corr}»`));
  const nota = [corregidas.length && `Corregido: ${corregidas.join(', ')}`, omitidas.length && `Sin resultados con «${omitidas.join('», «')}»: no se tomó en cuenta`].filter(Boolean).join('. ');
  return { res: ordenar(r, usados[0].vars[0]).slice(0, max), total: r.length, nota };
}
