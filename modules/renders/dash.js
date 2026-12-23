// ═══════════════════════════════════════════════════════════════
// DASHBOARD — Tablero principal con KPIs de flota
// dashSetPeriodo/dashHoy se movieron acá porque solo las usa esta pestaña
// (selector de mes/año del tablero).
// Módulo ES real (Fase 3, 2026-08-30, sexta tanda: Núcleo — Dashboard/
// Alertas/Aceite/Buscador) — ver nota de migración en mov.js (primera
// tanda, mismo patrón). Es la pestaña por defecto/de aterrizaje: renders.dash
// lo llama _arrancar() (index.html) al bootear la app, dentro del handler de
// DOMContentLoaded — que corre después de que todos los módulos ya se
// ejecutaron, así que el bridge de abajo ya está asignado a tiempo.
// ═══════════════════════════════════════════════════════════════
export function dashSetPeriodo(){
  var m=document.getElementById('dashMesSel'),a=document.getElementById('dashAnioSel');
  if(m)window._dashMes=parseInt(m.value);
  if(a)window._dashAnio=parseInt(a.value);
  // Tocar el mes/año a mano vuelve a "todo el mes" (comportamiento de
  // siempre) — un día exacto elegido antes (vía Ayer/Año pasado/input de
  // fecha) ya no tendría sentido si cambió el mes.
  window._dashDia=null;
  renders.dash();
};
export function dashHoy(){
  window._dashMes=null;window._dashAnio=null;window._dashDia=null;
  renders.dash();
};
// dashSetFecha/dashAyer/dashAnioPasado (2026-09-11, pedido del usuario:
// "como vamos hoy, como nos fue ayer, comparado con el año pasado del mismo
// día") — fijan mes/año/día EXPLÍCITOS (nunca null) a partir de una fecha
// concreta, a diferencia de dashHoy() (que vuelve al comportamiento
// dinámico "siempre hoy" sin fijar nada). _dashIrAFecha es el punto único
// que parsea 'YYYY-MM-DD' → los 3 window._dash*, para no repetir el parseo
// en cada atajo.
function _dashIrAFecha(fechaISO){
  var partes=fechaISO.split('-');
  window._dashAnio=parseInt(partes[0]);
  window._dashMes=parseInt(partes[1]);
  window._dashDia=parseInt(partes[2]);
  renders.dash();
}
export function dashSetFecha(){
  var f=document.getElementById('dashFechaSel');
  if(!f||!f.value)return;
  _dashIrAFecha(f.value);
};
export function dashAyer(){
  _dashIrAFecha(fechaAyer(new Date().toISOString().slice(0,10)));
};
export function dashAnioPasado(){
  _dashIrAFecha(fechaMismoDiaAnioPasado(new Date().toISOString().slice(0,10)));
};
// Filtro de bloques del Dashboard (2026-08-28, pedido del usuario): mostrar
// solo el bloque de Salud, o solo Equipos Urgentes, etc. Es puramente visual
// (display:none) — los cálculos y avisos automáticos (ej. notificación de
// equipo que cruzó a Salud Baja) siguen corriendo igual estén ocultos o no,
// para no perder un aviso solo porque el bloque no se estaba mostrando.
export function dashToggleBloque(k){
  var cfg=S.g('cfg')||{};
  cfg.dashBloques=Object.assign({salud:true,disp:true,graficos:true,urgentes:true,costos:true},cfg.dashBloques||{});
  cfg.dashBloques[k]=!cfg.dashBloques[k];
  S.s('cfg',cfg);
  renders.dash();
};
// Resumen de turno para WhatsApp (2026-08-24, pedido del usuario): arma el
// texto que hoy alguien escribe a mano en cada cambio de turno (se ve en el
// chat de la faena: "Estimados, Informo distribución TURNO DÍA...") a partir
// de los datos que el Dashboard ya calculó — sin volver a consultar nada.
// Formato con *asteriscos*/_guiones bajos_ porque así WhatsApp los renderiza
// en negrita/cursiva al pegar.
export function copiarResumenTurno(){
  var d=window._dashResumenTurno;
  if(!d){toast('⚠️ Vuelve a "Hoy" en el Dashboard primero — el resumen es solo del día actual');return;}
  var p=d.fecha.split('-'),fechaFmt=p[2]+'-'+p[1]+'-'+p[0];
  var l=[];
  l.push('*RESUMEN TURNO '+d.turno.toUpperCase()+' — '+fechaFmt+'*');
  l.push('');
  if(d.dispFlota!=null)l.push(''+ICONS.barChart+' Disponibilidad flota: *'+d.dispFlota+'%*'+(d.dispFlota>=d.meta?' ✅':' ⚠️ bajo meta '+d.meta+'%'));
  l.push('🟡 Próximas: '+d.proxCount+'  🔴 Urgentes: '+d.urg.length);
  if(d.urg.length){
    l.push('');
    l.push('*Para el próximo turno:*');
    d.urg.forEach(function(e){
      l.push('- '+e.sigla+': '+(e.tipoPM||'PM')+' en '+e.dias+'d ('+fn(e.horomActual)+'/'+fn(e.horomProxPM)+e.unidad+')');
    });
  }else{
    l.push('');
    l.push('Nada urgente pendiente de entregar 👍');
  }
  l.push('');
  l.push('_Entrega ~'+d.horaEntrega+' · SistemaMP Centinela_');
  if(typeof _copiarTexto==='function')_copiarTexto(l.join('\n'));
};
// Aviso proactivo de Score de Salud (WhatsApp/correo) — solo dispara la
// Edge Function con lo que el Dashboard ya calculó; el dedup de "máx. 1 por
// equipo por día" vive del lado del servidor, ver avisar-salud-equipo.
// Fire-and-forget: nunca debe interrumpir el render del Dashboard.
function _avisarSaludEquipo(sigla,score,motivo,delta,causa){
  try{
    var token=localStorage.getItem('smp_access_token');
    if(!token||typeof _SB_DEFAULT_URL==='undefined')return;
    fetch(_SB_DEFAULT_URL+'/functions/v1/avisar-salud-equipo',{
      method:'POST',
      headers:{'apikey':_SB_DEFAULT_KEY,'Authorization':'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({sigla:sigla,score:score,motivo:motivo,delta:delta,causa:causa||null})
    }).catch(function(){});
  }catch(e){}
}

// Etiqueta de indicador de adelanto (leading) vs. de retraso (lagging) —
// marco clásico de KPI de mantenimiento: los de adelanto son predictivos y
// corregibles esta semana (planificación, programación, ejecución); los de
// retraso son resultado histórico ya cerrado (disponibilidad, costos),
// sirven para explicar lo que pasó, no para corregirlo en el momento. Solo
// etiqueta las tarjetas donde la clasificación es inequívoca — no se fuerza
// en tarjetas que no encajan limpio en ninguno de los dos grupos (ej.
// Criticidad, que es una clasificación estática de riesgo, no una tendencia).
function _dashBadgeTendencia(tipo){
  var esAdelanto=tipo==='adelanto';
  var txt=esAdelanto?'Se puede corregir ahora':'Muestra lo ocurrido';
  var tip=esAdelanto
    ?'Indicador de acción: anticipa un problema y permite actuar esta semana.'
    :'Indicador de resultado: resume algo que ya ocurrió y ayuda a entenderlo.';
  return '<span class="dash-kpi-help" title="'+tip+'">'+txt+'</span>';
}
export function renderDash(){
  // eqTodos incluye las fichas de desmovilizados (solo para lo histórico por período); eq = los que siguen en faena hoy.
  const eqTodos=C.recalcAll(),eq=eqFaena(),reg=S.g('reg')||[];
  const mov=S.g('mov')||[];
  const ot=S.g('ot')||[];
  const otHist=S.g('otHist')||[];
  // otConHist (auditoría 2026-08-18, mismo hallazgo que Ratio Preventivo/Flota sin
  // falla/Informes KPI/Buscar): para TODO lo que cuenta fallas/MTBF/OT cerradas —
  // 'ot' a secas deja meses sin registro formal (ej. agosto-2026: 0 en 'ot', 69+ en
  // 'otHist' vía WhatsApp) invisibles. Disponibilidad (downMap) y Pendientes/En
  // Ejecución siguen con 'ot' puro: otHist no tiene fechaSalida real, y sus filas
  // siempre son estadoOT:'Cerrada' (nunca pueden aparecer como pendientes de todos
  // modos, por diseño del adaptador). Se suma además _informesFallaComoOt
  // (auditoría 2026-09): los eventos de Falla Catastrófica reportados por su
  // propio formulario dedicado tampoco vivían acá, mismo hallazgo que otHist.
  const otConHist=ot.concat(_otHistComoOt(otHist),_informesFallaComoOt(S.g('informesFalla')||[]));
  const neu=S.g('neu')||[];
  // compMayores/aceite: solo para el Score de Salud por equipo, más abajo
  // (bloque "Equipos con Salud Baja") — mismas fuentes que ya usa la ficha de
  // Buscar, acá se cargan una vez para toda la flota en vez de una vez por
  // equipo.
  const compMayoresDash=S.g('compMayores')||[];
  const aceiteDash=S.g('aceite')||[];
  if(aceiteDash.length&&typeof window._aceiteResolverSiglas==='function')window._aceiteResolverSiglas(aceiteDash);
  const stk=S.g('stk')||[];
  const lub=S.g('lub')||[];
  const cfg=S.g('cfg')||{};
  const dashBloques=Object.assign({salud:true,disp:true,graficos:true,urgentes:true,costos:true},cfg.dashBloques||{});
  // Contador para el botón de Alertas PM4 (overhaul) — mismo cálculo que al.js,
  // solo para saber cuántos equipos están en URGENTE. La pestaña en sí (al.js)
  // no tenía ningún botón en todo el sistema que llevara a ella — quedaba
  // huérfana (encontrado en la auditoría de agosto 2026 al revisar el manual).
  const urgPM4=eq.filter(function(e){
    var f=e.frecPM||250;var p4=C.proxPM(e.horomActual,f*8);var h=p4-e.horomActual;
    return h<f;
  }).length;
  // ── PERÍODO DEL DASHBOARD (mes/año seleccionable) ──
  const _hoy=new Date();
  // Relevo de turno (2026-08-24, pedido del usuario): la faena rota 24/7 en
  // turnos Día/Noche (se ve en toda la coordinación por WhatsApp — "favor
  // enviar horómetros turno noche", listas de armado de turno G1-G4) y hoy la
  // única forma de saber qué le queda pendiente al próximo turno es
  // preguntar. Los horarios (08:00-19:45 / 20:00-07:30) son los que se ven
  // repetidos en los informes de producción reales, no un supuesto inventado.
  const _horaActual=_hoy.getHours();
  const turnoActual=(_horaActual>=8&&_horaActual<20)?'Día':'Noche';
  const horaEntregaTurno=turnoActual==='Día'?'19:45':'07:30';
  const dashMes=(window._dashMes!=null?window._dashMes:_hoy.getMonth()+1);
  const dashAnio=(window._dashAnio!=null?window._dashAnio:_hoy.getFullYear());
  const dashPeriodo=dashAnio+'-'+String(dashMes).padStart(2,'0'); // 'YYYY-MM'
  const _diasMes=new Date(dashAnio,dashMes,0).getDate();
  const _MESNOM=['Ene','Feb','Mar','Abr','May','Jun','Jul','Ago','Sep','Oct','Nov','Dic'];
  // dashDia (2026-09-11, pedido del usuario: "como vamos hoy, como nos fue
  // ayer, comparado con el año pasado del mismo día") — día EXACTO elegido
  // (vía input de fecha o los atajos Ayer/Año pasado), o null = "todo el
  // mes" (comportamiento de siempre, sin cambios: Gasto/Ejecuciones/
  // Cumplimiento PM siguen siendo agregados mensuales, dashPeriodo no
  // cambia). Solo afecta a lo que ya sabía reconstruirse a una fecha puntual
  // (Urgentes/Próximas, vía C.estadoPeriodo) y a la etiqueta mostrada.
  const dashDia=(window._dashDia!=null?window._dashDia:null);
  const dashLabel=dashDia!=null?String(dashDia).padStart(2,'0')+' '+_MESNOM[dashMes-1]+' '+dashAnio:_MESNOM[dashMes-1]+' '+dashAnio;
  // ── Urgentes/Próximas/Al Día del período elegido: en vivo si es HOY (mes
  // actual sin día específico, o el día exacto elegido coincide con hoy);
  // reconstruido desde historial_horometros si es una fecha pasada;
  // proyectado (horomActual + hrsDia×días) si es una fecha futura. Un equipo
  // sin dato histórico suficiente para una fecha pasada se excluye — nunca
  // se inventa un número.
  const hist=S.g('hist')||[];
  const _hoyISO=_hoy.toISOString().slice(0,10);
  // Para resaltar qué botón (Ayer/Año pasado) está activo, y precargar el
  // input de fecha — mismas funciones puras que usan los atajos.
  const _diaAyerISO=fechaAyer(_hoyISO);
  const _mismoDiaAnioPasadoISO=fechaMismoDiaAnioPasado(_hoyISO);
  const _mesActualISO=_hoy.getFullYear()+'-'+String(_hoy.getMonth()+1).padStart(2,'0');
  const esMesActual=(dashPeriodo===_mesActualISO);
  // Fecha objetivo real: el día exacto elegido si hay uno, si no el último
  // día del mes (mismo criterio de siempre). "En vivo" pasa a depender de
  // esa fecha exacta cuando se eligió una — así "Ayer" (que casi siempre
  // cae dentro del mes actual) SÍ se reconstruye en vez de mostrarse como
  // si fuera "ahora mismo" solo porque el mes coincide.
  const _targetISO=dashAnio+'-'+String(dashMes).padStart(2,'0')+'-'+String(dashDia!=null?dashDia:_diasMes).padStart(2,'0');
  const enVivo=dashDia!=null?(_targetISO===_hoyISO):esMesActual;
  // Badge reutilizable (2026-09-11, pedido del usuario): varios bloques del
  // tablero (Mapa de Salud, Equipos con Salud Baja, Stock Crítico, Backlog,
  // Criticidad, Dotación) SIEMPRE muestran el estado actual — nunca cambian
  // con el selector de fecha de arriba, a diferencia de Disponibilidad/
  // Confiabilidad/Costos que sí lo respetan. Sin este aviso, alguien que ve
  // "Mostrando: 10 Sep 2026" arriba puede asumir que TODO el tablero es de
  // esa fecha, cuando estos bloques en realidad son de ahora mismo.
  const badgeEnVivo='<span style="display:inline-flex;align-items:center;gap:3px;font-size:8px;font-weight:700;letter-spacing:.4px;color:var(--ok);background:color-mix(in srgb,var(--ok) 15%,transparent);border:1px solid color-mix(in srgb,var(--ok) 35%,transparent);border-radius:20px;padding:2px 7px;margin-left:6px;vertical-align:middle" title="Este dato es siempre el estado ACTUAL — no cambia aunque elijas otra fecha en el selector de arriba">● EN VIVO</span>';
  let urg=[],prox=[],alDia=[],dashFuente='vivo';
  if(enVivo){
    urg=eq.filter(e=>e.estado?.includes('URGENTE')||e.estado?.includes('VENCIDA'));
    prox=eq.filter(e=>e.estado?.includes('PROXIMA')||e.estado?.includes('PRÓXIMA'));
    alDia=eq.filter(e=>e.estado?.includes('AL DÍA')||e.estado?.includes('OK'));
  } else {
    dashFuente=_targetISO<_hoyISO?'historico':'proyectado';
    // hist agrupado por sigla, UNA sola vez — antes cada equipo pasaba el arreglo
    // COMPLETO de historial_horometros a C.estadoPeriodo/C.horomHistorico, que lo
    // recorría entero buscando solo sus propias filas. Con cientos de equipos y
    // miles de lecturas, esto era O(equipos × historial) cada vez que el Dashboard
    // se mostraba en un mes pasado/proyectado. horomHistorico ya filtra por sigla
    // internamente, así que pasarle solo las filas de ESE equipo da el resultado
    // idéntico, mucho más rápido.
    const _histPorSiglaDash={};
    hist.forEach(function(h){if(h&&h.sigla)(_histPorSiglaDash[h.sigla]=_histPorSiglaDash[h.sigla]||[]).push(h);});
    eqFaena(_targetISO).forEach(e=>{
      const r=C.estadoPeriodo(e,_histPorSiglaDash[e.sigla]||[],_hoyISO,_targetISO);
      if(!r)return;
      const eCopia=Object.assign({},e,{horomActual:r.horom,horomProxPM:r.horomProxPM,diasParaPM:r.diasParaPM,tipoPM:r.tipoPM});
      if(r.t==='URGENTE'||r.t==='VENCIDA')urg.push(eCopia);
      else if(r.t==='PRÓXIMA')prox.push(eCopia);
      else alDia.push(eCopia);
    });
  }
  const regMes=reg.filter(r=>(r.fechaEjec||r.fechaEntrada||'').slice(0,7)===dashPeriodo);
  // regEsATiempo (logic.js): fuente única para "¿fue a tiempo?" — antes se
  // comparaba r.estado==='A tiempo' (bug real, auditoría 2026-08: ese campo
  // nunca vale ese string exacto, ver comentario en logic.js). Se excluyen los
  // registros no evaluables (ej. importados por CSV sin fecha esperada de
  // referencia) del cálculo en vez de contarlos como cumplidos o atrasados.
  const _evPM=desviosPM(reg,eqTodos),_aT=r=>{const x=_evPM.get(r);return x?x.aTiempo:null;};
  const regClasifPeriodo=regMes.filter(r=>_aT(r)!==null);
  const ant=regClasifPeriodo.filter(r=>_aT(r)===true).length;
  const atr=regClasifPeriodo.filter(r=>_aT(r)===false).length;
  const cum=regClasifPeriodo.length?Math.round(ant/regClasifPeriodo.length*100):null;
  // ── KPI CUMPLIMIENTO DE PROGRAMA (ejecutado a tiempo) del mes ──
  const semHistD=S.g('planSemHist')||{};
  let progPlan=0,progEjec=0;
  Object.values(semHistD).forEach(sem=>{
    const items=(sem&&sem.items)?sem.items:[];
    items.forEach(it=>{
      var fIt=(it.fecha||it.fechaProg||'');
      if(fIt&&fIt.slice(0,7)!==dashPeriodo)return;
      progPlan++;
      if((it.estadoReal||'').toLowerCase().includes('ejec'))progEjec++;
    });
  });
  const cumProg=progPlan?Math.round(progEjec/progPlan*100):0;
  const prev=regMes.filter(r=>r.tipoPM!=='Correctivo').length;
  // contarFallasMes (logic.js, auditoría 2026-08-18): fuente única de "correctivos
  // reales del mes" reutilizada también por 'fallasMes'/'totalFallas' más abajo —
  // antes cada tarjeta del Dashboard tenía su propia copia de este mismo filtro.
  const corr=contarFallasMes(otConHist,dashPeriodo);
  const pmC={PM1:0,PM2:0,PM3:0,PM4:0,Correctivo:0};regMes.forEach(r=>{if(pmC[r.tipoPM]!==undefined)pmC[r.tipoPM]++});
  const MS=['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'];
  const pm=MS.map((_,i)=>reg.filter(r=>{var d=new Date(r.fechaEjec||r.fechaEntrada);return d.getMonth()===i&&d.getFullYear()===2026}).length);
  const mx=Math.max(...pm,1);
  const tipos={};eq.forEach(e=>tipos[e.tipo]=(tipos[e.tipo]||0)+1);
  // Costs — Gasto del MES seleccionado.
  // Bug real (auditoría 2026-08-30): acá había una rama que, apenas existía
  // CUALQUIER orden de compra en el sistema (S.g('ordenes')), reemplazaba
  // este cálculo por la suma de o.costo del mes — un campo que NINGÚN punto
  // de la app llega a escribir (rep.js/destrabe.js guardan costoEstimado, no
  // costo). Resultado: apenas alguien creaba una OC, esta tarjeta pasaba a
  // mostrar $0 en silencio para todos los meses, y además, aunque el campo
  // hubiera estado bien, esa rama usaba una fuente distinta a la que
  // comparten Costos (cos.js), Informes KPI (kpi.js) y Metas (metas.js) —
  // mismo mes, números distintos según la pestaña. Ahora Gasto del mes usa
  // siempre la misma fórmula que esas tres: HH×tarifa (reg) + repuestos
  // consumidos (mov), fuente única para "gasto real del mes" en toda la app.
  const hh=S.g('hh')||25000;
  var costoTotal=0;
  reg.forEach(r=>{if((r.fechaEjec||r.fechaEntrada||'').slice(0,7)===dashPeriodo)costoTotal+=(r.duracionH||2)*hh;});
  mov.forEach(m=>{
    if(m.mes!==dashPeriodo)return;
    if(m.tipo==='Filtro'){var f=stk.find(s=>s.descripcion===m.item);costoTotal+=(m.cant||0)*(f?.precioUnit||0);}
    else{var l=lub.find(lb=>lb.nombre===m.item);costoTotal+=(m.cant||0)*(l?.precio||0);}
  });
  // Neumaticos stats
  var neuOk=neu.filter(n=>n.estado==='Operativo').length;
  var neuDet=neu.filter(n=>n.estado==='Deteriorado').length;
  // Índices precomputados (ver _neuMedPorSerie/_eqPorSigla en index.html) — sin esto,
  // neuDebeCambiar() repetía un filter()+sort() de TODA neumaticos_mediciones por cada
  // neumático de la flota, en cada apertura del Dashboard.
  var _neuMedIdx=_neuMedPorSerie(),_eqIdxNeu=_eqPorSigla();
  var neuCrit=neu.filter(function(n){return neuDebeCambiar(n,_neuMedIdx,_eqIdxNeu);}).length;
  // Stock critical — calculado EN VIVO con el criterio único (stockEstado: quiebre antes
  // del lead time), no leyendo el estado guardado (que con el proxy viejo de "1 mes"
  // subestimaba los COMPRAR y nunca escribía "BAJO").
  var _seDash=s=>stockEstado((s.stockBodega||0)+(s.pendiente||0),s.consumoMes||s.proyMes,s.leadTime).nivel;
  var stkCrit=stk.filter(s=>_seDash(s)==='COMPRAR').length;
  var stkBajo=stk.filter(s=>_seDash(s)==='BAJO').length;
  var stkOk=stk.filter(s=>_seDash(s)==='OK').length;
  // Gastos por equipo (from movimientos)
  var gastoEq={};
  mov.forEach(m=>{gastoEq[m.equipo]=(gastoEq[m.equipo]||0)+(m.cant||0);});
  // Top consumers
  var topEq=Object.entries(gastoEq).sort((a,b)=>b[1]-a[1]).slice(0,8);

  // ═══ CÁLCULOS DASHBOARD (versión limpia — un solo bloque) ═══
  var meta=S.g('dispMeta')||85;
  var dispCalcD=S.g('dispCalc')||{};var dAbr=INIT.dispAbril||{};
  // Disponibilidad de flota — misma fuente única que Disponibilidad, KPI y Metas (ver
  // dispEquipoMes en logic.js). Antes el Dashboard promediaba solo sobre los días CON
  // detención (ignorando los días buenos), lo que subestimaba el número; ahora recorre
  // todos los días del mes igual que el resto.
  var downMapD=dispDownMap(reg,ot);
  var mesAct=dashPeriodo;
  // Cobertura de registro (etapa 2 de «datos desactualizados»): un día sin lecturas ni OT ni PM del equipo no cuenta como «100 % disponible», queda fuera del promedio.
  var cobD=C.coberturaApp();
  var presD=S.g('presencia')||[];   // flota por período: los desmovilizados cuentan mientras estuvieron en faena (flotaEquiposMes, logic.js)
  var cobFlota=coberturaFlotaMes(flotaEquiposMes(eqTodos,presD,mesAct),mesAct,{downMap:downMapD,dispCalc:dispCalcD,dAbr:dAbr,cobertura:cobD,presencia:presD});
  var dispVals=flotaEquiposMes(eqTodos,presD,mesAct).map(function(e){return dispEquipoMes(e.sigla,mesAct,{downMap:downMapD,dispCalc:dispCalcD,dAbr:dAbr,hrsDia:e.hrsDia||12,cobertura:cobD,presencia:presD});}).filter(function(v){return v!==null&&v!==undefined});
  var dispFlota=dispVals.length?Math.round(dispVals.reduce(function(s,v){return s+v},0)/dispVals.length*10)/10:null;
  var dispCol=dispFlota===null?'var(--tx3)':dispFlota>=meta?'var(--ok)':dispFlota>=70?'var(--ac)':'var(--danger)';
  var bajoMeta=dispVals.filter(function(v){return v<meta}).length;
  // MTBF del mes — mismo conteo que 'corr' más arriba (contarFallasMes,
  // logic.js), reutilizado en vez de volver a filtrar otConHist.
  var fallasMes=corr;
  var totalFallas=fallasMes;
  // Auditoría 2026-08: acá se calculaba mtbfFlota como "horas estimadas de flota del
  // mes ÷ fallas del mes" — exactamente el cociente que el propio logic.js ya
  // documenta como bug (ver comentario de mtbfFlotaReal): reparte todas las fallas
  // parejo desde la hora 0 y no usa el horómetro real de cada falla. Se reemplaza
  // por la fuente única ya corregida (mismo cálculo que usa Costos>MTBF/MTTR y el
  // Reporte Ejecutivo) — MTBF real de flota, promedio de los intervalos reales
  // entre fallas sucesivas de cada equipo, con TODO su historial (no acotado al
  // mes elegido: un MTBF con datos de un solo mes casi siempre tiene muy pocos
  // intervalos para ser representativo).
  // 2026-10-23: MTBF de flota = horas operadas ÷ paradas de ≥24 h (mtbfFlotaAgrupado, logic.js), con intervalo de confianza; incluye a los equipos con 0 o 1 parada.
  var mtbfAgr=mtbfFlotaAgrupado(eqTodos,otConHist,S.g('hist')||[]);
  var mtbfFlota=mtbfAgr?mtbfAgr.mtbf:null;
  // Horas de operación promedio por equipo en el período elegido — el "t" de
  // R(t)=e^(-t/MTBF) más abajo (ver confiabilidadReal en logic.js).
  var eqHrsUnidad=eq.filter(function(e){return e.unidad!=='km';});
  var horasPeriodoProm=eqHrsUnidad.length?eqHrsUnidad.reduce(function(s,e){return s+(e.hrsDia||12)*_diasMes;},0)/eqHrsUnidad.length:null;
  var hhTotal=Math.round(reg.reduce(function(s,r){return s+(r.duracionH||0)},0));
  // Nivel 2 de "alerta predictiva" (2026-09-01) — cuenta componentes con
  // riesgoNivel='🔴 Alto', el mismo campo que ya persiste comp.js (ver su
  // comentario) y que lee resumen-semanal. Solo lectura del dato ya
  // calculado y guardado — no se recalcula el Índice de Riesgo acá.
  var compRiesgoAlto=compMayoresDash.filter(function(c){return c&&c.riesgoNivel==='🔴 Alto';}).length;
  // TBO Komatsu (2026-10): cambios vencidos / por cumplir según el plan del fabricante y los cambios registrados.
  // Misma fuente que la pestaña Componentes → TBO Komatsu (tboEstadoFlota, logic.js); si algo falla no rompe el Dashboard.
  var tboAl={vencidos:0,planificar:0,conDato:0};
  try{var _tboAp='normal';try{_tboAp=localStorage.getItem('tboAplic')||'normal';}catch(e2){}
    if(typeof tboEstadoFlota==='function')tboAl=tboResumenAlertas(tboEstadoFlota(eq,S.g('compHist')||[],compMayoresDash,new Date(),_tboAp));}catch(e){}
  var otPend=ot.filter(function(o){return o.estadoOT==='Pendiente'}).length;
  // Utilización de dotación según la última fecha cargada en Programación Diaria
  // (no "hoy" — se puede importar con 1-2 días de desfase, así que se usa la
  // fecha más reciente que de verdad tiene datos, no una que podría estar vacía).
  var progDiaTodo=S.g('progDia')||[];
  var progDiaFechasOrd=[...new Set(progDiaTodo.map(function(p){return p.fecha;}))].sort();
  var progDiaUltima=progDiaFechasOrd.length?progDiaFechasOrd[progDiaFechasOrd.length-1]:null;
  var progDiaHoy=progDiaUltima?_progDiaResumen(progDiaTodo.filter(function(p){return p.fecha===progDiaUltima;})):null;
  var utilDia=progDiaHoy?progDiaHoy.utilizacion:null;
  var otEjec=ot.filter(function(o){return o.estadoOT==='En Ejecución'}).length;
  var otCerr=otConHist.filter(function(o){return(!o.estadoOT||o.estadoOT==='Cerrada')&&(o.fecha||o.fechaEntrada||'').slice(0,7)===dashPeriodo}).length;
  var prevPct=ratioPreventivo(prev,corr);
  var hrsFlotaMes=eq.reduce(function(s,e){return e.unidad==='km'?s:s+(e.hrsDia||12)*30},0);
  // Confiabilidad: equipos sin falla en el PERÍODO seleccionado (no en toda la historia).
  // Bug real #3 de la misma familia (auditoría 2026-08-18, mismo hallazgo que Ratio
  // Preventivo): solo miraba 'ot' (correctivos en vivo) — meses vacíos en el sistema
  // formal (ej. agosto-2026, 0 correctivos en 'ot' pero 69 en 'correctivos_historico'
  // vía WhatsApp) mostraban "100% Flota sin falla" por falta de dato, no por buena
  // gestión. A diferencia de Ratio Preventivo, acá el riesgo de sobre-contar por sumar
  // ambas fuentes es mínimo: es un Set de SIGLAS (¿tuvo o no tuvo alguna falla?), no una
  // suma de eventos — un equipo que aparece en 'ot' Y en 'otHist' el mismo mes solo
  // cuenta una vez de todos modos.
  var eqConFallaMes=new Set(
    ot.filter(function(o){
      if(!esFallaMTBF(o))return false;
      return (o.fecha||o.fechaEntrada||'').slice(0,7)===dashPeriodo;
    }).map(function(o){return o.sigla;})
    .concat(otHist.filter(function(o){
      return o&&o.sigla&&o.sistema&&esFallaOTHist(o)&&(o.fecha||'').slice(0,7)===dashPeriodo;
    }).map(function(o){return o.sigla;}))
  ).size;
  // Sin datos ≠ sin fallas (2026-10-19): si el último correctivo cargado es anterior al período, «100 % de la flota sin falla»
  // solo significaría «no hay nada cargado» (los correctivos del sistema llegan hasta julio de 2026 y el tablero decía 100 %
  // en octubre mientras había equipos fuera de servicio). En ese caso no se calcula y el índice de salud usa solo las dimensiones con dato.
  var ultFallaCargada=ot.filter(function(o){return esFallaMTBF(o)&&(o.fecha||o.fechaEntrada);}).map(function(o){return (o.fecha||o.fechaEntrada).slice(0,10);})
    .concat(otHist.filter(function(o){return o&&o.sigla&&o.sistema&&o.fecha&&esFallaOTHist(o);}).map(function(o){return o.fecha.slice(0,10);})).sort().slice(-1)[0]||null;
  var sinDatosFallas=eqConFallaMes===0&&(!ultFallaCargada||ultFallaCargada<dashPeriodo+'-01');
  var diasSinCargar=ultFallaCargada?Math.round((new Date()-new Date(ultFallaCargada))/864e5):null;
  var nFlotaMes=flotaEquiposMes(eqTodos,S.g('presencia')||[],dashPeriodo).length;   // la flota de ESE mes: un desmovilizado que falló antes de salir también cuenta en el total
  var idxConf=sinDatosFallas?null:(nFlotaMes>0?Math.max(0,Math.round((nFlotaMes-eqConFallaMes)/nFlotaMes*100)):100);
  // Confiabilidad real (R) — probabilidad de NO fallar durante el período, según
  // R(t)=e^(-t/MTBF) (fórmula estándar RAM/ISO 14224, asume tasa de falla
  // constante). Distinto de idxConf de arriba: idxConf es un conteo simple
  // ("¿tuvo o no tuvo correctivos?"), esto es una probabilidad estadística real
  // usando el MTBF de flota ya corregido. null si no hay MTBF (mínimo 2 fallas
  // reales por equipo) — nunca se inventa un número.
  var confReal=confiabilidadReal(mtbfFlota,horasPeriodoProm);
  // MTTR del mes — cuando una OT no tiene duración registrada, se asume 8h en vez
  // de dejarla fuera del promedio (ver tooltip de la tarjeta más abajo: esto es
  // una ESTIMACIÓN, no un dato medido, para no perder la OT del cálculo).
  // A propósito NO se usa otConHist acá: 'otHist' (correctivos_historico, cargado
  // desde WhatsApp) nunca trae 'duracion' — no es un dato que ese canal capture.
  // Si se sumara, cada evento de otHist caería siempre en el fallback de 8h, y en
  // meses dominados por otHist (ej. agosto-2026: 69 otHist vs 0 en 'ot') el MTTR
  // dejaría de medir nada real y se volvería un ~8h plano — igual que Disponibilidad
  // (downMap) más arriba, este cálculo necesita datos que solo 'ot' puede dar.
  var otFallasMes=ot.filter(function(o){return esFallaMTBF(o)&&(o.fecha||o.fechaEntrada||'').slice(0,7)===dashPeriodo;});
  var otFallasMesSinDuracion=otFallasMes.filter(function(o){return!o.duracion||!o.duracion.match(/(\d+)h/);}).length;
  // Bug real (encontrado por el usuario, agosto 2026): con 0 correctivos en el
  // período elegido, mttrF caía a 0 en vez de "sin dato" — y MTBF/(MTBF+0) da
  // SIEMPRE 100% exacto, sin importar qué tan buena o mala sea la flota. No es
  // que la disponibilidad inherente sea perfecta, es que no hay MTTR que medir
  // todavía. null (→ "—" en la tarjeta), mismo criterio que ya usa Retrabajo
  // más abajo cuando no hay fallas en el período.
  // 2026-10-23: MTTR sobre las paradas de PARADA_LARGA_H horas o más del período (misma definición de «falla» que el MTBF); las demás son intervenciones menores. Sin duración conocida no cuenta.
  var paradasMes=otFallasMes.filter(function(o){return esParadaLarga(o,_hoyISO);});
  var mttrF=paradasMes.length>0?Math.round(paradasMes.reduce(function(s,o){return s+horasParadaOT(o,_hoyISO);},0)/paradasMes.length*10)/10:null;
  var parRes=resumenParadas(ot,_hoyISO);
  var dispInh=(mtbfFlota&&mtbfFlota>0&&mttrF!=null)?Math.round(mtbfFlota/(mtbfFlota+mttrF)*1000)/10:null;
  // Backlog en semanas (HH pendientes / HH disponibles por semana). HH pendientes
  // asume 8h por OT sin duración propia (no hay otro dato disponible por OT). La
  // capacidad semanal SÍ tiene un dato real disponible — la dotación programada
  // en Programación Diaria (progDiaHoy, ya calculado arriba) — se usa cuando
  // existe; si no hay Programación Diaria cargada, cae a la estimación vieja
  // (5 técnicos por equipo × 8h), declarada como tal en el tooltip de la tarjeta.
  var hhPend=otPend*8;
  var dotacionReal=progDiaHoy?[...new Set(progDiaTodo.filter(function(p){return p.fecha===progDiaUltima;}).map(function(p){return p.nombre;}).filter(Boolean))].length:0;
  var hhSemFuente=dotacionReal>0?'real':'estimado';
  var hhSem=(dotacionReal>0?dotacionReal:eq.length*5)*8;
  var backlogSem=hhSem>0?Math.round(hhPend/hhSem*10)/10:0;
  // Costo/RAV — el benchmark de la industria (<2-3%) es ANUAL; costoTotal acá es
  // de UN mes, así que se anualiza (×12) para comparar en la misma escala. Antes
  // se comparaba el gasto de 1 mes directo contra el benchmark anual, mostrando
  // un número ~12x más sano de lo real.
  var totalRAV=eq.reduce(function(s,e){return s+(e.valorCompra||0)},0);
  var costoRAV=totalRAV>0?Math.round(costoTotal*12/totalRAV*10000)/100:0;
  // Retrabajo (fallas repetidas en mismo equipo+componente dentro de 30 días).
  // Antes comparaba cada OT del período contra TODAS las OT del sistema (O(n²)) en
  // una función que corre después de casi cada guardado de la app. Se agrupa primero
  // por sigla+componente (O(n)) y solo se compara dentro de cada grupo — mismos pares,
  // mismo resultado, sin recorrer registros de otro equipo/componente en vano.
  var gruposOtPorClave={};
  ot.forEach(function(o,i){
    if(!o.sigla||!o.componente)return;
    var k=o.sigla+'|'+o.componente;
    (gruposOtPorClave[k]=gruposOtPorClave[k]||[]).push({idx:i,fecha:o.fecha});
  });
  var retrab=0,retrabT=0;
  ot.forEach(function(o1,i1){
    if(!o1.sigla||!o1.componente)return;
    if((o1.fecha||o1.fechaEntrada||'').slice(0,7)!==dashPeriodo)return;
    retrabT++;
    var f1=new Date(o1.fecha||'2026-01-01').getTime();
    (gruposOtPorClave[o1.sigla+'|'+o1.componente]||[]).forEach(function(o2){
      if(o2.idx<=i1)return;
      if(Math.abs(new Date(o2.fecha||'2026-01-01').getTime()-f1)<2592000000)retrab++;
    });
  });
  var pctRetrab=retrabT>0?Math.round(retrab/retrabT*100):null;
  // Cumpl. Programa: solo mostrar si hay datos reales en planSemHist
  var hasPlanData=progPlan>0;
  // Criticidad por tipo
  var eqCrit=eq.filter(function(e){return e.criticidad==='Crítico'}).length;
  var eqEsen=eq.filter(function(e){return e.criticidad==='Esencial'}).length;
  var eqGral=eq.length-eqCrit-eqEsen;

  // ═══ ÍNDICE DE SALUD DE FLOTA — un solo número que resume las 4 dimensiones de
  // arriba (Cumplimiento PM, Disponibilidad, Stock sano, Confiabilidad), con
  // tendencia semana a semana. Solo se registra el snapshot del día (y solo tiene
  // sentido mostrar tendencia) viendo HOY (enVivo) — una fecha pasada/futura
  // no es "el estado de hoy" y guardarlo ahí ensuciaría la serie de tiempo real.
  // Denominador: equipos REALMENTE clasificados (alDia+urg+prox), no eq.length.
  // En vivo (enVivo) son lo mismo — todo equipo cae en una de las 3 bandas.
  // Pero para un mes histórico/proyectado, C.estadoPeriodo excluye a propósito los
  // equipos sin dato para esa fecha (arriba, línea ~51: "if(!r)return" — no inventa
  // un número), así que dividir por eq.length subestimaba el cumplimiento cada vez
  // que algún equipo no tenía historial para el mes elegido.
  var totalClasificadosPM=alDia.length+urg.length+prox.length;
  var cumplPM=totalClasificadosPM?Math.round(alDia.length/totalClasificadosPM*1000)/10:null;
  var totalStkSalud=stkOk+stkBajo+stkCrit;
  var stockSano=totalStkSalud?Math.round(stkOk/totalStkSalud*1000)/10:null;
  var salud=indiceSaludFlota({cumplPM:cumplPM,disponibilidad:dispFlota,stockSano:stockSano,confiabilidad:idxConf});
  var tendenciaSalud=null;
  if(enVivo&&salud.valor!=null){
    var histSaludPrevio=S.g('saludFlotaHist')||{};
    var histSaludNuevo=registrarSnapshotSalud(histSaludPrevio,salud.valor,_hoyISO);
    if(JSON.stringify(histSaludNuevo)!==JSON.stringify(histSaludPrevio))S.s('saludFlotaHist',histSaludNuevo);
    tendenciaSalud=tendenciaSaludSemanal(histSaludNuevo,_hoyISO);
  }
  var saludCol=salud.valor==null?'var(--bd)':salud.valor>=85?'var(--ok)':salud.valor>=70?'var(--ac)':'var(--danger)';

  // Resumen de turno para WhatsApp (2026-08-24, pedido del usuario): guarda
  // acá lo que copiarResumenTurno() necesita — más simple y sin duplicar
  // cálculos que recomponer disponibilidad/urgentes por su cuenta en otra
  // función. Solo tiene sentido en vivo (mes actual): un resumen de turno es
  // sobre HOY, no sobre un mes histórico/proyectado.
  window._dashResumenTurno=dashFuente==='vivo'?{
    fecha:_hoy.toISOString().slice(0,10),
    turno:turnoActual,
    horaEntrega:horaEntregaTurno,
    dispFlota:dispFlota,
    meta:meta,
    urg:urg.map(function(e){return{sigla:e.sigla,tipoPM:e.tipoPM,dias:e.diasParaPM,horomActual:e.horomActual,horomProxPM:e.horomProxPM,unidad:e.unidad};}),
    proxCount:prox.length
  }:null;

  // Nivel 5 de identidad visual (2026-08-31): el Dashboard se arma en 6 trozos
  // de HTML (htmlChrome/htmlSalud/htmlDisp/htmlCostos/htmlGraficos/
  // htmlUrgentes) en vez de un solo innerHTML= gigante, para poder ordenarlos
  // como una historia (¿cómo estamos? → ¿qué hacer ahora? → detalle) en el
  // ensamblado final de más abajo, en vez del orden en que fueron
  // implementados históricamente. Ningún bloque cambió por dentro — mismos
  // ids, mismos cálculos, mismos toggles de dashBloques — solo el ORDEN en
  // que se concatenan al final.
  var htmlChrome=

    // ═══ SELECTOR DE PERÍODO ═══
    '<div class="dash-per" style="display:flex;align-items:center;gap:10px;margin-bottom:16px;padding:10px 14px;background:var(--bg3);border-radius:10px;flex-wrap:wrap">'+
    '<button type="button" class="dash-per-btn" onclick="this.parentElement.classList.toggle(\'abierto\')">Período: <b>'+dashLabel+'</b> ▾</button>'+
    '<span style="font-size:12px;color:var(--tx3);font-weight:600"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="14" height="13" rx="1.5"/><line x1="3" y1="8" x2="17" y2="8"/><line x1="6.5" y1="2.5" x2="6.5" y2="5.5"/><line x1="13.5" y1="2.5" x2="13.5" y2="5.5"/></svg> Período del tablero:</span>'+
    '<select id="dashMesSel" onchange="dashSetPeriodo()" style="background:var(--bg);border:1px solid var(--bd);color:var(--tx);border-radius:6px;padding:5px 8px;font-size:12px">'+
    _MESNOM.map(function(m,i){return '<option value="'+(i+1)+'"'+(dashMes===i+1?' selected':'')+'>'+m+'</option>';}).join('')+
    '</select>'+
    '<select id="dashAnioSel" onchange="dashSetPeriodo()" style="background:var(--bg);border:1px solid var(--bd);color:var(--tx);border-radius:6px;padding:5px 8px;font-size:12px">'+
    [dashAnio-2,dashAnio-1,dashAnio,dashAnio+1].filter(function(v,i,a){return a.indexOf(v)===i;}).map(function(y){return '<option value="'+y+'"'+(dashAnio===y?' selected':'')+'>'+y+'</option>';}).join('')+
    '</select>'+
    '<button class="btn-s '+(dashDia==null?'':'btn-o')+'" onclick="dashHoy()" title="Vuelve al modo dinámico de siempre: sigue siendo hoy aunque pasen los días, sin tener que tocar nada">Hoy</button>'+
    '<button class="btn-s '+(_targetISO===_diaAyerISO?'':'btn-o')+'" onclick="dashAyer()" title="Cómo estaba todo ayer, reconstruido desde el historial">Ayer</button>'+
    '<button class="btn-s '+(_targetISO===_mismoDiaAnioPasadoISO?'':'btn-o')+'" onclick="dashAnioPasado()" title="Mismo día y mes, un año atrás — para comparar contra el año pasado">Año pasado</button>'+
    '<input type="date" id="dashFechaSel" value="'+(dashDia!=null?_targetISO:'')+'" onchange="dashSetFecha()" style="background:var(--bg);border:1px solid var(--bd);color:var(--tx);border-radius:6px;padding:4px 8px;font-size:12px" title="Elegir cualquier fecha puntual">'+
    '<button class="btn-s '+(urgPM4?'':'btn-o')+'" style="'+(urgPM4?'background:var(--danger);color:#fff;border-color:var(--danger)':'')+'" onclick="go(\'al\')" title="Equipos acercándose a su PM4/overhaul (8× frecPM propio) y los repuestos clave que necesitan">🔴 Alertas PM4'+(urgPM4?' ('+urgPM4+')':'')+'</button>'+
    (dashFuente==='vivo'?'<button class="btn-s btn-o" onclick="copiarResumenTurno()" title="Arma un resumen de turno (disponibilidad, urgentes, qué le queda al próximo turno) y lo copia listo para pegar en WhatsApp"><svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="3" width="10" height="15" rx="1.5"/><rect x="7.5" y="2" width="5" height="2.5" rx="0.8"/><line x1="7" y1="9" x2="13" y2="9"/><line x1="7" y1="12" x2="13" y2="12"/></svg> Resumen de turno</button>':'')+
    '<span style="font-size:11px;color:var(--tx3);margin-left:auto">Mostrando: <b style="color:var(--ac)">'+dashLabel+'</b></span>'+
    '</div>'+

    // ═══ FILTRO DE BLOQUES — mostrar/ocultar secciones del tablero ═══
    // Estilo deliberadamente MÁS chico/apagado que las pestañas reales de
    // arriba (2026-09-11, pedido del usuario: "esto parece navegación real,
    // no casilleros de mostrar/ocultar") — antes usaba el mismo tamaño btn-s
    // que cualquier botón de acción, fácil de confundir con la barra de
    // pestañas que está justo encima.
    '<div class="dash-mostrar" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:16px;font-size:10px">'+
    '<span style="color:var(--tx3);text-transform:uppercase;letter-spacing:.5px">Mostrar:</span>'+
    [['salud',''+ICONS.stetho+' Salud de Flota'],['disp',''+ICONS.barChart+' Disponibilidad'],['graficos',''+ICONS.trend+' Gráficos'],['urgentes','🔴 Equipos Urgentes'],['costos',''+ICONS.money+' Costos y Stock']].map(function(b){
      var on=dashBloques[b[0]]!==false;
      return '<button style="font-size:10px;padding:2px 7px;border-radius:5px;background:none;cursor:pointer;border:1px solid var(--bd);color:'+(on?'var(--tx2)':'var(--tx3)')+';'+(on?'':'opacity:.55')+'" onclick="dashToggleBloque(\''+b[0]+'\')" title="Mostrar/ocultar esta sección del tablero">'+b[1]+'</button>';
    }).join('')+
    '</div>';

  // ═══ FILA SUPERIOR: lo primero que se lee (2026-10-16) — 4 números grandes: disponibilidad, urgentes, próximas y salud de la flota. Antes cada uno vivía en un bloque distinto,
  // más abajo; ahora están juntos y arriba, y dejaron de repetirse. Urgentes y próximas abren la lista de equipos; disponibilidad y salud llevan a su pestaña.
  var _kpiBase='background:linear-gradient(145deg,var(--bg3),var(--bg4));border-radius:12px;padding:18px 20px;border:1px solid var(--bd);height:100%;box-sizing:border-box;';
  var _kpiLbl='font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:var(--tx3);margin-bottom:4px';
  var _sufEst=(dashFuente==='historico'?' (reconstruido)':dashFuente==='proyectado'?' (estimado)':'');
  var cardDisp=
    '<div style="background:linear-gradient(145deg,var(--bg3),var(--bg4));border-radius:12px;padding:18px 20px;text-align:left;height:100%;box-sizing:border-box;border:1px solid var(--bd);border-top:4px solid '+dispCol+';position:relative" title="Disponibilidad física/mecánica = (horas disponibles del día − horas caídas) / horas disponibles, promediado día a día del mes. Cuando un registro de PM o correctivo no tiene duración registrada, se asume 4h (PM) u 8h (correctivo) para no perderlo del cálculo — son estimaciones, no datos medidos.">'+
    '<div style="font-size:10px;text-transform:uppercase;letter-spacing:.08em;color:var(--tx3);margin-bottom:4px">DISPONIBILIDAD MECÁNICA'+_dashBadgeTendencia('retraso')+'</div>'+
    '<div style="font-size:44px;font-weight:900;color:'+dispCol+';line-height:1;margin:8px 0">'+(dispFlota===null?'—':dispFlota)+(dispFlota===null?'':'<span style="font-size:20px">%</span>')+'</div>'+
    '<div style="margin:8px 0;width:100%;background:color-mix(in srgb,'+dispCol+' 18%,var(--bg4));border-radius:10px;height:12px;overflow:hidden;cursor:default" onmouseenter="vizTip(event,\''+(dispFlota===null?'Sin equipos con datos de disponibilidad en '+dashLabel:dispVals.length+' equipos con dato · promedio '+dispFlota+'% · meta '+meta+'%')+'\')" onmousemove="vizTipMove(event)" onmouseleave="vizTipHide()"><div style="background:'+dispCol+';height:100%;width:'+Math.min(dispFlota||0,100)+'%;border-radius:10px;transition:width .5s"></div></div>'+
    '<div style="font-size:11px;color:'+dispCol+';font-weight:600">'+(dispFlota===null?(cobFlota.n>0&&cobFlota.sinCobertura===cobFlota.n?'Sin registros de ningún equipo en este período':'Sin datos para este período'):dispFlota>=meta?'<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="8"/><polyline points="6.5,10.3 9,13 14,7.5"/></svg> Sobre meta '+meta+'%':'<svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polygon points="10,2.5 18,17 2,17"/><line x1="10" y1="8" x2="10" y2="12.5"/><circle cx="10" cy="15" r="0.6" fill="currentColor" stroke="none"/></svg> '+Math.round(meta-dispFlota)+'% bajo meta')+'</div>'+
    '<div style="font-size:9px;color:var(--tx3);margin-top:6px">'+dispVals.length+' equipos · '+dashLabel+'</div>'+
    (cobFlota.pct!==null&&cobFlota.pct<100?'<div style="font-size:10px;margin-top:4px;color:'+(cobFlota.pct<COBERTURA_MIN_PCT?'var(--warn)':'var(--tx3)')+'" title="Solo se promedian los días en que el equipo tiene algún registro (lectura de horómetro, OT o PM) a menos de '+DISP_VENTANA_COBERTURA+' días. Un día sin ningún registro no se cuenta como disponible: no se sabe.">Cobertura de datos: '+cobFlota.pct+'% de los días del mes'+(cobFlota.sinCobertura?' · '+cobFlota.sinCobertura+' equipo(s) sin ningún registro':'')+(cobFlota.pct<COBERTURA_MIN_PCT?' — poca cobertura, tomar el número con reserva':'')+'</div>':'')+
    '</div>';
  var cardUrg='<div'+_dr('urg')+' style="'+_kpiBase+'border-top:4px solid var(--danger)">'+
    '<div style="'+_kpiLbl+'">Urgentes'+_sufEst+'</div>'+
    '<div style="font-size:44px;font-weight:900;color:var(--danger);line-height:1;margin:8px 0">'+urg.length+'</div>'+
    '<div style="font-size:12px;color:var(--tx3)">'+(urg.length?urg.slice(0,2).map(function(e){return escapeHtml(e.sigla)}).join(', ')+(urg.length>2?' y '+(urg.length-2)+' más':''):(dashFuente==='vivo'?'Nada que intervenir hoy':'En '+dashLabel))+'</div></div>';
  var cardProx='<div'+_dr('prox')+' style="'+_kpiBase+'border-top:4px solid var(--ac)">'+
    '<div style="'+_kpiLbl+'">Próximas'+_sufEst+'</div>'+
    '<div style="font-size:44px;font-weight:900;color:var(--ac);line-height:1;margin:8px 0">'+prox.length+'</div>'+
    '<div style="font-size:12px;color:var(--tx3)">'+(dashFuente==='vivo'?'PM en el plan mensual':dashFuente==='historico'?'Reconstruido desde historial':'Estimado por horas/día')+'</div></div>';
  var cardSalud='<div class="drill" role="button" tabindex="0" title="Ver la Torre de Control" onclick="go(\'torre\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();go(\'torre\')}" style="'+_kpiBase+'border-top:4px solid '+saludCol+'">'+
    '<div style="'+_kpiLbl+'">Índice de salud de flota</div>'+
    '<div style="font-size:44px;font-weight:900;color:'+saludCol+';line-height:1;margin:8px 0">'+(salud.valor==null?'—':salud.valor)+(salud.valor==null?'':'<span style="font-size:20px">%</span>')+'</div>'+
    (enVivo?
      (tendenciaSalud&&tendenciaSalud.delta!=null?
        '<div style="font-size:12px;font-weight:600;color:'+(tendenciaSalud.delta>0?'var(--ok)':tendenciaSalud.delta<0?'var(--danger)':'var(--tx3)')+'">'+(tendenciaSalud.delta>0?'▲':tendenciaSalud.delta<0?'▼':'→')+' '+Math.abs(tendenciaSalud.delta)+' pts vs hace 7 días</div>'
        :'<div style="font-size:12px;color:var(--tx3)">Sin dato de hace 7 días aún</div>')
      :'<div style="font-size:12px;color:var(--tx3)">Tendencia solo viendo hoy</div>')+
    '</div>';
  // Urgentes y Próximas ya están en la barra de arriba (clicables) y en la lista de equipos urgentes: no se repiten como tarjetas.
  var avisoDatos=(enVivo&&diasSinCargar!=null&&diasSinCargar>30)?'<div style="padding:8px 12px;margin-bottom:12px;border-radius:8px;background:var(--bg3);border-left:3px solid var(--w);font-size:12px;color:var(--tx2)">⚠ <b>El último correctivo cargado es del '+ultFallaCargada+' (hace '+diasSinCargar+' días).</b> Lo que muestra este mes puede estar incompleto: «sin fallas» puede ser «sin cargar».</div>':'';
  // Aviso de horómetros desactualizados (2026-10-23, C.frescuraLectura): un equipo sin lectura reciente NO se cuenta como urgente, próximo ni al día — no se sabe.
  // Lo dice acá y en el encabezado, en vez de mostrar como vigente un estado que parte de una lectura vieja.
  var avisoHorom='';
  if(enVivo){
    var _fr=C.resumenFrescura(eq),_nSL=_fr.sin_lectura.length+_fr.sin_dato.length,_nAt=_fr.atrasada.length;
    if(_nSL){
      var _diasUlt=_fr.ultimaLectura?Math.round((new Date()-new Date(_fr.ultimaLectura+'T00:00:00'))/864e5):null;
      avisoHorom='<div id="avisoHorom" style="padding:8px 12px;margin-bottom:12px;border-radius:8px;background:var(--bg3);border-left:3px solid var(--w);font-size:12px;color:var(--tx2)">⚠ <b>'+_nSL+' de '+_fr.total+' equipos sin lectura reciente de horómetro</b>'+
        (_fr.ultimaLectura?' (la lectura más nueva de la flota es del '+_fr.ultimaLectura+(_diasUlt!=null?', hace '+_diasUlt+' días':'')+')':'')+
        '. No se muestran como urgentes, próximos ni al día porque no se sabe en qué estado de PM están.'+
        (_fr.sin_dato.length?' '+_fr.sin_dato.length+' no tienen horómetro cargado.':'')+
        ' <a href="javascript:void(0)" onclick="verEquiposGrupo(\'sinlec\')" style="color:var(--ac)">Ver cuáles</a></div>';
    }else if(_nAt){
      avisoHorom='<div id="avisoHorom" style="padding:8px 12px;margin-bottom:12px;border-radius:8px;background:var(--bg3);border-left:3px solid var(--bd);font-size:12px;color:var(--tx3)">ℹ '+_nAt+' equipo'+(_nAt>1?'s':'')+' con la lectura de horómetro de más de '+C.DIAS_LECTURA_VIGENTE+' días: su estado de PM es una proyección.</div>';
    }
  }
  // Paso 3 (2026-10-29): tareas que las reglas obligan a hacer y ya vencieron; las de 3 días o más de atraso van escaladas a la jefatura. Solo aparece si hay alguna vencida.
  var avisoTareas='';
  if(typeof tareasResumen==='function'){
    var _trs=tareasResumen(S.g('tareas')||[],new Date().toISOString().slice(0,10));
    if(_trs.vencidas+_trs.escaladas>0)avisoTareas='<div id="avisoTareas" style="padding:8px 12px;margin-bottom:12px;border-radius:8px;background:var(--bg3);border-left:3px solid '+(_trs.escaladas?'var(--danger)':'var(--w)')+';font-size:12px;color:var(--tx2)">⚠ <b>'+(_trs.vencidas+_trs.escaladas)+' tarea'+((_trs.vencidas+_trs.escaladas)===1?'':'s')+' vencida'+((_trs.vencidas+_trs.escaladas)===1?'':'s')+'</b>'+(_trs.escaladas?' ('+_trs.escaladas+' escalada'+(_trs.escaladas===1?'':'s')+' a la jefatura por 3 días o más de atraso)':'')+'. <a href="javascript:void(0)" onclick="go(\'tareas\')" style="color:var(--ac)">Ver las tareas</a></div>';
  }
  var htmlResumen=avisoHorom+avisoDatos+avisoTareas+'<div class="kpi-row">'+cardDisp+cardSalud+'</div>';

  var htmlSalud=
    // ═══ ÍNDICE DE SALUD DE FLOTA — un solo número, arriba de todo ═══
    '<div id="dashBlk-salud" style="display:'+(dashBloques.salud?'':'none')+'">'+
    '<div style="background:linear-gradient(145deg,var(--bg3),var(--bg4));border-radius:12px;padding:14px 20px;margin-bottom:20px;border:1px solid var(--bd);display:flex;align-items:center;gap:22px;flex-wrap:wrap">'+
    '<div style="font-size:12px;color:var(--tx3);min-width:150px;max-width:190px"><b style="color:var(--tx2)">Cómo se compone el índice de salud</b><br>Promedio de estas dimensiones (el número está arriba).</div>'+
    '<div style="display:flex;gap:8px;flex-wrap:wrap;flex:1">'+
    salud.detalle.map(function(c){
      var col=c.valor==null?'var(--tx3)':c.valor>=85?'var(--ok)':c.valor>=70?'var(--ac)':'var(--danger)';
      // Solo para esta etiqueta chica (2026-09-11): 'Cumplimiento PM' acá es
      // % de equipos Al Día AHORA — un nombre distinto de la tarjeta
      // "Cumplimiento PM" de más abajo (% de PMs ejecutados a tiempo este
      // mes), que es un cálculo real distinto. Mismo dato subyacente
      // (cumplPM, logic.js) sin tocar — nombre de PANTALLA nada más, para
      // que las dos tarjetas no choquen visualmente con el mismo título.
      var nombreMostrado=c.nombre==='Cumplimiento PM'?'Equipos al Día':c.nombre;
      return '<div style="background:var(--bg4);border-radius:8px;padding:8px 14px;text-align:center;min-width:96px">'+
        '<div style="font-size:9px;color:var(--tx3);text-transform:uppercase;letter-spacing:.5px">'+nombreMostrado+'</div>'+
        '<div style="font-size:17px;font-weight:700;color:'+col+'">'+(c.valor==null?'—':c.valor+'%')+'</div></div>';
    }).join('')+
    '</div></div>'+
    '</div>';

  var htmlDisp=
    // ═══ Z1: ARRIBA IZQUIERDA — KPI PRINCIPAL ═══
    // Disponibilidad grande — lo primero que ve el ojo
    '<div id="dashBlk-disp" style="display:'+(dashBloques.disp?'':'none')+'">'+
    '<div class="dg1" style="display:grid;grid-template-columns:1fr;gap:20px;margin-bottom:24px">'+


    // ═══ Z2: ARRIBA DERECHA — CONTEXTO / ESTADO GENERAL ═══
    '<div class="dg2" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px">'+

    // Fila 1: Estado de flota

    '<div style="background:var(--bg3);border-radius:10px;padding:16px;border-left:4px solid '+(cum===null?'var(--bd)':cum>=80?'var(--ok)':'var(--danger)')+'">'+
    '<div style="font-size:9px;text-transform:uppercase;color:var(--tx3);letter-spacing:1px" title="% de PMs/correctivos ejecutados a tiempo o antes de su fecha esperada. Registros sin fecha esperada de referencia (ej. importados por CSV) no se pueden evaluar y quedan fuera del cálculo.">Cumplimiento PM'+_dashBadgeTendencia('adelanto')+'</div>'+
    '<div style="font-size:32px;font-weight:800;color:'+(cum===null?'var(--tx3)':cum>=80?'var(--ok)':'var(--danger)')+';line-height:1.2">'+(cum===null?'—':cum+'%')+'</div>'+
    '<div style="font-size:9px;color:var(--tx3)">'+(cum===null?'Sin PMs evaluables en '+dashLabel:ant+' de '+regClasifPeriodo.length+' PMs evaluables'+(regMes.length>regClasifPeriodo.length?' ('+(regMes.length-regClasifPeriodo.length)+' sin fecha esperada)':''))+'</div></div>'+
     '<div style="background:var(--bg3);border-radius:10px;padding:16px;border-left:4px solid '+(hasPlanData?(cumProg>=85?'var(--ok)':cumProg>=70?'var(--ac)':'var(--danger)'):'var(--bd)')+'">'+
     '<div style="font-size:9px;text-transform:uppercase;color:var(--tx3);letter-spacing:1px">Cumpl. Programa</div>'+
     '<div style="font-size:32px;font-weight:800;color:'+(hasPlanData?(cumProg>=85?'var(--ok)':cumProg>=70?'var(--ac)':'var(--danger)'):'var(--tx3)')+';line-height:1.2">'+(hasPlanData?cumProg+'%':'—')+'</div>'+
     '<div style="font-size:9px;color:var(--tx3)">'+(hasPlanData?progEjec+' de '+progPlan+' a tiempo':'Cerrar semanas en Plan Semanal')+'</div></div>'+

    // Fila 2: Indicadores técnicos
    '<div style="background:var(--bg3);border-radius:10px;padding:16px;border-left:4px solid '+(mtbfFlota?(mtbfFlota>2000?'var(--ok)':mtbfFlota>500?'var(--ac)':'var(--danger)'):'var(--bd)')+'" title="MTBF real de flota: horas de operación de toda la flota ÷ número de paradas, en la ventana en que hay duraciones registradas (método estándar para flotas de equipos reparables, ISO 14224); incluye a los equipos con 0 o 1 parada y trae su intervalo de confianza 95 %. No se acota al mes elegido, un solo mes casi nunca tiene paradas suficientes. Una «falla» es una parada de '+PARADA_LARGA_H+' h o más (definición del usuario, 23-oct-2026): los correctivos más cortos son intervenciones menores y no entran. Las OT sin duración registrada y el histórico de WhatsApp/correo (que no trae duración) no se pueden clasificar y quedan fuera.">'+
    '<div style="font-size:9px;text-transform:uppercase;color:var(--tx3);letter-spacing:1px">MTBF Real de Flota'+_dashBadgeTendencia('retraso')+'</div>'+
    '<div style="font-size:28px;font-weight:800;color:'+(mtbfFlota?(mtbfFlota>2000?'var(--ok)':mtbfFlota>500?'var(--ac)':'var(--danger)'):'var(--tx3)')+';line-height:1.2">'+(mtbfFlota?mtbfFlota+'<span style="font-size:12px">h</span>':'—')+'</div>'+
    '<div style="font-size:9px;color:var(--tx3)" title="'+(mtbfAgr?'Ventana común de horas y paradas: meses con OT registradas y lecturas de horómetro ('+mtbfAgr.meses.join(', ')+') · '+mtbfAgr.equipos+' equipos con horómetro ('+mtbfAgr.equiposSinParadas+' sin ninguna parada) · '+parRes.intervenciones+' intervenciones en total':'')+'">'+(mtbfFlota?mtbfAgr.paradas+' paradas de ≥'+PARADA_LARGA_H+' h en '+fn(mtbfAgr.horas)+' h operadas · IC95% '+fn(mtbfAgr.inferior)+'–'+(mtbfAgr.superior==null?'∞':fn(mtbfAgr.superior))+' h'+(mtbfAgr.muestraChica?' · muestra chica (menos de '+MTBF_FLOTA_MIN_PARADAS+' paradas)':'')+(mtbfAgr.paradasDudosas?' · '+mtbfAgr.paradasDudosas+' con duración dudosa (el horómetro avanzó): revisar en Auditoría':''):(mtbfAgr?'Sin paradas de ≥'+PARADA_LARGA_H+' h en la ventana registrada':'Sin historial de horómetro o de duraciones para calcularlo'))+'</div></div>'+

    '<div style="background:var(--bg3);border-radius:10px;padding:16px;border-left:4px solid var(--ac)">'+
    '<div style="font-size:9px;text-transform:uppercase;color:var(--tx3);letter-spacing:1px">Gasto '+dashLabel+'</div>'+
    '<div style="font-size:22px;font-weight:800;color:var(--ac);line-height:1.2">$'+fn(Math.round(costoTotal/1000))+'K</div>'+
    '<div style="font-size:9px;color:var(--tx3)">HH + repuestos consumidos</div></div>'+

    '<div style="background:var(--bg3);border-radius:10px;padding:16px;border-left:4px solid '+(otPend>0?'var(--danger)':'var(--ok)')+'" title="Cantidad de OTs pendientes — distinto de la tarjeta Backlog de Costos y Stock más abajo, que mide semanas de atraso (HH pendientes ÷ capacidad semanal), no cantidad de OTs.">'+
    '<div style="font-size:9px;text-transform:uppercase;color:var(--tx3);letter-spacing:1px">OTs Pendientes'+badgeEnVivo+'</div>'+
    '<div style="font-size:28px;font-weight:800;color:'+(otPend>0?'var(--danger)':'var(--ok)')+';line-height:1.2">'+otPend+'</div>'+
    '<div style="font-size:9px;color:var(--tx3)">'+otEjec+' en ejec (ahora) · '+otCerr+' cerradas en '+dashLabel+'</div></div>'+

    '</div></div>'+
    '</div>';

  var htmlCostos=
    // ═══ KPIs AVANZADOS ROW ═══
    '<div id="dashBlk-costos" style="display:'+(dashBloques.costos?'':'none')+'">'+
    '<div style="font-size:11px;color:var(--tx3);line-height:1.6;margin:0 0 8px"><b style="color:var(--ac)">Se puede corregir ahora</b>: anticipa un problema; actuar esta semana cambia el resultado. <b style="color:var(--ac)">Muestra lo ocurrido</b>: resume lo que ya pasó; sirve para entenderlo, no para corregirlo hoy.</div>'+
    '<div class="dg2" style="display:grid;grid-template-columns:repeat(8,1fr);gap:10px;margin-bottom:22px">'+
    '<div style="background:var(--bg3);border-radius:8px;padding:12px;text-align:center;border-top:3px solid '+(stkCrit===0?'var(--ok)':stkCrit<=3?'var(--ac)':'var(--danger)')+'" title="Ítems por comprar / bajo stock / OK"><div style="font-size:9px;text-transform:uppercase;color:var(--tx3)">Stock Crítico'+badgeEnVivo+_dashBadgeTendencia('adelanto')+'</div><div style="font-size:20px;font-weight:800;color:'+(stkCrit===0?'var(--ok)':stkCrit<=3?'var(--ac)':'var(--danger)')+'">'+stkCrit+'</div><div style="font-size:8px;color:var(--tx3)">🔴'+stkCrit+' · <svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polygon points="10,2.5 18,17 2,17"/><line x1="10" y1="8" x2="10" y2="12.5"/><circle cx="10" cy="15" r="0.6" fill="currentColor" stroke="none"/></svg>'+stkBajo+' · <svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="8"/><polyline points="6.5,10.3 9,13 14,7.5"/></svg>'+stkOk+'</div></div>'+
    '<div style="background:var(--bg3);border-radius:8px;padding:12px;text-align:center;border-top:3px solid '+(neuCrit===0?'var(--ok)':neuCrit<=3?'var(--ac)':'var(--danger)')+'" title="Neumáticos operativos que ya alcanzaron su límite de cambio (remanente de goma u horas de uso, según la proyección de desgaste) y deben cambiarse ahora."><div style="font-size:9px;text-transform:uppercase;color:var(--tx3)">Neumáticos Críticos'+_dashBadgeTendencia('adelanto')+'</div><div style="font-size:20px;font-weight:800;color:'+(neuCrit===0?'var(--ok)':neuCrit<=3?'var(--ac)':'var(--danger)')+'">'+neuCrit+'</div><div style="font-size:8px;color:var(--tx3)">'+(neuCrit===0?'Ninguno para cambiar ya':'De '+neuOk+' operativos')+'</div></div>'+
    '<div style="background:var(--bg3);border-radius:8px;padding:12px;text-align:center;border-top:3px solid '+(totalRAV===0?'var(--bd)':costoRAV<2?'var(--ok)':costoRAV<3?'var(--ac)':'var(--danger)')+'" title="Gasto de mantención ÷ Valor de Reemplazo de Activo (RAV), ANUALIZADO (gasto del mes ×12) para comparar contra el benchmark de industria (&lt;2-3% anual) en la misma escala."><div style="font-size:9px;text-transform:uppercase;color:var(--tx3)">Costo/RAV'+_dashBadgeTendencia('retraso')+'</div><div style="font-size:20px;font-weight:800;color:'+(totalRAV===0?'var(--tx3)':costoRAV<2?'var(--ok)':costoRAV<3?'var(--ac)':'var(--danger)')+'">'+(totalRAV===0?'—':costoRAV+'%')+'</div><div style="font-size:'+(totalRAV===0?'10px;font-weight:600;color:var(--tx2)':'8px;color:var(--tx3)')+'">'+(totalRAV===0?'Sin dato aún · falta cargar el valor de compra':'Anualizado · Meta: &lt;2%')+'</div></div>'+
    '<div style="background:var(--bg3);border-radius:8px;padding:12px;text-align:center;border-top:3px solid '+(backlogSem<=4?'var(--ok)':backlogSem<=6?'var(--ac)':'var(--danger)')+'" title="HH pendientes (OT abiertas × 8h, único dato disponible por OT) ÷ capacidad semanal (dotación'+(hhSemFuente==='real'?' real de Programación Diaria: '+dotacionReal+' personas':' ESTIMADA: 5 técnicos por equipo, sin dato real de dotación cargado')+' × 5 días × 8h)."><div style="font-size:9px;text-transform:uppercase;color:var(--tx3)">Backlog'+badgeEnVivo+_dashBadgeTendencia('adelanto')+'</div><div style="font-size:20px;font-weight:800;color:'+(backlogSem<=4?'var(--ok)':backlogSem<=6?'var(--ac)':'var(--danger)')+'">'+backlogSem+'<span style="font-size:10px">sem</span></div><div style="font-size:8px;color:var(--tx3)">Sano: 2-4 · dotación '+(hhSemFuente==='real'?'real':'estimada')+'</div></div>'+
    '<div style="background:var(--bg3);border-radius:8px;padding:12px;text-align:center;border-top:3px solid '+(idxConf==null?'var(--bd)':idxConf>=85?'var(--ok)':idxConf>=70?'var(--ac)':'var(--danger)')+'" title="Conteo simple, NO es una probabilidad de confiabilidad: % de equipos que no tuvieron NINGÚN correctivo/falla operacional este mes. Para la confiabilidad estadística real (R), ver la tarjeta «Probabilidad de no fallar (R)» más adelante."><div style="font-size:9px;text-transform:uppercase;color:var(--tx3)">Equipos sin fallas <span class="dash-kpi-context">conteo del período</span></div><div style="font-size:20px;font-weight:800;color:'+(idxConf==null?'var(--tx3)':idxConf>=85?'var(--ok)':idxConf>=70?'var(--ac)':'var(--danger)')+'">'+(idxConf==null?'Sin datos':idxConf+'%')+'</div><div style="font-size:8px;color:var(--tx3)">'+(idxConf==null?'no hay correctivos cargados desde '+(ultFallaCargada||'siempre'):(eqConFallaMes===0?'0 correctivos en '+dashLabel+' aún':'Porcentaje de equipos sin correctivos en '+dashLabel))+'</div></div>'+
    '<div style="background:var(--bg3);border-radius:8px;padding:12px;text-align:center;border-top:3px solid '+(confReal==null?'var(--bd)':confReal>=85?'var(--ok)':confReal>=60?'var(--ac)':'var(--danger)')+'" title="Confiabilidad estadística real: R(t)=e^(-t/MTBF) — probabilidad de que un equipo promedio NO falle durante las horas que opera en '+dashLabel+', asumiendo tasa de falla constante (supuesto estándar RAM/ISO 14224 cuando solo se tiene el MTBF). Requiere MTBF real (≥2 fallas por equipo)."><div style="font-size:9px;text-transform:uppercase;color:var(--tx3)">Probabilidad de no fallar (R)'+_dashBadgeTendencia('retraso')+'</div><div style="font-size:20px;font-weight:800;color:'+(confReal==null?'var(--tx3)':confReal>=85?'var(--ok)':confReal>=60?'var(--ac)':'var(--danger)')+'">'+(confReal==null?'—':confReal+'%')+'</div><div style="font-size:8px;color:var(--tx3)">'+(confReal==null?'Sin MTBF suficiente':'Estimación estadística R(t) · no es un conteo')+'</div></div>'+
    '<div style="background:var(--bg3);border-radius:8px;padding:12px;text-align:center;border-top:3px solid '+(dispInh?(dispInh>=90?'var(--ok)':dispInh>=80?'var(--ac)':'var(--danger)'):'var(--bd)')+'" title="Disponibilidad Inherente = MTBF/(MTBF+MTTR), fórmula estándar RAM/ISO 14224. MTTR: promedio de horas de las paradas de '+PARADA_LARGA_H+' h o más de '+dashLabel+' ('+paradasMes.length+' de '+otFallasMes.length+' correctivos del período; '+otFallasMesSinDuracion+' sin duración registrada no se pueden clasificar)."><div style="font-size:9px;text-transform:uppercase;color:var(--tx3)">Disp. Inherente</div><div style="font-size:20px;font-weight:800;color:'+(dispInh?(dispInh>=90?'var(--ok)':dispInh>=80?'var(--ac)':'var(--danger)'):'var(--tx3)')+'">'+( dispInh?dispInh+'%':'—')+'</div><div style="font-size:'+(dispInh?'8px;color:var(--tx3)':'10px;font-weight:600;color:var(--tx2)')+'">'+(dispInh?'MTBF/(MTBF+MTTR)':'Sin dato aún · sin paradas de ≥'+PARADA_LARGA_H+' h en '+dashLabel)+'</div></div>'+
    '<div style="background:var(--bg3);border-radius:8px;padding:12px;text-align:center;border-top:3px solid '+(pctRetrab===null?'var(--bd)':pctRetrab<=5?'var(--ok)':pctRetrab<=10?'var(--ac)':'var(--danger)')+'"><div style="font-size:9px;text-transform:uppercase;color:var(--tx3)">Retrabajo</div><div style="font-size:20px;font-weight:800;color:'+(pctRetrab===null?'var(--tx3)':pctRetrab<=5?'var(--ok)':pctRetrab<=10?'var(--ac)':'var(--danger)')+'">'+(pctRetrab===null?'—':pctRetrab+'%')+'</div><div style="font-size:'+(pctRetrab===null?'10px;font-weight:600;color:var(--tx2)':'8px;color:var(--tx3)')+'">'+(pctRetrab===null?'Sin dato aún · sin fallas en el período':'Meta: &lt;5%')+'</div></div>'+
    '<div style="background:var(--bg3);border-radius:8px;padding:12px;text-align:center;border-top:3px solid #8b5cf6"><div style="font-size:9px;text-transform:uppercase;color:var(--tx3)">Criticidad'+badgeEnVivo+'</div><div style="font-size:11px;font-weight:700"><span style="color:var(--danger)">'+eqCrit+'</span> Crít · <span style="color:var(--ac)">'+eqEsen+'</span> Esen · <span style="color:var(--ok)">'+eqGral+'</span> Gen</div><div style="font-size:8px;color:var(--tx3)">'+eq.length+' equipos</div></div>'+
    '<div style="background:var(--bg3);border-radius:8px;padding:12px;text-align:center;border-top:3px solid '+(utilDia==null?'var(--bd)':utilDia<40?'var(--ac)':utilDia>85?'var(--danger)':'var(--ok)')+'" title="Bloques de 30 min con trabajo productivo (excluye charla, colación, vacaciones, licencia; incluye comisión de servicio) vs. disponibles, según Programación Diaria"><div style="font-size:9px;text-transform:uppercase;color:var(--tx3)">Dotación (Prog. Diaria)'+badgeEnVivo+'</div><div style="font-size:20px;font-weight:800;color:'+(utilDia==null?'var(--tx3)':utilDia<40?'var(--ac)':utilDia>85?'var(--danger)':'var(--ok)')+'">'+(utilDia==null?'—':utilDia+'%')+'</div><div style="font-size:8px;color:var(--tx3)">'+(progDiaUltima?progDiaUltima:'Sin datos importados')+'</div></div>'+
    '</div>'+
    '</div>';

  var htmlGraficos=
    // ═══ Z3: ABAJO IZQUIERDA — DESGLOSE / TENDENCIA ═══
    '<div id="dashBlk-graficos" style="display:'+(dashBloques.graficos?'':'none')+'">'+
    '<div class="dg1" style="display:grid;grid-template-columns:1fr 1.8fr 1fr;gap:16px;margin-bottom:24px">'+

    // Ratio Mantención: una proporción contra una meta → medidor (meter), no un donut de 2 rebanadas
    '<div class="chart-box" style="padding:16px"><div class="chart-t">Ratio Mantención · '+dashLabel+'</div>'+
    (function(){
      var totalPC=prev+corr;
      if(!totalPC)return'<div style="color:var(--tx3);text-align:center;padding:30px 10px;font-size:11px">Sin intervenciones registradas</div>';
      var mCol=prevPct>=80?'var(--ok)':prevPct>=60?'var(--ac)':'var(--danger)';
      var tipTxt='Preventivo: '+prev+' · Correctivo: '+corr+' de '+totalPC+' intervenciones';
      return '<div style="text-align:center;padding:6px 0 0">'+
        '<div style="font-size:36px;font-weight:800;color:'+mCol+';line-height:1">'+prevPct+'<span style="font-size:15px">%</span></div>'+
        '<div style="font-size:9px;color:var(--tx3);margin:4px 0 12px">preventivo del total de intervenciones</div>'+
        '<div style="position:relative;background:color-mix(in srgb,'+mCol+' 18%,var(--bg4));border-radius:8px;height:14px;overflow:hidden;cursor:default" onmouseenter="vizTip(event,\''+tipTxt+'\')" onmousemove="vizTipMove(event)" onmouseleave="vizTipHide()">'+
        '<div style="position:absolute;left:80%;top:-3px;bottom:-3px;width:2px;background:var(--tx3);z-index:2"></div>'+
        '<div style="background:'+mCol+';height:100%;width:'+Math.min(prevPct,100)+'%;border-radius:8px;transition:width .5s"></div></div>'+
        '<div style="display:flex;justify-content:space-between;font-size:9px;color:var(--tx3);margin-top:6px"><span>Meta: 80%</span><span>'+totalPC+' interv.</span></div>'+
        '<div style="display:flex;gap:14px;justify-content:center;margin-top:12px">'+
        '<span style="font-size:9px;color:var(--tx3);display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:'+mCol+';display:inline-block"></span>Preventivo ('+prev+')</span>'+
        '<span style="font-size:9px;color:var(--tx3);display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:var(--bg4);border:1px solid var(--tx3);display:inline-block"></span>Correctivo ('+corr+')</span>'+
        '</div></div>';
    })()+
    '</div>'+

    '<div class="chart-box" style="padding:16px"><div class="chart-t">Ejecuciones por Mes '+new Date().getFullYear()+'</div>'+
    '<div class="bars" style="height:140px">'+pm.map(function(v,i){
      var isCurrentOrPast=i<=new Date().getMonth();
      var tipTxt=MS[i]+': '+v+' ejecuciones'+(isCurrentOrPast?'':' (mes futuro)');
      return'<div class="bar-c"><div class="bar-v" style="font-size:10px;font-weight:600">'+(v||'')+'</div><div class="bar" style="height:'+Math.max(v/mx*100,3)+'%;background:'+(isCurrentOrPast?'var(--ac)':'var(--bd)')+';cursor:default" onmouseenter="vizTip(event,\''+tipTxt+'\')" onmousemove="vizTipMove(event)" onmouseleave="vizTipHide()"></div><div class="bar-l" style="font-size:9px">'+MS[i]+'</div></div>'
    }).join('')+'</div></div>'+

    '<div class="chart-box" style="padding:16px"><div class="chart-t">Distribución PM · '+dashLabel+'</div>'+
    '<div style="padding:10px 0">'+(function(){
      // totalDist (auditoría 2026-08-18, mismo hallazgo que "Ratio Mantención" más
      // arriba): antes 'corr' era siempre 0, así que el denominador regMes.length
      // (solo PM) coincidía con el total real. Ahora que 'corr' cuenta correctivos
      // de verdad (ot+otHist), el denominador tiene que sumarlos también — si no,
      // la barra "Corr" mostraría porcentajes de más de 100%.
      var totalDist=(regMes.length||0)+corr||1;
      return["PM1","PM2","PM3","PM4"].map(function(p,i){
        var v=pmC[p]||0;var pct=Math.round(v/totalDist*100);
        var colors=["var(--ok)","var(--info)","var(--ac)","var(--danger)"];
        var tipTxt=p+': '+v+' de '+totalDist+' ('+pct+'%)';
        // Identidad la lleva el swatch de color, no el texto (el texto usa tinta neutra)
        return'<div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;cursor:default" onmouseenter="vizTip(event,\''+tipTxt+'\')" onmousemove="vizTipMove(event)" onmouseleave="vizTipHide()">'+
          '<div style="width:44px;font-size:10px;font-weight:700;color:var(--tx);display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:'+colors[i]+';display:inline-block;flex-shrink:0"></span>'+p+'</div>'+
          '<div style="flex:1;background:color-mix(in srgb,'+colors[i]+' 18%,var(--bg4));border-radius:4px;height:14px;overflow:hidden"><div style="background:'+colors[i]+';height:100%;width:'+pct+'%;border-radius:4px"></div></div>'+
          '<div style="width:40px;text-align:right;font-size:10px;font-weight:600;color:var(--tx)">'+v+'</div></div>';
      }).join('')+
      (corr?(function(){var pctC=Math.round(corr/totalDist*100);var tipTxt='Correctivo: '+corr+' de '+totalDist+' ('+pctC+'%)';return'<div style="display:flex;align-items:center;gap:8px;cursor:default" onmouseenter="vizTip(event,\''+tipTxt+'\')" onmousemove="vizTipMove(event)" onmouseleave="vizTipHide()"><div style="width:44px;font-size:10px;font-weight:700;color:var(--tx);display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:#64748b;display:inline-block;flex-shrink:0"></span>Corr</div><div style="flex:1;background:color-mix(in srgb,#64748b 18%,var(--bg4));border-radius:4px;height:14px;overflow:hidden"><div style="background:#64748b;height:100%;width:'+pctC+'%;border-radius:4px"></div></div><div style="width:40px;text-align:right;font-size:10px;font-weight:600;color:var(--tx)">'+corr+'</div></div>';})():'');
    })()+
    '</div></div>'+

    '</div>'+
    '</div>';

  var htmlUrgentes=
    // ═══ Z4: ABAJO DERECHA — ACCIÓN ═══
    '<div id="dashBlk-urgentes" style="display:'+(dashBloques.urgentes?'':'none')+'">'+
    '<div class="dg1" style="display:grid;grid-template-columns:1fr 280px;gap:16px">'+

    '<div class="chart-box" style="padding:16px"><div class="chart-t" style="color:var(--danger);font-size:13px">🔴 Equipos Urgentes — Intervenir Ahora'+(dashFuente==='vivo'?'':' · '+dashLabel+(dashFuente==='historico'?' (reconstruido)':' (estimado)'))+(urg.length?'<button class="ver-mas" onclick="verEquiposDash(\'urg\')">Ver detalle →</button>':'')+'</div>'+
    (dashFuente==='vivo'?'<div style="font-size:11px;color:var(--tx3);margin:-4px 0 10px;display:flex;align-items:center;gap:5px"><svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M8 12 L6 14 a3 3 0 0 1 -4 -4 L4 8 a3 3 0 0 1 4 -4 L10 6" fill="none"/><path d="M12 8 L14 6 a3 3 0 0 1 4 4 L16 12 a3 3 0 0 1 -4 4 L10 14" fill="none"/></svg> Turno '+turnoActual+' · entrega ~'+horaEntregaTurno+(urg.length?' · <b style="color:var(--danger)">'+urg.length+' equipo'+(urg.length===1?'':'s')+'</b> para pasarle al próximo turno':' · nada urgente que entregar 👍')+'</div>':'')+
    (urg.length?
    '<!--URG_TABLA-->'
    :'<div style="padding:20px;text-align:center;color:var(--ok)"><svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="10" cy="10" r="8"/><polyline points="6.5,10.3 9,13 14,7.5"/></svg> Sin equipos urgentes</div>')+
    '</div>'+

    // Resumen rápido lateral
    '<div style="display:flex;flex-direction:column;gap:10px">'+
    '<div style="background:var(--bg3);border-radius:10px;padding:14px;text-align:center">'+
    '<div style="font-size:9px;text-transform:uppercase;color:var(--tx3);letter-spacing:1px">HH Acumuladas'+badgeEnVivo+'</div>'+
    '<div style="font-size:28px;font-weight:800;color:var(--ac)">'+hhTotal+'<span style="font-size:12px">h</span></div>'+
    '<div style="font-size:9px;color:var(--tx3)">'+reg.length+' intervenciones</div></div>'+

    // Nivel 2 de "alerta predictiva" (2026-09-01) — lleva directo a
    // Componentes con el filtro de Riesgo ya en '🔴 Alto' (mismo patrón de
    // drill-down que las filas de Ranking de Confiabilidad, más abajo).
    '<div style="background:var(--bg3);border-radius:10px;padding:14px;text-align:center;cursor:pointer" onclick="go(\'comp\');setTimeout(function(){var s=document.getElementById(\'fCompRiesgo\');if(s){s.value=\'🔴 Alto\';renders.comp();}},50)" title="Ver los componentes en riesgo alto de falla (vida útil + análisis de aceite + retrabajo reciente) — Componentes → Riesgo">'+
    '<div style="font-size:9px;text-transform:uppercase;color:var(--tx3);letter-spacing:1px">🔴 Riesgo Alto'+badgeEnVivo+'</div>'+
    '<div style="font-size:28px;font-weight:800;color:'+(compRiesgoAlto?'var(--danger)':'var(--ok)')+'">'+compRiesgoAlto+'</div>'+
    '<div style="font-size:9px;color:var(--tx3)">Componentes · clic para ver</div></div>'+

    // Plan TBO de Komatsu: cuántos cambios están vencidos o a menos de 1.000 h (lleva a Componentes → TBO Komatsu).
    '<div style="background:var(--bg3);border-radius:10px;padding:14px;text-align:center;cursor:pointer" onclick="go(\'comp2\');comp2Sub(\'tbo\')" title="Cambios de componentes según el TBO de Komatsu: vencidos y a menos de 1.000 h — clic para ver cuánto falta de cada uno">'+
    '<div style="font-size:9px;text-transform:uppercase;color:var(--tx3);letter-spacing:1px">⏱ Cambios TBO'+badgeEnVivo+'</div>'+
    '<div style="font-size:28px;font-weight:800;color:'+(tboAl.vencidos?'var(--danger)':tboAl.planificar?'var(--w)':'var(--ok)')+'">'+(tboAl.vencidos+tboAl.planificar)+'</div>'+
    '<div style="font-size:9px;color:var(--tx3)">'+tboAl.vencidos+' vencidos · '+tboAl.planificar+' por cumplir</div></div>'+

    '</div></div></div>';

  // ═══ BLOQUE 2: PRÓXIMOS PMs — 14 DÍAS ═══
  // Tarjetas-gauge (2026-08-24): un horómetro ES un medidor, así que en vez del
  // borde de color + texto de antes, cada equipo se lee como el instrumento real
  // — un anillo que se va llenando mientras se acerca el PM, mismo lenguaje de
  // color que el resto del Dashboard (rojo/ámbar), sin fuentes ni paleta nuevas.
  // Solo de 8 a 14 días (23-nov-2026): urgente es 7 días o menos (C.estado) y esos ya están en «Equipos Urgentes», justo arriba; antes salían en las dos listas.
  var proxPMs=eq.filter(function(e){return e.diasParaPM>7&&e.diasParaPM<=14;}).sort(function(a,b){return a.diasParaPM-b.diasParaPM;}).slice(0,8);
  var proxBlock='';
  if(proxPMs.length){
    var _GC=2*Math.PI*30; // circunferencia del anillo, r=30
    proxBlock+='<div style="background:var(--bg2);border:1px solid var(--border);border-radius:10px;padding:16px;margin-bottom:16px">';
    proxBlock+='<div style="font-weight:600;font-size:13px;margin-bottom:10px;color:var(--tx2);display:flex;align-items:center;gap:6px"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="14" height="13" rx="1.5"/><line x1="3" y1="8" x2="17" y2="8"/><line x1="6.5" y1="2.5" x2="6.5" y2="5.5"/><line x1="13.5" y1="2.5" x2="13.5" y2="5.5"/></svg> Próximos PMs <span style="font-size:11px;color:var(--tx3)">(en 8 a 14 días · los de 7 días o menos están arriba, en Urgentes)</span><button class="ver-mas" style="margin-left:auto" onclick="go(\'plani\')">Ver planificación →</button></div>';
    proxBlock+='<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(216px,1fr));gap:10px">';
    proxPMs.forEach(function(e){
      var bColor=e.diasParaPM<=3?'var(--danger)':'var(--ac)';
      var pctLleno=Math.max(0,Math.min(100,100-(e.diasParaPM/14*100)));
      var offset=Math.round((_GC*(1-pctLleno/100))*100)/100;
      proxBlock+='<div style="background:var(--bg3);border-radius:10px;padding:12px;display:flex;gap:12px;align-items:center">';
      proxBlock+='<div style="position:relative;width:64px;height:64px;flex:none">';
      proxBlock+='<svg viewBox="0 0 70 70" width="64" height="64" style="transform:rotate(-90deg)">';
      proxBlock+='<circle cx="35" cy="35" r="30" fill="none" stroke="var(--bg4)" stroke-width="6"></circle>';
      proxBlock+='<circle class="gauge-ring" cx="35" cy="35" r="30" fill="none" stroke="'+bColor+'" stroke-width="6" stroke-linecap="round" stroke-dasharray="'+_GC+'" stroke-dashoffset="'+_GC+'" data-off="'+offset+'"></circle>';
      proxBlock+='</svg>';
      proxBlock+='<div style="position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center">';
      proxBlock+='<div class="mono" style="font-size:17px;font-weight:700;line-height:1;color:'+bColor+'">'+e.diasParaPM+'</div>';
      proxBlock+='<div style="font-size:8px;color:var(--tx3);letter-spacing:.03em">DÍAS</div>';
      proxBlock+='</div></div>';
      proxBlock+='<div style="min-width:0;flex:1">';
      proxBlock+='<div style="font-weight:700;font-size:14.5px;color:var(--ac)">'+escapeHtml(e.sigla)+'</div>';
      proxBlock+='<div style="margin-top:3px">'+pb(e.tipoPM)+'</div>';
      proxBlock+='<div class="mono" style="font-size:10px;color:var(--tx3);margin-top:5px">'+fn(e.horomActual)+' / '+fn(e.horomProxPM)+'</div>';
      proxBlock+='<div style="font-size:9.5px;color:var(--tx3);margin-top:1px">'+fd(e.fechaProxPM)+'</div>';
      proxBlock+='</div>';
      proxBlock+='</div>';
    });
    proxBlock+='</div></div>';
  }

  // ═══ BLOQUE 3: TENDENCIA DISPONIBILIDAD 6 MESES ═══
  var meses6=[];
  for(var mi=5;mi>=0;mi--){var md=new Date();md.setMonth(md.getMonth()-mi);meses6.push(md.toISOString().slice(0,7));}
  // dispEquipoMes (auditoría 2026-09-16, segunda pasada): antes este bloque
  // reimplementaba su propio fallback (solo override manual dispCalc + legado
  // dAbr de abril-2026) en vez de usar la fuente única — para cualquier mes SIN
  // override manual (el caso normal: nadie carga overrides de todos los equipos
  // todos los meses) la barra quedaba en "—" aunque el cálculo automático vía
  // downMap (downMapD, ya calculado arriba para el mes actual) sí tuviera dato
  // real, contradiciendo el número grande "Disponibilidad flota" de esta misma
  // pantalla. downMapD no está acotado a un mes — dispEquipoMes filtra el rango
  // de días internamente, así que sirve igual para los 6 meses de este gráfico.
  var dispTrend6=meses6.map(function(m){
    var vals=flotaEquiposMes(eqTodos,presD,m).map(function(e){return dispEquipoMes(e.sigla,m,{downMap:downMapD,dispCalc:dispCalcD,dAbr:dAbr,hrsDia:e.hrsDia||12,hoy:_hoyISO,cobertura:cobD,presencia:presD});}).filter(function(v){return v!==null&&v!==undefined;});
    return vals.length?Math.round(vals.reduce(function(a,b){return a+b;},0)/vals.length*10)/10:null;
  });
  var maxTrend=Math.max.apply(null,dispTrend6.filter(function(v){return v!==null;}).concat([100]));
  var trendBlock='<div style="background:var(--bg2);border:1px solid var(--border);border-radius:10px;padding:16px;margin-bottom:16px">';
  trendBlock+='<div style="font-weight:600;font-size:13px;margin-bottom:10px;color:var(--tx2)"><svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="3,15 8,10 11,13 17,4"/><polyline points="12,4 17,4 17,9"/></svg> Tendencia Disponibilidad — Últimos 6 Meses</div>';
  trendBlock+='<div style="display:flex;align-items:flex-end;gap:8px;height:80px;padding-top:10px">';
  dispTrend6.forEach(function(v,i){
    var pct=v!==null?Math.max(v/maxTrend*100,2):2;
    var col=v!==null?(v>=meta?'var(--ok)':v>=70?'var(--ac)':'var(--danger)'):'var(--bg4)';
    var label=meses6[i].slice(5);
    trendBlock+='<div style="flex:1;display:flex;flex-direction:column;align-items:center;gap:3px">';
    trendBlock+='<div style="font-size:9px;font-weight:600;color:'+(v!==null?col:'var(--tx3)')+'">'+( v!==null?v+'%':'—')+'</div>';
    trendBlock+='<div style="width:100%;border-radius:3px 3px 0 0;height:'+pct+'%;background:'+col+';min-height:2px"></div>';
    trendBlock+='<div style="font-size:9px;color:var(--tx3)">'+label+'</div>';
    trendBlock+='</div>';
  });
  trendBlock+='</div>';
  trendBlock+='<div style="margin-top:8px;font-size:10px;color:var(--tx3)">Meta: '+meta+'% · Verde ≥ meta · Amarillo ≥ 70% · Rojo < 70%</div>';
  // Mann-Kendall + pendiente de Sen (2026-09-21): el gráfico de barras de
  // arriba no dice si la tendencia es real o ruido mes a mes — con solo 6
  // puntos, una barra más alta al final puede ser casualidad. Test no
  // paramétrico estándar para tendencia monotónica (mannKendallTendencia,
  // logic.js), robusto a que la tendencia no sea lineal y a un mes
  // atípico. Requiere al menos 4 meses con dato real.
  var mkDisp=(typeof mannKendallTendencia==='function')?mannKendallTendencia(dispTrend6):null;
  if(mkDisp){
    var mkColor=mkDisp.tendencia==='mejorando'?'var(--ok)':mkDisp.tendencia==='empeorando'?'var(--danger)':'var(--tx3)';
    var mkTexto=mkDisp.tendencia==='mejorando'?'Tendencia real: mejorando':mkDisp.tendencia==='empeorando'?'Tendencia real: empeorando':'Sin tendencia clara — la variación mes a mes es ruido normal';
    trendBlock+='<div style="margin-top:6px;font-size:11px;font-weight:600;color:'+mkColor+'">'+mkTexto+(mkDisp.significativo?' (95% de confianza, Sen: '+(mkDisp.senSlope>0?'+':'')+mkDisp.senSlope+'pp/mes)':'')+'</div>';
  }
  trendBlock+='</div>';

  // ═══ BLOQUE 4: EQUIPOS CON SALUD BAJA — mismo Score de Salud del Equipo que
  // ya se ve en la ficha de Buscar (scoreSaludEquipo, logic.js), pero calculado
  // para TODA la flota de una vez, para encontrar de un vistazo a quién hay
  // que mirar sin tener que abrir equipo por equipo. equiposConSaludFlota
  // (logic.js, 2026-09-02) es la fuente única — la misma que usa la pestaña
  // "Torre de Control" (torre.js) para su tablero visual completo; antes este
  // cálculo vivía inline acá y arriesgaba divergir si se duplicaba.
  var equiposConSaludTodos=equiposConSaludFlota(eq,compMayoresDash,neu,aceiteDash,otConHist,typeof tboSaludFlotaAuto==='function'?tboSaludFlotaAuto():null);
  // Tendencia por equipo (mismo mecanismo que la Tendencia del Índice de Salud
  // de Flota de arriba: un snapshot diario, guardado por sigla en vez de uno
  // solo global) — se registra el de TODOS los equipos con score, no solo los
  // que hoy están bajo 70, porque el valor de esto es avisar que un equipo está
  // BAJANDO antes de que cruce ese umbral, no solo confirmarlo después.
  var histEquipoPrevio=S.g('saludEquipoHist')||{};
  var histEquipoNuevo=Object.assign({},histEquipoPrevio);
  equiposConSaludTodos.forEach(function(r){
    if(r.score.valor==null)return;
    histEquipoNuevo[r.sigla]=registrarSnapshotSalud(histEquipoNuevo[r.sigla]||{},r.score.valor,_hoyISO);
  });
  if(JSON.stringify(histEquipoNuevo)!==JSON.stringify(histEquipoPrevio))S.s('saludEquipoHist',histEquipoNuevo);
  // Aviso proactivo (WhatsApp/correo) — se dispara al detectar, con el
  // historial que se acaba de actualizar, que un equipo CRUZÓ hoy a Salud
  // Baja (ayer ≥70, hoy <70) o CAYÓ fuerte en la semana (≥15 pts vs hace 7
  // días), aunque siga por sobre 70 — ese es justo el caso que interesa
  // avisar antes de que sea tarde. Fire-and-forget: el dedup real (máx. 1
  // aviso por equipo por día) lo hace la Edge Function, no acá, así no
  // importa si esto corre varias veces el mismo día en pestañas distintas.
  equiposConSaludTodos.forEach(function(r){
    if(r.score.valor==null||typeof _avisarSaludEquipo!=='function')return;
    var histSigla=histEquipoPrevio[r.sigla]||{};
    // Solo snapshots calculados con la fórmula actual del Score (SALUD_EQUIPO_METODO_DESDE): comparar contra un valor de otra fórmula inventaría un cruce
    // o una caída que no existen y mandaría un aviso real por correo y WhatsApp.
    var valorAyer=valorPrevioSalud(histSigla,_hoyISO,SALUD_EQUIPO_METODO_DESDE);
    var cruzoHoy=valorAyer!=null&&valorAyer>=70&&r.score.valor<70;
    // Causa principal (motivoPrincipalSalud, logic.js) — para que el aviso
    // diga "por qué" (ej. "por Componentes") y no solo el número.
    var causa=(typeof motivoPrincipalSalud==='function')?motivoPrincipalSalud(r.score.detalle):null;
    if(cruzoHoy){_avisarSaludEquipo(r.sigla,r.score.valor,'cruce',null,causa);return;}
    var tend=tendenciaSaludSemanal(histEquipoNuevo[r.sigla]||{},_hoyISO,SALUD_EQUIPO_METODO_DESDE);
    if(tend&&tend.delta!=null&&tend.delta<=-15)_avisarSaludEquipo(r.sigla,r.score.valor,'caida',tend.delta,causa);
  });
  // ═══ MAPA DE SALUD DE LA FLOTA ═══ — resumen compacto (conteos), no más el
  // tablero completo de equipos: eso pasó a vivir solo en la pestaña "Torre de
  // Control" (torre.js), que usa la misma fuente única equiposConSaludFlota
  // (logic.js). Antes este bloque y esa pestaña mostraban exactamente lo mismo
  // en dos lugares (confirmado con el usuario, 2026-09-02: "la torre y mapa de
  // salud cumplen las mismas funciones") — ahora el Dashboard solo da el vistazo
  // rápido y enlaza a la Torre para el detalle completo por equipo.
  var mapaSaludBlock='';
  if(equiposConSaludTodos.length){
    var cOkMapa=0,cWarnMapa=0,cCritMapa=0,cNoneMapa=0;
    equiposConSaludTodos.forEach(function(r){
      var v=r.score.valor;
      if(v==null)cNoneMapa++;else if(v>=80)cOkMapa++;else if(v>=55)cWarnMapa++;else cCritMapa++;
    });
    // Tarjetas grandes por banda (2026-09-11, pedido del usuario, referencia
    // visual que mandó) en vez de 4 numeritos chicos del mismo tamaño — acá
    // SÍ importa que "Crítica" pese más a la vista que "Salud buena", así que
    // usan fondo de color lleno (no solo un número de color sobre gris) para
    // que el ojo capte la proporción sin tener que leer los números.
    mapaSaludBlock='<div class="chart-box" style="margin-bottom:16px"><div class="chart-t">'+ICONS.map+' Mapa de Salud de la Flota'+badgeEnVivo+'</div>'+
      '<div style="display:flex;gap:10px;flex-wrap:wrap;margin:10px 0 14px">'+
      '<div'+_dr('s_crit')+' style="flex:1;min-width:110px;background:color-mix(in srgb,var(--danger) 16%,var(--bg3));border:1px solid color-mix(in srgb,var(--danger) 40%,var(--bd));border-radius:8px;padding:12px;text-align:center"><div style="font-size:26px;font-weight:800;color:var(--danger)">'+cCritMapa+'</div><div style="font-size:10px;color:var(--tx2);font-weight:600">🔴 Crítica</div><div style="font-size:9px;color:var(--tx3)">&lt;55% · requieren atención</div></div>'+
      '<div'+_dr('s_warn')+' style="flex:1;min-width:110px;background:color-mix(in srgb,var(--ac) 14%,var(--bg3));border:1px solid color-mix(in srgb,var(--ac) 35%,var(--bd));border-radius:8px;padding:12px;text-align:center"><div style="font-size:26px;font-weight:800;color:var(--ac)">'+cWarnMapa+'</div><div style="font-size:10px;color:var(--tx2);font-weight:600">🟡 Advertencia</div><div style="font-size:9px;color:var(--tx3)">55-79% · a revisar</div></div>'+
      '<div'+_dr('s_ok')+' style="flex:1;min-width:110px;background:color-mix(in srgb,var(--ok) 12%,var(--bg3));border:1px solid color-mix(in srgb,var(--ok) 30%,var(--bd));border-radius:8px;padding:12px;text-align:center"><div style="font-size:26px;font-weight:800;color:var(--ok)">'+cOkMapa+'</div><div style="font-size:10px;color:var(--tx2);font-weight:600">🟢 Salud buena</div><div style="font-size:9px;color:var(--tx3)">≥80% · dentro de parámetros</div></div>'+
      (cNoneMapa?'<div'+_dr('s_none')+' style="flex:none;min-width:70px;background:var(--bg3);border:1px solid var(--bd);border-radius:8px;padding:12px;text-align:center"><div style="font-size:26px;font-weight:800;color:var(--tx3)">'+cNoneMapa+'</div><div style="font-size:9px;color:var(--tx3)" title="Con menos de 2 señales con dato (componentes, neumáticos, aceite reciente, confiabilidad, TBO) no se les pone nota">⚪ sin datos suficientes</div></div>':'')+
      '</div>'+
      // Grilla — un cuadrado por equipo, coloreado por banda, con el sigla+score
      // al pasar el mouse. Mismos colores/umbrales que las tarjetas de arriba y
      // que la Torre de Control (equiposConSaludFlota, logic.js) — un solo
      // lugar decide qué es "crítico", acá solo se pinta.
      '<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(20px,1fr));gap:4px" title="Un cuadrado por equipo — pasa el mouse para ver cuál es cuál">'+
      equiposConSaludTodos.map(function(r){
        var v=r.score.valor;
        var col=v==null?'var(--bd)':v>=80?'var(--ok)':v>=55?'var(--ac)':'var(--danger)';
        var tip=escapeHtml(r.sigla)+': '+(v==null?'sin dato':v+'%'+(r.score.n<r.score.total?' (solo '+r.score.n+' de '+r.score.total+' señales)':''));
        return '<div style="aspect-ratio:1;border-radius:3px;background:'+col+';cursor:pointer" onmouseenter="vizTip(event,\''+tip+'\')" onmousemove="vizTipMove(event)" onmouseleave="vizTipHide()" onclick="go(\'buscar\');setTimeout(function(){var s=document.getElementById(\'fBuscarEq\');if(s){s.value=\''+escapeHtml(r.sigla)+'\';renders.buscar();}},50)"></div>';
      }).join('')+
      '</div>'+
      '<!--SALUD_BAJA-->'+
      '<button class="btn-s btn-o" style="width:100%;margin-top:14px" onclick="go(\'torre\')">'+ICONS.sliders+' Ver Torre de Control — detalle por equipo →</button>'+
      '</div>';
  }
  var equiposConSalud=equiposConSaludTodos
    .filter(function(r){return r.score.valor!=null&&r.score.valor<70;})
    .sort(function(a,b){return a.score.valor-b.score.valor;})
    .slice(0,10);
  var saludBajaBlock='';
  if(equiposConSalud.length){
    // Antes era un bloque aparte justo debajo del Mapa de Salud, con los mismos equipos otra vez (23-nov-2026, «está repetido»): ahora es un desplegable dentro del mismo bloque, cerrado de entrada.
    saludBajaBlock+='<details style="margin-top:14px"><summary style="cursor:pointer;font-size:12px;font-weight:600;color:var(--tx2)">'+ICONS.stetho+' Los '+equiposConSalud.length+' con menor salud (Score &lt; 70) — con tendencia y desglose</summary>';
    saludBajaBlock+='<div class="tbl-wrap" style="margin-top:8px"><table style="font-size:11px"><tr><th>Equipo</th><th>Tipo</th><th>Modelo</th><th>Score</th><th>Tendencia 7d</th>'+(equiposConSalud.length&&equiposConSalud[0].score.metodo==='matriz'?'<th>Condición</th><th>Historial</th><th>Preventivo</th><th>Veto</th>':'<th>Componentes</th><th>Neumáticos</th><th>Aceite</th><th>Confiabilidad</th>')+'</tr>';
    equiposConSalud.forEach(function(r){
      var col=r.score.valor>=55?'var(--ac)':'var(--danger)';
      var d={};r.score.detalle.forEach(function(c){d[c.nombre]=c.valor;});
      var tend=tendenciaSaludSemanal(histEquipoNuevo[r.sigla]||{},_hoyISO,SALUD_EQUIPO_METODO_DESDE);
      var tendHtml=(tend&&tend.delta!=null)?
        '<span style="color:'+(tend.delta>0?'var(--ok)':tend.delta<0?'var(--danger)':'var(--tx3)')+';font-weight:600">'+(tend.delta>0?'▲':tend.delta<0?'▼':'→')+' '+Math.abs(tend.delta)+' pts</span>'
        :'<span style="color:var(--tx3);font-size:10px">sin dato 7d</span>';
      saludBajaBlock+='<tr>'+
        '<td class="mono" style="color:var(--ac);font-weight:700;cursor:pointer" onclick="go(\'buscar\');setTimeout(function(){var s=document.getElementById(\'fBuscarEq\');if(s){s.value=\''+escapeHtml(r.sigla)+'\';renders.buscar();}},50)">'+escapeHtml(r.sigla)+'</td>'+
        '<td>'+escapeHtml(r.tipo)+'</td>'+
        '<td style="font-size:10px">'+escapeHtml(r.modelo)+'</td>'+
        '<td class="mono" style="color:'+col+';font-weight:700">'+r.score.valor+'%</td>'+
        '<td style="font-size:10px">'+tendHtml+'</td>'+
        (r.score.metodo==='matriz'
          ?'<td style="font-size:10px;color:var(--tx3)">'+(d['Condición']==null?'—':d['Condición']+'%')+'</td>'+
           '<td style="font-size:10px;color:var(--tx3)">'+(d['Historial']==null?'—':d['Historial']+'%')+'</td>'+
           '<td style="font-size:10px;color:var(--tx3)">'+(d['Preventivo']==null?'—':d['Preventivo']+'%')+'</td>'+
           '<td style="font-size:10px;color:var(--danger)">'+(r.score.veto?escapeHtml(r.score.veto.motivos.join(' · ')):'')+'</td>'
          :'<td style="font-size:10px;color:var(--tx3)">'+(d['Componentes']==null?'—':d['Componentes']+'%')+'</td>'+
           '<td style="font-size:10px;color:var(--tx3)">'+(d['Neumáticos']==null?'—':d['Neumáticos']+'%')+'</td>'+
           '<td style="font-size:10px;color:var(--tx3)">'+(d['Aceite']==null?'—':d['Aceite']+'%')+'</td>'+
           '<td style="font-size:10px;color:var(--tx3)">'+(d['Confiabilidad']==null?'—':d['Confiabilidad']+'%')+'</td>')+
        '</tr>';
    });
    saludBajaBlock+='</table></div></details>';
  }
  mapaSaludBlock=mapaSaludBlock.replace('<!--SALUD_BAJA-->',function(){return saludBajaBlock;});

  // Ensamblado final — un solo innerHTML= con TODOS los trozos ya calculados,
  // en orden narrativo (Nivel 5, 2026-08-31, ver comentario junto a
  // htmlChrome más arriba): ¿cómo estamos? (salud+disponibilidad) → ¿qué
  // hacer ahora? (urgentes, próximos PM, salud baja) → detalle operativo
  // (KPIs avanzados, gráficos, mapa de salud, tendencia 6 meses). Antes eran
  // dos escrituras a innerHTML (una al principio, otra += al final) en el
  // orden en que cada bloque se fue agregando históricamente — ahora es una
  // sola, así que también se ahorra un reflow.
  var dashEl=document.getElementById('s-dash');
  var wrapProx=proxBlock?'<div style="display:'+(dashBloques.urgentes?'':'none')+'">'+proxBlock+'</div>':'';
  var wrapTrend='<div style="display:'+(dashBloques.graficos?'':'none')+'">'+trendBlock+'</div>';
  var wrapMapa=mapaSaludBlock?'<div style="display:'+(dashBloques.salud?'':'none')+'">'+mapaSaludBlock+'</div>':'';
  var wrapSaludBaja='';   // la lista de salud baja vive dentro del Mapa de Salud (un solo bloque de salud)
  // Secciones numeradas (2026-09-11, pedido del usuario: "está desordenado,
  // difícil de entender", mostró referencias visuales) — antes era un río
  // continuo de bloques sin ningún título ni separador entre temas (salud,
  // costos, gráficos quedaban visualmente pegados). Agrupar en 3 secciones
  // con encabezado real (número + título + bajada) no cambia NINGÚN cálculo
  // ni oculta nada que antes se viera — cada bloque interno sigue siendo el
  // mismo, con los mismos toggles de dashBloques; esto es puramente el
  // envoltorio que le da una historia legible: 1) qué requiere acción ahora,
  // 2) cómo está la flota en general, 3) tendencias para planificar.
  function _dashSeccion(num,titulo,sub,contenido){
    return '<div class="dash-sec">'+
      '<div class="dash-sec-head"><span class="dash-sec-num">'+num+'</span><div><div class="dash-sec-title">'+titulo+'</div><div class="dash-sec-sub">'+sub+'</div></div></div>'+
      contenido+
      '</div>';
  }
  // Tabla de urgentes: se arma acá (y no donde nace htmlUrgentes) porque necesita el Score de Salud por equipo, que se calcula más arriba que este punto
  // pero más abajo que htmlUrgentes. Orden: ordenUrgentes (logic.js). Criticidad = etiqueta de la tabla equipos; Salud = Score de hoy (no cambia con el selector de fecha).
  var scorePorSiglaUrg={};
  equiposConSaludTodos.forEach(function(r){scorePorSiglaUrg[r.sigla]=r.score.valor;});
  var urgOrdenadas=ordenUrgentes(urg,scorePorSiglaUrg);
  var tablaUrgentes=urgOrdenadas.length?
    '<div style="font-size:10px;color:var(--tx3);margin:0 0 6px">Orden: criticidad del equipo → PM más vencido → salud más baja.'+(dashFuente==='vivo'?'':' Criticidad y Salud son de hoy.')+'</div>'+
    '<div class="tbl-wrap"><table style="font-size:11px">'+
    '<tr><th>#</th><th>Equipo</th><th>Tipo</th><th>Modelo</th><th>Criticidad</th><th>Salud</th><th>Horóm.</th><th>Próx PM</th><th>Días</th><th>PM</th></tr>'+
    urgOrdenadas.map(function(e,i){
      var sv=scorePorSiglaUrg[e.sigla];
      var svCol=sv==null?'var(--tx3)':sv>=80?'var(--ok)':sv>=55?'var(--ac)':'var(--danger)';
      var cc=e.criticidad==='Crítico'?'var(--danger)':e.criticidad==='Esencial'?'var(--ac)':'var(--tx3)';
      return'<tr>'+
      '<td class="mono" style="color:var(--tx3)">'+(i+1)+'</td>'+
      '<td class="mono" style="color:var(--ac);font-weight:700">'+escapeHtml(e.sigla)+'</td>'+
      '<td>'+escapeHtml(e.tipo)+'</td>'+
      '<td style="font-size:10px">'+escapeHtml(e.modelo)+'</td>'+
      '<td style="font-size:10px;font-weight:600;color:'+cc+'">'+(e.criticidad?escapeHtml(e.criticidad):'—')+'</td>'+
      '<td class="mono" style="font-weight:700;color:'+svCol+'">'+(sv==null?'—':fn(sv))+'</td>'+
      '<td class="mono">'+fn(e.horomActual)+'</td>'+
      '<td class="mono">'+fn(e.horomProxPM)+'</td>'+
      '<td class="mono" style="color:var(--danger);font-weight:700">'+e.diasParaPM+'</td>'+
      '<td>'+pb(e.tipoPM)+'</td></tr>'}).join('')+
    '</table></div>':'';
  htmlUrgentes=htmlUrgentes.replace('<!--URG_TABLA-->',function(){return tablaUrgentes;});
  // Ventana "¿cuáles son?" (verEquipos, index.html) para los números del tablero. Usa las listas del período que se está mirando (hoy, ayer, proyectado), no las de hoy;
  // las bandas de salud sí son las de hoy (el Score de Salud no se reconstruye hacia atrás).
  function _dr(k){return ' class="drill" role="button" tabindex="0" title="Ver cuáles son" onclick="verEquiposDash(\''+k+'\')" onkeydown="if(event.key===\'Enter\'||event.key===\' \'){event.preventDefault();verEquiposDash(\''+k+'\')}"';}
  window.verEquiposDash=function(k){
    var cuando=dashFuente==='vivo'?'':' ('+dashLabel+(dashFuente==='historico'?', reconstruido':', estimado')+')';
    var porDias=function(a,b){return (a.diasParaPM==null?1e9:a.diasParaPM)-(b.diasParaPM==null?1e9:b.diasParaPM);};
    if(k==='urg')return verEquipos('Equipos urgentes'+cuando,'PM vencido o por vencer ya. Orden: criticidad, PM más vencido, salud más baja.',ordenUrgentes(urg,scorePorSiglaUrg).map(function(e){return Object.assign({},e,{score:scorePorSiglaUrg[e.sigla]});}));
    if(k==='prox')return verEquipos('Equipos con PM próximo'+cuando,'PM que se acerca en el plan, del más cercano al más lejano.',prox.slice().sort(porDias));
    if(k==='aldia')return verEquipos('Equipos al día'+cuando,'Sin intervención próxima.',alDia.slice().sort(porDias));
    if(k==='todos')return verEquipos('Flota completa','Todos los equipos cargados, con su estado de PM de hoy.',eq.slice().sort(porDias));
    var banda=function(r){var v=r.score.valor;return v==null?'none':v>=80?'ok':v>=55?'warn':'crit';};
    var nombres={crit:['Salud crítica','Score de Salud menor a 55: requieren atención.'],warn:['Salud en advertencia','Score de Salud entre 55 y 79: conviene revisarlos.'],ok:['Salud buena','Score de Salud desde 80.'],none:['Sin datos suficientes de salud','Tienen menos de 2 señales con dato (componentes, neumáticos, aceite de los últimos 90 días, confiabilidad con 3 o más fallas, TBO), así que no se les pone nota.']};
    var b=k.replace('s_',''),def=nombres[b];
    if(!def)return;
    var porSigla={};eq.forEach(function(e){porSigla[e.sigla]=e;});
    var filas=equiposConSaludTodos.filter(function(r){return banda(r)===b;}).map(function(r){var e=porSigla[r.sigla]||{};return{sigla:r.sigla,tipo:r.tipo,modelo:r.modelo,horomActual:e.horomActual,horomProxPM:e.horomProxPM,diasParaPM:e.diasParaPM,tipoPM:e.tipoPM,criticidad:e.criticidad,score:r.score.valor};}).sort(function(a,b){return (a.score==null?1e9:a.score)-(b.score==null?1e9:b.score);});
    verEquipos(def[0],def[1]+' Del más bajo al más alto.',filas);
  };
  var sec1=_dashSeccion(1,ICONS.bolt+' Equipos que Requieren Atención Ahora','Prioriza estas intervenciones para evitar fallas y downtime.',htmlUrgentes+wrapProx);
  var sec2=_dashSeccion(2,ICONS.stetho+' Salud General de la Flota','Visión consolidada de estado y disponibilidad de la flota — '+eq.length+' equipos: '+Object.entries(tipos).map(function(t){return t[1]+' '+t[0];}).join(' · ')+'.',htmlSalud+htmlDisp+wrapMapa+wrapSaludBaja+htmlCostos);
  var sec3=_dashSeccion(3,ICONS.trend+' Tendencias y Análisis','Datos que impulsan decisiones predictivas y mejora continua.',htmlGraficos+wrapTrend);
  dashEl.innerHTML=htmlChrome+htmlResumen+sec1+sec2+sec3;
  if(typeof _animGauges==='function')_animGauges('s-dash');

  renderHeader();
}

// Puente window/renders — ver nota en mov.js (primera tanda).
window.dashSetPeriodo = dashSetPeriodo;
window.dashHoy = dashHoy;
window.dashSetFecha = dashSetFecha;
window.dashAyer = dashAyer;
window.dashAnioPasado = dashAnioPasado;
window.dashToggleBloque = dashToggleBloque;
window.copiarResumenTurno = copiarResumenTurno;
window.renderDash = renderDash;
renders.dash = renderDash;
