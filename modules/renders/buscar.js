// Pestaña Buscador Maestro — extraída a su propio archivo (Fase 2 de
// modularización). Módulo ES real (Fase 3, 2026-08-30, sexta tanda: Núcleo
// — Dashboard/Alertas/Aceite/Buscador) — ver nota de migración en mov.js
// (primera tanda, mismo patrón). Solo lectura (ficha por equipo + ranking
// de problemáticos); compEstado vive en logic.js.
// ═══ FICHA DE COMPONENTE EN EL BUSCADOR (2026-10-11) ═══
// Una ficha por componente del equipo elegido, con riesgo, costo, abastecimiento y decisión. Todo sale de tboFichasEquipo (logic.js), que usa las mismas
// funciones que la pestaña TBO, así que ambas pantallas dicen lo mismo. Supuestos de costo: tboAjustesCosto (costo de hora detenida US$135/h por defecto).
var _BUSCAR_DEC={cambiar_ya:['Cambiar ya','var(--danger)'],planificar:['Planificar','var(--w)'],vigilar:['Vigilar','var(--ac)'],al_dia:['Al día','var(--ok)']};
var _BUSCAR_COMPRA={pedir_ya:'Pedir ya',planificar:'Planificar pedido',en_camino:'En camino',cubierto:'Hay stock',no_urgente:'No urgente'};
var _BUSCAR_ORIGEN={original:'original',alternativo:'alternativo / reparado'};
function _buscarMM(n){var t=Math.round((n||0)/1e5);return '$'+fn(Math.floor(t/10))+','+(t%10)+' M';}
function _buscarPeso(n){return '$'+fn(Math.round(n||0));}
// Montos chicos en pesos y grandes en millones, para que una pérdida esperada de $22.000 no se vea como "$0,0 M".
function _buscarMonto(n){return Math.abs(n||0)<1e6?_buscarPeso(n):_buscarMM(n);}
// ═══ COMPRAS DEL EQUIPO POR ÍTEM (23-nov-2026) ═══
// Buscador por ítem (alternador, cinturón, asiento… o texto libre) dentro del equipo elegido: cuántas veces se compró, cuándo, cuánto, y cuándo se instaló según el Historial de componentes o el texto de
// las OT. La lógica (vocabulario es/en, cruce, intervalos) está en logic.js → comprasEquipoItem / comprasProximoCambio. Solo lectura.
function _buscarComprasItemHTML(sigla){
  if(typeof comprasEquipoItem!=='function')return '';
  var inp=$('fBuscarItem'),item=inp?inp.value:'';
  var hoyISO=new Date().toISOString().slice(0,10);
  var eqs=S.g('eq')||[],eq=eqs.filter(function(e){return e.sigla===sigla;})[0];
  var lect={};(S.g('hist')||[]).forEach(function(r){if(r&&r.sigla&&r.fecha&&r.horom!=null)(lect[r.sigla]=lect[r.sigla]||[]).push({fecha:String(r.fecha).slice(0,10),horom:Number(r.horom)});});
  function horomFnDe(e){return function(f){if(!e)return null;try{var x=horomEnFecha(lect[e.sigla]||[],f,e.horomActual||0,hoyISO,e.hrsDia||12,e.inicioOper||null);return x&&x.horom!=null?Math.round(x.horom):null;}catch(er){return null;}};}
  var compras=(S.g('comprasDetalle')||[]).concat(S.g('ocHist')||[]);
  var ot=S.g('ot')||[],ch=S.g('compHist')||[];
  var dl='<datalist id="dlBuscarItem">'+COMPRAS_VOCAB.map(function(v){return '<option value="'+escapeHtml(v.nombre)+'">';}).join('')+'</datalist>';
  var cab='<div class="chart-box" style="margin-bottom:12px"><div class="chart-t">Compras e instalaciones por ítem</div>'+
    '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px"><input id="fBuscarItem" list="dlBuscarItem" value="'+escapeHtml(item)+'" placeholder="Ítem: alternador, cinturón (seat belt), asiento… o escribe otro" onchange="renders.buscar()" style="min-width:280px">'+dl+
    '<span style="font-size:11px;color:var(--tx3)">Busca en español, inglés y nombres técnicos. Una compra no prueba que se instaló: se cruza con el Historial de componentes y con las OT.</span></div>';
  if(!String(item).trim())return cab+'<div style="padding:8px;color:var(--tx3);font-size:12px">Escribe o elige un ítem para ver cuántas veces se compró y cuándo se instaló en este equipo.</div></div>';
  var res=comprasEquipoItem({sigla:sigla,item:item,compras:compras,ot:ot,compHist:ch,horomFn:horomFnDe(eq)});
  if(!res)return cab+'</div>';
  var rs=res.resumen;
  // intervalos de los demás equipos del mismo modelo (para estimar el próximo cambio cuando este equipo tiene pocos)
  var otros=eqs.filter(function(e){return eq&&e.sigla!==sigla&&e.modelo===eq.modelo;}).map(function(e){return comprasEquipoItem({sigla:e.sigla,item:item,compras:compras,ot:ot,compHist:ch,horomFn:horomFnDe(e)});}).filter(Boolean);
  var pr=comprasProximoCambio(res,otros,eq?eq.horomActual:0,eq?eq.hrsDia:12,3);
  var resumen='<div style="font-size:12px;margin-bottom:8px"><b>'+escapeHtml(res.item)+'</b>: '+rs.lineas+' línea(s) de compra ('+fn(rs.unidades)+' u., '+_buscarMonto(rs.gasto)+'); '+rs.conInstalacion+' con instalación comprobada, '+rs.sinEvidencia+' sin evidencia de instalación'+
    (rs.cambiosSinCompra?'; '+rs.cambiosSinCompra+' cambio(s) registrado(s) sin compra visible':'')+'.</div>';
  var filas=res.filas.map(function(f){
    var ins=f.instalacion?'<b>'+escapeHtml(f.instalacion.fecha)+'</b> · '+escapeHtml(f.instalacion.fuente)+(f.instalacion.dias!=null?' · '+f.instalacion.dias+' d tras la recepción':'')+
      (f.instalacion.horom!=null?' · '+(f.instalacion.horomEstimado?'≈':'')+fn(f.instalacion.horom)+' h':''):'<span style="color:var(--w)">sin evidencia</span>';
    var rel=f.relacionadas.length?f.relacionadas.map(function(x){return escapeHtml(x.fecha)+' '+escapeHtml(x.texto).slice(0,70);}).join('<br>'):'';
    var tt=f.descripcionPedido?' title="'+escapeHtml(f.descripcionPedido)+'"':'';
    return '<tr><td>'+escapeHtml(f.fecha)+'</td><td>'+escapeHtml(f.ref&&f.ref!==f.fecha?f.ref:'—')+'</td><td class="mono">'+(f.horomCompra!=null?'≈'+fn(f.horomCompra):'—')+'</td><td'+tt+'>'+escapeHtml(f.detalle||'')+(f.esServicio?' <span style="font-size:10px;color:var(--tx3)">(servicio/reparación)</span>':'')+'</td><td class="mono">'+escapeHtml(f.oc||'')+'</td><td class="mono">'+fn(f.cant)+'</td><td class="mono">'+_buscarMonto(f.costo)+'</td><td style="font-size:10px">'+escapeHtml(f.estado||'')+'</td><td style="font-size:11px">'+ins+'</td><td style="font-size:10px;color:var(--tx2)">'+rel+'</td></tr>';
  }).join('');
  var sc=res.sinCompra.map(function(x){return '<tr><td colspan="8" style="color:var(--tx3);font-size:11px">Cambio registrado sin compra visible</td><td style="font-size:11px"><b>'+escapeHtml(x.fecha)+'</b> · '+escapeHtml(x.fuente)+(x.horom!=null?' · '+(x.horomEstimado?'≈':'')+fn(x.horom)+' h':'')+'</td><td style="font-size:10px;color:var(--tx2)">'+escapeHtml(x.texto).slice(0,80)+'</td></tr>';}).join('');
  var tabla=(filas||sc)?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Pedido</th><th>Recepción</th><th>Horóm. compra</th><th>Detalle</th><th>OC</th><th>Cant.</th><th>Costo</th><th>Estado</th><th>Instalación</th><th>OT / historial cercano</th></tr>'+filas+sc+'</table></div>':
    '<div style="padding:8px;color:var(--tx3);font-size:12px">Sin compras ni cambios registrados de «'+escapeHtml(res.item)+'» en este equipo.</div>';
  var proy=pr.ok?'<div style="font-size:12px;margin-top:8px"><b>Próximo cambio (medido, no teórico):</b> con '+pr.n+' intervalos reales de '+escapeHtml(pr.origen)+' la mediana es de <b>'+fn(pr.medianaH)+' h</b> (entre '+fn(pr.minH)+' y '+fn(pr.maxH)+' h). '+
      (pr.restanH!=null?'Desde el último cambio lleva '+fn(pr.horasDesdeUltimo)+' h: '+(pr.restanH>0?'faltan unas <b>'+fn(pr.restanH)+' h</b>'+(pr.restanDias!=null?' (≈ '+fn(pr.restanDias)+' días)':''):'ya pasó la mediana en <b>'+fn(-pr.restanH)+' h</b>')+'.':'')+'</div>':
    '<div style="font-size:12px;margin-top:8px;color:var(--tx3)"><b>Próximo cambio:</b> '+escapeHtml(pr.motivo)+'. No se inventa una fecha con tan pocos datos.</div>';
  return cab+resumen+tabla+proy+'</div>';
}
function _buscarFichasHTML(sigla){
  if(typeof tboFichasEquipo!=='function')return '';
  var ids;try{ids=function(k){return localStorage.getItem(k);};ids('x');}catch(e){ids=function(){return null;};}
  var ot=S.g('ot')||[];
  var mttr=(typeof duracionesReparacionFlotaHoras==='function')?medianaPositiva(duracionesReparacionFlotaHoras(ot)):null;
  var aj=tboAjustesCosto(ids,mttr,S.g('hh'),(S.g('cfg')||{}).costoHoraDetUSD,(S.g('cfg')||{}).costoHoraDetModelos,(S.g('cfg')||{}).tasaUSD);
  var incTeo=$('fBuscarTeo')?$('fBuscarTeo').checked:false;
  var r=tboFichasEquipo(sigla,{equipos:S.g('eq')||[],compHist:S.g('compHist')||[],compMayores:S.g('compMayores')||[],compras:tboUnirCompras(S.g('ocHist')||[],S.g('comprasDetalle')||[]),
    comprasDetalle:S.g('comprasDetalle')||[],stk:S.g('stk')||[],repuestos:S.g('repuestos')||[],ordenes:S.g('ordenes')||[],hoy:new Date()},
    Object.assign({},aj,{horizonte:500,incluirTeorico:incTeo}));
  var titulo='<div class="chart-t">Componentes — riesgo, costo y decisión</div>';
  if(!r){
    return '<div class="chart-box" style="margin-bottom:12px">'+titulo+'<div style="font-size:12px;color:var(--tx3)">Este modelo de equipo no tiene plan de componentes del fabricante (el Excel de Komatsu solo trae HD785-7, WA900-8R, D375A-6R y D65EX).</div></div>';
  }
  var cal=(typeof tboCalibracionAuto==='function')?tboCalibracionAuto():null;
  var res=r.resumen;
  var cab='<div style="display:flex;flex-wrap:wrap;gap:14px 24px;align-items:center;margin-bottom:10px;font-size:12px">'+
    '<span><b>'+fn(res.conDato)+'</b> con cambio registrado</span>'+
    '<span style="color:'+(res.enRiesgo?'var(--danger)':'var(--ok)')+'"><b>'+fn(res.enRiesgo)+'</b> en riesgo ('+fn(res.cambiarYa)+' para cambiar ya)</span>'+
    (res.perdidaEsperada>0?'<span>Pérdida esperada en 500 h: <b>'+_buscarMonto(res.perdidaEsperada)+'</b></span>':'')+
    '<label style="color:var(--tx3);font-size:11px"><input id="fBuscarTeo" type="checkbox" '+(incTeo?'checked ':'')+'onchange="renders.buscar()"> Incluir plan teórico ('+fn(r.omitidosTeoricos)+' sin cambio registrado)</label></div>';
  var nota='<p style="font-size:10px;color:var(--tx3);margin:8px 0 0">Riesgo = probabilidad de que falle en las próximas 500 h dado lo que ya lleva (Weibull del fabricante, TBO = 5% de fallas). Costo de una hora detenida: '+_buscarPeso(costoHoraDetDe(r.modelo,aj))+
    (costoHoraDetPropio(r.modelo,aj)?' (valor propio del modelo '+escapeHtml(r.modelo)+', US$'+fn(Math.round(costoHoraDetDe(r.modelo,aj)/aj.tasa*100)/100)+' por hora':' (US$'+fn(aj.costoHoraDetUSD)+' por hora, valor general')+' × tasa '+fn(aj.tasa)+(aj.costoDetPorDefecto&&!costoHoraDetPropio(r.modelo,aj)?', predeterminado':'')+'; se cambia en Configuración → Tarifas y Metas)'+
    '. Los mismos números están en la pestaña TBO.</p>';
  if(!r.fichas.length){
    return '<div class="chart-box" style="margin-bottom:12px">'+titulo+cab+'<div style="font-size:12px;color:var(--tx3)">Ningún componente de este equipo tiene un cambio registrado. Registra los cambios en Componentes → Historial de Componentes para ver su riesgo real.</div>'+nota+'</div>';
  }
  var kv=function(k,v){return '<div style="display:flex;justify-content:space-between;gap:10px;font-size:11px"><span style="color:var(--tx3)">'+k+'</span><span class="mono" style="text-align:right">'+v+'</span></div>';};
  var blq=function(t,fuente,num,sub,lineas){
    return '<div style="background:var(--bg4);border-radius:8px;padding:10px 12px;min-width:0"><div style="display:flex;justify-content:space-between;gap:6px;align-items:center"><span style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--tx3)">'+t+'</span><span style="font-size:9px;color:var(--ac)">'+fuente+'</span></div>'+
      '<div class="mono" style="font-size:19px;font-weight:700;margin:4px 0 0">'+num+'</div><div style="font-size:10px;color:var(--tx3);margin-bottom:6px">'+sub+'</div>'+lineas.join('')+'</div>';
  };
  var items=r.fichas.map(function(f){
    var d=_BUSCAR_DEC[f.decision];
    var origen=f.origenUlt?(_BUSCAR_ORIGEN[f.origenUlt]||f.origenUlt):'origen sin registrar';
    var vidaTxt=f.vida?fn(f.vida.mediana)+' h':'sin medición';
    var opt=f.opt;
    var polNum=opt&&opt.existe?fn(Math.round(opt.T))+' h':'—';
    var polSub=opt&&opt.existe?'cambiar cada (T*) · ahorra '+Math.round(opt.ahorroVsRTF*100)+'% vs dejar fallar':(opt?escapeHtml(opt.motivo||'sin óptimo'):'falta precio para calcular');
    var abast=f.stock&&f.stock.unidades?fn(f.stock.unidades)+' en bodega':'0 en bodega';
    var cuerpo='<div style="font-size:12px;padding:8px 0 2px"><b style="color:'+d[1]+'">'+d[0]+':</b> '+escapeHtml(f.motivoDecision)+'</div>'+
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:10px;padding:6px 0 4px">'+
      blq('Vida','Historial de componentes',vidaTxt,f.vida?(fn(f.vida.n)+' cambios medidos · '+escapeHtml(f.vida.origen)):'sin cambios previos medidos',[
        kv('TBO fabricante',fn(f.tboFab)+' h'),kv('TBO aplicado',fn(f.tbo)+' h'),kv('Forma (β)',(Math.round(f.parametros.beta*10)/10+'').replace('.',',')),kv('Modelo',escapeHtml(f.parametros.fuente))])+
      blq('Riesgo','Weibull',(f.pFalla<0.01?'<1':Math.round(f.pFalla*100))+'%','falla en las próximas '+f.horizonte+' h',[
        kv('Horas desde el cambio',fn(f.desdeH)+' h'),kv('Faltan para el TBO',f.restantesH>0?fn(f.restantesH)+' h ('+fn(f.dias)+' d)':'vencido'),kv('Riesgo acumulado',Math.round(f.riesgo*100)+'%'),
        f.criticidad!=null?kv('Criticidad del equipo',f.criticidad+' de 5'):''])+
      blq('Costo','Compras · Configuración',f.costoRep?_buscarMM(f.costoRep):'sin precio',f.costoRep?'repuesto'+(f.cant>1?' × '+f.cant:''):'sin compras ni lista de referencia',[
        f.precios.original?kv('Original (Komatsu)',_buscarPeso(f.precios.original)):'',f.precios.otros?kv('Otros proveedores',_buscarPeso(f.precios.otros)):'',
        f.Cf!=null?kv('Costo de falla (Cf)',_buscarMM(f.Cf)):'',f.ratio!=null?kv('Cf / Cp',(Math.round(f.ratio*10)/10+'').replace('.',',')+'×'):''])+
      blq('Abastecimiento','Stock · Plazos',abast,_BUSCAR_COMPRA[f.decisionCompra]||'',[
        kv('Pedidos abiertos',fn((f.pedidos||[]).length)),kv('Plazo típico / p90',fn(f.lead.dias)+' d'+(f.lead.p90?' / '+fn(f.lead.p90)+' d':'')),
        f.probATiempo!=null?kv('Llega a tiempo',Math.round(f.probATiempo*100)+'%'):'',f.diasParaPedir!=null&&(f.decisionCompra==='pedir_ya'||f.decisionCompra==='planificar')?kv('Pedir antes de',f.diasParaPedir<=0?'ya':escapeHtml(f.pedirAntesDe||'—')):''])+
      blq('Política','Reemplazo óptimo',polNum,polSub,[f.estrategia?kv('Estrategia',escapeHtml(f.estrategia.estrategia)):'',f.estrategia?'<div style="font-size:10px;color:var(--tx3)">'+escapeHtml(f.estrategia.detalle)+'</div>':''])+
      (function(){
        if(!cal)return '';
        var g=cal.porComponente.filter(function(x){return x.fam===f.fam;})[0],propio=!!g,rr=g?g.r:cal.todos;
        var tit={compatible:'Compatible',subestima:'Falla antes',sobreestima:'Dura más',sin_datos:'Sin datos'}[rr.veredicto.codigo];
        var col={compatible:'var(--ok)',subestima:'var(--danger)',sobreestima:'var(--w)',sin_datos:'var(--tx3)'}[rr.veredicto.codigo];
        var oe=rr.OE==null?'—':(Math.round(rr.OE*100)/100+'').replace('.',',');
        return blq('¿El modelo acierta?','Calibración','<span style="color:'+col+'">'+tit+'</span>',propio?'este componente en la flota':'toda la flota (este componente tiene pocos cambios)',[
          kv('Tramos observados',fn(rr.nTramos)),kv('Ocurrió ÷ esperado',oe),'<div style="font-size:10px;color:var(--tx3)">'+escapeHtml(rr.veredicto.texto)+'</div>']);
      })()+
      blq('Pérdida esperada','Riesgo × consecuencia',f.perdidaEsperada!=null?_buscarMonto(f.perdidaEsperada):'—',f.usaDetencion?((f.horizonte)+' h · '+_buscarMonto(f.consecuencia)+' si falla sin aviso'):'usa el precio como consecuencia',[])+
      '</div>';
    return '<details style="border-bottom:1px solid var(--bd)"><summary style="display:grid;grid-template-columns:minmax(150px,2fr) repeat(3,minmax(70px,1fr)) minmax(90px,1fr);gap:8px;align-items:center;padding:8px 2px;cursor:pointer;font-size:12px;list-style:none">'+
      '<span><b>'+escapeHtml(f.item)+'</b><div style="font-size:10px;color:var(--tx3)">'+(f.fechaUlt?escapeHtml(f.fechaUlt)+' · ':'')+escapeHtml(origen)+'</div></span>'+
      '<span class="mono" style="text-align:right;color:'+(f.pFalla>=0.15?'var(--danger)':f.pFalla>=0.05?'var(--w)':'inherit')+'" title="Probabilidad de falla en 500 h">'+(f.pFalla<0.01?'<1':Math.round(f.pFalla*100))+'%</span>'+
      '<span class="mono" style="text-align:right">'+(f.costoRep?_buscarMM(f.costoRep):'—')+'</span>'+
      '<span class="mono" style="text-align:right">'+fn(f.lead.dias)+' d</span>'+
      '<span style="text-align:right;font-weight:700;color:'+d[1]+'" title="'+escapeHtml(f.motivoDecision)+'">'+d[0]+'</span></summary>'+cuerpo+'</details>';
  }).join('');
  var encabezado='<div style="display:grid;grid-template-columns:minmax(150px,2fr) repeat(3,minmax(70px,1fr)) minmax(90px,1fr);gap:8px;padding:4px 2px;font-size:9px;text-transform:uppercase;letter-spacing:.06em;color:var(--tx3);border-bottom:1px solid var(--bd)"><span>Componente</span><span style="text-align:right">Riesgo 500 h</span><span style="text-align:right">Costo</span><span style="text-align:right">Plazo</span><span style="text-align:right">Decisión</span></div>';
  return '<div class="chart-box" style="margin-bottom:12px;overflow-x:auto">'+titulo+cab+'<div style="min-width:520px">'+encabezado+items+'</div>'+nota+'</div>';
}


// ═══ COSTO TOTAL DE PROPIEDAD EN EL BUSCADOR (2026-10-11) ═══ Capital + mantención + detención por hora de operación del equipo elegido (tcoFlota, logic.js).
function _buscarTcoHTML(sigla) {
  var t = (typeof tcoFlotaAuto === 'function') ? tcoFlotaAuto() : null;
  if (!t) return '';
  var r = t.res.equipos.filter(function (x) { return x.sigla === sigla; })[0];
  var titulo = '<div class="chart-t">Costo total de propiedad — por hora de operación</div>';
  if (!r) return '<div class="chart-box" style="margin-bottom:12px">' + titulo + '<div style="font-size:12px;color:var(--tx3)">Este equipo no tiene todavía al menos 90 días de compras registradas con horas de operación, que es lo mínimo para calcular su costo por hora.</div></div>';
  var pH = function (n) { return '$' + fn(Math.round(n)); };
  var tarj = function (t1, v, sub, col) { return '<div class="card" style="margin:0"><div class="card-t">' + t1 + '</div><div class="card-v" style="font-size:20px;' + (col ? 'color:' + col : '') + '">' + v + '</div><div class="card-s">' + sub + '</div></div>'; };
  var cap = r.capital;
  var concF = (typeof tcoConciliarValor === 'function') ? tcoConciliarValor((S.g('eq') || []).filter(function (e) { return e.sigla === sigla; })).filas[0] : null;
  var avisoConc = concF && concF.nivel === 'revisar' ? ' · <span style="color:var(--w)" title="Valor/h × vida contable = ' + escapeHtml(_buscarMM(concF.valorImplicito)) + ' contra un valor de compra cargado de ' + escapeHtml(_buscarMM(concF.valorCompra)) + '. Con el valor de compra el capital sería ' + escapeHtml(pH(concF.capitalCompra)) + '/h.">⚠ el valor contable difiere ' + (concF.difPct >= 0 ? '+' : '−') + Math.round(Math.abs(concF.difPct) * 100) + '% del valor de compra</span>' : '';
  var filaAnio = r.porAnio.filter(function (a) { return a.variablePorHora != null; }).map(function (a) {
    return '<tr><td class="mono">' + a.anio + '</td><td class="mono" style="text-align:right">' + fn(Math.round(a.horas)) + ' h</td><td class="mono" style="text-align:right">' + pH(a.mat) + '</td><td class="mono" style="text-align:right">' + fn(Math.round(a.horasDet)) + ' h</td><td class="mono" style="text-align:right;font-weight:700">' + pH(a.variablePorHora) + '/h</td></tr>';
  }).join('');
  var vsMod = r.indiceVsModelo != null ? '<span>' + (Math.round(r.indiceVsModelo * 100) / 100 + '').replace('.', ',') + '× la mediana de su modelo (' + fn(r.modeloN) + ' unidades)</span>' : '<span style="color:var(--tx3)">sin comparación (menos de 3 unidades del modelo con datos)</span>';
  var ren = r.razonVariableCapitalNuevo != null ? (r.razonVariableCapitalNuevo < 1
    ? '<b style="color:var(--ok)">Renovar no conviene por ahora:</b> el costo variable por hora (' + pH(r.variablePorHora) + ') es menor que el capital por hora de una unidad nueva (' + pH(r.capitalNuevoPorHora) + ', ' + escapeHtml(r.refNuevo) + '), aun si la nueva no gastara nada en mantención.'
    : '<b style="color:var(--w)">Podría convenir evaluar la renovación:</b> el costo variable por hora (' + pH(r.variablePorHora) + ') ya supera el capital por hora de una unidad nueva (' + pH(r.capitalNuevoPorHora) + ', ' + escapeHtml(r.refNuevo) + '). Depende de cuánto costaría mantener la nueva.') : '';
  return '<div class="chart-box" style="margin-bottom:12px">' + titulo +
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:8px 0">' +
    tarj('TCO por hora', r.tcoPorHora != null ? pH(r.tcoPorHora) : '—', r.tcoPorHora != null ? 'capital + mantención + detención' : 'falta el capital (ver nota)', 'var(--ac)') +
    tarj('Capital', cap ? pH(r.capitalPorHora) + '/h' : '—', cap ? escapeHtml(cap.fuente) + avisoConc : 'sin amortización ni valor de compra') +
    tarj('Mantención', pH(r.matPorHora) + '/h', 'repuestos y servicios · ' + pH(r.matAnual) + ' al año') +
    tarj('Detención por falla', pH(r.detPorHora) + '/h', fn(Math.round(r.horasDet)) + ' h × ' + pH(r.costoHoraDet) + '/h' + (r.costoDetPropio ? ' (propio del modelo)' : '')) +
    tarj('Costo anual', r.tcoAnual != null ? _buscarMM(r.tcoAnual) : _buscarMM(r.matAnual + r.detAnual), r.tcoAnual != null ? 'con capital' : 'sin capital') + '</div>' +
    '<div style="font-size:12px;margin-bottom:6px">Costo variable (mantención + detención): <b>' + pH(r.variablePorHora) + '/h</b> · ' + vsMod + '</div>' +
    (ren ? '<div style="font-size:12px;margin-bottom:8px">' + ren + '</div>' : '') +
    (filaAnio ? '<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Año</th><th style="text-align:right">Horas operadas</th><th style="text-align:right">Repuestos y servicios</th><th style="text-align:right">Detenido por falla</th><th style="text-align:right">Costo variable por hora</th></tr>' + filaAnio + '</table></div>' : '') +
    '<p style="font-size:10px;color:var(--tx3);margin:6px 0 0">Ventana: ' + escapeHtml(r.desde) + ' a ' + escapeHtml(r.hasta) + ' (' + fn(Math.round(r.anios * 10) / 10) + ' años, ' + fn(Math.round(r.horas)) + ' h por ' + escapeHtml(r.fuenteHoras) + '). No incluye mano de obra propia (el costo de los correctivos no se registra).' +
    (t.res.mesesQuitados.length ? ' Se excluyeron los últimos meses con carga de compras incompleta (' + t.res.mesesQuitados.join(', ') + ').' : '') +
    (cap ? '' : ' Para ver el TCO completo carga la amortización del equipo en Equipos → Ficha técnica, o importa el listado Horas a Amortizar.') + '</p></div>';
}

// Elementos de desgaste del equipo (cuchillas, calzas, entredientes…), de la misma fuente que la pestaña Elementos de desgaste: planilla + chat + OT, sin repetir (getsUnir). 23-nov-2026.
// No afirma lo que no se puede afirmar: si el último cambio registrado es viejo, la fila dice «Sin registros recientes» en vez de inventar un próximo cambio.
function _buscarDesgasteHTML(sigla,inRange){
  var hoyISO=new Date().toISOString().slice(0,10);
  var todos=getsUnir(S.g('getsCambios')||[],getsEventosDesdeOT(S.g('otHist')||[],S.g('ot')||[])).filter(function(c){return c.sigla===sigla;});
  var proy=getsProyeccion(todos,hoyISO).filter(function(p){return p.sigla===sigla;});
  var lista=todos.filter(function(c){return inRange(String(c.fecha).slice(0,10));}).sort(function(a,b){return String(b.fecha).localeCompare(String(a.fecha));});
  var fd=function(f){return f?f.slice(8,10)+'-'+f.slice(5,7)+'-'+f.slice(0,4):'—';};
  var COL={'Al día':'var(--ok)','Próximo':'var(--warn)','Vencido':'var(--danger)'};
  var ORIG={GETS:'Planilla','GETS+OT':'Planilla + OT',OT:'OT'};
  var titulo='<div class="chart-t">Elementos de desgaste ('+todos.length+' cambio'+(todos.length===1?'':'s')+')</div>';
  if(!todos.length)return '<div class="chart-box" style="margin-bottom:12px">'+titulo+'<div style="font-size:12px;color:var(--tx3)">Este equipo no tiene cambios de cuchillas, calzas, entredientes u otros elementos de desgaste registrados.</div></div>';
  var orden={Vencido:0,'Próximo':1,'Al día':2};
  proy.sort(function(a,b){return (orden[a.estado]!=null?orden[a.estado]:3)-(orden[b.estado]!=null?orden[b.estado]:3)||String(a.pieza).localeCompare(String(b.pieza));});
  var filasP=proy.map(function(p){
    return '<tr><td style="text-align:left">'+escapeHtml(p.pieza)+'</td><td>'+p.nCambios+'</td>'+
      '<td class="mono">'+fd(p.ultimoCambio)+'<div style="font-size:10px;color:var(--tx3)">hace '+p.diasDesdeUltimo+' d'+(p.ultimoHorometro?' · '+fn(p.ultimoHorometro)+' h':'')+'</div></td>'+
      '<td class="mono">'+(p.intervaloDias!=null?p.intervaloDias+' d':'—')+'</td>'+
      '<td class="mono">'+(p.proximoCambio?fd(p.proximoCambio)+'<div style="font-size:10px;color:var(--tx3)">'+(p.diasParaProximo<0?'hace '+(-p.diasParaProximo)+' d':'en '+p.diasParaProximo+' d')+'</div>':'—')+'</td>'+
      '<td><b style="color:'+(COL[p.estado]||'var(--tx3)')+'">'+escapeHtml(p.estado)+'</b></td></tr>';
  }).join('');
  var filasL=lista.slice(0,15).map(function(c){
    return '<tr><td class="mono">'+fd(String(c.fecha).slice(0,10))+'</td><td style="text-align:left">'+escapeHtml(c.pieza||getsPiezaDe(c.descripcion))+'</td><td class="mono">'+(c.horometro&&!c.horometroDudoso?fn(c.horometro):'—')+'</td><td style="font-size:10px">'+escapeHtml(ORIG[c.origen]||'Planilla')+'</td><td style="font-size:10px;text-align:left;max-width:420px">'+escapeHtml(String(c.observaciones||c.descripcion||'').slice(0,140))+'</td></tr>';
  }).join('');
  return '<div class="chart-box" style="margin-bottom:12px">'+titulo+
    '<div style="font-size:11px;color:var(--tx3);margin:0 0 6px">Cada cuánto se cambia cada pieza y cuándo toca el próximo, con los cambios de la planilla, del chat de WhatsApp y de las OT (un cambio que está en dos fuentes cuenta una vez). Si el último cambio registrado es antiguo, la fila lo dice y no inventa fecha.</div>'+
    (proy.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th style="text-align:left">Pieza</th><th>Cambios</th><th>Último cambio</th><th>Cada</th><th>Próximo estimado</th><th>Estado</th></tr>'+filasP+'</table></div>':'')+
    '<div style="font-size:11px;font-weight:700;margin:10px 0 4px">Últimos cambios'+(lista.length>15?' (15 de '+lista.length+')':'')+'</div>'+
    (lista.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Fecha</th><th style="text-align:left">Pieza</th><th>Horómetro</th><th>Fuente</th><th style="text-align:left">Detalle</th></tr>'+filasL+'</table></div>':'<div style="font-size:12px;color:var(--tx3)">Sin cambios en el período elegido.</div>')+
    '</div>';
}

// Consumo real de lubricantes (23-nov-2026), de los informes mensuales de bodega (tabla consumo_lubricantes, ene-2025 → nov-2026).
// Es lo que SALIÓ de bodega: incluye los cambios de PM y los rellenos por falla o fuga, sin separarlos. Aceite en litros, grasa en kg y AdBlue en litros nunca se suman entre sí.
// rango = {desde, hasta} del filtro de fechas de la pestaña (vacío = todo el histórico). El promedio mensual se calcula sobre los meses con datos dentro del rango.
function _buscarConsumoRango(fAnio,fDesde,fHasta){
  var d=fDesde||'',h=fHasta||'';
  if(fAnio){if(!d||d<fAnio+'-01-01')d=fAnio+'-01-01';if(!h||h>fAnio+'-12-31')h=fAnio+'-12-31';}
  return{desde:d,hasta:h};
}
function _buscarConsumoLubHTML(sigla,rango,lubSel){
  var base=S.g('consLub')||[];
  var fd=function(f){return f?f.slice(8,10)+'-'+f.slice(5,7)+'-'+f.slice(0,4):'—';};
  var q=function(x){return fn(Math.round((x||0)*10)/10);};
  var nota='<div style="font-size:11px;color:var(--tx3);margin:0 0 6px">Salidas de bodega según los informes mensuales de consumo de lubricantes (ene-2025 a nov-2026). Incluye los cambios de PM y los rellenos por falla o fuga, sin separarlos. Aceite en litros, grasa en kg y AdBlue en litros se muestran por separado.</div>';
  if(!base.length)return '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t">Consumo de lubricantes</div><div style="font-size:12px;color:var(--tx3)">Todavía no hay informes de consumo cargados.</div></div>';
  var primero=base.reduce(function(m,f){var d=String(f.fecha).slice(0,10);return !m||d<m?d:m;},''),ultimo=base.reduce(function(m,f){var d=String(f.fecha).slice(0,10);return d>m?d:m;},'');
  var d0=rango.desde&&rango.desde>primero?rango.desde:primero,d1=rango.hasta&&rango.hasta<ultimo?rango.hasta:ultimo;
  var r=consumoLubricantesResumen(base,{desde:d0,hasta:d1,sigla:sigla||'',lubricante:lubSel||''});
  var tarj=function(t1,v,sub){return '<div class="card" style="margin:0"><div class="card-t">'+t1+'</div><div class="card-v" style="font-size:20px">'+v+'</div><div class="card-s">'+sub+'</div></div>';};
  var prom=r.promedioMensual,tot=r.totales;
  var kpis='<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin:0 0 8px">'+
    tarj('Aceite',q(tot.aceiteL)+' L','≈ '+q(prom.aceiteL)+' L por mes')+tarj('Grasa',q(tot.grasaKg)+' kg','≈ '+q(prom.grasaKg)+' kg por mes')+tarj('AdBlue',q(tot.adblueL)+' L','≈ '+q(prom.adblueL)+' L por mes')+'</div>'+
    '<div style="font-size:10px;color:var(--tx3);margin:0 0 8px">Período: '+fd(r.desde)+' → '+fd(r.hasta)+' ('+r.nMeses+' mes'+(r.nMeses===1?'':'es')+'). El promedio cuenta como cero los meses sin consumo.</div>';
  var titulo='<div class="chart-t">Consumo de lubricantes'+(sigla?'':' de la flota')+' ('+fn(r.filas.length)+' salida'+(r.filas.length===1?'':'s')+')</div>';
  if(!r.filas.length)return '<div class="chart-box" style="margin-bottom:12px">'+titulo+nota+'<div style="font-size:12px;color:var(--tx3)">'+(sigla?'Este equipo no tiene salidas de lubricante en los informes de bodega para el período elegido.':'Sin salidas de lubricante en el período elegido.')+'</div></div>';
  var porLub='<div class="tbl-wrap"><table style="font-size:11px"><tr><th style="text-align:left">Lubricante</th><th>Total</th><th>Salidas</th>'+(sigla?'':'<th>Equipos</th>')+'<th>Prom./mes</th><th>Última</th></tr>'+
    r.porLubricante.map(function(l){
      var clic=sigla?'':' style="text-align:left;color:var(--ac);cursor:pointer" onclick="$(\'fBuscarLub\').value=\''+escapeHtml(l.lubricante).replace(/\'/g,'')+'\';renders.buscar()"';
      return '<tr><td'+(clic||' style="text-align:left"')+'>'+escapeHtml(l.lubricante)+'</td><td class="mono"><b>'+q(l.total)+'</b> '+l.unidad+'</td><td>'+l.eventos+'</td>'+(sigla?'':'<td>'+l.nEquipos+'</td>')+'<td class="mono">'+q(l.promedioMensual)+' '+l.unidad+'</td><td class="mono">'+fd(l.ultimo)+'</td></tr>';
    }).join('')+'</table></div>';
  var html=kpis+'<div style="font-size:11px;font-weight:700;margin:6px 0 4px">Por tipo de lubricante'+(sigla?'':' <span style="font-weight:400;color:var(--tx3)">(toca uno para filtrar)</span>')+'</div>'+porLub;
  if(!sigla){
    var filasEq=r.porEquipo.slice(0,30).map(function(e){
      var unidad=lubSel?(lubClaseConsumo(lubSel)==='Grasa'?'kg':'L'):'';
      var cel=lubSel?'<td class="mono"><b>'+q(e.aceiteL+e.adblueL+e.grasaKg)+'</b> '+unidad+'</td>':'<td class="mono">'+q(e.aceiteL)+' L</td><td class="mono">'+q(e.grasaKg)+' kg</td><td class="mono">'+q(e.adblueL)+' L</td>';
      return '<tr><td class="mono" style="text-align:left;color:var(--ac);cursor:pointer" onclick="$(\'fBuscarEq\').value=\''+escapeHtml(e.sigla)+'\';renders.buscar()">'+escapeHtml(e.sigla)+'</td>'+cel+'<td>'+e.eventos+'</td><td class="mono">'+fd(e.ultimo)+'</td></tr>';
    }).join('');
    html+='<div style="font-size:11px;font-weight:700;margin:10px 0 4px">Por equipo'+(r.porEquipo.length>30?' (los 30 que más consumen, de '+r.porEquipo.length+')':' ('+r.porEquipo.length+')')+'</div>'+
      '<div class="tbl-wrap"><table style="font-size:11px"><tr><th style="text-align:left">Equipo</th>'+(lubSel?'<th>Total</th>':'<th>Aceite</th><th>Grasa</th><th>AdBlue</th>')+'<th>Salidas</th><th>Última</th></tr>'+filasEq+'</table></div>';
  }
  var mesesVer=r.meses.slice(-12),MES=['ene','feb','mar','abr','may','jun','jul','ago','sep','oct','nov','dic'];
  var etq=function(m){return MES[Number(m.slice(5,7))-1]+'-'+m.slice(2,4);};
  if(sigla){
    html+='<div style="font-size:11px;font-weight:700;margin:10px 0 4px">Por mes'+(r.meses.length>12?' (últimos 12 de '+r.meses.length+')':'')+'</div>'+
      '<div class="tbl-wrap"><table style="font-size:11px"><tr><th style="text-align:left">Lubricante</th>'+mesesVer.map(function(m){return '<th>'+etq(m.mes)+'</th>';}).join('')+'<th>Total</th></tr>'+
      r.porLubricante.map(function(l){return '<tr><td style="text-align:left">'+escapeHtml(l.lubricante)+'</td>'+mesesVer.map(function(m){var v=l.porMes[m.mes];return '<td class="mono">'+(v?q(v):'·')+'</td>';}).join('')+'<td class="mono"><b>'+q(l.total)+'</b></td></tr>';}).join('')+'</table></div>'+
      '<div style="font-size:11px;font-weight:700;margin:10px 0 4px">Salidas por fecha'+(r.filas.length>25?' (25 de '+r.filas.length+')':'')+'</div>'+
      '<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Fecha</th><th style="text-align:left">Lubricante</th><th>Cantidad</th></tr>'+
      r.filas.slice(0,25).map(function(f){return '<tr><td class="mono">'+fd(f.fecha)+'</td><td style="text-align:left">'+escapeHtml(f.lubricante)+'</td><td class="mono">'+q(f.cantidad)+' '+f.unidad+'</td></tr>';}).join('')+'</table></div>';
  }else{
    html+='<div style="font-size:11px;font-weight:700;margin:10px 0 4px">Por mes'+(r.meses.length>12?' (últimos 12 de '+r.meses.length+')':'')+'</div>'+
      '<div class="tbl-wrap"><table style="font-size:11px"><tr><th style="text-align:left">Mes</th>'+(lubSel?'<th>Total</th>':'<th>Aceite</th><th>Grasa</th><th>AdBlue</th>')+'<th>Salidas</th></tr>'+
      mesesVer.map(function(m){return '<tr><td style="text-align:left">'+etq(m.mes)+'</td>'+(lubSel?'<td class="mono">'+q(m.aceiteL+m.adblueL+m.grasaKg)+' '+(lubClaseConsumo(lubSel)==='Grasa'?'kg':'L')+'</td>':'<td class="mono">'+q(m.aceiteL)+' L</td><td class="mono">'+q(m.grasaKg)+' kg</td><td class="mono">'+q(m.adblueL)+' L</td>')+'<td>'+m.eventos+'</td></tr>';}).join('')+'</table></div>';
  }
  return '<div class="chart-box" style="margin-bottom:12px">'+titulo+nota+html+'</div>';
}

// «¿Qué quieres ver?» (23-nov-2026): la ficha tiene muchos bloques y a quien no la conoce lo marea. Cada bloque se puede mostrar u ocultar con un botón de arriba y plegar o desplegar con un clic en su título.
// Lo elegido se recuerda en este navegador; por defecto se ve todo desplegado, igual que antes. Solo cambia lo que se ve: ningún dato se toca.
var _BUSCAR_VER_CLAVE='buscarFichaVer';
function _buscarVerLeer(){try{return JSON.parse(localStorage.getItem(_BUSCAR_VER_CLAVE)||'{}')||{};}catch(e){return {};}}
function _buscarVerGuardar(o){try{localStorage.setItem(_BUSCAR_VER_CLAVE,JSON.stringify(o));}catch(e){}}
function _buscarTituloBloque(box){
  var t=box.querySelector('.chart-t');if(!t)return '';
  var c=t.cloneNode(true);c.querySelectorAll('svg,button,select,.bz-flecha').forEach(function(x){x.remove();});
  return (c.textContent||'').replace(/\(.*?\)/g,'').replace(/\s+/g,' ').trim();
}
function _buscarOrganizar(){
  var raiz=$('s-buscar');if(!raiz)return;
  var cajas=[].slice.call(raiz.children).filter(function(x){return x.classList&&x.classList.contains('chart-box')&&x.querySelector('.chart-t');});
  if(cajas.length<3)return;
  if(!$('buscarVerEstilo')){var st=document.createElement('style');st.id='buscarVerEstilo';st.textContent='.bz-plegado>:not(.chart-t){display:none!important}.bz-titulo{cursor:pointer;user-select:none}.bz-flecha{display:inline-block;width:14px;color:var(--tx3);font-size:10px}.bz-chip{border:1px solid var(--bd);background:var(--bg3);color:var(--tx);border-radius:14px;padding:3px 10px;font-size:11px;cursor:pointer}.bz-chip.on{background:var(--ac);color:#fff;border-color:var(--ac)}';document.head.appendChild(st);}
  var est=_buscarVerLeer(),ocultos=est.ocultos||{},plegados=est.plegados||{};
  // Orden elegido: los bloques con orden guardado van primero en ese orden; los demás (si aparece uno nuevo) quedan después, en su orden de siempre.
  if(est.orden&&est.orden.length){
    var rank={};est.orden.forEach(function(n,i){rank[n]=i;});
    var base=cajas.map(function(b,i){return{b:b,n:_buscarTituloBloque(b),i:i};});
    var nuevo=base.slice().sort(function(a,b){
      var ra=rank[a.n]!=null?rank[a.n]:1e6+a.i,rb=rank[b.n]!=null?rank[b.n]:1e6+b.i;return ra-rb;});
    var cambio=nuevo.some(function(x,i){return x.b!==cajas[i];});
    if(cambio){
      var ancla=document.createComment('bz');cajas[0].parentNode.insertBefore(ancla,cajas[0]);
      var ref=ancla;nuevo.forEach(function(x){ref.parentNode.insertBefore(x.b,ref.nextSibling);ref=x.b;});
      ancla.remove();cajas=nuevo.map(function(x){return x.b;});
    }
  }
  var nombres=[];
  cajas.forEach(function(box,pos){
    var n=_buscarTituloBloque(box);if(!n)return;
    box.setAttribute('data-bz',n);nombres.push(n);
    var t=box.querySelector('.chart-t');
    if(!t.querySelector('.bz-flecha')){
      t.classList.add('bz-titulo');
      var fl=document.createElement('span');fl.className='bz-flecha';t.insertBefore(fl,t.firstChild);
      t.addEventListener('click',function(ev){
        if(ev.target.closest('button,select,input,a'))return;
        var e2=_buscarVerLeer();e2.plegados=e2.plegados||{};
        var p=!box.classList.contains('bz-plegado');
        box.classList.toggle('bz-plegado',p);if(p)e2.plegados[n]=1;else delete e2.plegados[n];
        _buscarVerGuardar(e2);_bzFlechas(box);
      });
    }
    var mov=t.querySelector('.bz-mov');
    if(!mov){
      mov=document.createElement('span');mov.className='bz-mov';mov.style.cssText='float:right;display:inline-flex;gap:2px';
      mov.innerHTML='<button type="button" class="btn-s" data-mv="-1" title="Subir este bloque" style="padding:0 6px">▲</button><button type="button" class="btn-s" data-mv="1" title="Bajar este bloque" style="padding:0 6px">▼</button>';
      t.appendChild(mov);
      mov.addEventListener('click',function(ev){
        var b=ev.target.closest('button');if(!b)return;ev.stopPropagation();
        var dir=+b.getAttribute('data-mv'),lista=[].slice.call(raiz.children).filter(function(x){return x.classList&&x.classList.contains('chart-box')&&x.getAttribute('data-bz');});
        var i=lista.indexOf(box),j=i+dir;if(i<0||j<0||j>=lista.length)return;
        if(dir<0)lista[j].parentNode.insertBefore(box,lista[j]);else lista[j].parentNode.insertBefore(lista[j],box);
        var e2=_buscarVerLeer();
        e2.orden=[].slice.call(raiz.children).filter(function(x){return x.classList&&x.classList.contains('chart-box')&&x.getAttribute('data-bz');}).map(function(x){return x.getAttribute('data-bz');});
        _buscarVerGuardar(e2);_buscarOrganizar();
      });
    }
    mov.querySelector('[data-mv="-1"]').disabled=pos===0;
    mov.querySelector('[data-mv="1"]').disabled=pos===cajas.length-1;
    box.style.display=ocultos[n]?'none':'';
    box.classList.toggle('bz-plegado',!!plegados[n]);
    _bzFlechas(box);
  });
  function _bzFlechas(box){var f=box.querySelector('.bz-flecha');if(f)f.textContent=box.classList.contains('bz-plegado')?'▶':'▼';}
  var viejo=$('buscarVerBarra');if(viejo)viejo.remove();
  var barra=document.createElement('div');barra.id='buscarVerBarra';
  barra.style.cssText='margin:0 0 12px;padding:8px 10px;border:1px solid var(--bd);border-radius:8px;background:var(--bg2)';
  barra.innerHTML='<div style="font-size:12px;font-weight:700;margin-bottom:6px">¿Qué quieres ver de este equipo? <span style="font-weight:400;color:var(--tx3)">Toca un nombre para mostrarlo u ocultarlo. Toca el título de un bloque para plegarlo o desplegarlo, y usa sus flechas ▲ ▼ para cambiarlo de lugar.</span></div><div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">'+
    nombres.map(function(n){return '<button type="button" class="bz-chip'+(ocultos[n]?'':' on')+'" data-n="'+escapeHtml(n)+'">'+escapeHtml(n)+'</button>';}).join('')+
    '<span style="flex:1"></span><button type="button" class="btn-s" data-acc="todo">Ver todo</button><button type="button" class="btn-s" data-acc="nada">Ocultar todo</button><button type="button" class="btn-s" data-acc="plegar">Plegar todo</button><button type="button" class="btn-s" data-acc="desplegar">Desplegar todo</button><button type="button" class="btn-s" data-acc="orden" title="Vuelve al orden original de los bloques">Orden original</button></div>';
  cajas[0].parentNode.insertBefore(barra,cajas[0]);
  barra.addEventListener('click',function(ev){
    var b=ev.target.closest('button');if(!b)return;
    var e2=_buscarVerLeer();e2.ocultos=e2.ocultos||{};e2.plegados=e2.plegados||{};
    if(b.getAttribute('data-n')){var n=b.getAttribute('data-n');if(e2.ocultos[n])delete e2.ocultos[n];else e2.ocultos[n]=1;}
    else{var a=b.getAttribute('data-acc');
      if(a==='todo')e2.ocultos={};
      if(a==='nada'){e2.ocultos={};nombres.forEach(function(n){e2.ocultos[n]=1;});}
      if(a==='plegar'){e2.plegados={};nombres.forEach(function(n){e2.plegados[n]=1;});}
      if(a==='desplegar')e2.plegados={};
      if(a==='orden'){delete e2.orden;_buscarVerGuardar(e2);if(typeof renderBuscar==='function')renderBuscar();return;}}
    _buscarVerGuardar(e2);_buscarOrganizar();
  });
}

// Historia del equipo en una sola lista (historiaEquipo, logic.js): lo primero que se ve en la ficha.
var _HE_CLASES={pm:['Mantención','var(--ok)'],falla:['Correctivo','var(--danger)'],cambio:['Cambio','var(--ac)'],trabajo:['Trabajo','var(--tx3)'],aceite:['Aceite','var(--w)']};
var _heVer={sigla:'',clase:'',n:30};
export function historiaVer(clase){_heVer.clase=clase;_heVer.n=30;renders.buscar();}
export function historiaMas(){_heVer.n+=50;renders.buscar();}
function _historiaHTML(sigla,inRange){
  if(_heVer.sigla!==sigla)_heVer={sigla:sigla,clase:'',n:30};
  var h=historiaEquipo(sigla,{reg:S.g('reg'),ot:S.g('ot'),otHist:S.g('otHist'),informes:S.g('informesFalla'),compHist:S.g('compHist'),neuHist:S.g('neuHist'),aceite:S.g('aceite')});
  var todas=h.filas.filter(function(x){return inRange(x.fecha);}),cta={};
  todas.forEach(function(x){cta[x.clase]=(cta[x.clase]||0)+1;});
  var ver=_heVer.clase?todas.filter(function(x){return x.clase===_heVer.clase;}):todas;
  var b=function(c,t,n){var on=_heVer.clase===c;return '<button type="button" aria-pressed="'+on+'" onclick="historiaVer(\''+c+'\')" style="min-height:40px;padding:6px 14px;border-radius:20px;cursor:pointer;font-size:13px;border:1px solid '+(on?'var(--ac)':'var(--bd)')+';background:'+(on?'var(--ac)':'var(--bg3)')+';color:'+(on?'#111':'var(--tx)')+'">'+t+' '+fn(n)+'</button>';};
  return '<div id="historiaEq" style="scroll-margin-top:130px;background:var(--bg2);border:1px solid var(--bd);border-radius:10px;padding:14px;margin-bottom:16px">'+
    '<div style="font-size:16px;font-weight:700;margin-bottom:10px">Historia de '+escapeHtml(sigla)+'</div>'+
    '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">'+b('','Todo',todas.length)+Object.keys(_HE_CLASES).filter(function(c){return cta[c];}).map(function(c){return b(c,{pm:'Mantenciones',falla:'Correctivos',cambio:'Cambios',trabajo:'Otros trabajos',aceite:'Aceite'}[c],cta[c]);}).join('')+'</div>'+
    (ver.length?ver.slice(0,_heVer.n).map(function(x){var c=_HE_CLASES[x.clase];
      return '<div class="he-fila" style="border-left:4px solid '+c[1]+';padding:8px 0 8px 12px;margin-bottom:8px;overflow-wrap:anywhere">'+
        '<div style="font-size:12px;color:var(--tx3)">'+fd(x.fecha)+' · '+c[0]+(x.horom?' · '+fn(x.horom)+' '+(_heUnidad(sigla)):'')+(x.dur?' · duró '+escapeHtml(x.dur):'')+'</div>'+
        '<div style="font-size:14px;font-weight:600">'+escapeHtml(x.titulo)+'</div>'+(x.texto?'<div style="font-size:13px;color:var(--tx2)">'+escapeHtml(x.texto)+'</div>':'')+'</div>';}).join(''):'<div style="padding:10px;color:var(--tx3)">Sin registros</div>')+
    (ver.length>_heVer.n?'<button type="button" class="btn btn-o" style="width:100%;min-height:44px" onclick="historiaMas()">Ver más ('+fn(ver.length-_heVer.n)+')</button>':'')+
    (h.sinFecha?'<div style="font-size:11px;color:var(--tx3);margin-top:8px">'+fn(h.sinFecha)+' registro(s) sin fecha no aparecen en esta lista.</div>':'')+'</div>';
}
function _heUnidad(sigla){var e=(S.g('eq')||[]).find(function(x){return x.sigla===sigla;});return e&&e.unidad==='km'?'km':'h';}

export function renderBuscar(){
  var eq=eqConDesm();var reg=S.g('reg')||[];var ot=S.g('ot')||[];
  // otConHist (auditoría 2026-08-18, mismo hallazgo que Ratio Preventivo/Flota sin
  // falla/Informes KPI): 'ot' a secas dejaba fallas de meses sin registro formal
  // (ver correctivos_historico) invisibles en el conteo de Fallas/MTBF de la ficha
  // y del ranking de más abajo — solo se usa para eso, nunca se muestra fila por
  // fila (otHist no trae síntoma/solución/operador para una tabla detallada).
  var otConHist=ot.concat(_otHistComoOt(S.g('otHist')||[]),_informesFallaComoOt(S.g('informesFalla')||[]));
  var hist=S.g('hist')||[];var insp=S.g('insp')||[];
  var comp=S.g('compMayores')||[];
  // Ficha completa (auditoría 2026-08): antes faltaban 6 fuentes de datos que
  // solo se veían yendo a su propia pestaña — Neumáticos, Tren de Rodaje,
  // Análisis de Aceite, Vencimientos, Historial de Componentes y Destrabe —
  // más el costo de materiales (solo se mostraba costo de mano de obra).
  var neuTodos=S.g('neu')||[];
  var cadTodos=S.g('cad')||[];
  var aceTodos=S.g('aceite')||[];
  if(aceTodos.length&&typeof window._aceiteResolverSiglas==='function')window._aceiteResolverSiglas(aceTodos);
  var vencTodos=S.g('venc')||{};
  var compHistTodos=S.g('compHist')||[];
  var destrabeTodos=S.g('destrabe')||[];
  var movTodos=S.g('mov')||[];
  var lubBuscar=S.g('lub')||[];var stkBuscar=S.g('stk')||[];
  var fEq=$('fBuscarEq')?.value||'';
  var fDesde=$('fBuscarDesde')?.value||'';
  var fHasta=$('fBuscarHasta')?.value||'';
  var fAnio=$('fBuscarAnio')?.value||'';
  var fLub=$('fBuscarLub')?.value||'';
  var consLubTodos=S.g('consLub')||[];
  var lubsConsumo=[...new Set(consLubTodos.map(function(c){return c.lubricante}))].sort();
  var rangoConsumo=_buscarConsumoRango(fAnio,fDesde,fHasta);
  var siglas=[...new Set(eq.map(function(e){return e.sigla}))].sort();
  // Años reales presentes en registros PM y correctivos
  var aniosBuscar={};
  reg.forEach(function(r){var f=(r.fechaEntrada||r.fechaEjec||'').slice(0,4);if(f.length===4)aniosBuscar[f]=1;});
  otConHist.forEach(function(o){var f=(o.fecha||'').slice(0,4);if(f.length===4)aniosBuscar[f]=1;});
  var aniosBuscarArr=Object.keys(aniosBuscar).sort().reverse();

  // Filtro por rango de fecha — se aplica IGUAL en la ficha y en el ranking.
  // Antes solo la ficha lo usaba; el ranking ignoraba año/desde/hasta y mostraba
  // siempre el acumulado histórico, prometiendo un filtro que no cumplía.
  var hayFiltroFecha=!!(fAnio||fDesde||fHasta);
  function inRange(fecha){
    if(!fecha)return true;
    if(fAnio&&fecha.slice(0,4)!==fAnio)return false;
    if(fDesde&&fecha<fDesde)return false;
    if(fHasta&&fecha>fHasta)return false;
    return true;
  }

  var content='';
  if(fEq){
    var eqObj=eq.find(function(e){return e.sigla===fEq});
    var regF=reg.filter(function(r){return r.equipo===fEq&&inRange(r.fechaEntrada||r.fechaEjec)});
    var otF=otConHist.filter(function(o){return o.sigla===fEq&&inRange(o.fecha)});
    var histF=hist.filter(function(h){return h.sigla===fEq&&inRange(h.fecha)});
    var inspF=insp.filter(function(i){return i.equipo===fEq&&inRange(i.fecha)});
    var compF=comp.filter(function(c){return c.sigla===fEq});
    var neuF=neuTodos.filter(function(n){return n.sigla===fEq});
    var cadF=cadTodos.filter(function(c){return c.sigla===fEq});
    var aceF=aceTodos.filter(function(m){return m._sigla===fEq&&inRange(m.fecha)});
    var vencF=vencTodos[fEq]||{};
    var vencFilas=Object.keys(vencF).filter(function(t){return vencF[t]&&(vencF[t].ultima||vencF[t].proxima)});
    var compHistF=compHistTodos.filter(function(h){return h.sigla===fEq}).slice().sort(function(a,b){return(b.fechaInst||'').localeCompare(a.fechaInst||'');});
    var destrabeF=destrabeTodos.filter(function(d){return d.equipo===fEq});
    var destrabeActivosF=destrabeF.filter(function(d){return d.estado!=='Resuelto'});
    var movF=movTodos.filter(function(m){return m.equipo===fEq&&inRange((m.mes||'')+'-01')});

    // KPIs del equipo
    var hhEq=Math.round(regF.reduce(function(s,r){return s+(r.duracionH||0)},0));
    var fallasEqArr=otF.filter(function(o){return esFallaMTBF(o);});
    var fallasEq=fallasEqArr.length;
    // MTBF entre paradas de PARADA_LARGA_H horas o más (definición de falla del 23-oct-2026); fallasEq sigue contando todas las intervenciones.
    var paradasEqArr=fallasEqArr.filter(function(o){return esParadaLarga(o);});
    var mtbfEq=C.mtbfReal(paradasEqArr.map(function(o){return o.horom;}));
    var mtbfMuestraChica=mtbfEq!=null&&paradasEqArr.length<MTBF_MIN_PARADAS;   // 2 paradas = un solo intervalo: se muestra en gris
    var costoEq=hhEq*(S.g('hh')||25000);
    // Costo de materiales consumidos (mismo criterio que Metas vs Realidad: Filtro
    // busca precio en Stock Filtros por descripción/N°parte, el resto en Lubricantes
    // por nombre) — antes Buscar solo mostraba costo de mano de obra.
    var costoMatEq=0;
    movF.forEach(function(mv){
      if(mv.tipo==='Filtro'){var f=stkBuscar.find(function(s){return s.descripcion===mv.item||s.nParte===mv.nParte});costoMatEq+=(mv.cant||0)*((f&&f.precioUnit)||0);}
      else{var l=lubBuscar.find(function(lb){return lb.nombre===mv.item});costoMatEq+=(mv.cant||0)*((l&&l.precio)||0);}
    });

    // ═══ SCORE DE SALUD DEL EQUIPO — combina 4 señales que este sistema ya
    // calcula cada una por separado (Componentes Mayores, Neumáticos, Aceite,
    // Confiabilidad) en un solo número, vía scoreSaludEquipo (logic.js) — mismo
    // patrón que el Índice de Salud de Flota del Dashboard, a nivel de UN equipo.
    // "Componentes"/"Neumáticos" reflejan el estado ACTUAL (no dependen del rango
    // de fecha elegido arriba, igual que compF/neuF); "Aceite" usa el historial
    // completo del equipo (no aceF, que sí está acotado al rango) porque importa
    // la ÚLTIMA muestra de cada componente lubricado, no las que caen dentro de
    // un rango elegido para otra cosa. "Confiabilidad" reutiliza el mismo mtbfEq
    // de arriba, sobre una ventana fija de 30 días (mismo horizonte que la
    // Probabilidad de Falla de Predictivo) — sí depende del rango si mtbfEq
    // cambia con él, mismo comportamiento que el resto de esta ficha.
    var compsConDato=compF.map(function(c){return compEstado(c,eqObj?eqObj.horomActual:0,eqObj?eqObj.hrsDia:null);}).filter(function(s){return s.conDato;});
    var componentesPct=compsConDato.length?Math.round(compsConDato.filter(function(s){return s.hrsRest>1000;}).length/compsConDato.length*1000)/10:null;
    var neuOperativos=neuF.filter(function(n){return n.estado==='Operativo';});
    var neumaticosPct=neuOperativos.length?Math.round(neuOperativos.filter(function(n){return typeof neuDebeCambiar!=='function'||!neuDebeCambiar(n);}).length/neuOperativos.length*1000)/10:null;
    // Mismas reglas que Dashboard y Torre (saludAceitePct / saludConfiabilidadPct, logic.js): aceite de los últimos 90 días con precaución a medias, y confiabilidad solo con 3 o más paradas.
    var aceitePct=saludAceitePct(aceTodos.filter(function(m){return m._sigla===fEq;}));
    var confiabilidadPct=saludConfiabilidadPct(paradasEqArr.map(function(o){return o.horom;}),eqObj?eqObj.hrsDia:null);
    var tboEq=(typeof tboSaludFlotaAuto==='function'?tboSaludFlotaAuto():{})[fEq]||null;
    var scoreEq=scoreSaludEquipo({componentesPct:componentesPct,neumaticosPct:neumaticosPct,aceitePct:aceitePct,confiabilidadPct:confiabilidadPct,tboPct:tboEq?tboEq.pct:null});
    // Método vigente (24-nov-2026): con la matriz, el Score de la ficha es el mismo que ven el Dashboard y la Torre (saludMatrizEquipos con los datos de este equipo, ventanas desde hoy y no desde el rango elegido).
    if(typeof saludMetodoVigente==='function'&&saludMetodoVigente()==='matriz'&&eqObj){
      var _mEq=saludMatrizEquipos([eqObj],compF,neuF,aceTodos.filter(function(m){return m._sigla===fEq;}),otConHist.filter(function(o){return o.sigla===fEq;}),tboEq?(function(){var t={};t[fEq]=tboEq;return t;})():null,new Date());
      if(_mEq[fEq])scoreEq=saludScoreDesdeMatriz(_mEq[fEq]);
    }
    var scoreCol=scoreEq.valor==null?'var(--bd)':scoreEq.valor>=80?'var(--ok)':scoreEq.valor>=55?'var(--ac)':'var(--danger)';
    // Tendencia — el Dashboard es quien guarda el snapshot diario por equipo
    // (saludEquipoHist) cada vez que se abre; acá solo se lee, con el mismo
    // registrarSnapshotSalud/tendenciaSaludSemanal que ya usa la Tendencia del
    // Índice de Salud de Flota, un historial por sigla en vez de uno global.
    var _hoyISOBuscar=new Date().toISOString().slice(0,10);
    var tendenciaEq=scoreEq.valor!=null?tendenciaSaludSemanal((S.g('saludEquipoHist')||{})[fEq]||{},_hoyISOBuscar,SALUD_EQUIPO_METODO_DESDE):null;
    // Motivo principal — "por qué" en vez de solo el número, la señal más
    // afectada de las 4 (motivoPrincipalSalud, logic.js). Solo se muestra si
    // el score amerita explicación (bajo 80) — para un equipo sano no hay
    // ninguna "causa" que señalar.
    var motivoEq=(scoreEq.valor!=null&&scoreEq.valor<80)?motivoPrincipalSalud(scoreEq.detalle):null;

    content=
    // Ficha del equipo
    '<div style="background:var(--bg3);border-radius:10px;padding:16px;margin-bottom:16px">'+
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:12px">'+
    '<div><div style="font-size:10px;color:var(--tx3)">EQUIPO</div><div style="font-size:24px;font-weight:800;color:var(--ac)">'+escapeHtml(fEq)+'</div></div>'+
    '<div><div style="font-size:10px;color:var(--tx3)">TIPO</div><div style="font-size:14px;font-weight:600">'+(eqObj?escapeHtml(eqObj.tipo):'')+'</div><div style="font-size:11px;color:var(--tx3)">'+(eqObj?escapeHtml(eqObj.modelo):'')+'</div></div>'+
    '<div><div style="font-size:10px;color:var(--tx3)">HORÓMETRO</div><div style="font-size:20px;font-weight:700">'+(eqObj?eqObj.horomActual:0)+'h</div></div>'+
    '<div><div style="font-size:10px;color:var(--tx3)">ESTADO</div><div style="font-size:14px;font-weight:600">'+(eqObj?eqObj.estado:'')+'</div></div>'+
    '<div><div style="font-size:10px;color:var(--tx3)">PRÓX PM</div><div style="font-size:14px;font-weight:600">'+(eqObj?eqObj.tipoPM:'')+'</div><div style="font-size:11px;color:var(--tx3)">'+(eqObj&&/DESMOVILIZADO/.test(eqObj.estado||'')?'no aplica: desmovilizado':eqObj&&!/SIN LECTURA|SIN DATO/.test(eqObj.estado||'')?eqObj.diasParaPM+' días':'sin lectura reciente')+'</div></div>'+
    '</div></div>'+

    _historiaHTML(fEq,inRange)+

    // ═══ SCORE DE SALUD DEL EQUIPO ═══
    '<div style="background:linear-gradient(145deg,var(--bg3),var(--bg4));border-radius:10px;padding:14px 18px;margin-bottom:16px;border:2px solid '+scoreCol+';display:flex;align-items:center;gap:18px;flex-wrap:wrap">'+
    '<div style="text-align:center;min-width:120px">'+
    '<div style="font-size:9px;text-transform:uppercase;letter-spacing:1.5px;color:var(--tx3)">Score de Salud</div>'+
    '<div style="font-size:38px;font-weight:900;color:'+scoreCol+';line-height:1;margin:2px 0">'+(scoreEq.valor==null?'—':scoreEq.valor)+(scoreEq.valor==null?'':'<span style="font-size:16px">%</span>')+'</div>'+
    '<div style="font-size:9px;color:var(--tx3)">'+(scoreEq.n?scoreEq.n+' de '+scoreEq.total+' señales con dato':'sin datos suficientes')+'</div>'+
    (tendenciaEq&&tendenciaEq.delta!=null?
      '<div style="font-size:11px;font-weight:600;margin-top:2px;color:'+(tendenciaEq.delta>0?'var(--ok)':tendenciaEq.delta<0?'var(--danger)':'var(--tx3)')+'">'+(tendenciaEq.delta>0?'▲':tendenciaEq.delta<0?'▼':'→')+' '+Math.abs(tendenciaEq.delta)+' pts vs hace 7 días</div>'
      :(scoreEq.valor!=null?'<div style="font-size:9px;color:var(--tx3);margin-top:2px">Sin dato de hace 7 días aún</div>':''))+
    (motivoEq?'<div style="font-size:10px;color:var(--tx2);margin-top:4px">Principal causa: <b>'+escapeHtml(motivoEq.nombre)+'</b> ('+motivoEq.valor+'%)</div>':'')+
    (scoreEq.veto?'<div style="font-size:10px;color:var(--danger);margin-top:4px" title="Regla de veto de la matriz de salud: una señal crítica limita el Score a 39 o menos">⛔ Veto: '+scoreEq.veto.motivos.map(escapeHtml).join(' · ')+'</div>':'')+
    '</div>'+
    '<div style="display:flex;gap:6px;flex-wrap:wrap;flex:1">'+
    scoreEq.detalle.map(function(c){
      var col=c.valor==null?'var(--tx3)':c.valor>=80?'var(--ok)':c.valor>=55?'var(--ac)':'var(--danger)';
      return '<div style="background:var(--bg4);border-radius:8px;padding:6px 12px;text-align:center;min-width:84px">'+
        '<div style="font-size:9px;color:var(--tx3);text-transform:uppercase;letter-spacing:.5px">'+c.nombre+'</div>'+
        '<div style="font-size:15px;font-weight:700;color:'+col+'">'+(c.valor==null?'—':c.valor+'%')+'</div></div>';
    }).join('')+
    '</div></div>'+

    // KPIs del período
    '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:10px;margin-bottom:16px">'+
    '<div class="card" style="margin:0"><div class="card-t">PMs Ejecutados</div><div class="card-v">'+regF.length+'</div></div>'+
    '<div class="card" style="margin:0"><div class="card-t">Correctivos</div><div class="card-v" style="color:var(--danger)">'+fallasEq+'</div></div>'+
    '<div class="card" style="margin:0"><div class="card-t" title="Horas de operación entre paradas de '+PARADA_LARGA_H+' h o más">MTBF (paradas ≥'+PARADA_LARGA_H+' h)</div><div class="card-v" style="color:'+(mtbfEq==null||mtbfMuestraChica?'var(--tx3)':mtbfEq>2000?'var(--ok)':'var(--w)')+'" title="'+(mtbfMuestraChica?'Muestra chica: '+paradasEqArr.length+' paradas de ≥'+PARADA_LARGA_H+' h (un solo intervalo), el número es poco confiable':'')+'">'+(mtbfEq==null?'—':mtbfEq+'h'+(mtbfMuestraChica?' <span style="font-size:9px">(muestra chica)</span>':''))+'</div></div>'+
    '<div class="card" style="margin:0"><div class="card-t">HH Total</div><div class="card-v">'+hhEq+'h</div></div>'+
    '<div class="card" style="margin:0"><div class="card-t">Costo MO</div><div class="card-v" style="color:var(--ac)">$'+fn(Math.round(costoEq))+'</div></div>'+
    '<div class="card" style="margin:0"><div class="card-t">Costo Materiales</div><div class="card-v" style="color:var(--ac)">$'+fn(Math.round(costoMatEq))+'</div></div>'+
    '</div>'+

    // Componentes: ficha por componente (riesgo, costo, abastecimiento y decisión) — misma fuente que la pestaña TBO
    _buscarFichasHTML(fEq)+
    _buscarTcoHTML(fEq)+

    // Registros PM
    '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="10" height="15" rx="1.5"/><rect x="7.5" y="2" width="5" height="2.5" rx="0.8"/><line x1="7" y1="9" x2="13" y2="9"/><line x1="7" y1="12" x2="13" y2="12"/><line x1="7" y1="15" x2="11" y2="15"/></svg> Registros PM ('+regF.length+')</div>'+
    (regF.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Fecha</th><th>PM</th><th>Hora Ini</th><th>Hora Fin</th><th>Duración</th><th>Horóm</th><th>Técnico</th></tr>'+
    regF.slice().reverse().map(function(r){return'<tr><td>'+r.fechaEntrada+'</td><td>'+pb(r.tipoPM)+'</td><td>'+r.horaEntrada+'</td><td>'+r.horaSalida+'</td><td>'+r.duracion+'</td><td>'+r.horomReal+'</td><td style="font-size:10px">'+escapeHtml(r.tecnico||'')+'</td></tr>'}).join('')+'</table></div>':'<div style="padding:10px;color:var(--tx3)">Sin registros en el período</div>')+'</div>'+

    // Correctivos — solo fallas reales (Correctivo/Falla Operacional), mismo criterio
    // que la tarjeta KPI de arriba. Las salidas de servicio (Fuera de Servicio) no son
    // fallas y no se cuentan aquí; antes inflaban este encabezado y no calzaba con el KPI.
    '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="10" cy="10" r="8"/><line x1="10" y1="6" x2="10" y2="11"/><circle cx="10" cy="14" r="0.6" fill="currentColor" stroke="none"/></svg> Correctivos ('+fallasEq+')</div>'+
    (fallasEq?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Fecha</th><th>Tipo</th><th>Componente</th><th>Cód.Falla</th><th>Síntoma</th><th>Causa Raíz</th><th>Estado</th></tr>'+
    fallasEqArr.slice().reverse().map(function(o){return'<tr><td>'+o.fecha+'</td><td>'+escapeHtml(o.tipo)+'</td><td>'+escapeHtml(o.componente||'')+'</td><td>'+escapeHtml(o.codFalla||'—')+'</td><td style="font-size:10px">'+escapeHtml(o.sintoma||'')+'</td><td style="font-size:10px">'+escapeHtml(o.causaRaiz||'')+'</td><td>'+o.estadoOT+'</td></tr>'}).join('')+'</table></div>':'<div style="padding:10px;color:var(--tx3)">Sin correctivos en el período</div>')+'</div>'+

    // Componentes Mayores
    '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"><polygon points="10,2.5 16,6 16,13 10,16.5 4,13 4,6"/><circle cx="10" cy="9.5" r="2.3"/></svg> Componentes Mayores ('+compF.length+')</div>'+
    (compF.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Componente</th><th>Vida Útil</th><th>Hrs Rest</th><th>% Vida</th><th>Estado</th></tr>'+
    compF.map(function(c){
      var eO=eq.find(function(e){return e.sigla===c.sigla});
      var st=compEstado(c,eO?eO.horomActual:0,eO?eO.hrsDia:12);
      var dash='<span style="color:var(--tx3)">—</span>';
      if(!st.conDato)return'<tr style="opacity:.72"><td>'+escapeHtml(c.comp||'')+'</td><td>'+c.vidaUtil+'</td><td>'+dash+'</td><td>'+dash+'</td><td>'+st.estado+'</td></tr>';
      return'<tr><td>'+escapeHtml(c.comp||'')+'</td><td>'+c.vidaUtil+'</td><td style="color:'+(st.hrsRest<1000?'var(--danger)':'var(--ok)')+'">'+st.hrsRest+'</td><td>'+st.pctVida+'%</td><td>'+st.estado+'</td></tr>'}).join('')+'</table></div>':'')+'</div>'+

    // Horómetros recientes
    '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3,15 8,10 11,13 17,4"/><polyline points="12,4 17,4 17,9"/></svg> Horómetros (últimos '+Math.min(histF.length,20)+')</div>'+
    (histF.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Fecha</th><th>Inicial</th><th>Final</th></tr>'+
    histF.slice(-20).reverse().map(function(h){return'<tr><td>'+h.fecha+'</td><td>'+h.horomIni+'</td><td>'+h.horomFin+'</td></tr>'}).join('')+'</table></div>':'<div style="padding:10px;color:var(--tx3)">Sin lecturas</div>')+'</div>'+

    // Inspecciones
    '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2.5" width="12" height="15" rx="1.5"/><polyline points="6.5,7 7.5,8 9.5,6"/><line x1="11" y1="7" x2="14" y2="7"/><polyline points="6.5,11.5 7.5,12.5 9.5,10.5"/><line x1="11" y1="11.5" x2="14" y2="11.5"/></svg> Inspecciones ('+inspF.length+')</div>'+
    (inspF.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Fecha</th><th>Visual</th><th>Niveles</th><th>Fugas</th><th>Frenos</th><th>Obs</th></tr>'+
    inspF.slice().reverse().map(function(i){return'<tr><td>'+i.fecha+'</td><td>'+i.visual+'</td><td>'+i.niveles+'</td><td>'+i.fugas+'</td><td>'+i.frenos+'</td><td style="font-size:10px">'+escapeHtml(i.obs)+'</td></tr>'}).join('')+'</table></div>':'<div style="padding:10px;color:var(--tx3)">Sin inspecciones</div>')+'</div>'+

    // Neumáticos
    '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="10" cy="10" r="7.5"/><circle cx="10" cy="10" r="3"/></svg> Neumáticos ('+neuF.length+')</div>'+
    (neuF.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Posición</th><th>Serie</th><th>Marca</th><th>Medida</th><th>Remanente</th><th>%</th><th>Estado</th></tr>'+
    neuF.map(function(n){
      // % en vivo (neuPct, index.html) — no el pctRemanente guardado: ese campo solo
      // se recalcula al agregar una medición o al crear el neumático (ver neu.js), así
      // que si alguien edita el Remanente directo en la celda de la tabla de Neumáticos
      // (cev() genérico, sin caso especial para 'neu'), pctRemanente queda desactualizado
      // y esta ficha mostraría un % viejo. Mismo criterio que ya usa neu.js en todos lados.
      var pctLive=neuPct(n);
      return'<tr><td>'+escapeHtml(n.posicion||'')+'</td><td class="mono">'+escapeHtml(n.serie||'')+'</td><td>'+escapeHtml(n.marca||'')+'</td><td>'+escapeHtml(n.medida||'')+'</td><td>'+(n.remanente!=null?n.remanente+'mm':'—')+'</td><td>'+(pctLive!=null?pctLive+'%':'—')+'</td><td style="font-size:10px">'+escapeHtml(n.estado||'')+'</td></tr>';
    }).join('')+'</table></div>':'<div style="padding:10px;color:var(--tx3)">Sin neumáticos registrados</div>')+'</div>'+

    // Tren de Rodaje — solo aplica a equipos con oruga, se muestra igual con
    // "sin registros" para los que no, mismo criterio que el resto de la ficha.
    '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t"><svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 12 L6 14 a3 3 0 0 1 -4 -4 L4 8 a3 3 0 0 1 4 -4 L10 6" fill="none"/><path d="M12 8 L14 6 a3 3 0 0 1 4 4 L16 12 a3 3 0 0 1 -4 4 L10 14" fill="none"/></svg> Tren de Rodaje ('+cadF.length+')</div>'+
    (cadF.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Lado</th><th>Componente</th><th>Valor Actual</th><th>%</th><th>Estado</th></tr>'+
    cadF.map(function(c){var p=c.pctRemanente;var col=p==null?'var(--tx3)':p<30?'var(--danger)':p<50?'var(--warn)':'var(--ok)';return'<tr><td>'+escapeHtml(c.lado||'')+'</td><td>'+escapeHtml(c.componente||'')+'</td><td>'+(c.valorActual!=null?c.valorActual:'—')+'</td><td style="color:'+col+'">'+(p!=null?p+'%':'—')+'</td><td style="font-size:10px">'+escapeHtml(c.estado||'')+'</td></tr>'}).join('')+'</table></div>':'<div style="padding:10px;color:var(--tx3)">Sin registros (no aplica o sin datos)</div>')+'</div>'+

    // Análisis de Aceite
    '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="2" x2="8" y2="8"/><line x1="12" y1="2" x2="12" y2="8"/><line x1="6.5" y1="2" x2="13.5" y2="2"/><polygon points="8,8 12,8 16,17 4,17"/><line x1="6" y1="13" x2="14" y2="13"/></svg> Análisis de Aceite ('+aceF.length+')</div>'+
    (aceF.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Fecha</th><th>Componente</th><th>Estado</th><th>Obs</th></tr>'+
    aceF.slice().reverse().map(function(m){return'<tr><td>'+escapeHtml(m.fecha||'')+'</td><td>'+escapeHtml(m.componente||'')+'</td><td style="font-size:10px">'+escapeHtml(m.estado||'')+'</td><td style="font-size:10px">'+escapeHtml(m.obs||'')+'</td></tr>'}).join('')+'</table></div>':'<div style="padding:10px;color:var(--tx3)">Sin muestras en el período</div>')+'</div>'+

    // Vencimientos Documentales
    '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="14" height="13" rx="1.5"/><line x1="3" y1="8" x2="17" y2="8"/><line x1="6.5" y1="2.5" x2="6.5" y2="5.5"/><line x1="13.5" y1="2.5" x2="13.5" y2="5.5"/><circle cx="13.5" cy="13" r="1.3" fill="currentColor" stroke="none"/></svg> Vencimientos Documentales ('+vencFilas.length+')</div>'+
    (vencFilas.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Tipo</th><th>Última</th><th>Próxima</th><th>Estado</th></tr>'+
    vencFilas.map(function(t){var v=vencF[t];var est=vencEstado(v.proxima,v.periodicidadMeses!=null);return'<tr><td>'+escapeHtml(t)+'</td><td>'+(v.ultima||'—')+'</td><td>'+(v.proxima||'—')+'</td><td style="color:'+est.color+';font-size:10px">'+est.label+'</td></tr>'}).join('')+'</table></div>':'<div style="padding:10px;color:var(--tx3)">Sin vencimientos registrados</div>')+'</div>'+

    _buscarComprasItemHTML(fEq)+
    // Historial de Componentes — cuánto duró cada instalación real (distinto de
    // Componentes Mayores de arriba, que solo muestra el estado ACTUAL).
    '<div class="chart-box" style="margin-bottom:12px"><div class="chart-t"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M10 5.5 V10 l3 2" fill="none"/><circle cx="10" cy="10" r="7.5"/></svg> Historial de Componentes ('+compHistF.length+')</div>'+
    (compHistF.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Componente</th><th>Fecha Inst.</th><th>Horómetro</th><th>Fuente</th><th>Obs</th></tr>'+
    compHistF.map(function(h){return'<tr><td>'+escapeHtml(h.comp||'')+'</td><td>'+(h.fechaInst||'—')+'</td><td class="mono">'+(h.horomInstalacion!=null?h.horomInstalacion:'—')+'</td><td style="font-size:10px;color:var(--tx2)">'+escapeHtml(h.fuente||'')+'</td><td style="font-size:10px">'+escapeHtml(h.obs||'')+'</td></tr>'}).join('')+'</table></div>':'<div style="padding:10px;color:var(--tx3)">Sin eventos registrados</div>')+'</div>'+

    _buscarDesgasteHTML(fEq,inRange)+
    _buscarConsumoLubHTML(fEq,rangoConsumo,fLub)+
    // Gestión de Destrabe
    '<div class="chart-box"><div class="chart-t"><svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="9" width="10" height="8" rx="1"/><path d="M7 9 V6 a3 3 0 0 1 6 0" fill="none"/></svg> Gestión de Destrabe ('+destrabeActivosF.length+' activos de '+destrabeF.length+')</div>'+
    (destrabeF.length?'<div class="tbl-wrap"><table style="font-size:11px"><tr><th>Trabajo</th><th>Motivo Bloqueo</th><th>Responsable</th><th>F.Compromiso</th><th>Estado</th></tr>'+
    destrabeF.slice().reverse().map(function(d){return'<tr><td>'+escapeHtml(d.trabajo||'')+'</td><td style="font-size:10px">'+escapeHtml(d.motivo||'')+'</td><td>'+escapeHtml(d.responsable||'')+'</td><td>'+(d.fechaCompromiso||'—')+'</td><td style="font-size:10px">'+escapeHtml(d.estado||'')+'</td></tr>'}).join('')+'</table></div>':'<div style="padding:10px;color:var(--tx3)">Sin registros de destrabe</div>')+'</div>';

  } else {
    // Ranking de equipos problemáticos — vista por defecto (sin equipo elegido).
    // Índices por sigla (ya con el mismo filtro de tipo/rango de fecha aplicado),
    // construidos UNA vez en vez de un ot.filter()+reg.filter() completos POR CADA
    // equipo — con cientos de equipos y miles de correctivos/registros, esto era
    // O(equipos × filas) en la vista que se ve primero al abrir esta pestaña.
    var otPorSiglaBuscar={},regPorSiglaBuscar={};
    otConHist.forEach(function(o){
      if(!o.sigla||!(esFallaMTBF(o)&&inRange(o.fecha)))return;
      (otPorSiglaBuscar[o.sigla]=otPorSiglaBuscar[o.sigla]||[]).push(o);
    });
    reg.forEach(function(r){
      if(!r.equipo||!inRange(r.fechaEntrada||r.fechaEjec))return;
      (regPorSiglaBuscar[r.equipo]=regPorSiglaBuscar[r.equipo]||[]).push(r);
    });
    var ranking=eq.map(function(e){
      var fallasArr=otPorSiglaBuscar[e.sigla]||[];
      var hh=Math.round((regPorSiglaBuscar[e.sigla]||[]).reduce(function(s,r){return s+(r.duracionH||0)},0));
      var costo=hh*(S.g('hh')||25000);
      return{sigla:e.sigla,tipo:e.tipo,modelo:e.modelo,fallas:fallasArr.length,hh:hh,costo:costo,horom:e.horomActual,mtbf:C.mtbfReal(fallasArr.filter(function(o){return esParadaLarga(o);}).map(function(o){return o.horom;}))};
    }).sort(function(a,b){return b.fallas-a.fallas||b.costo-a.costo});

    content=
    '<div class="chart-box"><div class="chart-t">'+ICONS.trophy+' Ranking de Equipos — Más Problemáticos'+(hayFiltroFecha?' <span style="font-weight:400;color:var(--tx3);font-size:12px">('+(fAnio||((fDesde||'…')+' → '+(fHasta||'…')))+')</span>':'')+'</div>'+
    '<div class="tbl-wrap"><table><tr><th>#</th><th>Equipo</th><th>Tipo</th><th>Intervenciones</th><th>HH Consumidas</th><th>Costo MO</th><th title="Entre paradas de 24 h o más">MTBF</th><th>Acción</th></tr>'+
    ranking.map(function(r,i){
      var mtbf=r.mtbf;
      return'<tr style="'+(r.fallas>3?'background:rgba(239,68,68,.04)':'')+'">'+
        '<td style="font-weight:700">'+(i+1)+'</td>'+
        '<td class="mono" style="color:var(--ac);cursor:pointer" onclick="$(\'fBuscarEq\').value=\''+escapeHtml(r.sigla)+'\';renders.buscar()">'+escapeHtml(r.sigla)+'</td>'+
        '<td>'+escapeHtml(r.tipo)+'</td>'+
        '<td style="color:'+(r.fallas>3?'var(--danger)':'var(--tx)')+';font-weight:700">'+r.fallas+'</td>'+
        '<td>'+r.hh+'h</td>'+
        '<td style="color:var(--ac)">$'+fn(Math.round(r.costo))+'</td>'+
        '<td style="color:'+(mtbf==null?'var(--tx3)':mtbf>2000?'var(--ok)':'var(--w)')+'">'+(mtbf==null?'—':mtbf+'h')+'</td>'+
        '<td><button class="btn-s" onclick="$(\'fBuscarEq\').value=\''+escapeHtml(r.sigla)+'\';renders.buscar()">Ver →</button></td></tr>';
    }).join('')+'</table></div></div>'+
    _buscarConsumoLubHTML('',rangoConsumo,fLub);
  }

  $('s-buscar').innerHTML=
    '<div class="sec-h"><div><div class="sec-t"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="8.5" cy="8.5" r="5.5"/><line x1="12.7" y1="12.7" x2="17.5" y2="17.5"/></svg> Buscador Maestro</div>'+
    '<div class="sec-s">Historial completo por equipo · Ranking de equipos problemáticos</div></div></div>'+
    '<div class="toolbar" style="gap:12px">'+
    '<select id="fBuscarEq" onchange="renders.buscar()" style="min-width:140px"><option value="">— Selecciona equipo o ver ranking —</option>'+
    siglas.map(function(s){return'<option'+(fEq===s?' selected':'')+'>'+escapeHtml(s)+'</option>'}).join('')+'</select>'+
    '<select id="fBuscarAnio" onchange="renders.buscar()" style="min-width:90px"><option value="">Año: Todos</option>'+
    aniosBuscarArr.map(function(y){return'<option'+(fAnio===y?' selected':'')+'>'+y+'</option>'}).join('')+'</select>'+
    aniosBuscarArr.map(function(y){return'<button class="btn-s" style="'+(fAnio===y?'background:var(--ac);color:#fff':'')+'" onclick="$(\'fBuscarAnio\').value=\''+y+'\';renders.buscar()">'+y+'</button>'}).join('')+
    (lubsConsumo.length?'<select id="fBuscarLub" onchange="renders.buscar()" style="min-width:140px" aria-label="Lubricante"><option value="">Lubricante: todos</option>'+lubsConsumo.map(function(l){return'<option'+(fLub===l?' selected':'')+'>'+escapeHtml(l)+'</option>'}).join('')+'</select>':'')+
    '<input type="date" id="fBuscarDesde" value="'+fDesde+'" onchange="renders.buscar()" style="background:var(--bg3);color:var(--tx);border:1px solid var(--bd);border-radius:4px;padding:4px" placeholder="Desde" aria-label="Fecha desde">'+
    '<input type="date" id="fBuscarHasta" value="'+fHasta+'" onchange="renders.buscar()" style="background:var(--bg3);color:var(--tx);border:1px solid var(--bd);border-radius:4px;padding:4px" placeholder="Hasta" aria-label="Fecha hasta">'+
    ((fEq||fAnio||fDesde||fHasta||fLub)?'<button class="btn btn-o" onclick="$(\'fBuscarEq\').value=\'\';if($(\'fBuscarLub\'))$(\'fBuscarLub\').value=\'\';$(\'fBuscarAnio\').value=\'\';$(\'fBuscarDesde\').value=\'\';$(\'fBuscarHasta\').value=\'\';renders.buscar()">✕ Limpiar</button>':'')+
    '</div>'+content;
  // Las tablas de la ficha se redibujan cada vez que se elige un equipo, año o fecha (renders.buscar() directo, sin pasar por go()): sin esto quedaban sin los encabezados ordenables (⇅).
  if(fEq)_buscarOrganizar();
  setTimeout(function(){if(typeof aplicarOrdenUniversal==='function')aplicarOrdenUniversal('s-buscar');},60);
}

// Puente window/renders — ver nota en mov.js (primera tanda).
window.renderBuscar = renderBuscar;
window.historiaVer = historiaVer;
window.historiaMas = historiaMas;
renders.buscar = renderBuscar;
