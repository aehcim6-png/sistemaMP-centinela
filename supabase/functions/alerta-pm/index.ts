// ============================================================
// alerta-pm — SistemaMP Centinela
// Revisa TODO lo urgente del sistema y manda un solo correo diario con
// todo junto (antes solo avisaba de PM por horómetro). Cada sección usa
// la MISMA fórmula que el resto de la app para que el correo diga
// exactamente lo mismo que se ve en pantalla — nunca un cálculo aparte
// que se pueda desincronizar con el Dashboard.
//
// Secciones (se omiten si no tienen nada urgente ese día):
//   1. Equipos con PM urgente (por horómetro) — igual que antes.
//   2. Stock crítico (filtros + lubricantes) — misma fórmula que
//      stockEstado() en logic.js (stock+pendiente vs consumo y lead time).
//   3. Documentos por vencer o vencidos (tabla 'vencimientos') — mismo
//      criterio que vencEstado() en logic.js (vencido, o ≤30 días).
//   4. Correctivos pendientes (backlog) — estadoOT='Pendiente'.
//   5. Equipos fuera de servicio prolongado (≥14 días) — gestión de flota.
//   6. Cierres sin evidencia, últimos 7 días (OT cerradas sin 'solución'
//      registrada) — gestión de taller.
//   7. Documentación por técnico, histórico (<50% de OT cerradas con
//      'solución', 15+ OT de muestra) — gestión de taller.
//   8. Alertas de aceite persistentes (mismo equipo+componente, 2 muestras
//      seguidas en ALERTA/PRECAUCION) — predictivo que no se está usando.
//   9. Reingresos tempranos por técnico (mismo equipo+componente vuelve a
//      fallar dentro de 7 días de cerrada la OT anterior, excluyendo
//      consumibles de desgaste esperado) — durabilidad de la reparación,
//      no solo si quedó documentada.
//  10. Equipos sin lectura reciente de horómetro (2026-10-23) — un PM
//      "urgente" calculado con un horómetro de hace más de 30 días no es un
//      dato, es una extrapolación; esos equipos salen de la sección 1 y se
//      listan aparte para que se vea que falta cargar datos.
//
// (2026-08-01) Ampliada de "solo PM" a "todo lo urgente" a pedido del
// usuario. Quedan afuera por ahora Neumáticos y Componentes Mayores: su
// cálculo de vida útil es bastante más largo (criterios por marca/medida,
// tren de rodaje por lado) y portarlo mal acá generaría un número que NO
// coincide con el Dashboard, que es justo lo que este correo existe para
// evitar. Se puede sumar más adelante con más tiempo para probarlo bien.
// (2026-08-08) Sumadas las secciones 5 y 6, de una auditoría de gestión
// (jefe de maquinaria / jefe de taller) — mismos umbrales que ya usa el
// resto de la app (14 días = CRÍTICO en Backlog).
// (2026-08-08b) Sumada la sección 7 (documentación por técnico) — misma
// vista y umbrales que el botón "Documentación por Técnico" en Correctivos
// (ot.js, solo admin).
// (2026-08-08c) Sumada la sección 8 (alertas de aceite persistentes) —
// misma vista que el banner nuevo en Análisis de Aceite (ace.js).
// (2026-08-08d) Sumada la sección 9 (reingresos tempranos por técnico) —
// misma vista que el botón "Reingresos Tempranos" en Correctivos (ot.js,
// solo admin). Verificado con SQL contra producción: sobre casi la misma
// flota, dos técnicos de volumen comparable mostraron 16.0% vs 7.2%.
// (2026-08-14) Sumado un segundo canal: WhatsApp (Twilio), a pedido del
// usuario. NO reemplaza el correo — es adicional, y a diferencia del
// correo (que manda las 9 secciones completas en tablas HTML) el WhatsApp
// manda solo el resumen corto de una línea por sección (el mismo array
// 'resumen' que ya se arma para el asunto del correo, sin duplicar
// cálculo). Best-effort: si faltan los 3 secrets de Twilio
// (TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN/TWILIO_WHATSAPP_FROM) o no hay
// ningún destinatario configurado, esta función sigue funcionando igual
// que antes — el correo por Resend nunca depende de que WhatsApp esté
// configurado.
//
// Pensada para correr una vez al día vía pg_cron (job 'alerta-pm-diaria').
// ============================================================

const EXCLUIDOS_FIJOS = new Set(['BD-8708', 'CA-5137', 'CA-5140', 'CN-9506']); // decomisionados

// Mismos umbrales y misma lógica que C.frescuraLectura() en logic.js (copia a
// mano, como el resto de este archivo; hay un test que compara ambos): lectura
// vigente ≤7 días, atrasada ≤30, sin lectura >30 o sin fecha válida, sin dato
// si el horómetro es ≤0. Son una convención del equipo, no una medición.
export const DIAS_LECTURA_VIGENTE = 7;
export const DIAS_LECTURA_MAX = 30;
export function frescuraLectura(horomActual: unknown, fechaHorom: unknown, hoyISO: string) {
  if (!(Number(horomActual) > 0)) return { nivel: 'sin_dato' as const, dias: null as number | null };
  const f = String(fechaHorom || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) return { nivel: 'sin_lectura' as const, dias: null };
  const ms = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));
  const dias = Math.max(0, Math.round((ms(hoyISO.slice(0, 10)) - ms(f)) / 86400000));
  const nivel = dias <= DIAS_LECTURA_VIGENTE ? 'vigente' : dias <= DIAS_LECTURA_MAX ? 'atrasada' : 'sin_lectura';
  return { nivel: nivel as 'vigente' | 'atrasada' | 'sin_lectura', dias };
}

export function calcStockEstado(stockBodega: number, consumoMes: number, leadDias: number | null) {
  const cm = consumoMes || 0;
  const stock = stockBodega || 0;
  const lead = leadDias && leadDias > 0 ? leadDias : 34;
  const leadMeses = lead / 30;
  if (cm <= 0) return { nivel: 'OK', meses: null as number | null };
  const meses = stock / cm;
  if (stock <= 0) return { nivel: 'COMPRAR', meses: 0 };
  if (meses < leadMeses) return { nivel: 'COMPRAR', meses };
  if (meses < 2) return { nivel: 'BAJO', meses };
  return { nivel: 'OK', meses };
}

// 'tieneRegla' agregado (2026-08-30, encontrado al construir el guardarraíl
// de sincronía con vencEstado() de logic.js): un vencimiento con periodicidad
// configurada pero SIN fecha próxima registrada debe requerir atención (así
// lo hace el Dashboard: "🟠 Sin registrar (requerido)") — antes esta copia
// no recibía ese dato y lo dejaba pasar en silencio, así que el correo
// diario podía no avisar de un documento requerido que nunca se calculó.
export function calcVencEstado(proximaFecha: string | null, tieneRegla: boolean) {
  if (!proximaFecha) return { dias: null as number | null, requiereAtencion: !!tieneRegla, vencido: false };
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  const prox = new Date(proximaFecha + 'T00:00:00');
  if (isNaN(prox.getTime())) return { dias: null, requiereAtencion: !!tieneRegla, vencido: false };
  const dias = Math.round((prox.getTime() - hoy.getTime()) / 86400000);
  if (dias < 0) return { dias, requiereAtencion: true, vencido: true };
  if (dias <= 30) return { dias, requiereAtencion: true, vencido: false };
  return { dias, requiereAtencion: false, vencido: false };
}

// Misma categorización por texto libre que _componenteDeSintoma() en
// logic.js — el campo 'componente' estructurado viene vacío en casi todos
// los correctivos reales, así que la descripción vive como texto libre en
// 'síntoma'. Mismo orden de reglas (primera que matchea gana) para que el
// correo nunca contradiga la vista en pantalla.
// PORTADA a mano el 2026-08-30, sincronizada con logic.js tras las 9
// pasadas de normalización NLP + el ajuste de 'pala'. Deno (donde corre
// esta función) no puede importar logic.js directamente (es un archivo
// CommonJS/browser), así que esta lista es una COPIA que hay que volver a
// sincronizar a mano cada vez que se agregue una categoría nueva en
// logic.js — si agregas algo allá, cópialo también acá y en
// _shared/parseCorrectivo.ts. Acepta tanto strings (substring) como RegExp
// (coincidencia de patrón, ej. palabra completa) como keyword.
type Keyword = string | RegExp;
// Hoisted a nivel de módulo (antes vivía dentro de componenteDeSintoma) para
// poder exportar CATEGORIAS_VALIDAS y comparar, en tests, que esta copia no
// se desincronice de _shared/parseCorrectivo.ts / whatsapp-webhook — el
// mismo tipo de drift que ya pasó una vez entre whatsapp-webhook y el
// parser compartido (ver comentario "Bug real #2" en whatsapp-webhook).
const CATEGORIAS_COMPONENTE_ALERTA: [string, Keyword[]][] = [
    ['Asiento', ['asiento']],
    ['Batería', ['bateria', 'batería', 'baterias', 'baterías']],
    ['Motor de Partida', ['motor de partida', 'motor partida', 'arranque']],
    ['Cilindro de Dirección', ['cilindro direccion', 'cilindro de direccion', 'cilindro dirección', 'cilindro de dirección', 'cilindro volante', 'orbitrol']],
    ['Neumáticos', ['neumatico', 'neumático', 'neumaticos', 'neumáticos', 'despresuriz', 'desprezuriz', 'presuriz', 'posicion 1 baja presion', 'posicion 3 baja presion', 'check  point', 'check point']],
    ['Frenos', ['freno']],
    ['Transmisión', ['transmision', 'transmisión', 'kick dawn', 'pick dawn']],
    ['Diferencial', ['diferencial', 'diferecial']],
    ['Mandos Finales', ['mandos finales', 'mando final']],
    ['Turbo', ['turbo']],
    ['Alternador', ['alternador']],
    ['Correas', ['correa']],
    ['Bomba de Agua', ['bomba de agua', 'bomba agua']],
    ['Radiador/Enfriamiento', ['radiador', 'refrigerante', 'enfriador', 'enfriadores', 'refrigeracion', 'viscoso']],
    ['Suspensión', ['suspension', 'suspensión', 'suspencion']],
    ['Inyectores', ['inyector', 'inyectores']],
    ['Filtro de Combustible', ['filtro de combustible', 'filtro combustible', 'filtro decombustible', 'filtros de combustible', 'filtros combustible']],
    ['Filtro de Aire', ['filtro de aire', 'filtro aire', 'filtro de cabina', 'filtro cabina']],
    ['Bomba de Combustible', ['bomba de combustible', 'bomba combustible', 'bomba inyectora', 'bomba de inyeccion', 'bomba inyeccion']],
    ['Crucetas/Cardán', ['cruceta', 'crucetas', 'cardan', 'cardán']],
    ['Soporte de Cabina', ['soporte de cabina', 'soporte cabina', 'soportes de cabina']],
    ['Conectores/Cableado', ['conector', 'conectores', 'arnes', 'arnés']],
    ['Mangueras/Fugas', ['manguera', 'mangueras', 'flexible', 'cañeria', 'cañería', 'caneria']],
    ['Elemento de Desgaste', ['elemento de desgaste', 'elementos de desgaste', 'elementos desgaste', 'entrediente', 'entre diente', 'entrecalza', 'entre calza']],
    ['Foco/Ampolleta', ['ampolleta', 'ampoleta', 'alpolleta', 'amplolleta', 'foco delantero', 'foco trasero', 'foco frontal', 'foco faenero', 'focos faeneros', 'faenero', 'luz baja', 'luz alta', 'foco', 'focos', 'luces']],
    ['Sistema Hidráulico', ['hidraulico', 'hidráulico']],
    ['Sistema Eléctrico', ['electrico', 'eléctrico', 'elÃ©ctrico', 'eléctrica', 'electrica', 'bocina', 'conversor']],
    ['Aire Acondicionado', ['aire acondicionado', ' a/c ', 'a/c.', 'condensador', 'se carga ac', 'chequeo a/c', 'bajo flujo de a/c', 'sistema de ac', 'calefaccion']],
    ['GET / Cuchillas', ['cuchilla', 'cuchillo', 'cuchillos', 'gets', 'ripper', 'riper', 'canillera', 'canilleras']],
    ['Balde/Implemento', ['pasador del balde', 'pasador de balde', 'pasador balde', 'cambio de balde', 'desgaste del balde', 'balde nuevo', 'balde por rotura']],
    ['Biela/Pantógrafo', ['biela', 'pantografo', 'pantógrafo']],
    ['Tren de Rodaje', ['oruga', 'cadena', 'sprocket', 'sproket', 'zapata', 'rodillo', 'rueda tensora', 'rueda motriz', 'garra maestar', 'garra maestra']],
    ['Engrase/Lubricación', ['engrase', 'relleno de grasa', 'carga de grasa', 'tk de grasa', 'tk grasa', 'nivel de grasa', 'nivel grasa']],
    ['Fuga de Aceite', ['fuga de aceite', 'fuga aceite']],
    ['Radio/Comunicaciones', ['radio base', 'falla ptt', 'antena', 'ptt']],
    ['Sistema Anticolisión/Fatiga (ADAS)', ['somnolencia', 'anticolision', 'anticolisión', 'anticolicion', 'f&s']],
    ['Tornamesa/Giro', ['tornamesa', 'torna mesa']],
    ['Joystick/Palanca de Mando', ['joystick', 'joytick', 'joitick']],
    ['Parabrisas/Vidrios', ['parabrisas']],
    ['Tolva/Dumper', ['tolva']],
    ['Puertas', ['puerta']],
    ['Espejos', ['espejo']],
    ['Baliza/Pértiga (Señalización)', ['baliza', 'pertiga', 'pertica']],
    ['Cámara de Retroceso', ['camara de retroceso', 'camara retroceso']],
    ['Sistema AFEX (Extinción de Incendios)', ['afex']],
    ['Estanque/Tapa de Combustible', ['estanque combustible', 'estanque de combustible', 'tapa combustible', 'tapa de combustible', 'tapa de llenado de combustible']],
    ['Pala (Motoniveladora)', [/\bpala\b/]],
    ['Motor', ['motor', 'reel']],
];
export const CATEGORIAS_VALIDAS: string[] = CATEGORIAS_COMPONENTE_ALERTA.map(([nombre]) => nombre);

export function componenteDeSintoma(sintoma: string | null): string {
  if (!sintoma) return '';
  const t = sintoma.toLowerCase();
  for (const [cat, keys] of CATEGORIAS_COMPONENTE_ALERTA) {
    if (keys.some((k) => (k instanceof RegExp ? k.test(t) : t.indexOf(k) >= 0))) return cat;
  }
  return '';
}

export function diasEntreISO(desdeISO: string | null, hastaISO: string | null): number {
  if (!desdeISO || !hastaISO) return 9999;
  const d1 = new Date(desdeISO + 'T00:00:00Z').getTime();
  const d2 = new Date(hastaISO + 'T00:00:00Z').getTime();
  if (isNaN(d1) || isNaN(d2)) return 9999;
  return Math.round((d2 - d1) / 86400000);
}

function tabla(headers: string[], filas: string[][]) {
  return `<table style="border-collapse:collapse;font-family:sans-serif;font-size:14px;margin-bottom:8px">
    <tr style="background:#f0f0f0">${headers.map((h) => `<th style="padding:6px 10px;border:1px solid #ddd">${h}</th>`).join('')}</tr>
    ${filas.map((f) => `<tr>${f.map((c) => `<td style="padding:6px 10px;border:1px solid #ddd">${c}</td>`).join('')}</tr>`).join('')}
  </table>`;
}

import { registrarSaludCron } from "../_shared/registrarSaludCron.ts";
import { detalleErrorVerificacion, verificarSecretoCron } from "../_shared/verificarSecretoCron.ts";

if (import.meta.main) {
Deno.serve(async (req) => {
  const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
  const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  try {
    const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY');

    // --- Seguridad (corregida 2026-08-06): antes comparaba x-cron-secret contra
    // un secreto fijo en una env var ('pm-centinela-2026' — baja entropía,
    // adivinable, y guardado en texto plano dentro de cron.job.command, visible
    // para cualquiera con acceso SQL al proyecto). Ahora reusa la misma función
    // restringida a service_role que ya protege backup-diario
    // (verificar_secreto_cron), contra un secreto aleatorio de 32 bytes guardado
    // en Supabase Vault — nunca queda en texto plano ni en el código ni en el
    // cron job.
    const secretoRecibido = req.headers.get('x-cron-secret') || '';
    const verif = await verificarSecretoCron(SUPABASE_URL, SERVICE_KEY, 'alerta_pm_cron_secret', secretoRecibido);
    if (verif.estado === 'error') {
      // La verificación misma falló (no es un secreto incorrecto): se deja constancia para que el detector de salud avise, en vez de perder el correo en silencio.
      await registrarSaludCron(SUPABASE_URL, SERVICE_KEY, 'alerta-pm', false, detalleErrorVerificacion(verif));
      return new Response(JSON.stringify({ error: 'No se pudo verificar el secreto' }), { status: 503 });
    }
    if (verif.estado !== 'valido') {
      return new Response(JSON.stringify({ error: 'No autorizado' }), { status: 401 });
    }
    const REMITENTE = Deno.env.get('ALERTA_PM_REMITENTE') || 'Sistema MP Centinela <onboarding@resend.dev>';

    if (!RESEND_API_KEY) {
      // registrarSaludCron acá también (auditoría 2026-09-16, segunda pasada): este
      // 'return' vive DENTRO del try pero nunca pasa por el catch (es un return, no un
      // throw) — sin este registro explícito, si el secret RESEND_API_KEY se borra o se
      // rota mal, alerta-pm fallaba en cada corrida sin dejar NINGÚN rastro en
      // salud_crons, y vigilar-salud-sistema recién lo detectaba hasta que la última fila
      // EXITOSA se volviera stale (hasta 26h después) — justo el silencio que el
      // detector de salud se creó para evitar.
      await registrarSaludCron(SUPABASE_URL, SERVICE_KEY, 'alerta-pm', false, 'Falta configurar el secret RESEND_API_KEY');
      return new Response(JSON.stringify({ error: 'Falta configurar el secret RESEND_API_KEY' }), { status: 500 });
    }

    const headers = { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` };
    const get = async (path: string) => {
      const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers });
      if (!r.ok) throw new Error(`No se pudo leer ${path}: ${r.status}`);
      const d = await r.json();
      if (!Array.isArray(d)) throw new Error(`${path} no devolvió un arreglo válido`);
      return d;
    };

    // Destinatarios: primero la lista editable desde Configuración (columna
    // 'alertaEmails' de la tabla singleton 'configuracion' — cualquier admin
    // la cambia desde la app, sin necesitar acceso a Supabase). Si queda
    // vacía o la fila todavía no existe, cae a la env var fija como respaldo
    // para no dejar de avisar por un campo en blanco.
    const cfgRows = await get('configuracion?select=alertaEmails,alertaWhatsApp&limit=1');
    const emailsCfg = String(cfgRows[0]?.alertaEmails || '')
      .split(',').map((e) => e.trim()).filter(Boolean);
    const DESTINATARIOS = emailsCfg.length > 0
      ? emailsCfg
      : (Deno.env.get('ALERTA_PM_DESTINATARIOS') || 'aehcim6@gmail.com').split(',').map((e) => e.trim()).filter(Boolean);

    // Mismo patrón que DESTINATARIOS (email): primero Configuración, si
    // queda vacía cae a la env var de respaldo. A diferencia del correo,
    // acá SÍ puede quedar en un arreglo vacío sin respaldo fijo — WhatsApp
    // es opcional, no tiene sentido inventar un número por defecto.
    const whatsappCfg = String(cfgRows[0]?.alertaWhatsApp || '')
      .split(',').map((e) => e.trim()).filter(Boolean);
    const DESTINATARIOS_WHATSAPP = whatsappCfg.length > 0
      ? whatsappCfg
      : (Deno.env.get('ALERTA_PM_WHATSAPP_DESTINATARIOS') || '').split(',').map((e) => e.trim()).filter(Boolean);

    // Desmovilizados según flota_presencia (fecha de salida cumplida): se suman a la lista fija, para no tener que editar el código en cada salida.
    // Si la lectura falla, el correo sale igual con la lista fija.
    const salidas = await get(`flota_presencia?select=sigla&hasta=lte.${new Date().toISOString().slice(0, 10)}`).catch(() => []);
    const EXCLUIDOS = new Set<string>([...EXCLUIDOS_FIJOS, ...salidas.map((p: any) => p.sigla)]);

    let secciones = '';
    let totalItems = 0;
    const resumen: string[] = [];

    // ── 1. EQUIPOS con PM urgente ──────────────────────────────
    // Antes esta sección recalculaba el próximo PM con una grilla simple
    // (Math.ceil(horom/frec)*frec), que NO es lo mismo que usa el Dashboard
    // (C.proxPM en logic.js, que además mira el último PM real ejecutado
    // para no "inventar" un hito ya cubierto). Esa diferencia hacía que el
    // correo marcara casi el doble de equipos urgentes que los que
    // realmente se ven en pantalla (14 vs 8, verificado 2026-08-01).
    // Ahora se lee directo 'estado'/'diasParaPM'/'horomProxPM' de la tabla
    // 'equipos' — los mismos campos que ya calcula y guarda la app cada
    // vez que alguien la usa — así el correo NUNCA puede decir algo
    // distinto de lo que muestra el Dashboard, porque es el mismo dato.
    const equipos = await get('equipos?select=sigla,tipo,modelo,horomActual,fechaHorom,unidad,estado,diasParaPM,horomProxPM');
    const hoyISO = new Date().toISOString().slice(0, 10);
    const activos = equipos
      .filter((e: any) => e?.sigla && !EXCLUIDOS.has(e.sigla))
      .map((e: any) => ({ ...e, _unidad: e.unidad === 'km' ? 'km' : 'h', _fr: frescuraLectura(e.horomActual, e.fechaHorom, hoyISO) }));
    // Un horómetro de hace más de 30 días (o en 0) no sostiene un "PM urgente":
    // 'estado' guardado en la tabla es de la última vez que alguien abrió la app.
    const sinLectura = activos
      .filter((e: any) => e._fr.nivel === 'sin_lectura' || e._fr.nivel === 'sin_dato')
      .sort((a: any, b: any) => (b._fr.dias ?? 1e9) - (a._fr.dias ?? 1e9));
    const urgentesPM = activos
      .filter((e: any) => e._fr.nivel === 'vigente' || e._fr.nivel === 'atrasada')
      .filter((e: any) => (e.estado || '').includes('URGENTE') || (e.estado || '').includes('VENCIDA'))
      .sort((a: any, b: any) => (Number(a.diasParaPM) || 0) - (Number(b.diasParaPM) || 0));

    if (urgentesPM.length > 0) {
      totalItems += urgentesPM.length;
      resumen.push(`${urgentesPM.length} equipo(s) con PM urgente`);
      secciones += `<h3>🔴 Equipos con PM urgente o vencida</h3>` + tabla(
        ['Sigla', 'Modelo', 'Horómetro actual', 'Próximo PM', 'Días restantes'],
        urgentesPM.map((e: any) => [
          e.sigla, e.modelo || e.tipo || '',
          `${Number(e.horomActual).toLocaleString('es-CL')} ${e._unidad}` + (e._fr.nivel === 'atrasada' ? ` <i style="color:#888">(lectura de hace ${e._fr.dias} d)</i>` : ''),
          `${Number(e.horomProxPM).toLocaleString('es-CL')} ${e._unidad}`,
          `<b style="color:#c00">${Number(e.diasParaPM) <= 0 ? 'VENCIDA' : e.diasParaPM + ' día(s)'}</b>`,
        ])
      );
    }

    if (sinLectura.length > 0) {
      totalItems += sinLectura.length;
      const conFecha = activos.map((e: any) => String(e.fechaHorom || '').slice(0, 10)).filter((f: string) => /^\d{4}-\d{2}-\d{2}$/.test(f) && f <= hoyISO).sort();
      const ultima = conFecha.length ? conFecha[conFecha.length - 1] : null;
      resumen.push(`${sinLectura.length} equipo(s) sin lectura reciente de horómetro`);
      secciones += `<h3>⚪ Equipos sin lectura reciente de horómetro (${sinLectura.length} de ${activos.length})</h3>` +
        `<p style="color:#555">No se puede decir si su PM está al día, próximo o vencido porque no hay un horómetro vigente (más de ${DIAS_LECTURA_MAX} días o sin cargar). No se cuentan como urgentes ni como al día.` +
        (ultima ? ` La lectura más reciente de toda la flota es del ${ultima}.` : ' No hay ninguna lectura registrada.') + `</p>` + tabla(
        ['Sigla', 'Modelo', 'Último horómetro', 'Fecha', 'Antigüedad'],
        sinLectura.map((e: any) => [
          e.sigla, e.modelo || e.tipo || '',
          e._fr.nivel === 'sin_dato' ? 'sin horómetro cargado' : `${Number(e.horomActual).toLocaleString('es-CL')} ${e._unidad}`,
          e.fechaHorom ? String(e.fechaHorom).slice(0, 10) : '—',
          e._fr.dias == null ? '—' : `${e._fr.dias} días`,
        ])
      );
    }

    // ── 2. STOCK CRÍTICO (filtros + lubricantes) ────────────────
    const filtros = await get('stock_filtros?select=descripcion,nParte,equipoModelo,stockBodega,consumoMes,proyMes,pendiente');
    const filtrosCriticos = filtros
      .map((f: any) => ({ ...f, _e: calcStockEstado((f.stockBodega || 0) + (f.pendiente || 0), f.consumoMes || f.proyMes || 0, null) }))
      .filter((f: any) => f._e.nivel === 'COMPRAR');

    const lubs = await get('lubricantes?select=nombre,stock,consumoMes,proyMes');
    const lubsCriticos = lubs
      .map((l: any) => ({ ...l, _e: calcStockEstado(l.stock || 0, l.consumoMes || l.proyMes || 0, null) }))
      .filter((l: any) => l._e.nivel === 'COMPRAR');

    if (filtrosCriticos.length > 0 || lubsCriticos.length > 0) {
      const totalStock = filtrosCriticos.length + lubsCriticos.length;
      totalItems += totalStock;
      resumen.push(`${totalStock} ítem(s) de stock crítico`);
      secciones += `<h3>🔴 Stock crítico — sin cobertura para el tiempo de reposición</h3>`;
      if (filtrosCriticos.length > 0) {
        secciones += tabla(
          ['Filtro', 'N° Parte', 'Equipo/Modelo', 'Stock', 'Consumo/mes'],
          filtrosCriticos.map((f: any) => [f.descripcion || '', f.nParte || '', f.equipoModelo || '', String((f.stockBodega || 0) + (f.pendiente || 0)), String(f.consumoMes || f.proyMes || 0)])
        );
      }
      if (lubsCriticos.length > 0) {
        secciones += tabla(
          ['Lubricante', 'Stock', 'Consumo/mes'],
          lubsCriticos.map((l: any) => [l.nombre || '', String(l.stock || 0), String(l.consumoMes || l.proyMes || 0)])
        );
      }
    }

    // ── 3. VENCIMIENTOS (documentos/certificaciones) ────────────
    const vencs = await get('vencimientos?select=sigla,vencTipo,proxima,periodicidadMeses');
    // !EXCLUIDOS.has() agregado acá (auditoría 2026-09-14, bug real): EXCLUIDOS
    // se definía pero solo se aplicaba en la sección 1 — un equipo decomisionado
    // con un documento por vencer seguía apareciendo en el correo diario.
    const vencsCriticos = vencs
      .filter((v: any) => v.sigla && !EXCLUIDOS.has(v.sigla))
      .map((v: any) => ({ ...v, _v: calcVencEstado(v.proxima, v.periodicidadMeses != null) }))
      .filter((v: any) => v._v.requiereAtencion)
      .sort((a: any, b: any) => (a._v.dias ?? 0) - (b._v.dias ?? 0));

    if (vencsCriticos.length > 0) {
      totalItems += vencsCriticos.length;
      resumen.push(`${vencsCriticos.length} documento(s) por vencer o vencido(s)`);
      secciones += `<h3>🟡 Documentos por vencer (≤30 días) o vencidos</h3>` + tabla(
        ['Equipo', 'Documento', 'Estado'],
        vencsCriticos.map((v: any) => [
          v.sigla || '', v.vencTipo || '',
          v._v.vencido ? `<b style="color:#c00">VENCIDO (${Math.abs(v._v.dias)}d)</b>` : `Vence en ${v._v.dias}d`,
        ])
      );
    }

    // ── 4. CORRECTIVOS PENDIENTES (backlog) ─────────────────────
    // !EXCLUIDOS.has() agregado acá (auditoría 2026-09-14, mismo bug que
    // vencimientos arriba): un equipo decomisionado con OT abierta seguía
    // sumando al backlog reportado.
    const pendientes = (await get('correctivos?select=sigla,sintoma,fecha,estadoOT&estadoOT=eq.Pendiente'))
      .filter((p: any) => p.sigla && !EXCLUIDOS.has(p.sigla));
    if (pendientes.length > 0) {
      totalItems += pendientes.length;
      resumen.push(`${pendientes.length} correctivo(s) pendiente(s)`);
      secciones += `<h3>🟠 Correctivos pendientes (backlog)</h3>` + tabla(
        ['Equipo', 'Fecha', 'Síntoma'],
        pendientes.map((p: any) => [p.sigla || '', p.fecha || '', (p.sintoma || '').slice(0, 80)])
      );
    }

    // ── 5. EQUIPOS FUERA DE SERVICIO PRORROGADO (≥14 días) ───────
    // Mismo umbral que usa Backlog (kpi.js) para CRÍTICO. Encontrado en
    // auditoría (2026-08): había equipos hasta 88 días fuera de servicio sin
    // ninguna vista que los escalara — solo se veían si alguien entraba a
    // Correctivos y hacía scroll.
    const fueraServicio = await get(
      `correctivos?select=sigla,fechaEntrada,sintoma&estatusEq=eq.${encodeURIComponent('Fuera de Servicio')}&fechaSalida=is.null`
    );
    const hoyMs = Date.now();
    // !EXCLUIDOS.has() agregado acá (auditoría 2026-09-14, el más grave de
    // los 3: un equipo decomisionado normalmente queda "Fuera de Servicio"
    // para siempre — sin fechaSalida — así que sin este filtro aparecía en
    // ESTE correo TODOS LOS DÍAS, en rojo, mezclado con alertas reales).
    const fueraServicioProlongado = fueraServicio
      .filter((f: any) => f.fechaEntrada && f.sigla && !EXCLUIDOS.has(f.sigla))
      .map((f: any) => ({ ...f, dias: Math.round((hoyMs - new Date(f.fechaEntrada + 'T00:00:00').getTime()) / 86400000) }))
      .filter((f: any) => f.dias >= 14)
      .sort((a: any, b: any) => b.dias - a.dias);
    if (fueraServicioProlongado.length > 0) {
      totalItems += fueraServicioProlongado.length;
      resumen.push(`${fueraServicioProlongado.length} equipo(s) fuera de servicio ≥14 días`);
      secciones += `<h3>⛔ Equipos fuera de servicio prolongado (≥14 días)</h3>` + tabla(
        ['Equipo', 'Desde', 'Días fuera', 'Síntoma'],
        fueraServicioProlongado.map((f: any) => [f.sigla || '', f.fechaEntrada || '', `<b style="color:#c00">${f.dias}</b>`, (f.sintoma || '').slice(0, 80)])
      );
    }

    // ── 6. CIERRES SIN EVIDENCIA (últimos 7 días) ────────────────
    // OT cerradas recientemente sin ningún texto en 'solución' — no queda
    // constancia de qué se hizo. Ventana de 7 días (no todo el histórico,
    // que ya son cientos) para que el correo avise de casos NUEVOS, no
    // repita para siempre el mismo backlog acumulado.
    const hace7dias = new Date(hoyMs - 7 * 86400000).toISOString().slice(0, 10);
    const recientes = await get(`correctivos?select=sigla,fecha,sintoma,solucion,estadoOT,tipo&fecha=gte.${hace7dias}`);
    // !EXCLUIDOS.has() agregado acá (auditoría 2026-09-16, segunda pasada: esta
    // sección se había quedado fuera de la corrección original de EXCLUIDOS —
    // sin manifestación verificada hoy, pero mismo hallazgo que las secciones 3/4/5).
    const cierresSinEvidencia = recientes.filter((o: any) =>
      o.sigla && !EXCLUIDOS.has(o.sigla) &&
      (o.tipo === 'Correctivo' || o.tipo === 'Falla Operacional') &&
      (!o.estadoOT || o.estadoOT === 'Cerrada') &&
      !(o.solucion && String(o.solucion).trim())
    );
    if (cierresSinEvidencia.length > 0) {
      totalItems += cierresSinEvidencia.length;
      resumen.push(`${cierresSinEvidencia.length} cierre(s) reciente(s) sin solución documentada`);
      secciones += `<h3>📋 Cierres sin evidencia — últimos 7 días</h3>` + tabla(
        ['Equipo', 'Fecha', 'Síntoma'],
        cierresSinEvidencia.map((o: any) => [o.sigla || '', o.fecha || '', (o.sintoma || '').slice(0, 80)])
      );
    }

    // ── 7. DOCUMENTACIÓN POR TÉCNICO (histórico, no ventana de días) ────
    // A diferencia de la sección 6 (casos nuevos), esto es un patrón de fondo:
    // mismo cálculo y mismos umbrales que la vista "Documentación por Técnico"
    // en Correctivos (ot.js, solo admin) — 15+ OT cerradas para tener muestra
    // suficiente, <50% documentado para no listar a todos, solo a quien
    // realmente amerita una conversación de terreno.
    const todasCerradas = await get('correctivos?select=tecnico,tipo,estadoOT,solucion');
    const porTecnico: Record<string, { total: number; conSolucion: number }> = {};
    todasCerradas.forEach((o: any) => {
      if (!(o.tipo === 'Correctivo' || o.tipo === 'Falla Operacional')) return;
      if (!(!o.estadoOT || o.estadoOT === 'Cerrada')) return;
      const nombre = String(o.tecnico || '').split('/')[0].trim();
      if (!nombre) return;
      if (!porTecnico[nombre]) porTecnico[nombre] = { total: 0, conSolucion: 0 };
      porTecnico[nombre].total++;
      if (o.solucion && String(o.solucion).trim()) porTecnico[nombre].conSolucion++;
    });
    const tecnicosBajaDocumentacion = Object.entries(porTecnico)
      .map(([nombre, t]) => ({ nombre, total: t.total, pct: Math.round((t.conSolucion / t.total) * 100) }))
      .filter((t) => t.total >= 15 && t.pct < 50)
      .sort((a, b) => a.pct - b.pct);
    if (tecnicosBajaDocumentacion.length > 0) {
      totalItems += tecnicosBajaDocumentacion.length;
      resumen.push(`${tecnicosBajaDocumentacion.length} técnico(s) con baja documentación de cierre`);
      secciones += `<h3>📝 Documentación por técnico — bajo 50%</h3>` + tabla(
        ['Técnico', 'OT cerradas', '% documentado'],
        tecnicosBajaDocumentacion.map((t) => [t.nombre, String(t.total), `<b style="color:#c00">${t.pct}%</b>`])
      );
    }

    // ── 8. ALERTAS DE ACEITE PERSISTENTES ────────────────────────
    // Mismo equipo+componente con 2 muestras SEGUIDAS en ALERTA/PRECAUCION —
    // el laboratorio ya avisó y dio recomendación, y seguía igual en la
    // siguiente muestra. Mismo cálculo que la vista "Análisis de Aceite"
    // (ace.js). Auditoría real (2026-08): pasa el 89% de las veces que sale
    // ALERTA, y solo 15% termina en un correctivo sobre el mismo componente.
    const muestrasAceite = await get('analisis_aceite?select=sigla,componente,fecha,estado&order=fecha.asc');
    const porGrupoAceite: Record<string, { sigla: string; componente: string; fecha: string; estado: string }[]> = {};
    muestrasAceite.forEach((m: any) => {
      // !EXCLUIDOS.has() agregado acá (auditoría 2026-09-16, segunda pasada): mismo
      // hallazgo que la sección 6 — un equipo decomisionado con muestras de aceite
      // cargadas por error seguiría generando alertas en este correo indefinidamente.
      if (!m.sigla || !m.componente || !m.fecha || EXCLUIDOS.has(m.sigla)) return;
      const k = `${m.sigla}|${m.componente}`;
      (porGrupoAceite[k] = porGrupoAceite[k] || []).push(m);
    });
    const esProblema = (m: any) => m.estado === 'ALERTA' || m.estado === 'PRECAUCION';
    const alertasAceitePersistentes: any[] = [];
    Object.values(porGrupoAceite).forEach((muestras) => {
      const ultima = muestras[muestras.length - 1];
      const anterior = muestras[muestras.length - 2];
      if (!anterior) return;
      if (esProblema(ultima) && esProblema(anterior)) alertasAceitePersistentes.push(ultima);
    });
    alertasAceitePersistentes.sort((a, b) => (a.estado === 'ALERTA' ? 0 : 1) - (b.estado === 'ALERTA' ? 0 : 1));
    if (alertasAceitePersistentes.length > 0) {
      totalItems += alertasAceitePersistentes.length;
      resumen.push(`${alertasAceitePersistentes.length} alerta(s) de aceite sin resolver entre muestras`);
      secciones += `<h3>🛢️ Alertas de aceite persistentes</h3>` + tabla(
        ['Equipo', 'Componente', 'Estado', 'Última muestra'],
        alertasAceitePersistentes.map((m: any) => [
          m.sigla || '', m.componente || '',
          `<b style="color:${m.estado === 'ALERTA' ? '#c00' : '#b45309'}">${m.estado}</b>`,
          m.fecha || '',
        ])
      );
    }

    // ── 9. REINGRESOS TEMPRANOS POR TÉCNICO ──────────────────────
    // Mide algo distinto de la sección 7 (documentación): no si queda
    // escrito qué se hizo, sino si lo que se hizo aguantó. Agrupa por
    // equipo+componente y marca cuando el MISMO componente del MISMO
    // equipo vuelve a fallar dentro de 7 días de cerrada la OT anterior —
    // atribuido al técnico que cerró esa OT anterior. Excluye consumibles
    // (neumáticos, GET/cuchillas, filtros, focos): su recurrencia es
    // esperada por desgaste, no indicio de reparación mal hecha.
    const EXCLUIR_REINGRESO = new Set(['Neumáticos', 'GET / Cuchillas', 'Elemento de Desgaste', 'Filtro de Aire', 'Filtro de Combustible', 'Foco/Ampolleta']);
    const otReingreso = await get('correctivos?select=sigla,tecnico,tipo,sintoma,componente,fechaEntrada,fechaSalida');
    const porGrupoReingreso: Record<string, { entrada: string; salida: string | null; tecnico: string }[]> = {};
    otReingreso.forEach((o: any) => {
      if (!(o.tipo === 'Correctivo' || o.tipo === 'Falla Operacional')) return;
      if (!o.sigla || !o.fechaEntrada) return;
      const comp = (o.componente && String(o.componente).trim()) || componenteDeSintoma(o.sintoma);
      if (!comp || EXCLUIR_REINGRESO.has(comp)) return;
      const nombre = String(o.tecnico || '').split('/')[0].trim();
      if (!nombre) return;
      const k = `${o.sigla}|${comp}`;
      (porGrupoReingreso[k] = porGrupoReingreso[k] || []).push({ entrada: o.fechaEntrada, salida: o.fechaSalida || null, tecnico: nombre });
    });
    const porTecnicoReingreso: Record<string, { total: number; reingresos: number }> = {};
    Object.values(porGrupoReingreso).forEach((lista) => {
      const ordenada = lista.slice().sort((a, b) => (a.entrada < b.entrada ? -1 : a.entrada > b.entrada ? 1 : 0));
      ordenada.forEach((actual, i) => {
        if (!actual.salida) return;
        if (!porTecnicoReingreso[actual.tecnico]) porTecnicoReingreso[actual.tecnico] = { total: 0, reingresos: 0 };
        porTecnicoReingreso[actual.tecnico].total++;
        const siguiente = ordenada[i + 1];
        if (siguiente) {
          const dias = diasEntreISO(actual.salida, siguiente.entrada);
          if (dias >= 0 && dias <= 7) porTecnicoReingreso[actual.tecnico].reingresos++;
        }
      });
    });
    const tecnicosAltoReingreso = Object.entries(porTecnicoReingreso)
      .map(([nombre, t]) => ({ nombre, total: t.total, reingresos: t.reingresos, pct: Math.round((t.reingresos / t.total) * 100) }))
      .filter((t) => t.total >= 15 && t.pct >= 15)
      .sort((a, b) => b.pct - a.pct);
    if (tecnicosAltoReingreso.length > 0) {
      totalItems += tecnicosAltoReingreso.length;
      resumen.push(`${tecnicosAltoReingreso.length} técnico(s) con reingreso temprano alto`);
      secciones += `<h3>🔁 Reingresos tempranos por técnico — 15%+</h3>` + tabla(
        ['Técnico', 'OT en base', 'Reingresos ≤7d', '% reingreso'],
        tecnicosAltoReingreso.map((t) => [t.nombre, String(t.total), String(t.reingresos), `<b style="color:#c00">${t.pct}%</b>`])
      );
    }

    // ── Enviar (o no, si no hay nada urgente) ───────────────────
    if (totalItems === 0) {
      await registrarSaludCron(SUPABASE_URL, SERVICE_KEY, 'alerta-pm', true, 'ok — nada urgente hoy');
      return new Response(JSON.stringify({ ok: true, enviado: false, motivo: 'Nada urgente hoy' }), { status: 200 });
    }

    const html = `
      <h2>🔴 SistemaMP Centinela — resumen diario</h2>
      <p>${resumen.join(' · ')}.</p>
      ${secciones}
      <p style="color:#888;font-size:12px;margin-top:16px">Alerta automática diaria de SistemaMP Centinela. Se repite mientras siga pendiente.</p>`;

    const er = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: REMITENTE,
        to: DESTINATARIOS,
        subject: `🔴 ${totalItems} alerta(s) — SistemaMP Centinela`,
        html,
      }),
    });

    const erData = await er.json();
    if (!er.ok) {
      await registrarSaludCron(SUPABASE_URL, SERVICE_KEY, 'alerta-pm', false, `Resend rechazó el envío: ${JSON.stringify(erData).slice(0, 300)}`);
      return new Response(JSON.stringify({ ok: false, error: 'Resend rechazó el envío', detalle: erData }), { status: 500 });
    }

    // ── WhatsApp (Twilio) — best-effort, canal adicional ────────
    // Un resumen corto (una línea por sección con algo urgente), no las
    // tablas completas del correo. Si faltan credenciales de Twilio o no
    // hay destinatarios configurados, se omite sin afectar el resultado
    // del correo (que ya se mandó bien arriba) — WhatsApp nunca puede
    // hacer fallar la alerta principal.
    const TWILIO_ACCOUNT_SID = Deno.env.get('TWILIO_ACCOUNT_SID');
    const TWILIO_AUTH_TOKEN = Deno.env.get('TWILIO_AUTH_TOKEN');
    const TWILIO_WHATSAPP_FROM = Deno.env.get('TWILIO_WHATSAPP_FROM'); // ej. "whatsapp:+14155238886"
    let whatsapp: { enviado: boolean; motivo?: string; resultados?: any[] } = { enviado: false, motivo: 'No configurado' };

    if (TWILIO_ACCOUNT_SID && TWILIO_AUTH_TOKEN && TWILIO_WHATSAPP_FROM && DESTINATARIOS_WHATSAPP.length > 0) {
      const textoWhatsApp =
        `🔴 *SistemaMP Centinela* — ${totalItems} alerta(s) hoy\n\n` +
        resumen.map((r) => `• ${r}`).join('\n') +
        `\n\nDetalle completo en el correo o en el Dashboard.`;
      const authHeader = 'Basic ' + btoa(`${TWILIO_ACCOUNT_SID}:${TWILIO_AUTH_TOKEN}`);
      const resultados = await Promise.all(
        DESTINATARIOS_WHATSAPP.map(async (numero) => {
          const destino = numero.startsWith('whatsapp:') ? numero : `whatsapp:${numero}`;
          try {
            const rt = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${TWILIO_ACCOUNT_SID}/Messages.json`, {
              method: 'POST',
              headers: { Authorization: authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
              body: new URLSearchParams({ From: TWILIO_WHATSAPP_FROM, To: destino, Body: textoWhatsApp }),
            });
            const rtData = await rt.json();
            return { numero, ok: rt.ok, sid: rtData?.sid, error: rt.ok ? undefined : rtData };
          } catch (e) {
            return { numero, ok: false, error: String(e) };
          }
        })
      );
      whatsapp = { enviado: resultados.some((r) => r.ok), resultados };
    }

    // Registro en salud_crons (auditoría 2026-09: alerta-pm corría a diario
    // sin dejar ningún rastro propio — un fallo real de este correo pasaba
    // inadvertido hasta que alguien notaba que dejó de llegar. Mismo patrón
    // ya usado por backup-diario/whatsapp-webhook/email-webhook.)
    await registrarSaludCron(SUPABASE_URL, SERVICE_KEY, 'alerta-pm', true, `ok — ${totalItems} alerta(s)`);
    return new Response(
      JSON.stringify({ ok: true, enviado: true, resumen, resend_id: erData.id, whatsapp }),
      { status: 200 }
    );
  } catch (e) {
    await registrarSaludCron(SUPABASE_URL, SERVICE_KEY, 'alerta-pm', false, String(e));
    return new Response(JSON.stringify({ error: String(e) }), { status: 500 });
  }
});
}
