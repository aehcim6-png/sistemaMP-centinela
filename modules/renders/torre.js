// ═══════════════════════════════════════════════════════════════
// TORRE DE CONTROL — tablero visual de Score de Salud de toda la flota
// (2026-09-02, pedido del usuario). Nace como consolidación del antiguo
// ""+ICONS.map+" Mapa de Salud de la Flota" del Dashboard: el usuario confirmó que
// ambos "cumplen las mismas funciones", así que el Dashboard se redujo a un
// resumen de conteos (ver dash.js) y el tablero completo, agrupado por tipo
// de equipo con siluetas SVG y detalle por equipo, vive solo acá. Ambas
// pestañas comparten la misma fuente de datos — equiposConSaludFlota
// (logic.js) — ningún cálculo se duplica, solo la forma de mirarlo cambia.
// Módulo ES (mismo patrón que dash.js/mov.js): sin imports, todo vía el
// realm global compartido con logic.js/store.js/index.html.
// ═══════════════════════════════════════════════════════════════

// Siluetas técnicas por tipo de equipo — mismo lenguaje visual que la marca
// de agua del login (_LOGIN_FARO_ICON, index.html) y que la maqueta de diseño
// aprobada por el usuario, ahora sobre datos reales en vez de valores de
// ejemplo. viewBox 0 0 240 130 fijo para las 10; un tipo sin ícono dedicado
// cae al de 'Camion' (fallback visual, nunca deja el tile vacío).
var _TORRE_ICONS={
  'Camion':'<path d="M70 96 L70 52 L90 40 L205 34 L222 50 L222 96 Z"/><path d="M70 52 L34 58"/><line x1="34" y1="58" x2="34" y2="66"/><path d="M16 96 V76 Q16 70 22 70 L46 70 Q52 70 52 76 V96"/><line x1="24" y1="70" x2="24" y2="82"/><circle cx="34" cy="100" r="18"/><circle cx="34" cy="100" r="6"/><circle cx="180" cy="100" r="26"/><circle cx="180" cy="100" r="9"/><line x1="54" y1="96" x2="151" y2="96"/>',
  'Camión Aljibe':'<circle cx="35" cy="100" r="16"/><circle cx="35" cy="100" r="5"/><circle cx="160" cy="100" r="16"/><circle cx="160" cy="100" r="5"/><circle cx="192" cy="100" r="16"/><circle cx="192" cy="100" r="5"/><path d="M18 90 L18 58 L44 54 L56 66 L56 90 Z"/><line x1="30" y1="54" x2="30" y2="66"/><rect x="62" y="56" width="146" height="36" rx="18"/><rect x="128" y="44" width="10" height="12" rx="2"/><line x1="56" y1="90" x2="62" y2="90"/>',
  'Bulldozer':'<rect x="18" y="92" width="188" height="24" rx="12"/><line x1="34" y1="112" x2="34" y2="96"/><line x1="58" y1="112" x2="58" y2="96"/><line x1="82" y1="112" x2="82" y2="96"/><line x1="106" y1="112" x2="106" y2="96"/><line x1="130" y1="112" x2="130" y2="96"/><path d="M6 72 L6 104 L22 104 L28 80 Z"/><path d="M40 92 L40 66 L150 60 L165 66 L165 92 Z"/><path d="M100 60 L100 34 L140 34 L150 44 L150 60 Z"/><line x1="112" y1="42" x2="112" y2="60"/><line x1="95" y1="34" x2="95" y2="18"/><circle cx="95" cy="16" r="4"/>',
  'Cargador Frontal':'<circle cx="182" cy="100" r="24"/><circle cx="182" cy="100" r="8"/><circle cx="60" cy="100" r="24"/><circle cx="60" cy="100" r="8"/><path d="M96 96 L96 50 L170 50 L182 64 L182 96 Z"/><line x1="112" y1="50" x2="112" y2="76"/><path d="M96 70 L40 40"/><path d="M96 88 L50 80 L40 60"/><path d="M40 40 L18 34 L16 54 L44 58 Z"/>',
  'Motoniveladora':'<circle cx="40" cy="104" r="14"/><circle cx="40" cy="104" r="5"/><circle cx="170" cy="104" r="18"/><circle cx="170" cy="104" r="6"/><circle cx="202" cy="104" r="18"/><circle cx="202" cy="104" r="6"/><line x1="54" y1="86" x2="200" y2="70"/><path d="M90 100 L132 100 L138 86 L96 84 Z"/><path d="M150 70 L150 44 L188 44 L196 54 L196 70 Z"/><line x1="162" y1="44" x2="162" y2="70"/>',
  'Camioneta':'<circle cx="176" cy="100" r="18"/><circle cx="176" cy="100" r="6"/><circle cx="64" cy="100" r="18"/><circle cx="64" cy="100" r="6"/><path d="M110 90 L110 60 L180 60 L180 90 Z"/><path d="M40 90 L40 58 L64 40 L106 40 L110 60 L110 90 Z"/><line x1="64" y1="40" x2="64" y2="60"/><line x1="82" y1="44" x2="82" y2="60"/>',
  'Torre Iluminacion':'<circle cx="60" cy="104" r="12"/><circle cx="60" cy="104" r="4"/><path d="M20 96 L20 88 L100 88 L100 96 Z"/><line x1="20" y1="92" x2="6" y2="92"/><path d="M52 88 L52 70 L90 70 L90 88 Z"/><line x1="70" y1="70" x2="70" y2="20"/><line x1="70" y1="20" x2="40" y2="8"/><rect x="32" y="2" width="16" height="8" rx="1"/><line x1="70" y1="20" x2="58" y2="4"/><rect x="50" y="0" width="16" height="8" rx="1"/><line x1="70" y1="20" x2="82" y2="4"/><rect x="74" y="0" width="16" height="8" rx="1"/><line x1="70" y1="20" x2="100" y2="8"/><rect x="92" y="2" width="16" height="8" rx="1"/>',
  'Generador':'<line x1="18" y1="104" x2="212" y2="104"/><path d="M30 100 L30 50 L200 50 L200 100 Z"/><rect x="45" y="68" width="26" height="22" rx="2"/><line x1="150" y1="62" x2="176" y2="72"/><line x1="150" y1="72" x2="176" y2="82"/><line x1="150" y1="82" x2="176" y2="92"/><line x1="186" y1="50" x2="186" y2="28"/><rect x="180" y="22" width="12" height="8" rx="1"/>',
  'Bus':'<circle cx="170" cy="100" r="17"/><circle cx="170" cy="100" r="6"/><circle cx="55" cy="100" r="17"/><circle cx="55" cy="100" r="6"/><path d="M20 90 L20 50 Q20 40 30 40 L190 40 Q200 40 200 50 L200 90 Z"/><rect x="34" y="48" width="22" height="16" rx="2"/><rect x="64" y="48" width="22" height="16" rx="2"/><rect x="94" y="48" width="22" height="16" rx="2"/><rect x="124" y="48" width="22" height="16" rx="2"/><rect x="154" y="48" width="22" height="16" rx="2"/><line x1="40" y1="64" x2="40" y2="90"/>',
  'Minicargador':'<circle cx="185" cy="100" r="20"/><circle cx="185" cy="100" r="7"/><circle cx="75" cy="100" r="20"/><circle cx="75" cy="100" r="7"/><path d="M55 95 L55 62 L165 62 L165 95 Z"/><line x1="80" y1="62" x2="80" y2="34"/><line x1="140" y1="62" x2="140" y2="34"/><line x1="80" y1="34" x2="140" y2="34"/><path d="M165 66 L206 56 L200 84 L165 90"/><path d="M40 76 L18 70 L16 92 L44 96 Z"/>'
};
function _torreIconSvg(tipo,extra){
  return '<svg viewBox="0 0 240 130" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round" '+(extra||'')+'>'+(_TORRE_ICONS[tipo]||_TORRE_ICONS['Camion'])+'</svg>';
}

// Fotos reales por MODELO (2026-10-22): la flota son ~36 equipos pero solo ~15 modelos, así que una foto por modelo sirve a todas las
// unidades que lo comparten. Cada entrada es «clave del modelo» → ruta del archivo dentro de public/modelos/ (ver LEEME.txt ahí). La
// clave es el nombre del modelo en minúscula y sin tildes, espacios ni guiones (_torreModeloClave), así «Komatsu HD785-7» y
// «Komatsu HD-785-7» (como están escritos hoy en equipos) caen en la misma foto sin tocar los datos. Un modelo sin foto —o con la foto
// rota o sin conexión— sigue mostrando la silueta de siempre, nunca una tarjeta vacía. Hoy el mapa está vacío: las fotos las pone quien
// tiene los equipos (propias o imágenes oficiales con permiso), no se bajan de internet.
var _TORRE_FOTOS={};
window._TORRE_FOTOS=_TORRE_FOTOS;
function _torreModeloClave(m){
  return String(m==null?'':m).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]/g,'');
}
function _torreFotoUrl(modelo){
  var k=_torreModeloClave(modelo);
  return k&&Object.prototype.hasOwnProperty.call(_TORRE_FOTOS,k)?_TORRE_FOTOS[k]:null;
}
// Foto del modelo si existe; si no, la silueta. La silueta va siempre escondida detrás de la foto y aparece sola si la imagen falla.
// El color de salud (verde/ámbar/rojo) lo lleva un aro y un punto (CSS, currentColor), porque una foto no se puede teñir como el dibujo.
function _torreIconHtml(tipo,modelo,extra){
  var svg=_torreIconSvg(tipo,extra);
  var foto=_torreFotoUrl(modelo);
  if(!foto)return svg;
  return '<img class="ti-foto" src="'+escapeHtml(foto)+'" alt="'+escapeHtml(modelo||tipo||'')+'" loading="lazy" decoding="async" '+
    'onerror="var f=this.nextElementSibling;this.parentNode.classList.remove(\'ti-con-foto\');f.style.display=\'flex\';this.remove()">'+
    '<span class="ti-fallback">'+svg+'</span>';
}
// Orden de despliegue de los grupos — camiones/aljibes primero (el grueso de
// la flota de acarreo), equipos de apoyo/servicio al final. Un tipo real que
// no esté en esta lista igual se muestra (al final, orden alfabético) — nunca
// se pierde un equipo por tener un tipo no contemplado acá.
var _TORRE_ORDEN_TIPOS=['Camion','Camión Aljibe','Cargador Frontal','Bulldozer','Motoniveladora','Camioneta','Bus','Minicargador','Torre Iluminacion','Generador'];

function _asegurarEstiloTorre(){
  if(document.getElementById('torreEstilo'))return;
  var css='@keyframes torreSweep{0%{background-position:220% 0}100%{background-position:-40% 0}}'+
    '@keyframes torreFaroBarrido{to{transform:rotate(360deg)}}'+
    '@keyframes torreFaroPulso{0%,100%{opacity:.14;transform:scale(1)}50%{opacity:.34;transform:scale(1.4)}}'+
    '@keyframes torrePulseCrit{0%,100%{box-shadow:0 0 0 rgba(239,68,68,0);border-color:var(--bd)}50%{box-shadow:0 0 14px rgba(239,68,68,.35);border-color:rgba(239,68,68,.55)}}'+
    '#s-torre{position:relative}'+
    '.torre-bg{position:absolute;inset:0;z-index:0;pointer-events:none;overflow:hidden;border-radius:12px}'+
    '.torre-bg-grid{position:absolute;inset:0;background-image:linear-gradient(var(--bd) 1px,transparent 1px),linear-gradient(90deg,var(--bd) 1px,transparent 1px);background-size:46px 46px;opacity:.25;-webkit-mask-image:radial-gradient(ellipse 90% 70% at 50% 0%,black 40%,transparent 85%);mask-image:radial-gradient(ellipse 90% 70% at 50% 0%,black 40%,transparent 85%)}'+
    '.torre-bg-sweep{position:absolute;inset:0;background:linear-gradient(100deg,transparent 42%,rgba(245,165,36,.05) 50%,transparent 58%);background-size:280% 100%;animation:torreSweep 9s linear infinite}'+
    '.torre-faro-beam{transform-origin:30px 14px;animation:torreFaroBarrido 4.5s linear infinite}'+
    '.torre-faro-pulse{transform-origin:30px 14px;animation:torreFaroPulso 3s ease-in-out infinite}'+
    '.torre-tile{width:104px;background:var(--bg2);border:1px solid var(--bd);border-radius:10px;padding:9px 7px 8px;text-align:center;cursor:pointer;transition:transform .12s ease,border-color .12s ease,box-shadow .12s ease}'+
    '.torre-tile:hover{transform:translateY(-2px);border-color:var(--ac)}'+
    '.torre-tile .ti-icon{width:100%;height:46px;display:flex;align-items:center;justify-content:center;margin-bottom:5px}'+
    '.torre-tile svg{width:100%;height:100%;overflow:visible}'+
    '.torre-tile .ti-icon{position:relative}'+
    '.ti-fallback{display:none;width:100%;height:100%;align-items:center;justify-content:center}'+
    '.ti-foto{width:100%;height:100%;object-fit:contain;border-radius:6px;outline:2px solid currentColor;outline-offset:1px;background:#fff}'+
    '.ti-con-foto::after{content:"";position:absolute;top:1px;right:1px;width:9px;height:9px;border-radius:50%;background:currentColor;box-shadow:0 0 0 2px var(--bg2)}'+
    '.torre-tile[data-st="ok"] .ti-icon{color:var(--ok)} .torre-tile[data-st="warn"] .ti-icon{color:var(--ac)} .torre-tile[data-st="crit"] .ti-icon{color:var(--danger)} .torre-tile[data-st="none"] .ti-icon{color:var(--tx3)}'+
    '.torre-tile .ti-sigla{font-weight:700;font-size:11px;letter-spacing:.01em;color:var(--tx)}'+
    '.torre-tile .ti-score{font-size:10px;margin-top:1px}'+
    '.torre-tile[data-st="ok"] svg{color:var(--ok)} .torre-tile[data-st="ok"] .ti-score{color:var(--ok)}'+
    '.torre-tile[data-st="warn"] svg{color:var(--ac)} .torre-tile[data-st="warn"] .ti-score{color:var(--ac)}'+
    '.torre-tile[data-st="crit"] svg{color:var(--danger)} .torre-tile[data-st="crit"] .ti-score{color:var(--danger)}'+
    '.torre-tile[data-st="crit"]{animation:torrePulseCrit 2.6s ease-in-out infinite}'+
    '.torre-tile[data-st="none"] svg{color:var(--tx3)} .torre-tile[data-st="none"] .ti-score{color:var(--tx3)}'+
    '.torre-drawer{position:fixed;right:0;top:0;bottom:0;width:min(360px,92vw);z-index:400;background:var(--bg2);border-left:1px solid var(--bd);box-shadow:-14px 0 40px rgba(0,0,0,.5);transform:translateX(100%);transition:transform .22s ease;padding:22px;overflow-y:auto}'+
    '.torre-drawer.on{transform:translateX(0)}'+
    '.torre-scrim{position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:399;opacity:0;pointer-events:none;transition:opacity .2s ease}'+
    '.torre-scrim.on{opacity:1;pointer-events:auto}'+
    '@media (prefers-reduced-motion: reduce){.torre-bg-sweep,.torre-faro-beam,.torre-faro-pulse,.torre-tile[data-st="crit"]{animation:none!important}}';
  var st=document.createElement('style');
  st.id='torreEstilo';
  st.textContent=css;
  document.head.appendChild(st);
}

function _torreStatus(v){
  if(v==null)return 'none';
  if(v>=80)return 'ok';
  if(v>=55)return 'warn';
  return 'crit';
}

// Comparación del Score actual con la matriz propuesta (docs/score-salud.md §6). Es un borrador para revisar: los pesos y las señales críticas las debe aprobar quien responde por la confiabilidad.
function _torreComparacionHTML(equipos,mat){
  if(!mat||!equipos.length)return '';
  var banda=function(v){return v==null?'sin datos':v>=80?'buena':v>=55?'advertencia':'crítica';};
  var filas=equipos.map(function(r){
    var m=mat[r.sigla];if(!m)return null;
    var ant=(r.scoreAnterior||r.score).valor;   // el Score anterior (promedio simple) para comparar con la matriz
    return{sigla:r.sigla,tipo:r.tipo,act:ant,nuevo:m.matriz.valor,bAct:banda(ant),bNue:banda(m.matriz.valor),conf:m.matriz.confianza,m:m};
  }).filter(Boolean);
  var cambian=filas.filter(function(f){return f.bAct!==f.bNue;});
  var peor=function(b){return b==='crítica'?0:b==='advertencia'?1:b==='buena'?2:3;};
  var empeoran=cambian.filter(function(f){return peor(f.bNue)<peor(f.bAct)&&f.bNue!=='sin datos';}).length;
  var mejoran=cambian.filter(function(f){return peor(f.bNue)>peor(f.bAct)&&f.bNue!=='sin datos';}).length;
  var sinDatos=filas.filter(function(f){return f.nuevo==null&&f.act!=null;}).length;
  var vetos=filas.filter(function(f){return f.m.matriz.veto;}).length;
  var col=function(v){return v==null?'var(--tx3)':v>=80?'var(--ok)':v>=55?'var(--ac)':'var(--danger)';};
  filas.sort(function(a,b){var da=(a.nuevo==null||a.act==null)?999:Math.abs(a.nuevo-a.act),db=(b.nuevo==null||b.act==null)?999:Math.abs(b.nuevo-b.act);return db-da;});
  var f1=function(v){return v==null?'—':v;};
  return '<details style="margin:0 0 18px;border:1px solid var(--bd);border-radius:10px;padding:8px 12px;background:var(--bg2)"><summary style="cursor:pointer;font-weight:600;font-size:13px">🧪 Comparación: Score anterior vs. matriz <span style="font-weight:400;color:var(--tx3);font-size:11px">('+(typeof saludMetodoVigente==='function'&&saludMetodoVigente()==='matriz'?'la matriz es el Score en uso':'borrador: el Score en uso es el anterior')+')</span></summary>'+
    '<div style="font-size:11px;color:var(--tx3);margin:8px 0">Matriz: historial de fallas 55 %, condición 30 %, preventivo 15 %; veto por aceite en alerta del tren de potencia, componente vencido o parada activa de 24 h o más — ver <code>docs/score-salud.md</code>. «Anterior» es el promedio simple de componentes, neumáticos, aceite, confiabilidad y TBO. <button class="btn-s btn-o" style="margin-left:6px" onclick="_torreCambiarMetodo()">Usar '+(typeof saludMetodoVigente==='function'&&saludMetodoVigente()==='matriz'?'el Score anterior':'la matriz')+'</button></div>'+
    '<div style="font-size:12px;margin-bottom:8px">Empeoran de banda: <b style="color:var(--danger)">'+empeoran+'</b> · Mejoran: <b style="color:var(--ok)">'+mejoran+'</b> · Con veto: <b>'+vetos+'</b> · Pasan a «sin datos suficientes»: <b>'+sinDatos+'</b> · Sin cambio de banda: <b>'+(filas.length-cambian.length)+'</b> de '+filas.length+'</div>'+
    '<div class="tbl-wrap"><table style="font-size:11px"><tr><th style="text-align:left">Equipo</th><th style="text-align:left">Tipo</th><th>Anterior</th><th>Matriz</th><th>Confianza</th><th>Condición</th><th>Historial</th><th>Preventivo</th><th style="text-align:left">Veto / motivo</th></tr>'+
    filas.map(function(f){
      var cond=f.m.matriz.categorias.filter(function(c){return c.nombre==='condicion';})[0];
      return '<tr><td class="mono" style="color:var(--ac);text-align:left">'+escapeHtml(f.sigla)+'</td><td style="text-align:left">'+escapeHtml(f.tipo||'')+'</td>'+
        '<td class="mono" style="color:'+col(f.act)+';font-weight:700">'+(f.act==null?'sin datos':f.act+'%')+'</td>'+
        '<td class="mono" style="color:'+col(f.nuevo)+';font-weight:700">'+(f.nuevo==null?'sin datos':f.nuevo+'%')+(f.bAct!==f.bNue?' <span style="color:var(--w)" title="Cambia de banda: '+f.bAct+' → '+f.bNue+'">●</span>':'')+'</td>'+
        '<td class="mono">'+f.conf+'%</td>'+
        '<td class="mono">'+f1(cond&&cond.valor)+'</td><td class="mono" title="'+f.m.fallas90+' fallas en 90 días · '+f.m.paradas12m+' paradas de 24 h o más en 12 meses">'+f1(f.m.historial)+'</td><td class="mono">'+f1(f.m.preventivo)+'</td>'+
        '<td style="text-align:left;font-size:10px;color:var(--danger)">'+(f.m.criticos.length?escapeHtml(f.m.criticos.join(' · ')):'')+'</td></tr>';
    }).join('')+'</table></div></details>';
}

// Cambia el método del Score de Salud (matriz ↔ anterior) en este navegador y redibuja. Se recuerda en localStorage; el valor por defecto lo fija SALUD_METODO_DEFECTO (logic.js).
window._torreCambiarMetodo=function(){
  var nuevo=(typeof saludMetodoVigente==='function'&&saludMetodoVigente()==='matriz')?'actual':'matriz';
  window._saludMetodo=nuevo;
  try{localStorage.setItem('saludMetodo',nuevo);}catch(e){}
  if(typeof toast==='function')toast('Score de Salud: '+(nuevo==='matriz'?'matriz':'método anterior'));
  if(typeof refreshAll==='function')refreshAll();else renderTorre();
};
try{var _gm=localStorage.getItem('saludMetodo');if(_gm==='actual'||_gm==='matriz')window._saludMetodo=_gm;}catch(e){}

export function renderTorre(){
  _asegurarEstiloTorre();
  C.recalcAll();var eq=eqFaena();
  var compMayores=S.g('compMayores')||[];
  var neu=S.g('neu')||[];
  var aceite=S.g('aceite')||[];
  if(aceite.length&&typeof window._aceiteResolverSiglas==='function')window._aceiteResolverSiglas(aceite);
  var ot=S.g('ot')||[];
  var otHist=S.g('otHist')||[];
  var otConHist=ot.concat(typeof _otHistComoOt==='function'?_otHistComoOt(otHist):[],typeof _informesFallaComoOt==='function'?_informesFallaComoOt(S.g('informesFalla')||[]):[]);
  var tboFlota=typeof tboSaludFlotaAuto==='function'?tboSaludFlotaAuto():null;
  var equipos=equiposConSaludFlota(eq,compMayores,neu,aceite,otConHist,tboFlota);
  // Matriz propuesta (24-nov-2026): se calcula aparte, solo para COMPARAR con el Score actual; no cambia lo que se ve arriba.
  var matrizFlota=typeof saludMatrizEquipos==='function'?saludMatrizEquipos(eq,compMayores,neu,aceite,otConHist,tboFlota,new Date()):null;
  var histSalud=S.g('saludEquipoHist')||{};
  var hoyISO=new Date().toISOString().slice(0,10);

  var cOk=0,cWarn=0,cCrit=0,cNone=0;
  equipos.forEach(function(r){
    var st=_torreStatus(r.score.valor);
    if(st==='ok')cOk++;else if(st==='warn')cWarn++;else if(st==='crit')cCrit++;else cNone++;
  });

  var porTipo={};
  equipos.forEach(function(r){(porTipo[r.tipo||'Otro']=porTipo[r.tipo||'Otro']||[]).push(r);});
  var tiposConDatos=Object.keys(porTipo);
  var tiposOrden=_TORRE_ORDEN_TIPOS.filter(function(t){return tiposConDatos.indexOf(t)>=0;})
    .concat(tiposConDatos.filter(function(t){return _TORRE_ORDEN_TIPOS.indexOf(t)<0;}).sort());

  var html='<div class="torre-bg"><div class="torre-bg-grid"></div><div class="torre-bg-sweep"></div></div>'+
    '<div style="position:relative;z-index:1">'+
    '<div style="display:flex;align-items:center;gap:12px;margin-bottom:18px">'+
    '<svg viewBox="0 0 60 60" width="36" height="36" style="color:var(--ac);flex:none" xmlns="http://www.w3.org/2000/svg">'+
    '<path d="M23 55 L37 55 L34 41 L26 41 Z" fill="currentColor"/>'+
    '<line x1="30" y1="41" x2="30" y2="15" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>'+
    '<circle class="torre-faro-pulse" cx="30" cy="14" r="9" fill="currentColor" opacity=".18"/>'+
    '<g class="torre-faro-beam"><path d="M30 14 L41 9 L41 19 Z" fill="currentColor" opacity=".45"/></g>'+
    '<circle cx="30" cy="14" r="5.5" fill="currentColor"/></svg>'+
    '<div><div style="font-weight:700;font-size:19px">Torre de Control</div><div style="font-size:11px;color:var(--tx3);text-transform:uppercase;letter-spacing:.05em">SistemaMP Centinela · Score de Salud en vivo</div></div>'+
    '</div>';

  html+='<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:18px">'+
    '<div style="flex:1;min-width:110px;background:var(--bg2);border:1px solid var(--bd);border-left:3px solid var(--ok);border-radius:10px;padding:12px 14px"><div style="font-size:26px;font-weight:700;color:var(--ok)">'+cOk+'</div><div style="font-size:11px;color:var(--tx3);text-transform:uppercase;letter-spacing:.05em">Operativos</div></div>'+
    '<div style="flex:1;min-width:110px;background:var(--bg2);border:1px solid var(--bd);border-left:3px solid var(--ac);border-radius:10px;padding:12px 14px"><div style="font-size:26px;font-weight:700;color:var(--ac)">'+cWarn+'</div><div style="font-size:11px;color:var(--tx3);text-transform:uppercase;letter-spacing:.05em">Atención próxima</div></div>'+
    '<div style="flex:1;min-width:110px;background:var(--bg2);border:1px solid var(--bd);border-left:3px solid var(--danger);border-radius:10px;padding:12px 14px"><div style="font-size:26px;font-weight:700;color:var(--danger)">'+cCrit+'</div><div style="font-size:11px;color:var(--tx3);text-transform:uppercase;letter-spacing:.05em">Intervenir ahora</div></div>'+
    '<div style="flex:1;min-width:110px;background:var(--bg2);border:1px solid var(--bd);border-left:3px solid var(--tx3);border-radius:10px;padding:12px 14px"><div style="font-size:26px;font-weight:700;color:var(--tx3)">'+cNone+'</div><div style="font-size:11px;color:var(--tx3);text-transform:uppercase;letter-spacing:.05em">Sin datos</div></div>'+
    '</div>';

  html+='<div style="font-size:11px;color:var(--tx3);margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid var(--bd)">🟢 ≥80% · 🟡 55-79% · 🔴 &lt;55% · ⚪ sin datos suficientes — clic en un equipo para ver el detalle. Score: '+(typeof saludMetodoVigente==='function'&&saludMetodoVigente()==='matriz'?'<b>matriz de salud</b> (historial, condición y preventivo, con veto por señal crítica)':'<b>método anterior</b> (promedio simple)')+'.</div>';

  html+=_torreComparacionHTML(equipos,matrizFlota);

  if(!equipos.length){
    html+='<div style="color:var(--tx3);padding:20px;text-align:center">Sin equipos cargados.</div>';
  }else{
    html+=tiposOrden.map(function(tipo){
      var lista=porTipo[tipo].slice().sort(function(a,b){
        var av=a.score.valor==null?999:a.score.valor,bv=b.score.valor==null?999:b.score.valor;
        return av-bv;
      });
      var tipoLabel=tipo==='Torre Iluminacion'?'Torre de Iluminación':tipo;
      return '<div style="margin-bottom:22px">'+
        '<div style="font-weight:600;font-size:12px;letter-spacing:.04em;text-transform:uppercase;color:var(--tx3);margin-bottom:10px;display:flex;align-items:center;gap:8px">'+escapeHtml(tipoLabel)+
        '<span style="font-size:11px;color:var(--tx);background:var(--bg3);border-radius:20px;padding:1px 9px">'+lista.length+'</span></div>'+
        '<div style="display:flex;flex-wrap:wrap;gap:10px">'+
        lista.map(function(r,i){
          var v=r.score.valor;
          var st=_torreStatus(v);
          return '<div class="torre-tile" data-st="'+st+'" title="'+escapeHtml(r.sigla)+' — '+(v==null?'sin datos suficientes':'Score '+v+'%'+(r.score.n<r.score.total?' (solo '+r.score.n+' de '+r.score.total+' señales — menos confiable)':'')+(r.tbo&&r.tbo.enRiesgo?' · '+r.tbo.enRiesgo+' componente'+(r.tbo.enRiesgo>1?'s':'')+' en riesgo':''))+'" onclick="_torreAbrirDrawer(\''+escapeHtml(r.sigla)+'\')">'+
            '<div class="ti-icon'+(_torreFotoUrl(r.modelo)?' ti-con-foto':'')+'">'+_torreIconHtml(r.tipo,r.modelo)+'</div>'+
            '<div class="ti-sigla">'+escapeHtml(r.sigla)+'</div>'+
            '<div class="ti-score">'+(v==null?'sin datos':v+'%')+'</div>'+
            (r.tbo&&r.tbo.enRiesgo?'<div style="font-size:10px;color:var(--danger);font-weight:600;margin-top:2px">⚠ '+r.tbo.enRiesgo+' comp. en riesgo</div>':'')+
            '</div>';
        }).join('')+
        '</div></div>';
    }).join('');
  }

  html+='</div>'+
    '<div class="torre-scrim" id="torreScrim" onclick="_torreCerrarDrawer()"></div>'+
    '<div class="torre-drawer" id="torreDrawer">'+
    '<button onclick="_torreCerrarDrawer()" style="float:right;background:none;border:1px solid var(--bd);color:var(--tx3);border-radius:6px;width:28px;height:28px;cursor:pointer;font-size:14px">✕</button>'+
    '<div id="torreDIcon" style="width:100%;height:100px;display:flex;align-items:center;justify-content:center;margin:6px 0 12px"></div>'+
    '<div id="torreDSigla" style="font-weight:700;font-size:20px;margin-bottom:2px">—</div>'+
    '<div id="torreDModelo" style="color:var(--tx3);font-size:12px;margin-bottom:14px">—</div>'+
    '<div style="display:flex;align-items:baseline;gap:8px;margin-bottom:2px">'+
    '<span id="torreDScore" style="font-weight:700;font-size:32px">—</span>'+
    '<span style="font-size:10px;color:var(--tx3);text-transform:uppercase">Score de<br>salud</span>'+
    '</div>'+
    '<div id="torreDScoreN" style="font-size:10px;margin-bottom:14px"></div>'+
    '<div id="torreDDims"></div>'+
    '<div id="torreDWeibull"></div>'+
    '<div id="torreDEdadVirtual"></div>'+
    '<div id="torreDMarkov"></div>'+
    '<div id="torreDCalculado" style="font-size:10px;color:var(--ok);font-weight:600;margin-top:8px">—</div>'+
    '<div id="torreDTend" style="font-size:11px;color:var(--tx3);margin-top:6px"></div>'+
    '<div id="torreDProblema"></div>'+
    '<div id="torreDRecom"></div>'+
    '<div id="torreDContexto" style="font-size:11px;color:var(--tx3);margin-top:12px;padding-top:12px;border-top:1px solid var(--bd)"></div>'+
    '<button class="btn-s btn-o" style="width:100%;margin-top:16px" id="torreDCta">Ver ficha completa en Buscar →</button>'+
    '<button class="btn-s btn-o" style="width:100%;margin-top:8px" id="torreDOtCta">🔧 Crear Orden de Trabajo →</button>'+
    '</div>';

  document.getElementById('s-torre').innerHTML=html;

  window._torreDatos={};
  equipos.forEach(function(r){window._torreDatos[r.sigla]=r;});
  window._torreHistSalud=histSalud;
  window._torreHoyISO=hoyISO;
}

// Drawer de detalle — reutiliza directamente r.score.detalle (ya calculado por
// equiposConSaludFlota, misma fuente que Buscar) y tendenciaSaludSemanal
// (logic.js, ya usada por el propio Dashboard) — ningún cálculo nuevo, solo
// una vista rápida antes de saltar a la ficha completa si hace falta.
window._torreAbrirDrawer=function(sigla){
  var r=(window._torreDatos||{})[sigla];
  if(!r)return;
  var v=r.score.valor;
  var st=_torreStatus(v);
  var colorVar=st==='ok'?'var(--ok)':st==='warn'?'var(--ac)':st==='crit'?'var(--danger)':'var(--tx3)';
  var icEl=document.getElementById('torreDIcon');
  icEl.style.color=colorVar;
  icEl.className=_torreFotoUrl(r.modelo)?'ti-con-foto':'';
  icEl.style.position='relative';
  icEl.innerHTML=_torreIconHtml(r.tipo,r.modelo,'style="color:'+colorVar+'"');
  document.getElementById('torreDSigla').textContent=r.sigla;
  document.getElementById('torreDModelo').textContent=r.modelo||'—';
  var scoreEl=document.getElementById('torreDScore');
  scoreEl.textContent=v==null?'—':v+'%';
  scoreEl.style.color=colorVar;
  // Aviso de confianza (2026-09-16, hallazgo de auditoría): un score puede salir
  // 100% "perfecto" con una sola de las 4 dimensiones con dato — sin este aviso
  // se veía exactamente igual de confiable que un 100% real con las 4 dimensiones
  // evaluadas. No se toca el número (nunca se inventa relleno para las que faltan,
  // mismo criterio de scoreSaludEquipo en logic.js), solo se avisa cuándo confiar menos.
  var nEl=document.getElementById('torreDScoreN');
  if(nEl){
    if(v==null){nEl.textContent='';}
    else if(r.score.n<r.score.total){nEl.innerHTML='⚠️ calculado con solo '+r.score.n+' de '+r.score.total+' señales — menos confiable';nEl.style.color='var(--w)';}
    else{nEl.textContent=r.score.n+' de '+r.score.total+' señales con dato'+(r.tbo&&r.tbo.enRiesgo?' · '+r.tbo.enRiesgo+' componente'+(r.tbo.enRiesgo>1?'s':'')+' en riesgo':'');nEl.style.color='var(--tx3)';}
  }
  var dimsHtml='';
  if(r.score.veto)dimsHtml+='<div style="font-size:11px;color:var(--danger);padding:7px 0;border-bottom:1px solid var(--bd)" title="Una señal crítica limita el Score a 39 o menos">⛔ <b>Veto</b>: '+r.score.veto.motivos.map(escapeHtml).join(' · ')+'</div>';
  (r.score.detalle||[]).forEach(function(d){
    dimsHtml+='<div style="display:flex;justify-content:space-between;font-size:12px;padding:7px 0;border-bottom:1px solid var(--bd)">'+
      '<span style="color:var(--tx3)">'+escapeHtml(d.nombre)+'</span>'+
      '<span style="font-weight:600">'+(d.valor==null?'—':d.valor+'%')+'</span></div>';
  });
  document.getElementById('torreDDims').innerHTML=dimsHtml;
  // Ajuste Weibull (2026-09-11, pedido del usuario: comparar el rol de
  // Científico de Datos con el de BI — la "Confiabilidad" de arriba asume
  // tasa de falla constante (exponencial); acá se muestra la forma REAL
  // ajustada a los intervalos de falla de ESTE equipo, cuando hay suficiente
  // historial (ajusteWeibull, logic.js). Solo se muestra si hay dato — con
  // pocas fallas no hay forma real que ajustar, y no se inventa una.
  var weibullEl=document.getElementById('torreDWeibull');
  if(r.weibull&&typeof confiabilidadWeibull==='function'){
    var horasPeriodoW=(r.hrsDia||12)*30;
    var rWeibull=confiabilidadWeibull(r.weibull,horasPeriodoW);
    var interp=(typeof interpretacionFormaWeibull==='function')?interpretacionFormaWeibull(r.weibull.beta):null;
    weibullEl.innerHTML='<div style="margin-top:10px;padding:8px 10px;background:var(--bg4);border-radius:6px">'+
      '<div style="font-size:9px;text-transform:uppercase;letter-spacing:.05em;color:var(--tx3);font-weight:700;margin-bottom:4px">Forma de falla (Weibull) <span style="font-weight:400;text-transform:none;color:var(--tx3)">· '+r.weibull.n+' intervalos</span></div>'+
      '<div style="font-size:11.5px;color:var(--tx2)">β='+r.weibull.beta+(interp?' — '+escapeHtml(interp):'')+'</div>'+
      // Intervalo de confianza 90% (2026-09-12, pedido del usuario tras el
      // trabajo de Weibull: "¿qué fórmula no hemos puesto?") — con pocos
      // intervalos (mínimo 5-6) el β puntual puede estar lejos de la forma
      // real; se muestra el rango en vez de aparentar una certeza que no hay.
      (r.weibull.ic90?'<div style="font-size:10px;color:var(--tx3);margin-top:2px">IC 90%: β entre '+r.weibull.ic90.betaMin+' y '+r.weibull.ic90.betaMax+(r.weibull.ic90.betaMin<0.9&&r.weibull.ic90.betaMax>1.1?' <span style="color:var(--warn)">— rango amplio, todavía no hay certeza sobre la forma real</span>':'')+'</div>':'')+
      // Ajuste de la recta de probabilidad (2026-10-06): ¿los puntos siguen
      // la recta? Con R² bajo, β/η describe un promedio de modos mezclados.
      // Y como este Weibull es por EQUIPO (todas sus fallas juntas), siempre
      // se aclara que mezcla modos de falla — el análisis fino es por componente.
      (function(){var aj=(typeof interpretacionAjusteWeibull==='function')?interpretacionAjusteWeibull(r.weibull.r2):null;
        return aj?'<div style="font-size:10px;margin-top:2px;color:'+(aj.nivel==='debil'?'var(--warn)':'var(--tx3)')+'">'+(aj.nivel==='debil'?'⚠️ ':'')+'Ajuste de la recta R²='+r.weibull.r2+': '+escapeHtml(aj.texto)+'</div>':'';})()+
      '<div style="font-size:10px;color:var(--tx3);margin-top:2px">Este ajuste es por EQUIPO y mezcla todos sus modos de falla — para verlos por separado: Estadística → Por Componente.</div>'+
      (rWeibull!=null?'<div style="font-size:10.5px;color:var(--tx3);margin-top:4px">Confiabilidad a 30 días — exponencial (de siempre): <b style="color:var(--tx2)">'+(r.score.detalle||[]).reduce(function(v,d){return d.nombre==='Confiabilidad'?d.valor:v;},null)+'%</b> · Weibull (forma real): <b style="color:var(--tx2)">'+rWeibull+'%</b></div>':'')+
      '</div>';
  }else{
    weibullEl.innerHTML='';
  }
  // Edad Virtual — Kijima simplificado (2026-09-16, pedido del usuario: "¿las
  // reparaciones dejan el equipo como nuevo, o solo tapan el síntoma?"). Se
  // muestra solo si hay suficiente historial (edadVirtualEquipo exige 7
  // fallas) — con pocas no hay forma de comparar la primera mitad del
  // historial contra la segunda, y no se inventa un factor sin datos.
  var edadVirtualEl=document.getElementById('torreDEdadVirtual');
  if(edadVirtualEl){
    if(r.edadVirtual){
      var ev=r.edadVirtual;
      var evColor=ev.factorQ===0?'var(--ok)':ev.factorQ<0.34?'var(--ok)':ev.factorQ<0.67?'var(--warn)':'var(--danger)';
      edadVirtualEl.innerHTML='<div style="margin-top:10px;padding:8px 10px;background:var(--bg4);border-radius:6px">'+
        '<div style="font-size:9px;text-transform:uppercase;letter-spacing:.05em;color:var(--tx3);font-weight:700;margin-bottom:4px">Edad Virtual — reparaciones <span style="font-weight:400;text-transform:none;color:var(--tx3)">· '+ev.nFallas+' fallas</span></div>'+
        '<div style="font-size:11.5px;color:var(--tx2)">Factor Q: <b style="color:'+evColor+'">'+ev.factorQ+'</b> — '+escapeHtml(ev.interpretacion)+'</div>'+
        '<div style="font-size:10px;color:var(--tx3);margin-top:2px">Mediana entre fallas: primera mitad del historial '+ev.medianaHorasPrimeraMitad+'h · segunda mitad '+ev.medianaHorasSegundaMitad+'h</div>'+
        '</div>';
    }else{
      edadVirtualEl.innerHTML='';
    }
  }
  // Cadena de Markov de estados de salud (2026-09-20) — a diferencia de
  // Weibull/Edad Virtual (que miran el TIEMPO ENTRE FALLAS de este equipo),
  // esto usa las transiciones reales día a día del Score de Salud de TODA
  // la flota (matrizTransicionSalud, logic.js) para proyectar la
  // probabilidad de que ESTE equipo, en su estado actual, esté en cada
  // estado dentro de 4 semanas (Chapman-Kolmogorov). Solo se muestra con
  // suficientes transiciones reales observadas en la flota (mínimo 5 por
  // estado de origen) — sin eso, no se inventa una matriz.
  var markovEl=document.getElementById('torreDMarkov');
  if(markovEl){
    var estadoActualMarkov=v!=null&&typeof _estadoSalud==='function'?_estadoSalud(v):null;
    var matrizSalud=typeof matrizTransicionSalud==='function'?matrizTransicionSalud(window._torreHistSalud||{}):null;
    var proyMarkov=matrizSalud&&estadoActualMarkov&&typeof proyeccionSaludNSemanas==='function'?proyeccionSaludNSemanas(matrizSalud,estadoActualMarkov,4):null;
    if(proyMarkov){
      var colorEstado={'Sano':'var(--ok)','Alerta':'var(--warn)','Crítico':'var(--danger)'};
      markovEl.innerHTML='<div style="margin-top:10px;padding:8px 10px;background:var(--bg4);border-radius:6px">'+
        '<div style="font-size:9px;text-transform:uppercase;letter-spacing:.05em;color:var(--tx3);font-weight:700;margin-bottom:4px">Proyección de salud — 4 semanas <span style="font-weight:400;text-transform:none;color:var(--tx3)">· '+matrizSalud.totalTransiciones+' transiciones reales de flota</span></div>'+
        '<div style="font-size:11.5px;color:var(--tx2)">Estado actual: <b style="color:'+colorEstado[estadoActualMarkov]+'">'+estadoActualMarkov+'</b></div>'+
        '<div style="font-size:10.5px;color:var(--tx3);margin-top:4px">Sano <b style="color:var(--ok)">'+Math.round(proyMarkov.Sano*100)+'%</b> · Alerta <b style="color:var(--warn)">'+Math.round(proyMarkov.Alerta*100)+'%</b> · Crítico <b style="color:var(--danger)">'+Math.round(proyMarkov['Crítico']*100)+'%</b></div>'+
        '</div>';
    }else{
      markovEl.innerHTML='';
    }
  }
  // Aviso "calculado ahora" (2026-09-11, pedido del usuario: "no me dice de
  // qué fecha es") — el Score de Salud es un cálculo EN VIVO, siempre con
  // los datos actuales, no una foto guardada de un día pasado. Se aclara
  // acá con la fecha/hora exacta del momento en que se abrió este drawer,
  // en vez de dejarlo implícito.
  var _ahoraTorre=new Date();
  document.getElementById('torreDCalculado').innerHTML='● Calculado ahora · '+_ahoraTorre.toISOString().slice(0,10)+' '+String(_ahoraTorre.getHours()).padStart(2,'0')+':'+String(_ahoraTorre.getMinutes()).padStart(2,'0');
  var tend=(typeof tendenciaSaludSemanal==='function')?tendenciaSaludSemanal((window._torreHistSalud||{})[r.sigla]||{},window._torreHoyISO,SALUD_EQUIPO_METODO_DESDE):null;
  var tendEl=document.getElementById('torreDTend');
  if(tend&&tend.delta!=null){
    var col=tend.delta>0?'var(--ok)':tend.delta<0?'var(--danger)':'var(--tx3)';
    var flecha=tend.delta>0?'▲':tend.delta<0?'▼':'→';
    var palabra=tend.delta>0?'Mejorando':tend.delta<0?'Bajando':'Estable';
    tendEl.innerHTML='Tendencia 7 días: <span style="color:'+col+';font-weight:600">'+flecha+' '+palabra+' ('+(tend.delta>0?'+':'')+tend.delta+' pts)</span>';
  }else{
    tendEl.textContent='Tendencia 7 días: sin dato suficiente todavía.';
  }
  // "Problema principal" + recomendación (2026-09-11, pedido del usuario: el
  // drawer mostraba el detalle por dimensión pero no decía "por qué" ni "qué
  // hacer" — solo con equipos que están warn/crit (st), nunca en uno sano,
  // para no inventar un "problema" donde no lo hay. peoresDimensionesSalud
  // ya viene ordenada peor-primero; se filtra a <80 (mismo umbral warn/crit
  // que usa toda la Torre) por si la 2ª peor en realidad está bien.
  var probEl=document.getElementById('torreDProblema');
  var recomEl=document.getElementById('torreDRecom');
  if((st==='warn'||st==='crit')&&typeof peoresDimensionesSalud==='function'){
    var peores=peoresDimensionesSalud(r.score.detalle,2).filter(function(d){return d.valor<80;});
    if(peores.length){
      probEl.innerHTML='<div style="margin-top:14px;padding:10px 12px;background:color-mix(in srgb,'+colorVar+' 12%,var(--bg3));border-left:3px solid '+colorVar+';border-radius:6px">'+
        '<div style="font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:'+colorVar+';font-weight:700;margin-bottom:3px">Problema principal</div>'+
        '<div style="font-size:12px;color:var(--tx)">'+peores.map(function(d){return escapeHtml(d.nombre)+' ('+d.valor+'%)';}).join(' y ')+'</div></div>';
      if(typeof recomendacionDimensionSalud==='function'){
        var recomItems=peores.map(function(d){return recomendacionDimensionSalud(d.nombre);}).filter(Boolean);
        if(recomItems.length){
          recomEl.innerHTML='<div style="margin-top:10px"><div style="font-size:10px;text-transform:uppercase;letter-spacing:.05em;color:var(--tx3);font-weight:700;margin-bottom:5px">Qué revisar</div>'+
            '<ul style="margin:0;padding-left:16px;font-size:11.5px;color:var(--tx2);display:flex;flex-direction:column;gap:5px">'+
            recomItems.map(function(t){return '<li>'+escapeHtml(t)+'</li>';}).join('')+
            '</ul></div>';
        }else recomEl.innerHTML='';
      }
    }else{probEl.innerHTML='';recomEl.innerHTML='';}
  }else{probEl.innerHTML='';recomEl.innerHTML='';}
  // Contexto (2026-09-11, mismo pedido): horómetro real del equipo (mismo
  // dato que ya usa toda la app, ver equiposConSaludFlota) y comparación
  // contra el promedio de la flota que HOY tiene score calculado — ambos
  // 100% datos ya existentes, nada nuevo que medir.
  var ctxEl=document.getElementById('torreDContexto');
  var ctxLineas=[];
  if(r.horomActual!=null)ctxLineas.push('Horómetro actual: <b style="color:var(--tx2)">'+fn(r.horomActual)+(r.unidad||'h')+'</b>');
  var todos=Object.values(window._torreDatos||{}).map(function(x){return x.score.valor;}).filter(function(x){return x!=null;});
  if(v!=null&&todos.length>1){
    var promFlota=Math.round(todos.reduce(function(s,x){return s+x;},0)/todos.length*10)/10;
    var difProm=Math.round((v-promFlota)*10)/10;
    ctxLineas.push('Promedio de la flota: <b style="color:var(--tx2)">'+promFlota+'%</b> ('+(difProm>=0?'+':'')+difProm+' pts vs. este equipo)');
  }
  ctxEl.innerHTML=ctxLineas.length?ctxLineas.join('<br>'):'';
  document.getElementById('torreDCta').onclick=function(){
    _torreCerrarDrawer();
    go('buscar');
    setTimeout(function(){var s=document.getElementById('fBuscarEq');if(s){s.value=sigla;renders.buscar();}},50);
  };
  // "Crear OT" (2026-09-11, mismo pedido) — reutiliza el formulario real de
  // Nueva OT Correctivo (ot.js, addOT()) ya existente, solo prellenando el
  // equipo — ningún formulario ni flujo nuevo, mismo camino que si se
  // creara a mano desde Correctivos.
  document.getElementById('torreDOtCta').onclick=function(){
    _torreCerrarDrawer();
    if(typeof addOT==='function')addOT();
    setTimeout(function(){var s=document.getElementById('oEq');if(s)s.value=sigla;},50);
  };
  document.getElementById('torreDrawer').classList.add('on');
  document.getElementById('torreScrim').classList.add('on');
};
window._torreCerrarDrawer=function(){
  var d=document.getElementById('torreDrawer'),s=document.getElementById('torreScrim');
  if(d)d.classList.remove('on');
  if(s)s.classList.remove('on');
};

// Puente window/renders — ver nota en mov.js (primera tanda).
window.renderTorre = renderTorre;
renders.torre = renderTorre;
