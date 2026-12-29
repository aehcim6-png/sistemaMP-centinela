// Pestaña «Hoy» (2026-12-23): lo que hay que mirar y registrar al empezar el turno, en una sola pantalla. Es la de entrada para quien no tiene perfil restringido.
// No calcula nada propio: usa el estado de PM ya calculado (C.recalc), equiposFueraDeServicioAhora, C.frescuraLectura y vencEstado, así no puede decir algo distinto de las pestañas.
// Solo mira equipos que siguen en faena (eqFaena). Carga al arrancar, igual que dash.js.
const _hE = t => escapeHtml(String(t == null ? '' : t));
const HOY_DIAS_PM = 7, HOY_TOPE = 8;
const _hAbiertos = {};

export function hoyFicha(sigla) {
  return Promise.resolve(go('buscar')).then(() => { const s = $('fBuscarEq'); if (!s) return;
    // Historia completa: sin los filtros de fecha o lubricante que hayan quedado de una búsqueda anterior.
    ['fBuscarAnio', 'fBuscarDesde', 'fBuscarHasta', 'fBuscarLub'].forEach(id => { const f = $(id); if (f) f.value = ''; });
    s.value = sigla; renders.buscar();
    const h = $('historiaEq'); if (h) h.scrollIntoView({ block: 'start' }); });
}
export function hoyVerTodos(id) { _hAbiertos[id] = !_hAbiertos[id]; renderHoy(); }
export async function hoyHorometro(sigla) {
  await _cargarModuloLazy('hist'); addHist();
  const s = $('hEq'); if (s && sigla) { s.value = sigla; _horomChequear(); }
}

export async function hoyRegistrarPM(sigla) {
  await _cargarModuloLazy('reg'); addReg(); const s = $('rEq'); if (s) { s.value = sigla; s.dispatchEvent(new Event('change')); }
}

// Datos de la pantalla, sin dibujar.
export function hoyDatos(hoy) {
  const eqs = eqFaena(), porSigla = {}; eqs.forEach(e => { porSigla[e.sigla] = e; });
  const ot = S.g('ot') || [], ms = hoy.getTime(), hoyISO = hoy.toISOString().slice(0, 10);
  const vistos = {}, detenidos = [];
  equiposFueraDeServicioAhora(ot).forEach(x => {
    const o = x.o; if (!porSigla[o.sigla] || vistos[o.sigla]) return; vistos[o.sigla] = true;
    detenidos.push({ sigla: o.sigla, dias: Math.max(0, Math.floor((ms - new Date(String(o.fechaEntrada).slice(0, 10) + 'T00:00:00').getTime()) / 864e5)), motivo: o.sintoma || [o.sistema, o.componente].filter(Boolean).join(' / ') || 'Sin motivo anotado' });
  });
  detenidos.sort((a, b) => b.dias - a.dias);
  const pm = eqs.filter(e => e.diasParaPM <= HOY_DIAS_PM).sort((a, b) => a.diasParaPM - b.diasParaPM)
    .map(e => ({ sigla: e.sigla, dias: e.diasParaPM, tipo: e.tipoPM, faltan: e.hrsRestantes, unidad: e.unidad === 'km' ? 'km' : 'h', detenido: !!vistos[e.sigla], lecturaDias: C.frescuraLectura(e, hoyISO).dias }));
  // Las que ya salen VENCIDA arriba (hito pendiente marcado a mano) no se repiten.
  const regs = {}; (S.g('reg') || []).forEach(r => { if (r && porSigla[r.equipo]) (regs[r.equipo] = regs[r.equipo] || []).push(r); });
  const sinReg = eqs.filter(e => !(e.horomProxPM < e.horomActual)).map(e => ({ e, x: C.pmSinRegistrar(e, regs[e.sigla]) })).filter(o => o.x)
    .map(o => ({ sigla: o.e.sigla, unidad: o.e.unidad === 'km' ? 'km' : 'h', orden: o.x.pasada / (o.e.frecPM || 250), detenido: !!vistos[o.e.sigla], ...o.x })).sort((a, b) => b.orden - a.orden);
  const horom = eqs.map(e => ({ sigla: e.sigla, fr: C.frescuraLectura(e, hoyISO) })).filter(x => x.fr.nivel !== 'vigente')
    .map(x => ({ sigla: x.sigla, dias: x.fr.dias, grave: x.fr.nivel !== 'atrasada', detenido: !!vistos[x.sigla] })).sort((a, b) => (b.dias ?? 1e9) - (a.dias ?? 1e9));
  const venc = S.g('venc') || {}, grupos = {};
  eqs.forEach(e => {
    const v = venc[e.sigla] || {};
    Object.keys(v).forEach(tipo => {
      const d = v[tipo] || {}, est = vencEstado(d.proxima || vencCalcProximo(d.ultima, d.periodicidadMeses), false);
      if (est.dias == null || est.dias > 30) return;
      const k = tipo + '|' + est.dias; (grupos[k] = grupos[k] || { tipo, dias: est.dias, siglas: [] }).siglas.push(e.sigla);
    });
  });
  const vencs = Object.values(grupos).sort((a, b) => a.dias - b.dias);
  const pend = ot.filter(o => o && porSigla[o.sigla] && (o.estadoOT === 'Pendiente' || o.estadoOT === 'En Ejecución') && !(o.estatusEq === 'Fuera de Servicio' && !o.fechaSalida))
    .map(o => ({ sigla: o.sigla, txt: o.sintoma || 'Sin descripción', fecha: String(o.fechaEntrada || o.fecha || '').slice(0, 10) })).sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
  return { total: eqs.length, detenidos, pm, sinReg, horom, vencs, pend };
}

const _hSig = s => '<button type="button" class="hoy-sig" onclick="hoyFicha(\'' + _hE(s).replace(/'/g, "\\'") + '\')" title="Abrir la ficha del equipo">' + _hE(s) + '</button>';
const _hFila = (izq, txt, der, col) => '<div class="hoy-fila"><div class="hoy-izq">' + izq + '</div><div class="hoy-txt">' + txt + '</div><div class="hoy-der"' + (col ? ' style="color:' + col + '"' : '') + '>' + der + '</div></div>';
function _hBloque(id, titulo, n, filas, vacio, pie, col) {
  const todo = _hAbiertos[id], ver = todo ? filas : filas.slice(0, HOY_TOPE);
  return '<section class="chart-box hoy-b" id="hoy-' + id + '"><h3 class="hoy-h">' + titulo + '<span class="hoy-n" style="color:' + (n ? (col || 'var(--tx)') : 'var(--ok)') + '">' + n + '</span></h3>' +
    (filas.length ? ver.join('') : '<div class="hoy-vacio">✅ ' + vacio + '</div>') +
    '<div class="hoy-pie">' + (filas.length > HOY_TOPE ? '<button type="button" class="btn-s btn-o" onclick="hoyVerTodos(\'' + id + '\')">' + (todo ? 'Ver menos' : 'Ver los ' + filas.length) + '</button>' : '') + (pie || '') + '</div></section>';
}
const _hDias = n => n + (n === 1 ? ' día' : ' días');

export function renderHoy() {
  const el = $('s-hoy'); if (!el) return;
  const d = hoyDatos(new Date()), ed = window._userRole !== 'lector';
  const ir = (id, t) => '<button type="button" class="btn-s btn-o" onclick="go(\'' + id + '\')">' + t + ' →</button>';
  const urg = d.pm.filter(p => p.dias <= 7).length;
  const fecha = new Date().toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' });
  const venN = d.vencs.reduce((s, g) => s + g.siglas.length, 0);
  el.innerHTML = '<style>' +
    '.hoy-reg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:16px}.hoy-reg button{min-height:64px;font-size:15px;font-weight:700;border-radius:10px;padding:8px;white-space:normal}' +
    '.hoy-g{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,400px),1fr));gap:16px;align-items:start}.hoy-b{margin:0}.hoy-h{display:flex;justify-content:space-between;align-items:baseline;font-size:15px;font-weight:700;margin:0 0 6px;color:var(--tx)}.hoy-n{font-size:22px;font-weight:800}' +
    '.hoy-fila{display:grid;grid-template-columns:92px minmax(0,1fr) auto;gap:10px;align-items:center;padding:8px 0;border-top:1px solid var(--bd);font-size:13px}.hoy-txt{color:var(--tx2);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.hoy-txt.todo{display:block}.hoy-der{font-weight:700;text-align:right;white-space:nowrap}' +
    '.hoy-sig{background:none;border:0;padding:6px 0;color:var(--ac);font:700 13px var(--mono,monospace);cursor:pointer;text-align:left}.hoy-sig:hover{text-decoration:underline}.hoy-vacio{padding:12px 0;font-size:13px;color:var(--tx2)}.hoy-pie{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.hoy-pie:empty{display:none}#hoy-sinreg .hoy-txt{display:block}' +
    '.hoy-ven{padding:8px 0;border-top:1px solid var(--bd);font-size:13px}.hoy-ven .hoy-sig{margin-right:12px}</style>' +
    '<div class="sec-h"><div><div class="sec-t">Hoy</div><div class="sec-s">' + _hE(fecha.charAt(0).toUpperCase() + fecha.slice(1)) + ' · ' + d.total + ' equipos en faena</div></div></div>' +
    (ed ? '<div class="hoy-reg"><button type="button" class="btn" onclick="hoyHorometro()">Anotar horómetro</button><button type="button" class="btn" onclick="addReg()">Registrar PM</button><button type="button" class="btn" onclick="addOTRapido()">Reportar falla</button></div>' : '') +
    '<div class="hoy-g">' +
    _hBloque('det', 'Equipos detenidos', d.detenidos.length, d.detenidos.map(x => _hFila(_hSig(x.sigla), _hE(x.motivo), x.dias === 0 ? 'desde hoy' : _hDias(x.dias), 'var(--danger)')), 'Ningún equipo detenido.', ir('ot', 'Correctivos'), 'var(--danger)') +
    _hBloque('pm', 'Mantenciones de los próximos ' + HOY_DIAS_PM + ' días', d.pm.length, d.pm.map(x => _hFila(_hSig(x.sigla), _hE(x.tipo) + ' · ' + (x.faltan < 0 ? 'pasado por ' + fn(Math.round(-x.faltan)) : 'faltan ' + fn(Math.round(x.faltan))) + ' ' + x.unidad + (x.detenido ? ' · <b style="color:var(--danger)">detenido</b>' : '') + (x.lecturaDias > C.DIAS_LECTURA_VIGENTE ? ' · horómetro de hace ' + x.lecturaDias + ' d' : ''), x.dias < 0 ? 'VENCIDA' : x.dias === 0 ? 'hoy' : _hDias(x.dias), x.dias <= 7 ? 'var(--danger)' : 'var(--warn)')), 'Ninguna mantención en los próximos ' + HOY_DIAS_PM + ' días.', ir('plani', 'Planificación'), urg ? 'var(--danger)' : 'var(--warn)') +
    _hBloque('sinreg', 'PM vencidas sin registrar', d.sinReg.length, d.sinReg.map(x => _hFila(_hSig(x.sigla), '<b>' + _hE(x.tipo) + ' de ' + fn(x.hito) + ' ' + x.unidad + '</b> · pasada por ' + fn(Math.round(x.pasada)) + ' ' + x.unidad + (x.detenido ? ' · <b style="color:var(--danger)">detenido</b>' : '') + '<br>' + (x.ultimo ? 'Última: ' + _hE(x.ultimo.tipo || 'PM') + ' a ' + fn(Math.round(x.ultimo.horom)) + ' ' + x.unidad : 'Sin ninguna PM registrada'), ed ? '<button type="button" class="btn-s" onclick="hoyRegistrarPM(\'' + _hE(x.sigla).replace(/'/g, "\\'") + '\')">Registrar</button>' : '')), 'Todas las PM cumplidas están registradas.', d.sinReg.length ? '<span style="font-size:12px;color:var(--tx2)">Si ya se hizo, regístrala. Si no se ha hecho, está vencida.</span>' : '', 'var(--danger)') +
    _hBloque('hor', 'Horómetros por actualizar', d.horom.length, d.horom.map(x => _hFila(_hSig(x.sigla), (x.dias == null ? 'Sin horómetro cargado' : 'Última lectura hace ' + _hDias(x.dias)) + (x.grave ? ' · sin PM calculado' : '') + (x.detenido ? ' · detenido' : ''), ed ? '<button type="button" class="btn-s" onclick="hoyHorometro(\'' + _hE(x.sigla).replace(/'/g, "\\'") + '\')">Anotar</button>' : '')), 'Todos con lectura de los últimos ' + C.DIAS_LECTURA_VIGENTE + ' días.', ir('hist', 'Horómetros'), 'var(--warn)') +
    _hBloque('ven', 'Documentos vencidos o por vencer', venN, d.vencs.map(g => '<div class="hoy-ven"><div style="display:flex;justify-content:space-between;gap:10px"><b>' + _hE(g.tipo) + '</b><b style="color:' + (g.dias < 0 ? 'var(--danger)' : 'var(--warn)') + '">' + (g.dias < 0 ? 'vencido hace ' + _hDias(-g.dias) : g.dias === 0 ? 'vence hoy' : 'vence en ' + _hDias(g.dias)) + '</b></div>' + g.siglas.map(_hSig).join('') + '</div>'), 'Nada vence en 30 días.', ir('venc', 'Vencimientos'), d.vencs.some(g => g.dias < 0) ? 'var(--danger)' : 'var(--warn)') +
    _hBloque('pen', 'Trabajos pendientes', d.pend.length, d.pend.map(x => _hFila(_hSig(x.sigla), _hE(x.txt), x.fecha ? x.fecha.slice(8, 10) + '-' + x.fecha.slice(5, 7) : '')), 'Sin correctivos pendientes.', ir('ot', 'Correctivos')) +
    '</div>';
}
renders.hoy = renderHoy;
window.renderHoy = renderHoy;
window.hoyDatos = hoyDatos;
window.hoyFicha = hoyFicha;
window.hoyVerTodos = hoyVerTodos;
window.hoyHorometro = hoyHorometro;
window.hoyRegistrarPM = hoyRegistrarPM;
