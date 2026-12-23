// ═══════════════════════════════════════════════════════════════════════
// MOTOR DE SINCRONIZACIÓN — capa de datos (S.g/S.s) + Supabase
// ═══════════════════════════════════════════════════════════════════════
// Última pieza de la Fase 2 de modularización, y la de mayor riesgo:
// TODO el resto de la app (634 llamadas repartidas en los 39 módulos de
// renders/) depende de que S.g/S.s se comporten exactamente igual que
// antes de este movimiento — cero cambio de lógica, solo de ubicación.
//
// Bloque 100% contiguo en el archivo original (a diferencia de kpi/neu/cfg,
// que estaban dispersos) — se movió tal cual, sin tocar una sola línea de
// código, verificado línea por línea contra el original antes de mover.
//
// Contiene: K (prefijo de localStorage), SB_HEAVY, _sbCache (cache en
// memoria), _sbReady, _sbSingletonUpdatedAt, credenciales por defecto
// (_SB_DEFAULT_URL/_SB_DEFAULT_KEY — también usadas por el login/MFA/
// gestión de usuarios en index.html y por crearUsuarioUI en cfg.js, todas
// referencias cross-script a este mismo const, igual que ya hacían con S
// antes de este movimiento), _sbCfg/_sbOk/_sbHeaders, TABLA_REAL/
// TABLA_SINGLETON (mapeo de cada categoría a su tabla real de Postgres),
// _uuidV4 (usado también por neu.js/cad.js), el paginador de PostgREST
// (_fetchPaginado/_fetchPaginadoSecuencial — esquiva el tope de ~1000
// filas por request), los "_refetch*" (traen el estado fresco de una
// categoría/vencimientos/singleton), el motor de sync propiamente tal
// (_syncTablaGenerica/_syncVencimientos/_syncSingleton + su chequeo de
// edición concurrente _chequearConflicto/_chained), _sbWrite (fallback
// genérico vía la tabla kv, ya casi sin uso), _recorteParaLocal (tope de
// filas guardadas en localStorage para las categorías que crecen sin
// límite — el historial completo siempre vive en Supabase), y finalmente
// el objeto S mismo (S.g/S.s/S.init).
//
// K/SB_HEAVY/_sbCache/_sbOk/_uuidV4/_SB_DEFAULT_URL/_SB_DEFAULT_KEY/
// _TOPE_FILAS_LOCAL siguen siendo referenciados por código que queda en
// index.html (_cargarFallbackLocal, el bootstrap de login/MFA, la
// migración de neuMed, etc.) — funciona igual que cualquier otro módulo
// ya extraído: son const/function de nivel superior, compartidos entre
// TODOS los <script> clásicos de la página (no son módulos ES), así que
// siguen siendo el mismo global sin importar en qué archivo estén.
// ═══════════════════════════════════════════════════════════════════════

const K='smp10_';
// ═══ CLAVES PESADAS EN SUPABASE (ot, reg, hist, mov) ═══
// ARQUITECTURA OFFLINE-FIRST: _sbCache (memoria) + localStorage (offline) + Supabase (nube)
// Todas las claves siguen este patrón — no solo las 4 pesadas anteriores.
const SB_HEAVY=['ot','reg','hist','mov']; // mantenido por compatibilidad
const _sbCache={};  // cache en memoria para TODAS las claves
let _sbReady=false; // true cuando Supabase cargó exitosamente
// updated_at de cada singleton (config, tarifa_hh, metas, etc.) tal como esta pestaña
// lo vio la última vez — usado por _syncSingleton para detectar si alguien más lo
// cambió mientras tanto (un singleton no tiene ids que comparar, solo esta fila).
const _sbSingletonUpdatedAt={};

// Credenciales por defecto — permiten que Vercel conecte sin configuración manual
const _SB_DEFAULT_URL='https://jyhpfwivhwzylkzxrsbt.supabase.co';
const _SB_DEFAULT_KEY='sb_publishable_mI_CTe7yV23tllXXkdp-Aw_2UZCtwbi';
// Site key de Cloudflare Turnstile (CAPTCHA del login, 2026-09-04) — es
// pública a propósito (va incrustada en el HTML que ve cualquiera, es lo
// normal para una site key, distinta de la Secret Key que solo vive en la
// config de Supabase Auth). Vacía por defecto: sin este valor, el widget no
// se dibuja y el login sigue funcionando exactamente igual que antes — nunca
// debe ser un requisito para poder entrar mientras no esté configurada.
const _TURNSTILE_SITE_KEY='0x4AAAAAAEsPYS_djsh49Ajr';
function _sbCfg(){
  try{const c=JSON.parse(localStorage.getItem(K+'cfg'))||{};
    return{url:(c.sbUrl||_SB_DEFAULT_URL).replace(/\/+$/,''),key:c.sbKey||_SB_DEFAULT_KEY};}
  catch{return{url:_SB_DEFAULT_URL,key:_SB_DEFAULT_KEY};}
}
function _sbOk(){const c=_sbCfg();return c.url.startsWith('https://')&&c.key.length>10;}
// ¿Hay una sesión iniciada? Sin token, el navegador usa la clave pública (anon) y la base rechaza TODA escritura (RLS exige usuario autenticado).
// Caso real (Sentry, 23-30 oct 2026): cada carga sin sesión (dispositivo nuevo, navegador limpio, pantalla de login) hacía que S.init() intentara guardar los
// valores por defecto de 5 categorías → 497 avisos «Guardado fallido en Supabase» y un toast «No se pudo guardar en la nube» en el login. Sin sesión, las
// escrituras a la nube se omiten (el dato queda igual en memoria y en localStorage; al iniciar sesión se carga lo que hay en la nube).
function _haySesionNube(){try{return !!localStorage.getItem('smp_access_token');}catch{return false;}}
function _sbHeaders(){
  const c=_sbCfg();
  const userToken=localStorage.getItem('smp_access_token');
  return{'apikey':c.key,'Authorization':'Bearer '+(userToken||c.key),'Content-Type':'application/json'};
}

// Escrituras a Supabase con sesión vigente (2026-10-10, caso real de Sentry 2026-10-08: un celular Android retomó la app con el token
// de acceso vencido y 5 guardados automáticos —metas, meta_disponibilidad, disponibilidad_calculada, avance_data, salud_flota_historico—
// salieron en el mismo milisegundo con 401 / "violates row-level security"; la sesión se renovó ~5 s DESPUÉS y nada reintentó, así que
// quedaron 5 avisos y 5 eventos de error por algo que se arregla solo). Acá se renueva ANTES de enviar si el token vence en <30 s, y si
// igual llega un 401 se renueva una vez y se reintenta una vez. Los upsert (merge-duplicates) y DELETE son idempotentes, así que repetir
// es seguro. Sin token de usuario (clave anónima) no se intenta renovar nada.
function _tokenPorVencer(){
  const t=localStorage.getItem('smp_access_token');
  if(!t)return false;
  try{
    const p=JSON.parse(atob(t.split('.')[1].replace(/-/g,'+').replace(/_/g,'/')));
    return !!p.exp&&p.exp*1000<Date.now()+30000;
  }catch(e){return false;}
}
function _conTokenActual(init){
  const t=localStorage.getItem('smp_access_token');
  if(!t)return init;
  return Object.assign({},init,{headers:Object.assign({},init.headers,{'Authorization':'Bearer '+t})});
}
async function _fetchSb(url,init){
  const puedeRenovar=typeof _sbAuthRefresh==='function';
  if(puedeRenovar&&_tokenPorVencer()){try{await _sbAuthRefresh();}catch(e){}}
  let res=await fetch(url,_conTokenActual(init));
  if(res.status===401&&puedeRenovar&&localStorage.getItem('smp_access_token')){
    let ok=false;try{ok=await _sbAuthRefresh();}catch(e){}
    if(ok)res=await fetch(url,_conTokenActual(init));
  }
  return res;
}

// ═══ AUDITORÍA DE CAMBIOS CAMPO POR CAMPO (2026-10-17) ═══
// Cada guardado de una tabla real compara la foto de antes con la de después (auditoriaDiff, logic.js) y, cuando el guardado llegó a la nube sin error ni conflicto,
// envía una fila por cada cambio a public.auditoria_cambios: quién (lo fija el servidor con la sesión, no el navegador), en qué pestaña, qué tabla y registro, qué campo y de qué
// valor a cuál. La tabla es de solo agregar (nadie puede editar ni borrar filas). El envío va en segundo plano y con cola: si no hay red queda guardado en este navegador
// (smp_audit_cola) y se reintenta; un fallo acá nunca interrumpe el trabajo de la persona. La foto de "antes" es propia (copia profunda, sembrada al cargar cada tabla desde la
// nube) porque S.g() entrega filas por referencia y el valor anterior llegaría ya modificado.
const _AUDIT_COLA_KEY='smp_audit_cola';
let _auditCola=[];
try{_auditCola=JSON.parse(localStorage.getItem(_AUDIT_COLA_KEY)||'[]');if(!Array.isArray(_auditCola))_auditCola=[];}catch(e){_auditCola=[];}
const _auditSnap={};
function _auditClonar(v){try{return JSON.parse(JSON.stringify(v));}catch(e){return null;}}
function _auditSembrar(k){
  try{
    if(!TABLA_REAL[k]||!Array.isArray(_sbCache[k]))return;
    if(typeof AUDIT_EXCLUIR_TABLAS!=='undefined'&&AUDIT_EXCLUIR_TABLAS.indexOf(k)>=0)return;
    const c=_auditClonar(_sbCache[k]);if(c)_auditSnap[k]=c;
  }catch(e){}
}
window._auditSembrar=_auditSembrar;
function _auditPestana(){
  const id=(typeof currentTab!=='undefined'&&currentTab)||'';
  const t=(typeof TABS!=='undefined'?TABS:[]).find(function(x){return x.id===id;});
  const sub=window['_'+id+'Sub']||null;
  return{pestana:t?t.l:(id||null),subpestana:sub};
}
function _auditPersistir(){try{localStorage.setItem(_AUDIT_COLA_KEY,JSON.stringify(_auditCola.slice(-2000)));}catch(e){}}
let _auditTimer=null,_auditEnviando=false;
function _auditProgramarEnvio(ms){
  if(_auditTimer)return;
  _auditTimer=setTimeout(function(){_auditTimer=null;_auditEnviar();},ms||1500);
}
async function _auditEnviar(){
  if(_auditEnviando||!_auditCola.length||!_sbOk()||!localStorage.getItem('smp_access_token'))return;
  _auditEnviando=true;
  try{
    const c=_sbCfg();
    while(_auditCola.length){
      const lote=_auditCola.slice(0,200);
      const res=await _fetchSb(c.url+'/rest/v1/auditoria_cambios',{method:'POST',headers:Object.assign(_sbHeaders(),{'Prefer':'return=minimal'}),body:JSON.stringify(lote)});
      if(!res.ok){
        // 401 / 408 / 429 / 5xx: se reintenta más tarde. Cualquier otro 4xx (p. ej. 403 por rol) no se arregla reintentando: se descarta ese envío para no atascar la cola.
        if(res.status===401||res.status===408||res.status===429||res.status>=500)break;
        console.warn('auditoria_cambios: envío descartado (HTTP '+res.status+')');
      }
      _auditCola=_auditCola.slice(lote.length);
      _auditPersistir();
    }
  }catch(e){/* sin red: queda en la cola */}
  finally{_auditEnviando=false;_auditPersistir();if(_auditCola.length)_auditProgramarEnvio(30000);}
}
window._auditEnviar=_auditEnviar;
function _auditEncolar(regs){
  if(!regs||!regs.length)return;
  _auditCola=_auditCola.concat(regs);
  if(_auditCola.length>5000)_auditCola=_auditCola.slice(-5000);
  _auditPersistir();
  _auditProgramarEnvio();
}
function _auditoriaCambio(k,anterior,nuevo,promesaSync){
  try{
    if(typeof auditoriaDiff!=='function')return;
    const cfg=TABLA_REAL[k];
    const antes=_auditSnap[k]||_auditClonar(anterior)||[];
    const regs=auditoriaDiff(k,cfg,antes,nuevo);
    const snap=_auditClonar(nuevo);if(snap&&!(typeof AUDIT_EXCLUIR_TABLAS!=='undefined'&&AUDIT_EXCLUIR_TABLAS.indexOf(k)>=0))_auditSnap[k]=snap;
    if(!regs.length)return;
    const p=_auditPestana();
    const meta={usuario_nombre:window._userName||null,rol:window._userRole||null,pestana:p.pestana,subpestana:p.subpestana,lote:_uuidV4(),dispositivo:(typeof _getDeviceLabel==='function'?_getDeviceLabel():null)};
    Promise.resolve(promesaSync).then(function(res){
      if(!res||res.ok!==true)return; // no llegó a la nube (conflicto, error o sin conexión): no se registra como cambio hecho
      _auditEncolar(auditoriaFinalizar(regs,cfg,meta));
    }).catch(function(){});
  }catch(e){}
}
// Si quedó algo pendiente de una sesión anterior (sin red, pestaña cerrada), se envía al arrancar.
setTimeout(function(){_auditEnviar();},8000);

// Telemetría de uso (agosto 2026) — un POST directo a PostgREST por cada
// pestaña/sub-pestaña que alguien realmente abre (llamado desde go() y
// comp2Sub/mkpiSub/planiSub/stk2Sub, no en cada carga de página). A
// propósito NO pasa por S.g/S.s: esa vía descarga la tabla completa en
// cada login, que es lo último que quiere un log que solo crece con cada
// clic (ver 20260817050000_crear_tabla_uso_pestanas.sql — se purga solo a
// los 90 días). Fire-and-forget: un fallo acá nunca debe interrumpir la
// navegación real del usuario.
function _logUsoPestana(id){
  try{
    if(!_sbOk())return;
    const c=_sbCfg();
    fetch(c.url+'/rest/v1/uso_pestanas',{method:'POST',headers:_sbHeaders(),
      body:JSON.stringify({pestana:id,usuario:window._userName||'Sistema'})}).catch(function(){});
  }catch(e){}
}
window._logUsoPestana=_logUsoPestana;

// ══════════════════════════════════════════════════════════════════
// FASE B — mapeo de cada clave vieja de kv a su tabla real nueva.
// clave: nombre del campo en el objeto JS que identifica la fila.
//   '_id'  = campo oculto sintético (uuid generado acá, no lo usa el resto del código).
//   otro   = clave natural que YA existe en el objeto (ej. 'sigla', 'id').
// claveDb: nombre real de esa columna en la tabla de Postgres.
// ══════════════════════════════════════════════════════════════════
const TABLA_REAL={
  reg:{tabla:'registros_pm',clave:'_id',claveDb:'id',cols:['equipo','tipoPM','fechaEntrada','horaEntrada','fechaSalida','horaSalida','duracion','duracionH','horomReal','estado','tecnico','obs','estatusEq','lugar','sintoma','nReg','fechaEjec','costo','pmCompleto','queFalto','turno','operador','ubicacion','ast','loto','repuestos','desvioDias','origen']},
  ot:{tabla:'correctivos',clave:'_id',claveDb:'id',cols:['sigla','tipo','fecha','horom','turno','sintoma','sistema','tecnico','codFalla','duracion','estadoOT','operador','solucion','causaRaiz','tipoCausa','categoriaMTTR','clasificacionCosto','estatusEq','ubicacion','componente','criticidad','folioExcel','horaEntrada','fechaEntrada','horaSalida','fechaSalida','fechaIngreso','autorizadoPor','costo','ast','loto','primeraAtencionEn','fotos','motivoDemora','reparacion','origen','modalidadReparacion','plazoComprometido','fechaCierre']},
  mov:{tabla:'movimientos_stock',clave:'_id',claveDb:'id',cols:['equipo','tipo','item','nParte','cant','ant','nuevo','fecha','mes','pm']},
  hist:{tabla:'historial_horometros',clave:'_id',claveDb:'id',cols:['sigla','fecha','horomIni','horomFin','horom','origen','foto']},
  neuMed:{tabla:'neumaticos_mediciones',clave:'_id',claveDb:'id',cols:['neuId','sigla','serie','posicion','fecha','horom','motivo','remExt','remInt','remProm','sensor']},
  pau:{tabla:'pautas',clave:'_id',claveDb:'id',cols:['sigla','hoja','pm','cat','act','hrs','rep','can']},
  stk:{tabla:'stock_filtros',clave:'_id',claveDb:'id',cols:['nParte','descripcion','equipoModelo','stockBodega','consumoMes','proyMes','mesesCubierto','pendiente','comprar','precioUnit','codAlt','estado']},
  lub:{tabla:'lubricantes',clave:'_id',claveDb:'id',cols:['nombre','unidad','stock','consumoMes','proyMes','precio']},
  repuestos:{tabla:'repuestos',clave:'_id',claveDb:'id',cols:['componente','nParte','equipo','stockActual','stockMinimo','leadTime','precioUnit','proveedor']},
  prg:{tabla:'programa',clave:'_id',claveDb:'id',cols:['sigla','tipo','modelo','hrsDia','horomActual','meses']},
  fmeaNpr:{tabla:'fmea_npr',clave:'_id',claveDb:'id',cols:['componente','causa','severidad','ocurrencia','deteccion','usuario']},
  compMayores:{tabla:'componentes_mayores',clave:'_id',claveDb:'id',cols:['sigla','tipo','modelo','comp','horomComp','vidaUtil','costoRef','fechaInst','estado','obs','esOriginal','riesgoNivel','riesgoTip']},
  insp:{tabla:'inspecciones',clave:'_id',claveDb:'id',cols:['equipo','fecha','horometro','visual','niveles','fugas','luces','frenos','neumaticos','obs','inspector']},
  aceite:{tabla:'analisis_aceite',clave:'_id',claveDb:'id',cols:['sigla','equipo','fecha','nMuestra','hrsComp','hrsLub','lubricante','componente','descriptor','hierro','cobre','plomo','aluminio','silicio','cromo','sodio','visc40','visc100','pq','tbn','tan','isoCode','espEst1','espEst2','espEst3','demulsibilidad','estado','comentario']},
  ordenes:{tabla:'ordenes_compra',clave:'_id',claveDb:'id',cols:['componente','nParte','cantidad','costoEstimado','proveedor','fecha','estado','equipo','obs','fechaEntrega']},
  planSem:{tabla:'plan_semanal',clave:'_id',claveDb:'id',cols:['sigla','semana','datos']},
  planSemHist:{tabla:'plan_semanal_historico',clave:'_id',claveDb:'id',cols:['sigla','semana','datos']},
  gantt:{tabla:'gantt',clave:'_id',claveDb:'id',cols:['sigla','actividad','inicio','fin','datos']},
  destrabe:{tabla:'destrabe',clave:'_id',claveDb:'id',cols:['equipo','trabajo','tipo','fechaSol','motivo','accion','responsable','fechaComp','estado','idOrdenCompra']},
  // Compromisos (loop de responsabilidad de Metas & KPIs) — ver
  // 20260831120000_crear_tabla_compromisos.sql y modules/renders/metas.js.
  compromisos:{tabla:'compromisos',clave:'_id',claveDb:'id',cols:['indicadorId','indicadorName','mes','accion','responsable','fechaCompromiso','fechaCreacion','valorBase','higherEsMejor','estado','valorFinal','fechaResolucion']},
  changelog:{tabla:'changelog',clave:'_id',claveDb:'id',cols:['fecha','usuario','accion','detalle']},
  fil:{tabla:'tabla_precios_maestro',clave:'_id',claveDb:'id',cols:['nParte','precio']},
  al:{tabla:'alertas',clave:'_id',claveDb:'id',cols:['sigla','repuestos']},
  // Cache de matches repuesto↔stock ya resueltos (una vez por línea de pauta) — ver
  // descontarStock(). Tabla operacional (cualquier usuario activo puede escribirla),
  // separada de 'pau' porque esta es de solo-admin y el match se resuelve durante
  // el registro normal de un PM, que hace cualquier operador.
  mapaRep:{tabla:'mapeo_repuestos',clave:'_id',claveDb:'id',cols:['pautaId','tipo','refId']},
  // Clave natural: el propio campo ya identifica la fila, tanto en JS como en la tabla.
  eq:{tabla:'equipos',clave:'sigla',claveDb:'sigla',cols:['sigla','tipo','modelo','frecPM','hrsDia','horomActual','fechaHorom','estado','tipoPM','horomProxPM','hrsRestantes','diasParaPM','fechaProxPM','numSerie','anioFab','vin','proveedor','valorCompra','valorHoraAmort','vidaContableH','fechaCompra','garantiaHasta','contrato','unidad','criticidad','inicioOper','pmPendienteManual']},
  // historial (2026-08-21, a pedido del usuario: "no puedo ver el historial
  // del... neumático, de cuándo fue instalado o en qué equipo, o filtrar") —
  // mismo patrón que 'sen' (sensores): lista de eventos {fecha,accion,sigla,
  // posicion,numSensor} armada desde el historial real de montaje del sensor
  // (el mismo CSV trae la serie del neumático en cada fila, así que ya se
  // podía reconstruir sin pedir un archivo nuevo).
  neu:{tabla:'neumaticos',clave:'id',claveDb:'id',cols:['id','sigla','tipo','marca','serie','medida','posicion','numPos','estado','tipoEquipo','vidaUtil','remNuevo','remanente','pctRemanente','alerta','fechaInst','ultimaMedicion','horasAcum','horomActual','horomInstalacion','horasBase','numSensor','obs','historial']},
  informesFalla:{tabla:'informes_falla',clave:'id',claveDb:'id',cols:['id','sigla','tipo','modelo','componente','tipoEvento','descripcion','causaProbable','costoEstimado','horometroActual','generadoPor','fecha','fechaCreacion','fotos']},
  // Histórico real de órdenes de compra (jun-2022 a jun-2026). Solo lectura: nada en la
  // app llama S.s('ocHist', ...), así que nunca dispara el sync genérico (upsert/delete)
  // sobre esta tabla — evita que un guardado accidental borre datos financieros reales.
  ocHist:{tabla:'ordenes_compra_historico',clave:'_id',claveDb:'id',cols:['pedido','fecha','sigla','detalle','oc','cant','precioUnit','costo','rut','proveedor','tipo']},
  comprasDetalle:{tabla:'compras_detalle',clave:'_id',claveDb:'id',cols:['pedido','fecha','sigla','detalle','oc','cant','precioUnit','costo','rut','proveedor','tipo','estado','tiempoRespuesta','fechaEstado','comprador','descripcionPedido']},
  // Historial de correctivos 2022-2025 (previo a este sistema), cargado desde Excel
  // (ver conversación 2026-08-15). Mismo patrón de solo lectura que 'ocHist': nada en
  // la app llama S.s('otHist', ...) — alimenta el cálculo de probabilidad de falla en
  // Predictivo (probabilidadFallaDesdeEventos, logic.js) con más muestra histórica.
  otHist:{tabla:'correctivos_historico',clave:'id',claveDb:'id',cols:['id','sigla','siglaOriginal','fecha','horometro','sistema','descripcion','tipoInt','fuente','observacion','estadoOT','responsable','claseOT','horasHH']},
  // Reportabilidad diaria del cliente (2026-10-11): estatus OP/FS de cada equipo por día. Clave natural fecha+sigla (índice único); ver reportabilidadFusionar (logic.js).
  // Backlog de pautas (2026-10-14): tareas que quedan pendientes al hacer un PM, con su cierre; alimenta la sección V del informe de gestión (informeBacklogPM, logic.js).
  backlogPM:{tabla:'backlog_pm',clave:'_id',claveDb:'id',cols:['sigla','fecha','horomBacklog','tarea','sistema','conInsumo','fechaCierre','observacion']},
  // Tareas de gestión (2026-10-29, paso 3): lo que las reglas obligan a hacer (pedir ya, falla repetida, hallazgo de PM), con responsable y fecha límite; ver tareaEstado (logic.js).
  siniestros:{tabla:'siniestros',clave:'_id',claveDb:'id',cols:['sigla','fecha','hora','lugar','faena','tipo','relato','lesionados','conductor','terceroInvolucrado','terceroDatos','constancia','responsableAviso','estado','fechaInformado','fechaCierre','resultado','montoIndemnizado','documentos','observaciones','usuario']},
  // Análisis FODA (2026-11-08): ítems y estrategias cruzadas. 'ref' es el id estable que usan las estrategias (ver fodaCodigos en logic.js). Solo un administrador escribe (RLS).
  fodaItems:{tabla:'foda_items',clave:'_id',claveDb:'id',cols:['ref','tipo','texto','puntaje','origen','usuario']},
  fodaEstrategias:{tabla:'foda_estrategias',clave:'_id',claveDb:'id',cols:['ref','refA','refB','cruce','texto','responsable','fechaCompromiso','estado','observaciones','usuario']},
  // Entrenamientos del MOM (2026-11-09): matriz RACI del proceso (una fila por actividad × rol) y plan de entrenamientos. Solo un administrador escribe (RLS).
  momRaci:{tabla:'mom_raci',clave:'_id',claveDb:'id',cols:['actividad','actOrden','rol','rolOrden','audienciaRol','letra','usuario']},
  // Cambios de elementos de desgaste, GETS (2026-11-10): cuchillas, puntas, entredientes… La fecha es el eje confiable; el horómetro de las planillas viene marcado cuando es dudoso.
  // Tiempo por tarea de las pautas (2026-11-18): minutos de trabajo por persona de cada tarea, para saber cuánto debería durar cada PM. Solo un administrador escribe (RLS).
  pautasTiempos:{tabla:'pautas_tiempos',clave:'_id',claveDb:'id',cols:['sigla','modelo','hoja','orden','seccion','act','topeHoras','unidad','minutos','insumos','fuente']},
  getsCambios:{tabla:'gets_cambios',clave:'_id',claveDb:'id',cols:['sigla','siglaOriginal','fecha','horometro','horometroDudoso','responsable','descripcion','pieza','nParte','cantidad','observaciones','fuente','usuario']},
  momEntren:{tabla:'mom_entrenamientos',clave:'_id',claveDb:'id',cols:['tema','audiencia','roles','fechaPlan','fechaReal','instructor','duracionH','asistentesPlan','asistentesReal','estado','observaciones','usuario']},
  neuTras:{tabla:'neumaticos_traslados',clave:'_id',claveDb:'id',cols:['neuId','serie','fecha','donante','posicionDonante','horomDonante','receptor','posicionReceptor','horomReceptor','causal','detalle','autorizadoPor','usuario']},
  neuRec:{tabla:'neumaticos_recauchajes',clave:'_id',claveDb:'id',cols:['neuId','serie','sigla','marca','medida','numRecauchaje','fechaEnvio','guiaDespacho','proveedor','huellaSalida','huellaEntrada','estado','codigoRechazo','fechaRetorno','costo','observaciones','usuario']},
  // Nombres con que el chat de WhatsApp llama a los equipos (CE-85 → CN-9503). Editable desde el importador del chat; lo usa chatWhatsAppSigla.
  alias:{tabla:'equipos_alias',clave:'_id',claveDb:'id',cols:['alias','sigla','nota']},
  consLub:{tabla:'consumo_lubricantes',clave:'_id',claveDb:'id',cols:['fecha','sigla','lubricante','cantidad','unidad','fuente']},
  reprogramaciones:{tabla:'reprogramaciones_pm',clave:'_id',claveDb:'id',cols:['sigla','tipoPM','hito','anio','semanaOrigen','semanaDestino','fechaOrigen','fechaDestino','motivo','detalle','estado','usuario']},
  tareas:{tabla:'tareas_gestion',clave:'_id',claveDb:'id',cols:['clave','origen','sigla','titulo','detalle','responsable','fechaLimite','estado','fechaCierre','referencia','observacion','usuario']},
  // Presencia de cada equipo en la faena (desde/hasta), de solo lectura: la carga es por SQL (ver flotaEquiposPeriodo en logic.js).
  presencia:{tabla:'flota_presencia',clave:'sigla',claveDb:'sigla',cols:['sigla','siglaOriginal','desde','hasta','motivo','confirmado','fuente','tipo','modelo']},
  reportab:{tabla:'reportabilidad_diaria',clave:'_id',claveDb:'id',cols:['fecha','sigla','turno','siglaCliente','estatus','ubicacion','detalle','fechaDetencion','proyeccion','ordenCompra','observacion','mantenedor','fuente']},
  // Stock de insumos (2026-10-26): catálogo + kardex de bodega (EPP, librería, limpieza, desgaste, baterías…). El saldo no se guarda: se calcula de los movimientos (ver insumosResumen, logic.js).
  ins:{tabla:'insumos',clave:'_id',claveDb:'id',cols:['codigo','descripcion','categoria','unidad','stockCritico','ubicacion','precioUnit','observacion','activo','origen','origenId']},
  insMov:{tabla:'insumos_movimientos',clave:'_id',claveDb:'id',cols:['insumoId','fecha','tipo','cantidad','documento','referencia','destino','precioUnit','observacion','usuario']},
  progDia:{tabla:'programacion_diaria',clave:'_id',claveDb:'id',cols:['fecha','turno','orden','nombre','cargo','responsable','bloques']},
  // Sensor de neumático como entidad propia (2026-07) — antes 'numSensor' era solo
  // un campo de texto dentro de 'neu', sin vida propia: si el sensor físico se
  // reutilizaba en OTRO neumático (no el mismo par rueda+sensor de siempre), no
  // había forma de seguirle la pista por separado. 'neuSerie' enlaza al
  // neumático actual por N° de serie (igual que neuMed ya hace con las mediciones).
  // horomInstalacion/horasAcum (2026-08-21, a pedido del usuario: "tendré su hora
  // de uso, en qué equipo estuvo y en qué posiciones"): mismo patrón que 'neu' —
  // horomInstalacion es el horómetro del equipo al montar el sensor actual;
  // horasAcum es el total de horas de uso acumuladas SUMANDO todos los montajes
  // anteriores (se congela cada vez que se desmonta, ver _horasMontajeSensor en
  // neu.js). Antes el sensor solo tenía 'historial' con fechas — no había forma
  // de saber cuántas horas trabajó, solo cuándo se movió.
  sen:{tabla:'sensores_neumaticos',clave:'_id',claveDb:'id',cols:['numSensor','marca','sigla','posicion','neuSerie','estado','fechaInst','obs','historial','horomInstalacion','horasAcum']},
  // Tren de rodaje (cadena) de bulldozers — una fila por lado+componente (eslabón,
  // buje, zapata, sprocket, rueda guía, rodillo superior/inferior), mismo patrón que
  // 'neu' pero sin criterio fijo por marca: cada equipo/proveedor trae su propio
  // valor nuevo y límite de desgaste (dato de la hoja técnica del fabricante), así
  // que quedan como campos editables en vez de una tabla de constantes como
  // NEU_CRITERIOS.
  cad:{tabla:'tren_rodaje',clave:'id',claveDb:'id',cols:['id','sigla','lado','componente','valorNuevo','limiteDesgaste','valorActual','pctRemanente','fechaInst','ultimaMedicion','horomInstalacion','estado','obs']},
  cadMed:{tabla:'tren_rodaje_mediciones',clave:'_id',claveDb:'id',cols:['sigla','lado','componente','fecha','horom','valorMedido','obs']},
  // Historial de componentes mayores (2026-08) — a diferencia de 'compMayores'
  // (que guarda solo la instalación ACTUAL, una fila por sigla+componente),
  // acá queda CADA reemplazo real como su propia fila. Sin esto no se puede
  // responder "cada cuántas horas se cambia el asiento" — compMayores pisa el
  // dato anterior cada vez que se actualiza a la instalación más reciente.
  compHist:{tabla:'historial_componentes',clave:'id',claveDb:'id',cols:['id','sigla','comp','fechaInst','horomInstalacion','fuente','obs','posibleCausa','origen','estadoPieza']},
  // Historial de cambios de neumático por POSICIÓN (no por serie — el archivo
  // de neumáticos retirados en 'neu', pensado para esto, nunca se usó en los
  // datos reales, ver comentario en modules/renders/neu.js:_neuResumenVida).
  neuHist:{tabla:'historial_neumaticos',clave:'id',claveDb:'id',cols:['id','sigla','posicion','fecha','horom','fuente','obs']},
  // Papelera (soft-delete con recuperación) — cada fila es una copia completa de
  // un registro eliminado de OTRA categoría, guardada acá antes de borrarlo de
  // verdad. Ver _moverAPapelera/_restaurarDePapelera/_purgarPapeleraVieja (index.html).
  papelera:{tabla:'papelera',clave:'_id',claveDb:'id',cols:['categoria','fila','fechaEliminacion','eliminadoPor']},
  // Rendimiento teórico por MODELO de equipo (2026-09-25, pedido real del
  // usuario: cruzar horas de detención real contra m³ que ese equipo habría
  // producido, para cuantificar el costo real de la detención en el mismo
  // lenguaje del contrato con Centinela, pagado por m3). Clave natural
  // 'modelo' porque el rendimiento teórico es del MODELO, no de cada unidad
  // individual (todos los WA900-8R rinden igual en teoría). 'parametros' es
  // JSONB flexible porque cada tipo de equipo necesita campos distintos
  // (cargador: q/lf/e/cm: camión: q/lf/e/d/v1/v2/t1/t2; motoniveladora:
  // le/v/fe/e/n/t; etc.) — forzarlos a columnas fijas rígidas no sirve para
  // 5 fórmulas distintas. 'fuente' documenta de dónde salió cada valor
  // (ficha técnica real vs. medido en terreno) para que nunca se confunda
  // un dato real con uno inventado.
  rendModelos:{tabla:'rendimiento_modelos',clave:'modelo',claveDb:'modelo',cols:['modelo','tipo','parametros','fuente']},
  prodTurno:{tabla:'produccion_turno',clave:'id',claveDb:'id',cols:['id','fecha','turno','supervisor','contrato','franjaDescarga','moduloDescarga','distanciaModulos','observacionesDistancia','totalToneladas','rendimientoTransporteTonHr','totalVueltas','observaciones','registradoPor','fuente','grupoTurno','tiempoMedioCicloMin','totalHorasCaex','rendimientoCaexVueltasHr','vueltasCF','totalTonCF','totalHorasCF','rendimientoCFTonHr','rendimientoCFCargasHr','vueltasAljibe','primerCargado','ultimoCargado','disponibilidadEquipos','bitacora']},
  prodTurnoEq:{tabla:'produccion_turno_equipos',clave:'id',claveDb:'id',cols:['id','turnoId','sigla','siglaOCR','categoria','equipoNombreOCR','horometroInicial','horometroFinal','totalHoras','estadoTexto','vueltas','rendimientoVueltasHr','tiempoCicloMin','operador','tonVuelta','tonHr','totalTon','postura','areaTrabajo','tonAsociadoPerdida','horaInicio','horaFin']}
};
// Singletons: una sola fila fija por tabla (id boolean primary key default true).
const TABLA_SINGLETON={
  cfg:{tabla:'configuracion',modo:'objeto',cols:['tcoCapitalFuente','empresa','faena','meta','pass','sbUrl','sbKey','sbAuto','neuTargetHrs','neuProyMes','alertaEmails','presupuestoMensual','margenPorTon','costoHoraDetUSD','costoHoraDetModelos','tasaUSD','duracionPMHoras','arriendoVsCompra','alertaWhatsApp','whatsappRemitentesPermitidos','correoRemitentesPermitidos','momTareas']},
  hh:{tabla:'tarifa_hh',modo:'valor'},
  dispMeta:{tabla:'meta_disponibilidad',modo:'valor'},
  metas:{tabla:'metas',modo:'datos'},
  dispCalc:{tabla:'disponibilidad_calculada',modo:'datos'},
  avanceData:{tabla:'avance_data',modo:'datos'},
  saludFlotaHist:{tabla:'salud_flota_historico',modo:'datos'}
};

function _uuidV4(){
  if(window.crypto&&crypto.randomUUID)return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g,function(ch){var r=Math.random()*16|0,v=ch==='x'?r:(r&0x3|0x8);return v.toString(16);});
}

// Reintenta una carga async hasta 3 veces (con espera corta entre intentos) antes de
// rendirse — bug real encontrado: con ~31 categorías cargando en paralelo al arrancar,
// un solo intento que falla (blip de red, timeout transitorio) dejaba la categoría
// entera SIN refrescar, silenciosamente, para toda la sesión (ver _sbLoadHeavy).
async function _conReintento(fn,intentos){
  intentos=intentos||3;
  for(let i=0;i<intentos;i++){
    const r=await fn();
    if(r!==null)return r;
    if(i<intentos-1)await new Promise(function(res){setTimeout(res,300*(i+1));});
  }
  return null;
}

// Trae TODAS las filas de una URL base de PostgREST, paginando de a PASO filas.
// Bug real encontrado: Supabase impone un tope de filas por request ("Max Rows" en
// Settings > API, ronda los ~1000-1060 en este proyecto) que el propio PostgREST
// aplica SIEMPRE, sin importar qué tan grande sea el "limit" que mandemos nosotros
// — no da error, simplemente devuelve las primeras N filas y corta el resto en
// silencio. Con order=created_at.asc, eso significa que las filas MÁS RECIENTES
// (justo las que se acaban de cargar/importar) son las que se pierden. Encontrado
// con datos reales: los neumáticos CCK0099T7B y ZCP0206S3A (posiciones 1038-1053 y
// 1343-1366 en orden de creación, de 1830 filas totales en neumaticos_mediciones)
// quedaban afuera de cualquier request de una sola página, mostrando "0d/24.266h"
// en vez de su historial real — y esto solo iba a empeorar a medida que la tabla
// siguiera creciendo. Pedir de a PASO filas (bien por debajo del tope real) y seguir
// pidiendo la página siguiente hasta que venga una página incompleta esquiva el
// tope sin depender de conocer su valor exacto.
// IMPORTANTE: el order= que traiga urlBase tiene que ser ÚNICO (sin empates) o esta
// paginación por offset/limit deja de ser confiable — encontrado con datos reales:
// 1.053 filas de neumaticos_mediciones comparten el MISMO created_at (la migración
// masiva inicial insertó todo en un solo instante), así que "order=created_at.asc"
// solo no alcanza para ordenar de forma estable entre consultas separadas — Postgres
// puede devolver esos empates en distinto orden relativo cada vez, así que una fila
// puede quedar del lado equivocado del corte de página en una carga sí y en la
// siguiente no (el mismo neumático se veía bien en una recarga y mal en la próxima).
// Por eso cada llamador agrega ",id.asc" (o su equivalente único) al order.
const _PASO_PAGINA=500;
// Carga liviana (2026-11-11, a partir de la prueba de carga con 100 usuarios): antes cada ingreso disparaba ~180 peticiones a la vez y, si la base se
// saturaba y una página fallaba, la tabla entera se volvía a bajar página por página — más carga justo cuando la base ya no daba abasto (en la prueba,
// 300 ingresos juntos generaron 36.728 de esos reintentos y 262 de 280 usuarios quedaron con datos viejos).
// Ahora: (1) como máximo _MAX_PETICIONES_CARGA lecturas de carga en vuelo en todo el navegador; (2) cada página se reintenta 3 veces con espera creciente
// y algo de azar (para que 100 navegadores no vuelvan a golpear a la vez); (3) si la base responde error de servidor o no responde tras eso, se devuelve null
// (la categoría queda sin refrescar y _conReintento decide) en vez de recargar todo de nuevo.
const _MAX_PETICIONES_CARGA=8;
let _cargaActivas=0;
const _cargaCola=[];
function _conCupoDeCarga(fn){
  return new Promise(function(res,rej){
    const correr=function(){
      _cargaActivas++;
      Promise.resolve().then(fn).then(res,rej).then(function(){
        _cargaActivas--;
        const sig=_cargaCola.shift();
        if(sig)sig();
      });
    };
    if(_cargaActivas<_MAX_PETICIONES_CARGA)correr();else _cargaCola.push(correr);
  });
}
const _ESPERA_REINTENTO_MS=400;
// Pide una página. Devuelve {ok,status,filas,cr}; null si la base está saturada o sin red tras 3 intentos (errores 5xx, 429 y de red). Un error de pedido
// (400, 401, 404…) no se reintenta: se devuelve tal cual para que el llamador decida.
async function _pedirPagina(url,headers,intentos){
  const n=intentos||3;
  for(let i=0;i<n;i++){
    let r=null;
    try{
      r=await _conCupoDeCarga(async function(){
        const rp=await fetch(url,{headers:headers});
        const out={ok:rp.ok,status:rp.status,filas:null,cr:null};
        if(rp.ok){
          out.cr=(rp.headers&&rp.headers.get&&rp.headers.get('content-range'))||'';
          try{out.filas=await rp.json();}catch(e){out.filas=null;}
        }
        return out;
      });
    }catch(e){r=null;}
    if(r&&r.ok)return r;
    if(r&&r.status<500&&r.status!==429)return r;
    if(i<n-1)await new Promise(function(res){setTimeout(res,_ESPERA_REINTENTO_MS*Math.pow(2,i)+Math.floor(Math.random()*_ESPERA_REINTENTO_MS));});
  }
  return null;
}
// Fallback secuencial (el original): una página tras otra, esperando cada una antes de pedir la siguiente. Se usa solo si el camino rápido de abajo no puede
// determinar el total de filas de antemano (ej. el header Content-Range no vino en la respuesta).
async function _fetchPaginadoSecuencial(urlBase,intentos){
  let todas=[],desde=0;
  while(true){
    const sep=urlBase.includes('?')?'&':'?';
    const rt=await _pedirPagina(`${urlBase}${sep}offset=${desde}&limit=${_PASO_PAGINA}`,_sbHeaders(),intentos);
    if(!rt||!rt.ok)return null;
    const filas=rt.filas;
    if(!Array.isArray(filas))return null;
    todas=todas.concat(filas);
    if(filas.length<_PASO_PAGINA)break;
    desde+=_PASO_PAGINA;
    if(desde>2000000)break; // salvavidas contra loop infinito
  }
  return todas;
}
// Trae TODAS las filas de una tabla, paginando de a _PASO_PAGINA (el límite real de PostgREST — subirlo de golpe reintroduce el truncado silencioso que
// motivó la paginación). La primera página pide el conteo exacto (header Prefer: count=exact -> Content-Range: "0-499/3372") para saber cuántas páginas
// hacen falta y pedir las demás en paralelo (con el tope de _MAX_PETICIONES_CARGA en vuelo, ver arriba).
async function _fetchPaginado(urlBase,intentos){
  const sep=urlBase.includes('?')?'&':'?';
  try{
    const r0=await _pedirPagina(`${urlBase}${sep}offset=0&limit=${_PASO_PAGINA}`,Object.assign({},_sbHeaders(),{'Prefer':'count=exact'}),intentos);
    if(!r0)return null; // base saturada o sin red: no se multiplica la carga con una recarga secuencial
    if(!r0.ok)return _fetchPaginadoSecuencial(urlBase,intentos);
    const filas0=r0.filas;
    if(!Array.isArray(filas0))return _fetchPaginadoSecuencial(urlBase,intentos);
    if(filas0.length<_PASO_PAGINA)return filas0; // cupo entero en la primera página
    const total=parseInt(String(r0.cr||'').split('/')[1],10); // "0-499/3372"
    if(!total||isNaN(total))return _fetchPaginadoSecuencial(urlBase,intentos); // sin conteo -> no se puede paralelizar seguro
    const totalPaginas=Math.ceil(total/_PASO_PAGINA);
    if(totalPaginas<=1)return filas0;
    const pedidos=[];
    for(let p=1;p<totalPaginas;p++){
      pedidos.push(_pedirPagina(`${urlBase}${sep}offset=${p*_PASO_PAGINA}&limit=${_PASO_PAGINA}`,_sbHeaders(),intentos));
    }
    const resto=await Promise.all(pedidos);
    if(resto.some(function(x){return !x;}))return null; // alguna página no se pudo traer tras los reintentos
    let todas=filas0.slice();
    for(const rt of resto){
      if(!rt.ok||!Array.isArray(rt.filas))return _fetchPaginadoSecuencial(urlBase,intentos);
      todas=todas.concat(rt.filas);
    }
    return todas;
  }catch(e){
    return _fetchPaginadoSecuencial(urlBase,intentos);
  }
}

// ── Carga incremental (2026-11-11) ──
// Al entrar, la app bajaba TODAS las tablas (~460 peticiones, ~18 MB) aunque casi nada hubiera cambiado desde la visita anterior; con 100 personas entrando a la
// vez la base se saturaba. Ahora, para las tablas de más de _INC_MIN_FILAS filas, el navegador guarda una copia (IndexedDB) y en la visita siguiente pide solo
// lo modificado desde entonces (updated_at > lo último visto, con 30 s de margen para transacciones que cierran tarde) y lo mezcla con la copia. Salvaguardas — ante cualquier duda se cae a la
// carga completa de siempre, nunca a datos a medias:
//  · la copia es de la misma persona (sub del token), de la misma versión de columnas y tiene menos de _INC_MAX_EDAD_MS (el resto de borrados ajenos se corrige
//    con la recarga completa periódica);
//  · tras mezclar, el total de filas tiene que coincidir con el conteo exacto del servidor (detecta borrados y filas perdidas); si no, se recarga completo;
//  · si la tabla no tiene updated_at (migración 20261111120000 sin aplicar) o el servidor está saturado, no se usa y listo;
//  · al cerrar sesión la copia se borra.
const _INC_MIN_FILAS=500;
const _INC_MAX_EDAD_MS=12*3600*1000;
const _INC_MARGEN_MS=30*1000;
const _INC_VERSION=1;
// Solo las tablas grandes (las que tienen índice y updated_at por la migración 20261111120000): las chicas se bajan enteras en una petición y no vale la pena.
const _INC_TABLAS=new Set(['historial_horometros','reportabilidad_diaria','compras_detalle','ordenes_compra_historico','correctivos_historico','neumaticos_mediciones','movimientos_stock','correctivos','registros_pm','pautas','componentes_mayores']);
let _incSinSoporteHasta=0;
let _cacheTablas=null; // implementación de almacenamiento (IndexedDB por defecto; los tests inyectan una en memoria)
function _cacheTablasImpl(){
  if(_cacheTablas)return _cacheTablas;
  if(typeof indexedDB==='undefined')return null;
  const abrir=function(){return new Promise(function(res,rej){const r=indexedDB.open('smpCacheTablas',1);r.onupgradeneeded=function(){r.result.createObjectStore('tablas');};r.onsuccess=function(){res(r.result);};r.onerror=function(){rej(r.error);};});};
  _cacheTablas={
    get:function(k){return abrir().then(function(db){return new Promise(function(res,rej){const q=db.transaction('tablas','readonly').objectStore('tablas').get(k);q.onsuccess=function(){res(q.result||null);};q.onerror=function(){rej(q.error);};});});},
    set:function(k,v){return abrir().then(function(db){return new Promise(function(res,rej){const tx=db.transaction('tablas','readwrite');tx.objectStore('tablas').put(v,k);tx.oncomplete=function(){res();};tx.onerror=function(){rej(tx.error);};});});},
    clear:function(){return new Promise(function(res){try{const r=indexedDB.deleteDatabase('smpCacheTablas');r.onsuccess=r.onerror=r.onblocked=function(){res();};}catch(e){res();}});}
  };
  return _cacheTablas;
}
function _cacheTablasUsar(impl){_cacheTablas=impl;_incSinSoporteHasta=0;}
async function _cacheTablasLimpiar(){try{const c=_cacheTablasImpl();if(c)await c.clear();}catch(e){}}
function _incUid(){
  try{const t=localStorage.getItem('smp_access_token')||'';const b=t.split('.')[1];if(!b)return '';return String(JSON.parse(atob(b.replace(/-/g,'+').replace(/_/g,'/'))).sub||'');}catch(e){return '';}
}
function _incColsSel(cfg){return (cfg.clave==='_id'?['id']:[]).concat(cfg.cols).join(',');}
function _incVersionCols(cfg){return _INC_VERSION+':'+_incColsSel(cfg);}
function _incMaxUpd(filas,previo){let m=previo||'';for(const f of filas){const u=f&&f.updated_at;if(u&&u>m)m=u;}return m;}
// Mezcla lo modificado con la copia: las filas con la misma clave reemplazan a las guardadas (conservan su lugar) y las nuevas van al final.
function _incMezclar(copia,delta,claveDb){
  const pos=new Map();
  const out=copia.slice();
  out.forEach(function(f,i){pos.set(f[claveDb],i);});
  for(const f of delta){
    const k=f[claveDb];
    if(pos.has(k))out[pos.get(k)]=f;
    else{pos.set(k,out.length);out.push(f);}
  }
  return out;
}
function _incAObjetos(cfg,filas){
  return filas.map(function(f){
    const obj={};
    cfg.cols.forEach(function(col){obj[col]=f[col];});
    if(cfg.clave==='_id')obj._id=f.id;else obj[cfg.clave]=f[cfg.claveDb];
    return obj;
  });
}
// Devuelve las filas de la categoría k (ya como objetos de la app) o null si hay que usar la carga completa de siempre.
async function _refetchTablaIncremental(k){
  if(Date.now()<_incSinSoporteHasta)return null;
  const cfg=TABLA_REAL[k];
  const store=_cacheTablasImpl();
  if(!cfg||!store||!_INC_TABLAS.has(cfg.tabla)||!_sbOk())return null;
  const uid=_incUid();
  if(!uid)return null;
  const c=_sbCfg();
  const sel=_incColsSel(cfg)+',updated_at';
  const orden=`order=created_at.asc,${cfg.claveDb}.asc`;
  let copia=null;
  try{copia=await store.get(k);}catch(e){copia=null;}
  const vigente=copia&&copia.uid===uid&&copia.v===_incVersionCols(cfg)&&Array.isArray(copia.rows)&&copia.rows.length>=_INC_MIN_FILAS&&copia.maxUpd&&(Date.now()-copia.fullAt)<_INC_MAX_EDAD_MS;
  if(!vigente){
    // Sin copia válida: carga completa (con updated_at) y se guarda la copia. Si la tabla es chica no vale la pena: la vía de siempre.
    const filas=await _fetchPaginado(`${c.url}/rest/v1/${cfg.tabla}?select=${sel}&${orden}`);
    if(!filas){_incSinSoporteHasta=Date.now()+10*60*1000;return null;}   // sin updated_at (400) o base saturada: no se insiste por un rato
    if(filas.length>=_INC_MIN_FILAS&&filas.every(function(f){return f&&f.updated_at;})){
      try{await store.set(k,{uid:uid,v:_incVersionCols(cfg),rows:filas,maxUpd:_incMaxUpd(filas,''),fullAt:Date.now()});}catch(e){}
    }
    return _incAObjetos(cfg,filas);
  }
  // Copia vigente: solo lo modificado desde la última visita (con margen) + chequeo del total.
  const desde=new Date(Date.parse(copia.maxUpd)-_INC_MARGEN_MS).toISOString();
  const delta=await _fetchPaginado(`${c.url}/rest/v1/${cfg.tabla}?select=${sel}&updated_at=gt.${encodeURIComponent(desde)}&order=updated_at.asc,${cfg.claveDb}.asc`);
  if(!delta)return null;
  const mezcla=_incMezclar(copia.rows,delta,cfg.claveDb);
  const rc=await _pedirPagina(`${c.url}/rest/v1/${cfg.tabla}?select=${cfg.claveDb}&offset=0&limit=1`,Object.assign({},_sbHeaders(),{'Prefer':'count=exact'}));
  const total=rc&&rc.ok?parseInt(String(rc.cr||'').split('/')[1],10):NaN;
  if(!total||isNaN(total)||total!==mezcla.length){
    // el total no cuadra (borrados, filas que no llegaron): se descarta la copia y se baja completo
    try{await store.set(k,null);}catch(e){}
    return null;
  }
  try{await store.set(k,{uid:uid,v:copia.v,rows:mezcla,maxUpd:_incMaxUpd(delta,copia.maxUpd),fullAt:copia.fullAt});}catch(e){}
  return _incAObjetos(cfg,mezcla);
}
// Carga inicial de una categoría: incremental si se puede; si no, la carga completa de siempre.
async function _cargarTablaInicial(k){
  try{const inc=await _refetchTablaIncremental(k);if(inc)return inc;}catch(e){}
  return _refetchTablaReal(k);
}

// Trae el estado actual y completo de UNA categoría de TABLA_REAL desde Supabase.
// Reusado por la carga inicial (_sbLoadHeavy) y por el chequeo de conflicto de
// _syncTablaGenerica (ver más abajo) — mismo shape de fila en ambos casos.
async function _refetchTablaReal(k){
  return _conReintento(function(){return _refetchTablaRealUnIntento(k);});
}
async function _refetchTablaRealUnIntento(k){
  if(!_sbOk())return null;
  const cfg=TABLA_REAL[k];
  if(!cfg)return null;
  try{
    const c=_sbCfg();
    const cols=(cfg.clave==='_id'?['id']:[]).concat(cfg.cols).join(',');
    const filas=await _fetchPaginado(`${c.url}/rest/v1/${cfg.tabla}?select=${cols}&order=created_at.asc,${cfg.claveDb}.asc`);
    if(!filas)return null;
    return filas.map(function(f){
      const obj={};
      cfg.cols.forEach(function(col){obj[col]=f[col];});
      if(cfg.clave==='_id')obj._id=f.id;else obj[cfg.clave]=f[cfg.claveDb];
      return obj;
    });
  }catch(e){return null;}
}

// Trae el objeto anidado sigla->vencTipo->{...} completo desde Supabase. Reusado por
// la carga inicial y por el chequeo de conflicto de _syncVencimientos.
async function _refetchVencimientos(){
  return _conReintento(_refetchVencimientosUnIntento);
}
async function _refetchVencimientosUnIntento(){
  if(!_sbOk())return null;
  try{
    const c=_sbCfg();
    const filas=await _fetchPaginado(`${c.url}/rest/v1/vencimientos?select=sigla,vencTipo,obs,ultima,proxima,periodicidadMeses&order=sigla.asc,vencTipo.asc`);
    if(!filas)return null;
    const obj={};
    filas.forEach(function(f){
      if(!obj[f.sigla])obj[f.sigla]={};
      obj[f.sigla][f.vencTipo]={obs:f.obs,ultima:f.ultima,proxima:f.proxima,periodicidadMeses:f.periodicidadMeses};
    });
    return obj;
  }catch(e){return null;}
}

// Trae el valor actual de UN singleton (config, tarifa_hh, metas, etc.) más su
// updated_at — este último es lo que usa el chequeo de conflicto de _syncSingleton,
// ya que un singleton siempre tiene una sola fila (no hay ids que comparar).
async function _refetchSingleton(k){
  return _conReintento(function(){return _refetchSingletonUnIntento(k);});
}
async function _refetchSingletonUnIntento(k){
  if(!_sbOk())return null;
  const cfgS=TABLA_SINGLETON[k];
  if(!cfgS)return null;
  try{
    const c=_sbCfg();
    const rs=await fetch(`${c.url}/rest/v1/${cfgS.tabla}?select=*&limit=1`,{headers:_sbHeaders()});
    if(!rs.ok)return null;
    const filas=await rs.json();
    if(!Array.isArray(filas)||!filas.length)return null;
    const f=filas[0];
    let valor;
    if(cfgS.modo==='objeto'){valor={};cfgS.cols.forEach(function(col){valor[col]=f[col];});}
    else if(cfgS.modo==='valor')valor=f.valor;
    else valor=f.datos;
    return{valor:valor,updatedAt:f.updated_at||null};
  }catch(e){return null;}
}

// Carga TODAS las claves desde Supabase al arrancar
window._sbLoadHeavy=async function(){
  if(!_sbOk())return false;
  try{
    const c=_sbCfg();
    // 1. kv: todavía sostiene las claves internas (banderas de migración, etc.)
    const r=await fetch(`${c.url}/rest/v1/kv?select=key,value&limit=200`,{headers:_sbHeaders()});
    if(!r.ok)return false;
    const rows=await r.json();
    if(!Array.isArray(rows))return false;
    rows.forEach(row=>{try{_sbCache[row.key]=row.value;}catch{}});
    _sbReady=true;

    // 2-4. Tablas reales, vencimientos y singletons: todo en paralelo (no en serie),
    // para no sumar segundos de espera al arranque por cada tabla nueva.
    const tareas=[];
    // Categorías que, pese a los 3 reintentos de _conReintento, no lograron traer datos
    // frescos — en ese caso _sbCache[kk] queda con lo que haya quedado del paso 1 (kv),
    // que para categorías ya migradas a tabla real puede ser una foto vieja congelada
    // (bug real encontrado: kv.neuMed tenía 1053 filas viejas contra 1830 reales en
    // neumaticos_mediciones — sin este aviso, la app mostraba esa foto vieja sin ningún
    // indicio de que el refresco había fallado).
    const _categoriasSinRefrescar=[];

    for(const k in TABLA_REAL){
      tareas.push((async function(kk){
        try{
          const filas=await _cargarTablaInicial(kk);
          if(filas){_sbCache[kk]=filas;_auditSembrar(kk);}else _categoriasSinRefrescar.push(kk);
        }catch(e){_categoriasSinRefrescar.push(kk);}
      })(k));
    }

    tareas.push((async function(){
      try{
        const obj=await _refetchVencimientos();
        if(obj)_sbCache['venc']=obj;else _categoriasSinRefrescar.push('venc');
      }catch(e){_categoriasSinRefrescar.push('venc');}
    })());

    for(const k in TABLA_SINGLETON){
      tareas.push((async function(kk){
        try{
          const r=await _refetchSingleton(kk);
          if(r){_sbCache[kk]=r.valor;_sbSingletonUpdatedAt[kk]=r.updatedAt;}else _categoriasSinRefrescar.push(kk);
        }catch(e){_categoriasSinRefrescar.push(kk);}
      })(k));
    }

    await Promise.all(tareas);
    if(_categoriasSinRefrescar.length&&typeof toast==='function'){
      toast('⚠️ No se pudo refrescar: '+_categoriasSinRefrescar.join(', ')+'. Datos posiblemente desactualizados — recarga de nuevo.');
    }
    if(_categoriasSinRefrescar.length)console.warn('_sbLoadHeavy: categorías no refrescadas tras reintentos, usando datos previos (posiblemente viejos):',_categoriasSinRefrescar);
    return true;
  }catch{return false;}
};

// Cola por categoría: si esta misma pestaña dispara dos guardados casi juntos
// (dos onchange seguidos), el segundo espera a que el primero termine su chequeo
// de conflicto + escritura antes de arrancar el suyo. Sin esto, el chequeo de
// conflicto de abajo podía dispararse en falso contra el propio guardado anterior
// de la misma pestaña, todavía en vuelo.
const _syncChain={};
function _chained(key,fn){
  const prev=_syncChain[key]||Promise.resolve();
  const next=prev.then(fn).catch(function(){});
  _syncChain[key]=next;
  return next;
}

// Chequeo de edición concurrente compartido por las 3 formas de guardar que hay
// (tabla con arreglo de filas, vencimientos con clave compuesta, singleton con una
// sola fila) — antes cada una tenía su propia copia de este mismo mecanismo, y la
// duplicación se desincronizó de verdad (2 de las 3 copias no persistían en
// localStorage al refrescar, y solo 1 de las 3 sabía saltarse el chequeo cuando
// nunca se conoció una línea base). Compara `huellaAntes` (lo que esta pestaña
// creía que había antes de este guardado) contra `huellaActual()` (una consulta
// liviana al servidor, ahora mismo) usando `sonIguales`. Si difieren: refresca la
// categoría con `refrescar()`, avisa, refresca pantalla, y devuelve true — el
// llamador debe abortar el guardado sin escribir nada. huellaAntes===undefined
// (nunca se cargó esta categoría todavía) no bloquea: sin línea base real no hay
// nada que comparar, y tratarlo como "vacío antes" dispararía un falso conflicto
// contra cualquier categoría que ya tenga datos en el servidor.
async function _chequearConflicto(huellaAntes,huellaActual,sonIguales,refrescar,mensaje){
  if(huellaAntes===undefined)return false;
  try{
    const actual=await huellaActual();
    if(actual===undefined)return false; // el chequeo en sí falló, no bloquear
    if(sonIguales(huellaAntes,actual))return false;
    await refrescar();
    if(typeof toast==='function')toast(mensaje);
    if(typeof refreshAll==='function')refreshAll();
    return true;
  }catch(e){return false;}
}
const _sonIgualesIds=function(a,b){return !hayConflictoIds(a,b);};

function _syncTablaGenerica(cfg,arrNuevo,arrAnterior,catKey){
  return _chained(catKey,function(){return _syncTablaGenericaInner(cfg,arrNuevo,arrAnterior,catKey);});
}

// Sincroniza un arreglo completo contra una tabla real: un solo upsert (INSERT/UPDATE
// por conflicto de clave) más un DELETE por cada fila que ya no está en el arreglo nuevo.
// El upsert por conflicto SÍ dispara el trigger BEFORE UPDATE (a diferencia de "borrar
// todo y reinsertar"), que es lo que hace que el candado de columnas protegidas funcione.
async function _syncTablaGenericaInner(cfg,arrNuevo,arrAnterior,catKey){
  // Devuelve {ok:true} solo si el guardado llegó a la nube sin error ni conflicto: la auditoría de cambios solo registra lo que de verdad quedó guardado.
  if(!_sbOk())return {ok:false};
  const c=_sbCfg();

  const conflicto=await _chequearConflicto(
    catKey&&arrAnterior?new Set(arrAnterior.map(function(o){return o&&o[cfg.clave];}).filter(function(v){return v!=null;})):undefined,
    async function(){
      // Paginado por la misma razón que _refetchTablaReal: sin esto, en una tabla que
      // ya pasó el tope de filas de Supabase esta consulta siempre traía MENOS ids de
      // los que realmente existen, y hayConflictoIds() lo marcaba como "conflicto" en
      // cualquier guardado — un falso positivo constante para tablas grandes.
      const filasServidor=await _fetchPaginado(`${c.url}/rest/v1/${cfg.tabla}?select=${cfg.claveDb}&order=${cfg.claveDb}.asc`,1); // 1 intento: el guardado no espera los reintentos de la carga inicial
      if(!filasServidor)return undefined;
      return new Set(filasServidor.map(function(f){return f[cfg.claveDb];}));
    },
    _sonIgualesIds,
    async function(){
      const fresco=await _refetchTablaReal(catKey);
      if(fresco){
        _sbCache[catKey]=fresco;
        _auditSembrar(catKey);
        try{localStorage.setItem(K+catKey,JSON.stringify(_recorteParaLocal(catKey,fresco)));}catch(e){}
      }
    },
    '⚠️ Otra persona modificó estos datos mientras trabajabas — se actualizó la pantalla con lo más reciente. Tu cambio NO se guardó, revísalo y vuelve a intentar.'
  );
  if(conflicto)return {ok:false,conflicto:true};
  let _fallo=false;

  const idsAnteriores=new Set((arrAnterior||[]).map(function(o){return o&&o[cfg.clave];}).filter(function(v){return v!=null;}));
  const idsNuevos=new Set();
  const filas=[];
  for(const obj of (arrNuevo||[])){
    // Autogenerar la clave cuando la columna real es un id generado (no una clave
    // natural como 'sigla' en equipos) y el objeto todavía no la trae — bug real
    // encontrado hoy: saveNeu() nunca ponía 'id' en los neumáticos nuevos, así que
    // caían en el 'continue' de abajo y nunca llegaban a la base, sin ningún aviso
    // ni error visible (parecía guardado en pantalla, nunca se sincronizaba).
    if(cfg.claveDb==='id'&&obj[cfg.clave]==null)obj[cfg.clave]=_uuidV4();
    const claveVal=obj[cfg.clave];
    if(claveVal==null){console.error('_syncTablaGenericaInner: fila sin clave, se saltó sin guardar',cfg.tabla,obj);continue;}
    idsNuevos.add(claveVal);
    // '' -> null: Postgres rechaza "" para columnas de fecha/número (400 "invalid
    // input syntax"), y muchos equipos/registros reales traen fechaCompra, etc. en
    // blanco. Antes fallaba en silencio (ver fix de _avisarErrorGuardado); ahora
    // que se avisa el error, hay que evitarlo de raíz.
    const fila={};cfg.cols.forEach(function(col){var v=obj[col];fila[col]=(v===''?null:v)??null;});
    fila[cfg.claveDb]=claveVal;
    filas.push(fila);
  }
  if(filas.length){
    await _fetchSb(`${c.url}/rest/v1/${cfg.tabla}?on_conflict=${cfg.claveDb}`,{
      method:'POST',headers:Object.assign(_sbHeaders(),{'Prefer':'resolution=merge-duplicates'}),body:JSON.stringify(filas)
    }).then(async function(res){
      if(!res.ok){_fallo=true;_avisarErrorGuardado(cfg.tabla,await res.text().catch(function(){return''}));}
    }).catch(function(){_fallo=true;_avisarErrorGuardado(cfg.tabla,'')});
  }
  for(const idViejo of idsAnteriores){
    if(!idsNuevos.has(idViejo)){
      await _fetchSb(`${c.url}/rest/v1/${cfg.tabla}?${cfg.claveDb}=eq.${encodeURIComponent(idViejo)}`,{method:'DELETE',headers:_sbHeaders()})
        .then(async function(res){if(!res.ok){_fallo=true;_avisarErrorGuardado(cfg.tabla,await res.text().catch(function(){return''}));}})
        .catch(function(){_fallo=true;_avisarErrorGuardado(cfg.tabla,'')});
    }
  }
  return {ok:!_fallo};
}
// Registro reciente de guardados fallidos (tabla + hora) — el único propósito es
// que _resetearDatosEmpresa() pueda preguntar "¿falló algo durante MI operación?"
// sin cambiar cómo _chained() maneja errores para el resto de la app (ver esa
// función: el .catch(function(){}) ahí es intencional, para que un guardado
// fallido no bloquee la cola de guardados siguientes de la misma categoría).
// Cola corta (últimos 50) — esto es solo una ventana de detección, no un log.
var _erroresGuardadoRecientes=[];
function _erroresGuardadoDesde(desdeMs){
  return _erroresGuardadoRecientes.filter(function(e){return e.ts>=desdeMs;});
}

// El fetch a Supabase "tiene éxito" (no lanza excepción) aunque RLS o un trigger
// rechacen la operación con 4xx/5xx — sin esto, el usuario ve "✅ Guardado" en
// pantalla aunque el cambio nunca haya llegado a la base real.
function _avisarErrorGuardado(tabla,detalleServidor){
  var msg='⚠️ No se pudo guardar en la nube ('+tabla+')';
  if(/admin/i.test(detalleServidor))msg='⛔ Ese cambio requiere permisos de administrador — no se guardó';
  if(typeof toast==='function')toast(msg);
  console.error('Error guardando en Supabase:',tabla,detalleServidor);
  _erroresGuardadoRecientes.push({tabla:tabla,ts:Date.now()});
  if(_erroresGuardadoRecientes.length>50)_erroresGuardadoRecientes.shift();
  // Sentry ya captura excepciones no manejadas, pero un fetch con 4xx/5xx NO
  // lanza excepción (ver comentario arriba) — sin esto, este caso exacto (el
  // que de verdad importa: un guardado real que nunca llegó a la base) queda
  // fuera de Sentry aunque el resto del monitoreo esté andando.
  if(window.Sentry)Sentry.captureMessage('Guardado fallido en Supabase: '+tabla,{level:'error',extra:{tabla:tabla,detalleServidor:String(detalleServidor||'').slice(0,500)}});
  // "row-level security policy" o "JWT expired" (sin mención a admin) casi siempre
  // es sesión vencida, no un problema de permisos por rol — un toast de 2.5s se
  // pierde fácil si el usuario sigue trabajando, y cada guardado siguiente vuelve
  // a fallar en silencio hasta que se da cuenta mucho después (ver caso real:
  // neumático que nunca llegó a la base y se reintentó varias veces sin que nada
  // quedara guardado). Se intenta refrescar la sesión sola; si tampoco funciona,
  // se fuerza el login para no seguir trabajando contra una sesión muerta.
  // (2026-08) "JWT expired" (PGRST303) sumado a la detección — antes solo se
  // buscaba "row-level security" en el texto, y un token realmente vencido
  // devuelve un mensaje distinto que no lo contiene, así que ese caso —el más
  // común de sesión vencida— nunca disparaba el refresco automático.
  if(/row-level security|jwt expired/i.test(detalleServidor)&&!/admin/i.test(detalleServidor)){
    _sbAuthRefresh().then(function(ok){
      if(!ok&&typeof _mostrarLoginOverlay==='function'){
        _mostrarLoginOverlay('Tu sesión venció y los últimos cambios no se guardaron. Vuelve a iniciar sesión.');
      }
    });
  }
}

// Vencimientos: aplana el objeto anidado y hace upsert por (sigla,vencTipo).
function _idsVenc(obj){
  const ids=[];
  for(const sigla in (obj||{})){for(const vencTipo in obj[sigla]){ids.push(sigla+'|'+vencTipo);}}
  return ids;
}
function _syncVencimientos(obj,objAnterior){
  return _chained('venc',function(){return _syncVencimientosInner(obj,objAnterior);});
}
async function _syncVencimientosInner(obj,objAnterior){
  if(!_sbOk())return;
  const c=_sbCfg();

  const conflicto=await _chequearConflicto(
    objAnterior!==undefined?_idsVenc(objAnterior):undefined,
    async function(){
      const rc=await fetch(`${c.url}/rest/v1/vencimientos?select=sigla,vencTipo`,{headers:_sbHeaders()});
      if(!rc.ok)return undefined;
      const filasServidor=await rc.json();
      if(!Array.isArray(filasServidor))return undefined;
      return filasServidor.map(function(f){return f.sigla+'|'+f.vencTipo;});
    },
    _sonIgualesIds,
    async function(){
      const fresco=await _refetchVencimientos();
      if(fresco){
        _sbCache['venc']=fresco;
        try{localStorage.setItem(K+'venc',JSON.stringify(_recorteParaLocal('venc',fresco)));}catch(e){}
      }
    },
    '⚠️ Otra persona modificó vencimientos mientras trabajabas — se actualizó la pantalla con lo más reciente. Tu cambio NO se guardó, revísalo y vuelve a intentar.'
  );
  if(conflicto)return;

  const filas=[];
  for(const sigla in (obj||{})){
    for(const vencTipo in obj[sigla]){
      const d=obj[sigla][vencTipo]||{};
      filas.push({sigla:sigla,vencTipo:vencTipo,obs:d.obs??null,ultima:d.ultima||null,proxima:d.proxima||null,periodicidadMeses:d.periodicidadMeses??null});
    }
  }
  if(!filas.length)return;
  await _fetchSb(`${c.url}/rest/v1/vencimientos?on_conflict=sigla,vencTipo`,{
    method:'POST',headers:Object.assign(_sbHeaders(),{'Prefer':'resolution=merge-duplicates'}),body:JSON.stringify(filas)
  }).then(async function(res){
    if(!res.ok)_avisarErrorGuardado('vencimientos',await res.text().catch(function(){return''}));
  }).catch(function(){_avisarErrorGuardado('vencimientos','')});
}

// Singleton: siempre la misma fila (id=true). No hay ids que comparar (una sola
// fila), así que el chequeo de conflicto usa updated_at en vez de un set de ids.
function _syncSingleton(cfgS,v,catKey){
  return _chained(catKey,function(){return _syncSingletonInner(cfgS,v,catKey);});
}
async function _syncSingletonInner(cfgS,v,catKey){
  if(!_sbOk()||!_haySesionNube())return;
  const c=_sbCfg();

  const conflicto=await _chequearConflicto(
    catKey?_sbSingletonUpdatedAt[catKey]:undefined,
    async function(){
      const rc=await fetch(`${c.url}/rest/v1/${cfgS.tabla}?select=updated_at&limit=1`,{headers:_sbHeaders()});
      if(!rc.ok)return undefined;
      const filasServidor=await rc.json();
      // Fila ausente (alguien la borró a mano en Supabase, fuera de la app —
      // nunca pasa por flujo normal) -> undefined a propósito, no null: null
      // dispararía "conflicto", _refetchSingleton también devolvería null (no
      // hay fila que traer), y _sbSingletonUpdatedAt nunca se actualizaría —
      // todo guardado futuro quedaría bloqueado en el mismo conflicto sin
      // forma de salir desde la propia app. undefined deja que el guardado
      // normal siga, recreando la fila vía upsert (auto-reparación).
      return Array.isArray(filasServidor)&&filasServidor.length?(filasServidor[0].updated_at||null):undefined;
    },
    function(a,b){return a===b;},
    async function(){
      const fresco=await _refetchSingleton(catKey);
      if(fresco){
        _sbCache[catKey]=fresco.valor;
        _sbSingletonUpdatedAt[catKey]=fresco.updatedAt;
        try{localStorage.setItem(K+catKey,JSON.stringify(fresco.valor));}catch(e){}
      }
    },
    '⚠️ Otra persona modificó esta configuración mientras trabajabas — se actualizó la pantalla con lo más reciente. Tu cambio NO se guardó, revísalo y vuelve a intentar.'
  );
  if(conflicto)return;

  let body;
  if(cfgS.modo==='objeto'){body={id:true};cfgS.cols.forEach(function(col){var cv=v&&v[col];body[col]=(cv===''?null:cv)??null;});}
  else if(cfgS.modo==='valor')body={id:true,valor:v};
  else body={id:true,datos:v};
  await _fetchSb(`${c.url}/rest/v1/${cfgS.tabla}?on_conflict=id`,{
    method:'POST',headers:Object.assign(_sbHeaders(),{'Prefer':'resolution=merge-duplicates,return=representation'}),body:JSON.stringify([body])
  }).then(async function(res){
    if(!res.ok){_avisarErrorGuardado(cfgS.tabla,await res.text().catch(function(){return''}));return;}
    if(!catKey)return;
    // Guardado propio aceptado: el updated_at nuevo sale de la MISMA respuesta del
    // POST (return=representation), no de una consulta separada después — así no
    // hay ventana entre "escribí" y "pregunto qué quedó" donde otra pestaña pueda
    // escribir en el medio y que esta pestaña adopte por error un updated_at ajeno
    // (eso haría que su propio próximo guardado pase el chequeo y pise ese cambio).
    try{
      const filas=await res.json();
      if(Array.isArray(filas)&&filas.length)_sbSingletonUpdatedAt[catKey]=filas[0].updated_at||null;
    }catch(e){}
  }).catch(function(){_avisarErrorGuardado(cfgS.tabla,'')});
}

// Escribe una clave en Supabase (fire-and-forget)
// Si no hay internet: el valor ya está en localStorage, se marca pendiente para sync
function _sbWrite(k,v){
  if(!_sbOk()||!_haySesionNube())return;
  const c=_sbCfg();
  const now=new Date().toISOString();
  _fetchSb(`${c.url}/rest/v1/kv?on_conflict=key`,{
    method:'POST',
    headers:Object.assign(_sbHeaders(),{'Prefer':'resolution=merge-duplicates'}),
    body:JSON.stringify([{key:k,value:v,updated_at:now}])
  }).then(async function(res){
    if(!res.ok)_avisarErrorGuardado('kv/'+k,await res.text().catch(function(){return''}));
  }).catch(()=>{
    try{
      const pending=JSON.parse(localStorage.getItem(K+'_pending')||'[]');
      if(!pending.includes(k))pending.push(k);
      localStorage.setItem(K+'_pending',JSON.stringify(pending));
    }catch{}
  });
}

// Sincroniza claves pendientes cuando vuelve la conexión
window._sbSyncPending=async function(){
  if(!_sbOk())return;
  try{
    const pending=JSON.parse(localStorage.getItem(K+'_pending')||'[]');
    if(!pending.length)return;
    for(const k of pending){const v=_sbCache[k];if(v!==undefined)_sbWrite(k,v);}
    localStorage.removeItem(K+'_pending');
  }catch{}
};
window.addEventListener('online',function(){setTimeout(window._sbSyncPending,2000);});

// Sincroniza esta pestaña cuando OTRA pestaña/ventana del mismo navegador
// modifica localStorage (el evento 'storage' nunca llega a la pestaña que
// hizo el cambio, solo a las demás — por eso no genera un loop).
window.addEventListener('storage',function(e){
  if(!e.key||e.key.indexOf(K)!==0)return;
  var k=e.key.slice(K.length);
  if(k==='_pending')return;
  try{_sbCache[k]=e.newValue!=null?JSON.parse(e.newValue):null;_auditSembrar(k);}catch{}
  if(typeof refreshAll==='function')refreshAll();
});

// Categorías que crecen sin límite con el uso normal del sistema (se alimentan solas
// en cada PM/correctivo/medición) y sí tienen un campo de fecha para ordenar por
// antigüedad. El resto (equipos, pautas, stock, config...) no crece así, no hace
// falta recortarlo. Guardamos como máximo las N filas más recientes en localStorage
// — Supabase siempre tiene el historial completo real; esto es solo el respaldo
// offline del navegador, así que perder las filas más viejas ahí no pierde nada.
const _CATEGORIAS_CRECIENTES={hist:'fecha',ot:'fecha',reg:'fechaEntrada',mov:'fecha',
  neuMed:'fecha',aceite:'fecha',insp:'fecha',informesFalla:'fecha',progDia:'fecha',prodTurno:'fecha',reportab:'fecha'};
const _TOPE_FILAS_LOCAL=1200;
function _recorteParaLocal(k,v){
  var campo=_CATEGORIAS_CRECIENTES[k];
  if(!campo||!Array.isArray(v)||v.length<=_TOPE_FILAS_LOCAL)return v;
  return v.slice().sort(function(a,b){return(b[campo]||'').localeCompare(a[campo]||'');}).slice(0,_TOPE_FILAS_LOCAL);
}

const S={
  g(k){
    // 1. Cache en memoria (más rápido, siempre actualizado en runtime)
    // Copia superficial del ARREGLO (no de cada fila) — bug real encontrado hoy:
    // devolver la misma referencia que _sbCache[k] hacía que el patrón normalísimo
    // "const arr=S.g(k); arr.push(nuevo); S.s(k,arr);" mutara _sbCache[k] en el
    // PUSH, antes de llegar a S.s(). Ahí, S.s() captura `_anterior=_sbCache[k]`
    // para el chequeo de edición concurrente — pero como ya estaba mutado, huellaAntes
    // terminaba teniendo la fila nueva incluida, un elemento MÁS que lo que de verdad
    // había en el servidor. hayConflictoIds() compara tamaños de conjunto de ids y
    // por eso SIEMPRE detectaba "conflicto" al agregar cualquier fila nueva a
    // cualquier categoría — no era una sesión vencida ni otra persona editando, era
    // este mismo guardado comparándose contra una copia de sí mismo ya modificada.
    // La copia es superficial a propósito: los objetos-fila siguen siendo las MISMAS
    // referencias, así que "S.g(k)[i].campo=x; S.s(k,arr);" (edición in-place) sigue
    // funcionando exactamente igual que antes.
    // 'venc' es el mismo bug de arriba pero en un objeto anidado (sigla -> vencTipo ->
    // {...}), no un arreglo, así que Array.isArray(v) nunca lo capturaba. Bug real
    // reportado: registrar la PRIMERA fecha de un vencimiento nunca antes guardado
    // (ej. Sistema AFEX de un Cargador) mutaba _sbCache['venc'] en el momento mismo de
    // edVenc() crear 'venc[sigla]={}' o 'venc[sigla][vencTipo]={}' — antes de llegar a
    // S.s(), que captura _anterior=_sbCache['venc'] para el chequeo de conflicto. Con
    // el combo nuevo ya "presente" en _anterior pero todavía sin guardar en el
    // servidor, el chequeo comparaba el conjunto de ids contra sí mismo adulterado y
    // SIEMPRE veía "otra persona modificó esto" — sin que nadie más hubiera tocado
    // nada. Copia de 2 niveles (contenedor + por-equipo) para que crear un sigla o un
    // vencTipo nuevos no toque el objeto cacheado hasta que S.s() lo confirme.
    if(k in _sbCache){
      const v=_sbCache[k];
      if(Array.isArray(v))return v.slice();
      if(k==='venc'&&v&&typeof v==='object'){
        const copia={};
        for(const sigla in v)copia[sigla]=Object.assign({},v[sigla]);
        return copia;
      }
      return v;
    }
    // 2. Fallback offline: localStorage
    try{const v=JSON.parse(localStorage.getItem(K+k));if(v!==null)return v;}catch{}
    // 3. Defaults para claves conocidas
    if(k==='pau')return INIT.pautas;
    if(['hist','ot','mov','planSem','planSemHist'].includes(k))return[];
    return null;
  },
  s(k,v){
    // Las fichas «virtuales» de desmovilizados (equiposConDesmovilizados, logic.js) son solo de lectura: jamás se guardan en `equipos`.
    if(k==='eq'&&Array.isArray(v)&&v.some(function(e){return e&&e._virtual;}))v=v.filter(function(e){return !(e&&e._virtual);});
    // Candado real para el rol lector (hallazgo de auditoría: "un lector ve
    // botones que no puede usar" — hoy RLS ya bloquea la escritura en el
    // servidor, pero en silencio: la cache local y localStorage SÍ se
    // actualizaban acá antes de llegar a Supabase, así que la pantalla
    // mostraba el cambio como guardado aunque el servidor lo hubiera
    // rechazado — quedaba divergente hasta el próximo refresco). Se corta
    // acá, antes de tocar cache/localStorage/red, en el único choke point
    // por el que pasa CUALQUIER escritura del sistema (S.s), así que cubre
    // los botones de crear/editar/guardar/importar sin tener que tocarlos
    // uno por uno — la UI que los oculta (_aplicarRolUI en index.html) es
    // solo cosmética, este es el candado que de verdad importa.
    if(typeof window!=='undefined'&&window._userRole==='lector'){
      if(typeof window.toast==='function')window.toast('⛔ Tu cuenta es de solo lectura — no se puede guardar');
      return false;
    }
    // Fase B: si esta clave ya vive en una tabla real (o venc/singleton), se
    // necesita el estado anterior (capturado ANTES de sobreescribir la cache) para
    // poder diferenciar filas nuevas/editadas/borradas al sincronizar, y para el
    // chequeo de edición concurrente de cada sync (ver _syncTablaGenericaInner).
    const _anterior=(TABLA_REAL[k]||k==='venc'||TABLA_SINGLETON[k])?_sbCache[k]:null;
    // 1. Cache en memoria (sincrónico) — SIEMPRE completa, nunca recortada. Todo lo
    // que ve/usa la app en la sesión sale de acá, no de localStorage.
    _sbCache[k]=v;
    // 2. localStorage como cache offline — recortada para las categorías que crecen
    // sin límite (ver _recorteParaLocal). Supabase (paso 3, más abajo) siempre recibe
    // el arreglo 'v' COMPLETO tal cual — este recorte es solo para no pegarle al tope
    // de ~5MB del navegador; el historial completo real vive en la nube, nunca acá.
    try{localStorage.setItem(K+k,JSON.stringify(_recorteParaLocal(k,v)));}catch(e){
      if(e.name==='QuotaExceededError'||e.code===22||e.code===1014){
        try{['gantt','avanceData','metas','changelog'].forEach(ck=>{if(ck!==k)localStorage.removeItem(K+ck);});localStorage.setItem(K+k,JSON.stringify(v));}
        catch{console.warn('localStorage lleno, clave',k,'solo en memoria y Supabase');}
      }else{console.error('Error guardando en localStorage',k,e);}
    }
    // 3. Supabase (asíncrono, no bloquea la UI)
    if(TABLA_REAL[k]){
      const _pSync=_syncTablaGenerica(TABLA_REAL[k],v,_anterior,k);
      _logChangeGenerico(k,_anterior,v);
      _auditoriaCambio(k,_anterior,v,_pSync);
    }else if(k==='venc'){
      _syncVencimientos(v,_anterior);
    }else if(TABLA_SINGLETON[k]){
      _syncSingleton(TABLA_SINGLETON[k],v,k);
    }else{
      _sbWrite(k,v);
    }
    if(window._autoSaveMark)window._autoSaveMark();
    return true;
  },
  init(){
  // Defaults LOCALES seguros (arreglos/objetos vacíos, nunca datos de
  // negocio reales) — corren SIEMPRE, con o sin nube configurada, para que
  // el resto de la app no se rompa (ej. un ".forEach()" sobre null) cuando
  // una categoría todavía no cargó, sea por ser la primera vez o por un
  // fetch fallido puntual. Subir un arreglo vacío a una tabla real es
  // inofensivo (_syncTablaGenericaInner no borra ni upsertea nada si no
  // hay filas de por medio ni un "anterior" con que compararlas).
  if(!this.g('ot'))this.s('ot',[]);
  if(!this.g('planSem'))this.s('planSem',[]);
  if(!this.g('compMayores'))this.s('compMayores',[]);
  if(!this.g('dispCalc'))this.s('dispCalc',{});
  if(!this.g('dispMeta'))this.s('dispMeta',85);
  if(!this.g('avanceData'))this.s('avanceData',{});
  if(!this.g('saludFlotaHist'))this.s('saludFlotaHist',{});
  if(!this.g('metas'))this.s('metas',{});
  if(!this.g('gantt'))this.s('gantt',[]);
  if(!this.g('destrabe'))this.s('destrabe',[]);
  if(!this.g('changelog'))this.s('changelog',[]);
  if(!this.g('aceite'))this.s('aceite',[]);
  if(!this.g('insp'))this.s('insp',[]);
  if(!this.g('repuestos'))this.s('repuestos',[]);
  if(!this.g('ordenes'))this.s('ordenes',[]);

  // A partir de acá: siembra de datos de fábrica CON CONTENIDO REAL
  // (INIT.equipos, INIT.registros, config con nombre de empresa/faena real,
  // etc.) — esto es SOLO para un escenario sin Supabase configurado en
  // absoluto (demo/pruebas locales). Nunca debe correr cuando la nube SÍ
  // está configurada, aunque el fetch de alguna categoría puntual haya
  // fallado esta vez.
  //
  // Bug real encontrado (2026-08-05): en un dispositivo/PWA con
  // almacenamiento vacío (típico de una instalación nueva), si el pedido
  // paralelo de 'eq' fallaba por una red floja, _sbLoadHeavy() igual
  // devolvía éxito general (solo revisa que el primer fetch a 'kv' salga
  // bien, no cada categoría) — nunca se activaba el modo offline, y este
  // bloque veía "eq vacío" y subía el set de fábrica (viejo) a la tabla
  // real, pisando datos de flota reales y compartidos por todos los
  // usuarios. Confirmado con datos reales: no llegó a perderse nada porque
  // un guardado normal poco después volvió a subir los valores correctos,
  // pero la ventana de riesgo era real.
  //
  // Las migraciones de una sola vez que vivían acá (eq_v8, eq_v9 con el
  // parche de horómetros de julio 2026, reg_v2, hist_v6) se eliminan por el
  // mismo motivo: ya se aplicaron hace meses, los datos reales en Supabase
  // ya avanzaron mucho más allá, y quedaban gatilladas por una bandera
  // guardada POR DISPOSITIVO (no por la nube) — cualquier celular/PWA nuevo
  // las disparaba de nuevo, resembrando datos viejos encima de los reales.
  if(_sbOk())return;
  if(!this.g('eq')){this.s('eq',INIT.equipos);this.s('reg',INIT.registros);this.s('lub',INIT.lubricantes);this.s('fil',INIT.filtrosMaestro);this.s('stk',INIT.stockFiltros);this.s('al',INIT.alertas);/* pautas in INIT */
  this.s('prg',INIT.programa);this.s('hh',INIT.tarifaHH);this.s('hist',[]);}
  if(!this.g('neu'))this.s('neu',INIT.neumaticos||[]);
  if(!this.g('cfg'))this.s('cfg',{empresa:'Besalco Minería S.A',faena:'Centinela Ripios OXE',meta:85});
  }
};

// ══════════════════════════════════════════════════════════════════
// RECÁLCULO DE EQUIPOS (próximo PM, ritmo real de uso) — depende de S, por
// eso vive acá y no en logic.js (que es 100% puro/sin estado). C.tipoPM/
// proxPM/estado/alertaPM4/recalc SÍ viven en logic.js, sin cambios.
// ══════════════════════════════════════════════════════════════════
// Ritmo diario REAL de un equipo (h/día o km/día) desde su historial de
// horómetros, para que la fecha/estado del próximo PM use el uso real y no
// el nominal. Cae al nominal (hrsDia) si el equipo no tiene lecturas
// suficientes.
// 'histPorSigla' (opcional): índice precomputado {sigla:[filas de hist]} para evitar
// filtrar la tabla COMPLETA de historial_horometros una vez POR EQUIPO cuando se
// recalcula la flota entera (ver C.recalcAll) — con cientos de equipos y miles de
// filas de historial, ese filtro repetido era O(equipos × historial). Sin el índice
// (todos los demás llamadores, que recalculan UN equipo a la vez), se comporta
// exactamente igual que antes.
function _ritmoRealEq(sigla,hrsDiaNominal,histPorSigla){
  if(typeof tasaDiariaReal!=='function')return hrsDiaNominal||0;
  // El índice ya viene agrupado por sigla con fecha garantizada (ver _indicesRecalc);
  // solo el camino sin índice necesita filtrar la tabla completa.
  var filas=histPorSigla?(histPorSigla[sigla]||[]):(S.g('hist')||[]).filter(function(h){return h&&h.sigla===sigla&&h.fecha;});
  var lecturas=filas.map(function(h){return{fecha:h.fecha,horom:(typeof valorLecturaHorometro==='function'?valorLecturaHorometro(h):(h.horomFin!=null?h.horomFin:h.horom))};});
  // Un horómetro no puede avanzar más de 24 h por día (los km no tienen ese tope): ver topeRitmoDiario en logic.js.
  var eqR=(S.g('eq')||[]).find(function(x){return x&&x.sigla===sigla;});
  var tope=(typeof topeRitmoDiario==='function')?topeRitmoDiario(eqR&&eqR.unidad,hrsDiaNominal||12):0;
  return tasaDiariaReal(lecturas,hrsDiaNominal||12,tope);
}
// Horómetro real del último PM ejecutado (registros_pm), para anclar proxPM a ese
// ciclo real en vez de la grilla modular pura desde horómetro cero — sin esto, un
// PM4 recién hecho ANTICIPADO (antes de llegar a su propio hito) podía mostrarse
// "vencido" a las pocas horas, porque el horómetro actual está cerca del siguiente
// múltiplo redondo de frecPM. Devuelve también el tipoPM de ese registro: proxPM
// necesita saber qué tan grande era ese ciclo (PM4 cubre 8x, no solo 1x).
// 'regPorEquipo' (opcional): mismo índice precomputado que histPorSigla arriba, para
// el mismo caso de recalcular la flota entera (ver C.recalcAll/_indicesRecalc).
function _horomUltimoPM(sigla,regPorEquipo){
  var regs=regPorEquipo?(regPorEquipo[sigla]||[]):(S.g('reg')||[]).filter(function(r){return r&&r.equipo===sigla&&r.horomReal>0;});
  if(!regs.length)return null;
  // .slice() antes de ordenar: con el índice, 'regs' es el arreglo COMPARTIDO del
  // índice (reusado si este equipo se recalculara más de una vez) — sort() muta in
  // place, así que ordenar sin copiar corrompería el índice para el resto de la pasada.
  regs=regs.slice().sort(function(a,b){
    var fa=(a.fechaEntrada||'')+' '+(a.horaEntrada||'');
    var fb=(b.fechaEntrada||'')+' '+(b.horaEntrada||'');
    return fa<fb?-1:fa>fb?1:0;
  });
  var ult=regs[regs.length-1];
  return{horom:ult.horomReal,tipo:ult.tipoPM};
}
// Agrupa reg/hist por equipo/sigla UNA sola vez — usado por C.recalcAll() para no
// filtrar la tabla completa de cada una por CADA equipo de la flota (con cientos de
// equipos y miles de filas en reg/hist, eso era O(equipos × filas); acá es
// O(equipos + filas)). Mismos filtros que _horomUltimoPM/_ritmoRealEq aplicaban
// dentro del propio filter(), para que el resultado sea idéntico con o sin índice.
function _indicesRecalc(){
  var regPorEquipo={};
  (S.g('reg')||[]).forEach(function(r){
    if(!(r&&r.equipo&&r.horomReal>0))return;
    (regPorEquipo[r.equipo]=regPorEquipo[r.equipo]||[]).push(r);
  });
  var histPorSigla={};
  (S.g('hist')||[]).forEach(function(h){
    if(!(h&&h.sigla&&h.fecha))return;
    (histPorSigla[h.sigla]=histPorSigla[h.sigla]||[]).push(h);
  });
  return{regPorEquipo:regPorEquipo,histPorSigla:histPorSigla};
}
// Recalcula un equipo usando su ritmo real. Reemplaza las llamadas directas a _recalcEq(e).
// 'indices' (opcional): ver _indicesRecalc — solo lo pasa C.recalcAll() al recalcular
// toda la flota; el resto de los llamadores (un equipo a la vez) siguen igual que antes.
function _recalcEq(e,indices){
  var ult=_horomUltimoPM(e.sigla,indices&&indices.regPorEquipo);
  C.recalc(e,_ritmoRealEq(e.sigla,e.hrsDia||12,indices&&indices.histPorSigla),ult?ult.horom:null,ult?ult.tipo:null);
  // Desmovilizado (flota_presencia): conserva su ficha, pero no tiene PM pendiente.
  if(window.estaDesmovilizado&&window.estaDesmovilizado(S.g('presencia')||[],e.sigla))window.marcarDesmovilizado(e);
  return e;
}
// Antes subía el arreglo completo a Supabase en CADA llamada, sin importar si
// el recálculo cambió algo — recalcAll() corre en cada apertura del Dashboard
// (el destino por defecto al entrar), así que con más de una pestaña/
// dispositivo abiertos, cada uno resubía una foto casi idéntica de 'eq' una y
// otra vez, y cada resubida disparaba el chequeo de conflicto contra la
// resubida de la otra pestaña — el aviso de "otra persona modificó esto"
// terminaba apareciendo todo el tiempo aunque nadie estuviera editando nada
// de verdad. Comparar antes/después evita el guardado (y el conflicto) salvo
// que algo haya cambiado en serio (ej. cruzó la medianoche y diasParaPM bajó).
C.recalcAll=function(){
  const eq=S.g('eq');
  if(!eq)return[];
  const antes=JSON.stringify(eq);
  const indices=_indicesRecalc();
  const pres=S.g('presencia')||[];
  eq.forEach(e=>{
    // La ficha toma la última lectura creíble del historial (ver lecturaNuevaParaFicha en logic.js). Un desmovilizado conserva la que tenía al salir.
    const n=window.lecturaNuevaParaFicha&&!window.estaDesmovilizado(pres,e.sigla)?window.lecturaNuevaParaFicha(e,indices.histPorSigla[e.sigla]):null;
    if(n){e.horomActual=n.valor;e.fechaHorom=n.fecha;}
    _recalcEq(e,indices);
  });
  if(JSON.stringify(eq)!==antes)S.s('eq',eq);
  return eq;
};

// Cobertura de registro de toda la flota (ver coberturaRegistro en logic.js): qué días tienen datos de cada equipo (lecturas de horómetro, OT, PM). La usan Dashboard,
// Disponibilidad, KPI y Metas para no leer «no se cargó nada» como «100 % disponible». Se arma de a poco (miles de filas) y se llama una vez por render.
C.coberturaApp=function(){
  return window.coberturaRegistro({hist:S.g('hist')||[],ot:(S.g('ot')||[]).concat(S.g('otHist')||[]),reg:S.g('reg')||[],eq:S.g('eq')||[]});
};

// ══════════════════════════════════════════════════════════════════
// PAPELERA (soft-delete con recuperación, retención 30 días) — lógica de datos
// pura, sin DOM (misma idea que logic.js): vive acá para poder testearla con
// Node/Vitest sin arrancar la app completa. La contraparte con efectos de UI
// (_restaurarDePapelera: refreshAll/renders/toast) queda en index.html, igual
// que el resto de los del*/ed* de cada pestaña.
// ══════════════════════════════════════════════════════════════════
// Se llama ANTES de splice/filter en cada punto de eliminación de la app
// (delRow genérico + los del* específicos de cada pestaña) — guarda una copia
// clonada profundo de la fila. S.g() comparte referencia de fila con _sbCache
// (ver nota en S.g más arriba); sin clonar acá, cualquier mutación posterior
// de esa misma referencia contaminaría la copia guardada. categoria = la
// misma clave de TABLA_REAL de la que se borró (ej. 'ot','reg'), reusada tal
// cual para poder restaurar después con S.s(categoria, ...).
function _moverAPapelera(categoria,filaEliminada){
  if(!filaEliminada)return;
  var pap=S.g('papelera')||[];
  pap.push({_id:_uuidV4(),categoria:categoria,fila:JSON.parse(JSON.stringify(filaEliminada)),fechaEliminacion:new Date().toISOString(),eliminadoPor:(typeof window!=='undefined'&&window._userName)||'Sistema'});
  S.s('papelera',pap);
}
// Purga silenciosa de filas con más de 30 días — se llama una vez al arrancar
// la app (ver _arrancar() en index.html), no en cada render.
function _purgarPapeleraVieja(){
  var pap=S.g('papelera')||[];
  var LIMITE_MS=30*24*60*60*1000;
  var ahora=Date.now();
  var vigentes=pap.filter(function(p){return(ahora-new Date(p.fechaEliminacion).getTime())<LIMITE_MS;});
  if(vigentes.length!==pap.length)S.s('papelera',vigentes);
}

// Borra de verdad TODAS las categorías reales de Supabase (tablas + vencimientos),
// y devuelve los singletons de configuración a valores por defecto — usado por
// "Configurar Nueva Empresa" en Configuración. Bug real encontrado en auditoría
// (2026-08-06): la versión anterior de ese botón solo hacía localStorage.removeItem
// de 18 claves y quedaba de la época pre-Supabase — no tocaba la nube para ~20 de
// las 31 categorías reales (incluida papelera). Como el sistema vuelve a bajar todo
// de Supabase al recargar, "TODO borrado" era falso: el historial de la empresa
// anterior volvía solo en el siguiente login. No toca 'eq' ni 'pau' (el llamador
// decide qué cargar ahí) ni 'user_roles' (fuera de alcance: es acceso, no datos
// operacionales — borrarlo de golpe podría dejar a quien ejecuta esto sin permisos
// para seguir usando el sistema).
//
// Antes de borrar cada tabla, trae su estado FRESCO y completo desde el servidor
// (no confía en lo que esta pestaña tenga cacheado) — sin esto, el diff de borrado
// de _syncTablaGenericaInner solo alcanzaría a las filas que esta sesión llegó a
// cargar, dejando huérfanas las que no. Al final espera a que terminen de verdad
// todos los borrados en cola (uno por fila, por tabla, corriendo en paralelo entre
// tablas vía _syncChain) antes de devolver el control.
async function _resetearDatosEmpresa(){
  // _chained() (arriba) traga errores a propósito para no bloquear la cola de
  // guardados SIGUIENTES de la misma categoría — pero eso significa que este
  // Promise.all de abajo SIEMPRE resuelve "bien", nunca rechaza, aunque la mitad
  // de los borrados hayan fallado por sesión vencida a mitad de camino (esto
  // puede tardar varios minutos). Bug real encontrado vía Sentry (2026-08):
  // varias tablas fallaron con RLS 42501 durante un reset real, y el llamador
  // (processResetEmpresa en cfg.js) igual mostró "✅ Nueva empresa configurada"
  // y recargó la página — dejando la empresa nueva mezclada con datos viejos sin
  // que nadie se enterara. Se usa _erroresGuardadoDesde() para preguntar si algo
  // falló DURANTE esta operación específica, y se lanza si es así, para que el
  // try/catch de processResetEmpresa avise de verdad en vez de asumir éxito.
  // Sin sesión iniciada las escrituras a la nube se omiten (ver _haySesionNube): borrar "sin tocar la nube" y avisar éxito sería justo el bug que este método evita.
  if(!_haySesionNube())throw new Error('No se pudo borrar: no hay sesión iniciada. Inicia sesión como administrador e inténtalo de nuevo.');
  var inicioReset=Date.now();
  var categorias=Object.keys(TABLA_REAL).filter(function(k){return k!=='eq'&&k!=='pau';});
  for(var i=0;i<categorias.length;i++){
    var k=categorias[i];
    var fresco=await _refetchTablaReal(k);
    if(fresco)_sbCache[k]=fresco;
    S.s(k,[]);
  }
  var vencFresco=await _refetchVencimientos();
  if(vencFresco)_sbCache.venc=vencFresco;
  S.s('venc',{});
  S.s('hh',0);
  S.s('dispMeta',85);
  S.s('metas',{});
  S.s('dispCalc',{});
  S.s('avanceData',{});
  S.s('saludFlotaHist',{});
  await Promise.all(Object.values(_syncChain));
  var fallos=_erroresGuardadoDesde(inicioReset);
  if(fallos.length){
    var tablas=[...new Set(fallos.map(function(f){return f.tabla;}))];
    throw new Error('No se pudo borrar por completo: '+tablas.join(', ')+' — probablemente la sesión venció a mitad del proceso. No sigas cargando la empresa nueva sin resolver esto primero (vuelve a iniciar sesión y reintenta).');
  }
}

if(typeof window!=='undefined'){
  window._cacheTablasLimpiar=_cacheTablasLimpiar;
  window._moverAPapelera=_moverAPapelera;
  window._resetearDatosEmpresa=_resetearDatosEmpresa;
  window._refetchTablaReal=_refetchTablaReal;
  window._purgarPapeleraVieja=_purgarPapeleraVieja;
  window._recalcEq=_recalcEq;
  window._horomUltimoPM=_horomUltimoPM;
  window._ritmoRealEq=_ritmoRealEq;
}
if(typeof module!=='undefined'&&module.exports){
  module.exports={S,TABLA_REAL,TABLA_SINGLETON,_uuidV4,_moverAPapelera,_purgarPapeleraVieja,_sbCache,
    _recorteParaLocal,_CATEGORIAS_CRECIENTES,_TOPE_FILAS_LOCAL,_recalcEq,_horomUltimoPM,_ritmoRealEq,
    _resetearDatosEmpresa,_refetchTablaReal,_syncChain,_fetchPaginado,_pedirPagina,_MAX_PETICIONES_CARGA,_refetchTablaIncremental,_cargarTablaInicial,_cacheTablasUsar,_cacheTablasLimpiar,_incMezclar,_INC_MIN_FILAS,
    _avisarErrorGuardado,_erroresGuardadoDesde,_erroresGuardadoRecientes,_fetchSb,_tokenPorVencer};
}

// Equipos de hoy + desmovilizados (solo lectura) para las pestañas de historial y análisis. Ver equiposConDesmovilizados en logic.js.
// Equipos que siguen en faena: para PM, alertas, programa y contadores. Solo para mostrar o proyectar, nunca para guardar (ver equiposEnFaena en logic.js).
window.eqFaena=function(hoyISO){return window.equiposEnFaena?window.equiposEnFaena(S.g('eq')||[],S.g('presencia')||[],hoyISO):(S.g('eq')||[]);};
window.eqConDesm=function(){return window.equiposConDesmovilizados?window.equiposConDesmovilizados(S.g('eq')||[],S.g('presencia')||[],S.g('hist')||[]):(S.g('eq')||[]);};
