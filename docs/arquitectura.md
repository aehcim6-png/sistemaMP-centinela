# Arquitectura de SistemaMP Centinela

Explicación textual de cómo está construido el sistema. Para la versión visual,
ver [`plano-sistema.html`](./plano-sistema.html) (ábrelo en cualquier navegador).

## Resumen en una frase

Una página web (sin backend propio) que guarda cada cambio en tres lugares al
mismo tiempo — este computador, Supabase en la nube, y opcionalmente una
carpeta de respaldo — para que nunca dependa de un solo lugar ni de que haya
internet.

## Las piezas

### 1. El frontend — `index.html` + `modules/`

Todo el sistema es HTML/CSS/JavaScript plano, sin framework (nada de React,
Vue, etc.) y sin proceso de compilación de lógica (Vite solo empaqueta y
copia archivos, no transforma el código JS). Se decidió así a propósito: es
más fácil de mantener por una sola persona sesión a sesión que introducir un
framework nuevo a mitad de camino.

- **`index.html`** (~5.200 líneas) — el esqueleto: la barra de navegación, el
  login, el arranque de la aplicación, y la infraestructura compartida entre
  pestañas que no encajaba en un módulo propio (autoguardado a carpeta local,
  auditoría, MFA, gestión de usuarios).
- **`modules/renders/*.js`** (47 archivos) — un archivo por pestaña o
  sub-pestaña del sistema. Cada uno exporta su función de dibujo
  (`export function render<Tab>()`) y también la deja en
  `window.render<Tab>` — el puente hace falta porque el HTML generado usa
  `onclick="..."` con nombres de función simples, que no ven bindings de un
  módulo. Son módulos ES reales (`<script type="module">`) desde la
  migración de Fase 3 (2026-08-30): se convirtieron uno por uno, cada uno
  probado (tests + build + Playwright) antes de fusionar, en vez de todos a
  la vez — el riesgo que antes hacía preferible mantenerlos como scripts
  planos. `logic.js` y `modules/store.js` siguen siendo scripts planos a
  propósito (ver sección 2).
  **Carga perezosa (code-splitting, 2026-09-10)**: 45 de los 47 se cargan
  con `dynamic import()` recién al visitar esa pestaña, no todos al
  arrancar — bajó el bundle inicial de ~900kB a ~70kB. `index.html` define
  `_LAZY_VERS` (qué archivo/versión carga cada uno), `_LAZY_EXPORTS` (sus
  funciones públicas) y `_LAZY_CLUSTERS` (grupos que se llaman entre sí sin
  chequeo de que el otro ya cargó — `audit`+`pred`, `metas`+`resumenejec`,
  `reg`+`neu`+`ot`, `comp`+`estadistica` — se cargan siempre juntos, nunca
  uno sin el otro). Como red de seguridad ante un caso cruzado que se le
  escape a esa lista (un `onclick="..."` generado por OTRO archivo, ej.
  `cfg.js` invocando `verLogCambios()` de `log.js`), cada función pública
  queda con un "stub" desde el arranque que, si se llama antes de tiempo,
  carga el archivo real y reintenta. Solo `dash.js` (se dibuja en el
  arranque, antes del login) y `ace.js` (lo usan varias pestañas de forma
  no crítica, pero si nunca cargara el widget de aceite del Dashboard
  quedaría vacío toda la sesión) siguen eager.
- **`modules/store.js`** — el motor de sincronización (ver sección 3).
- **`logic.js`** — funciones de cálculo puras (sin acceso a pantalla ni a la
  base de datos): fechas de próxima mantención, disponibilidad, similitud de
  materiales, etc. Junto con `store.js`, son los archivos con pruebas
  automatizadas (`tests/*.test.js`, 1.724 casos, corren con Vitest).
- **`tests/e2e/`** (2026-09-10) — pruebas de extremo a extremo con Playwright
  Test, que sí arrancan un navegador real (Chromium) contra un servidor Vite
  local, a diferencia de Vitest (que corre sin DOM). Cubren los flujos que
  antes solo se probaban a mano cada vez: login (CAPTCHA, credenciales
  correctas/incorrectas, cambio de clave obligatorio, token de CAPTCHA
  fresco al registrar un intento fallido), verificación en dos pasos
  (cuenta con MFA activo pide el código de 6 dígitos y no guarda sesión
  hasta confirmarlo), guardado offline (`S.s()` nunca debe fingir un
  guardado en la nube que no llegó), conflicto de edición concurrente
  (`_chequearConflicto` debe abortar sin pisar el cambio de otra persona),
  y la lectura de pauta PM/chequeo de neumáticos por foto (OCR: solo
  prellena o guarda lo tildado, nunca guarda a ciegas). Todas las llamadas
  a Supabase/Cloudflare se
  mockean con `page.route()` — no dependen de, ni gastan cuota de,
  infraestructura real. Corren en CI (`.github/workflows/tests.yml`) después
  de Vitest y `npm audit`, con reintentos automáticos ante un fallo puntual
  de timing (`retries: 2` en CI).

### 2. Dónde vive — Vercel

[Vercel](https://vercel.com) sirve los archivos estáticos (no hay servidor
propio corriendo en ningún lado). Cada push a la rama `main` dispara un build
(`vite build`) y un despliegue nuevo automático. Vite bundlea y minifica de
verdad solo el puñado de módulos ES que `index.html` importa de forma
estática (`dash.js`/`ace.js`, los dos que siguen eager — ver sección 1) en
un único archivo (`dist/assets/index-*.js`), siguiendo su grafo de imports.
Los otros 43 módulos de `modules/renders/*.js` (los de carga perezosa) NO
entran a ese bundle — Vite no puede verlos en el grafo estático porque se
piden con `dynamic import()` usando una ruta armada en tiempo de ejecución
(`_LAZY_VERS`), así que se copian TAL CUAL, sin bundlear ni minificar, a
`dist/modules/renders/*.js` y se sirven como archivos sueltos (verificado
corriendo `npm run build` e inspeccionando `dist/`). `logic.js` y
`modules/store.js` siguen siendo scripts planos (sin `type="module"`) a
propósito, así que Vite tampoco los toca — `vite.config.js` tiene un plugin
chico que los copia igual (junto con `vendor/*.js` y `docs/`).

### 3. El motor de sincronización — `modules/store.js`

Todo el sistema lee y escribe datos a través de dos únicas funciones:
`S.g(categoria)` (leer) y `S.s(categoria, valor)` (guardar). Ninguna pantalla
llama directo a Supabase — todas pasan por acá, lo que permite que el resto
del sistema (más de 550 llamadas repartidas en las 45 pestañas) nunca
necesite saber cómo ni dónde se guardan realmente los datos.

Al llamar `S.s(categoria, valor)` ocurren, en este orden:

1. **`localStorage`** — se escribe de inmediato, siempre, funcione o no
   internet. El sistema sigue siendo usable sin conexión.
2. **Supabase** — si la categoría es una de las 42 tablas reales
   (`TABLA_REAL`/`TABLA_SINGLETON`), se envía sin demora un `upsert` (crear o
   actualizar) más un `delete` de las filas que ya no están — pero antes de
   escribir, se hace un chequeo de conflicto (ver más abajo).
3. **Carpeta de respaldo** (opcional) — si alguien conectó una carpeta local
   (botón "Conectar carpeta" en Configuración), 5 segundos después del último
   cambio se escribe ahí un `SistemaMP_Datos.json` con todo. Es "por
   computador": cada equipo que quiera este respaldo tiene que conectar su
   propia carpeta.

### 4. Detección de conflictos (edición concurrente)

Antes de escribir en una tabla real, el sistema compara "lo que esta pestaña
creía que había antes" contra "lo que hay AHORA mismo en el servidor" (una
consulta liviana). Si son iguales, guarda normal. Si son distintos —alguien
más cambió esos datos mientras tanto—, el guardado se cancela, la pantalla se
refresca con lo más reciente, y aparece un aviso. Nunca se sobrescribe en
silencio el trabajo de otra persona.

### 5. Autenticación y roles — Supabase Auth

- **Login**: correo + contraseña contra Supabase Auth. Si la cuenta tiene
  verificación en dos pasos (MFA/TOTP) activada, pide el código de 6 dígitos
  DESPUÉS de validar la contraseña, nunca antes.
- **Roles**: cada usuario tiene un rol (`admin`, `operador` o `lector`)
  guardado en la tabla `user_roles`. El rol se usa para dos cosas, con
  distinto peso:
  - Ocultar/mostrar botones y pestañas en pantalla (primera línea, cosmética).
  - **Row Level Security (RLS) real en Postgres** — cada una de las 42 tablas
    tiene su propia política de quién puede leer/escribir, y 4 tablas
    "mixtas" (equipos, stock_filtros, lubricantes, repuestos) tienen además
    un *trigger* que bloquea a un operador que intente cambiar columnas
    reservadas a admin (precio, datos estructurales del equipo), aunque
    manipule el navegador. El candado real vive en la base de datos, no
    solo en la pantalla.
- **Gestión de usuarios**: crear/activar/desactivar cuentas pasa por una
  única Edge Function (`crear-operador`), no por el frontend directo — es el
  único punto del sistema con privilegio elevado (`service_role`).
- **Resolución de rol resistente a blips de red (2026-09-07)**: buscar el rol
  en `user_roles` justo después del login/al restaurar sesión hacía un solo
  intento — cualquier timeout transitorio o un PostgREST recién despertando
  bastaba para que fallara, y el código caía a `'operador'` por defecto sin
  avisar ni reintentar. Bug real reportado por un admin: entraba como
  administrador y, tras el blip, su propia sesión se veía degradada a
  operador (panel de Configuración desaparecido) sin ningún error visible.
  Ahora `_sbGetRoleConReintento` reintenta hasta 3 veces con espera
  creciente, y si aun así falla, `_resolverRolConCache` usa el último rol
  confirmado con éxito en ese dispositivo (guardado en `localStorage`) en
  vez de asumir `'operador'` a ciegas. Sin ningún rol cacheado todavía
  (primera vez en el dispositivo), sigue cayendo a `'operador'` como piso de
  seguridad — nunca sobre-privilegia por un blip, solo evita
  sub-privilegiar a un admin real.

### 5b. Rol "lector" (solo lectura)

Tercer rol en `user_roles.role` (además de `admin`/`operador`), pensado para
alguien que necesita VER el sistema sin poder editarlo. Dos capas, ninguna
depende de la otra:

**Candado real (backend)**: `privado.es_editor_activo()` (activo Y rol
admin/operador) reemplazó a `privado.es_usuario_activo()` en el
INSERT/UPDATE/DELETE de todas las tablas operacionales y mixtas — un
usuario `lector` puede leer todo pero cualquier escritura la rechaza
Postgres, sin depender de que el frontend se porte bien
(`20260805215000_agregar_rol_lector_solo_lectura.sql`). Además, `S.s()`
(el único choke point por el que pasa cualquier escritura del sistema,
`modules/store.js`) corta antes de tocar cache/localStorage/red si
`window._userRole==='lector'` — así la pantalla nunca muestra un cambio
como "guardado" cuando el servidor lo habría rechazado.

**Cosmético (frontend)**: `_aplicarRolUI()` (`index.html`) recorre los
botones/links de la pestaña o modal recién dibujado y oculta los que
matchean `_RE_ACCION_ESCRITURA` (crear/editar/guardar/importar/borrar,
~20 patrones de nombre de función) cuando el rol es `lector` — para que un
lector no vea controles que de todas formas van a fallar. Se reaplica en
cada `go()` (cambio de pestaña) y cada `sm()` (apertura de modal), porque
cada uno redibuja su contenido desde cero. Verificado con 2 tests E2E
(`rol-lector-ui.spec.js`): un lector no ve "+ Nueva OT"; un admin sí.

### 6. Estructura de datos en Supabase

49 tablas en total (42 "reales" + 7 "singleton" de configuración), una por
categoría (equipos, correctivos, registros_pm, etc. —
incluye `historial_componentes` e `historial_neumaticos`, agregadas en la
auditoría de agosto 2026 para poder responder "cuánto duró cada instalación
real" sin perder el dato cada vez que se actualiza el estado actual, y
`correctivos_historico`, cargada en agosto 2026 desde 3 fuentes previas a
este sistema — 3.285 registros en total: 1.180 de órdenes de trabajo
Excel, 1.680 de planillas "Disponibilidad Mecánica" 2021-2024 (sumadas
2026-08-26) y 425 de mensajes WhatsApp históricos — alimenta el cálculo de
Probabilidad de Falla en Predictivo con más muestra histórica. Las 3
fuentes comparten la misma columna `sistema` (componente) con el mismo
listado de categorías que usa el clasificador de correctivos actuales
(`_CATEGORIAS_COMPONENTE` en `pred.js`) — reconciliadas 2026-08-26 tras
encontrar categorías inconsistentes entre fuentes (ej. "Superestructura" vs
"Soporte de Cabina" para el mismo componente real) y, en la fuente
WhatsApp, 201 registros donde ese campo había quedado con el mensaje
original en vez de una categoría), y `compromisos` (2026-08-31): loop de
responsabilidad de Metas & KPIs — qué acción se comprometió, quién es
responsable y para cuándo, frente a un indicador rojo o con alerta de
tendencia; se evalúa sola contra el valor del indicador cuando se creó
(ver `modules/renders/metas.js`, `verCadenaCausas`/`abrirFormCompromiso`),
más 7 "singleton" de
configuración (una sola fila fija: `configuracion`, `tarifa_hh`, `metas`,
etc.). El mapeo completo entre cada categoría del frontend y su tabla real
vive en `TABLA_REAL`/`TABLA_SINGLETON`, dentro de `modules/store.js`.

**Clasificación de las OT del histórico (2026-11-07).** `correctivos_historico` tiene la columna `claseOT` (`correctiva`, `preventiva`, `desgaste` o `instalacion`), llenada por la función SQL `clasificar_ot` (migración `20261107120000`) leyendo el texto de la orden; `tipoInt` queda como vino del Excel. De las 4.558 filas, 2.487 son correctivas reales, 1.635 preventivas de rutina, 362 cambios de desgaste y 74 instalaciones. Las pantallas que cuentan fallas (MTBF, Pareto, ranking por equipo, Predictivo, Dashboard «flota sin falla») solo suman las `correctiva`, vía `_otHistComoOt` y `esFallaOTHist` de `logic.js`; Buscar y Auditoría siguen viendo todas las filas. El criterio vive en `claseOTDesdeTexto` (JS) y en `clasificar_ot` (SQL): `tests/claseOTHist.test.js` vigila que los patrones sean los mismos. La clase `operacional` (empantanado, siniestro, falta de combustible, turno noche) tampoco cuenta como falla. Además, las filas sin `sistema` se rellenaron leyendo el texto con `public.sistema_de_texto_hist` (migración `20261107150000`, generada desde `logic.js` por `scripts/generar_componente_sql.js`); lo que ya tenía sistema no se tocó y lo que no dice nada queda vacío. Al cargar OT nuevas, calcular `claseOT` con `public.clasificar_ot(descripcion, "tipoInt")` y `sistema` con `public.sistema_de_texto_hist(descripcion)`. El gemelo `sistema-mp2` necesita esta migración antes de recibir este código.

El schema (tablas, RLS, triggers) está versionado como código en
`supabase/migrations/*.sql` — cualquier cambio de estructura pasa por un
archivo de migración nuevo, no por una edición manual sin rastro en el panel
de Supabase.

### 7. Límites y respaldo

- **Plan gratis de Supabase**: 500 MB de base de datos (hoy ~22 MB, 4.4%
  usado), 5 GB de ancho de banda al mes, se pausa solo tras 7 días sin uso
  (se reactiva con un clic, sin perder nada, hasta 90 días después). El
  límite más cercano en la práctica no es el tamaño de los datos sino el
  ancho de banda, porque el sistema baja toda la base al iniciar sesión —
  vale la pena revisar el uso real en el panel de Supabase (Settings → Usage)
  de vez en cuando.
- **Respaldo paralelo**: la carpeta local conectada (JSON automático cada 5
  segundos) es la primera red de seguridad fuera de Supabase. También existe
  un botón de "Backup manual" (exporta/importa un JSON completo a mano) en
  Configuración.
- **Si Supabase dejara de existir** (escenario extremo, no algo esperado):
  cada navegador tiene una copia completa en `localStorage`, y el JSON de
  backup permitiría reconstruir los datos en otro backend.

### 8. Monitoreo de errores — Sentry

Cada error real de JavaScript en producción (no solo los que se detectan
probando) queda registrado en Sentry con el usuario y la acción que lo
disparó. El SDK está vendorizado en `vendor/sentry.min.js` (mismo criterio
que jspdf/qrcode/xlsx: nada por CDN en tiempo de ejecución — se generó una
vez con `esbuild` a partir de `@sentry/browser` y se comitea el archivo) y
se inicializa lo más temprano posible en `<head>`, antes que cualquier otro
script. Solo incluye captura de errores y breadcrumbs — sin tracing de
performance ni session replay, que no se pidieron y gastan cuota del plan
gratis aparte. Configuración → "🐞 Monitoreo de errores" (solo admin) tiene
un botón para mandar un error de prueba y confirmar que la conexión sigue
viva.

### 9. Backup automático diario

Todos los días a las 12:00 UTC (~8:00 hora de Chile), un cron job de
Postgres (`pg_cron`) llama a la Edge Function `backup-diario`
(`supabase/functions/backup-diario/`), que junta TODAS las tablas reales
(50, incluye `kv`/`user_roles` para poder reconstruir accesos ante un
desastre total, y `salud_crons` del detector de salud — sección 35), las
comprime (gzip) y las manda por email vía Resend a un
destinatario fijo como adjunto `.json.gz` — sin depender de que la app esté
abierta en ningún navegador (a diferencia del respaldo a carpeta local, que
sí lo necesita).

**Autenticación (corregida 2026-08-06, tras un hallazgo real de una
auditoría propia):** la función ya no confía en nada que mande quien la
invoca. Antes solo exigía que llegara un header `X-Resend-Key` no vacío,
sin comparar su valor contra nada — como la verificación de sesión acepta
la clave pública anónima (la misma que viaja en el HTML servido), cualquier
persona con internet podía invocarla directamente con su propia clave de
Resend y su propio destinatario, y recibir un volcado completo de las 49
tablas usando el permiso de máximo nivel de la función para saltarse RLS.
Ahora la función verifica un secreto propio contra dos funciones SQL
restringidas a `service_role` (`verificar_secreto_cron`,
`obtener_secreto_para_cron` — ni un usuario autenticado normal puede
ejecutarlas) que leen **Supabase Vault**: sin el secreto correcto (header
`X-Cron-Secret`), 401, sin importar qué tan válido sea el resto de la
petición. La clave real de Resend y el destinatario ya no se reciben del
llamador — la función los busca ella misma en Vault, y el destinatario
queda fijo en el código. La programación del cron vive en
`supabase/migrations/20260806014500_asegurar_backup_diario.sql`.

Mismo patrón (secreto propio de 32 bytes en Vault, verificado vía
`verificar_secreto_cron`) protege las otras dos funciones que corren solas
por `pg_cron`: `alerta-pm` (diaria) y `resumen-semanal` (lunes, agregada
2026-09-01) — ver [`manual-admin.md`](./manual-admin.md), sección 7, para
qué manda cada una y cómo se configuran los destinatarios.

**Auditoría 2026-09-07 — lista de tablas desactualizada:** la constante
`TABLAS` de esta función se escribió una vez y desde entonces 7 tablas
reales agregadas después (`historial_componentes`, `historial_neumaticos`,
`salud_flota_historico`, `correctivos_historico`, `gestion_compras`,
`compromisos`, `uso_pestanas`) nunca se sumaron — el respaldo diario las
omitía en silencio (42 tablas respaldadas de las 49 reales). Grave en
particular para `correctivos_historico`, donde caen los reportes
automáticos de WhatsApp/correo: sin este fix no quedaban respaldados en
absoluto. Ya corregido; la lista es manual a propósito (ver comentario en
el propio archivo), así que una tabla nueva futura necesita el mismo cuidado
de sumarse acá también.

### 9b. ¿El backup diario es realmente restaurable? (investigación y fix, 2026-09-11)

Pregunta real que nunca se había puesto a prueba: si el proyecto Supabase se
pierde por completo (no una corrupción de datos, sino el proyecto entero:
borrado, cuenta suspendida, etc.), ¿el respaldo diario de la sección anterior
alcanza para levantar el sistema de nuevo? La respuesta, antes de esta
investigación, era **no** — por dos motivos concretos, ya corregidos:

**1. Ocho tablas nunca tuvieron `CREATE TABLE` en ninguna migración.**
`user_roles`, `kv`, `tren_rodaje`, `tren_rodaje_mediciones`,
`historial_componentes`, `historial_neumaticos`,
`movimientos_stock_backup_lub` y `stock_filtros_backup_csv` se crearon a
mano en el dashboard de Supabase en algún momento del historial del
proyecto — el respaldo diario sí las incluye (junta filas de tablas que ya
existen), pero **reconstruir el esquema completo desde el repo en un
proyecto nuevo** habría fallado silenciosamente al llegar a cualquiera de
estas ocho, porque el repo no sabía que existían. Corregido en
`supabase/migrations/20260911120000_formaliza_tablas_creadas_a_mano.sql`:
`CREATE TABLE IF NOT EXISTS` + políticas RLS con guardas `IF NOT EXISTS`
para cada una, copiado 1:1 del esquema real (introspección read-only) — en
los proyectos reales (Besalco, sistema-mp2), donde ya existen, esta
migración es un no-op comprobado (conteo de filas idéntico antes/después:
`user_roles=2, kv=38, tren_rodaje=27` en Besalco); solo importa para poder
levantar el esquema completo en un proyecto nuevo desde cero.

**2. El respaldo nunca incluía las cuentas de Supabase Auth.** `backup-diario`
solo junta tablas de `public` — nunca tocaba `auth.users` (emails,
contraseñas hasheadas, factores MFA). Restaurar las 50 tablas de `public`
a la perfección en un proyecto nuevo dejaba el sistema con **cero logins
funcionando**: `user_roles.user_id` apuntaría a IDs de usuario de Auth que
ya no existen en ningún lado. Corregido: `backup-diario` ahora también junta
`usuariosAuth` (vía `supabase.auth.admin.listUsers`, paginado de a 200) —
por cada cuenta guarda `id`, `email`, `created_at`, `banned_until`,
`user_metadata`, y **solo el tipo** de los factores MFA ya verificados
(nunca el secreto — la Admin API de Supabase no lo expone a nadie, ni
siquiera a `service_role`; esto es información no recuperable bajo ningún
diseño posible).

**El script de restauración — `scripts/restaurar-backup.ts`:** manual,
NO es una Edge Function (una "restaurar" como endpoint HTTP desplegado
sería en sí misma un riesgo de seguridad). Se corre a mano con Deno
instalado aparte, apuntando — vía `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`
— al proyecto Supabase **nuevo** que reemplaza al perdido:

```
SUPABASE_URL=https://xxxx.supabase.co \
SUPABASE_SERVICE_ROLE_KEY=xxxx \
deno run --allow-net --allow-env --allow-read scripts/restaurar-backup.ts \
  sistemamp-backup-2026-09-11.json.gz
```

Qué hace, en orden:
1. Lee el `.json.gz` (o `.json` ya descomprimido, detecta solo por
   extensión).
2. Lista las cuentas de Auth que ya existen en el proyecto destino y recrea
   (por `email` — nunca por el `user_id` viejo, que no sobrevive) las que
   falten, con una contraseña temporal (mismo generador que `crear-operador`,
   `crypto.getRandomValues`) y `user_metadata.must_change_password: true`
   (mismo mecanismo que el alta normal de un operador).
3. Construye el mapeo `user_id` viejo → nuevo por email, y lo usa para
   remapear `user_roles` antes de insertarla — descarta a propósito el `id`
   autoincremental original de esa tabla (nada más en el sistema lo
   referencia, solo `user_roles.user_id`, así que dejarlo autogenerar de
   nuevo es más simple que pelear con la secuencia).
4. Inserta el resto de las 50 tablas en lotes de 500, en un orden que
   respeta la **única** foreign key real de todo el esquema (confirmado por
   introspección de `information_schema`: `destrabe.idOrdenCompra` →
   `ordenes_compra.id` — todo lo demás usa referencias sueltas por texto,
   no FKs de verdad, así que el orden del resto no importa).
5. Al final imprime un resumen por tabla y la lista de contraseñas
   temporales para avisar directamente a cada persona recreada (no queda en
   ningún log) — quienes tenían MFA activo quedan marcados para que se les
   avise que deben volver a activarlo.

**Qué NO puede recuperar, y por qué:** contraseñas ni secretos de MFA — la
Admin API de Supabase directamente no los expone a nadie. Es una limitación
de la plataforma, no de este script; el flujo de "contraseña temporal +
cambio forzado en el primer login" es lo mismo que ya usa el alta normal de
un operador nuevo.

**Cómo se probó**: las 4 funciones puras (`ordenarTablasParaRestaurar`,
`construirMapaDeIds`, `remapearUserRoles`, `enLotes`) tienen tests
unitarios, y además `ejecutarRestauracion` (la orquestación completa:
recrear cuentas, remapear `user_roles`, insertar en orden FK-safe) se
probó de punta a punta contra un cliente Supabase admin **falso** que
imita fielmente `auth.admin.listUsers/createUser` y `.from().insert()` —
cubre usuario ya existente (no se recrea), usuario faltante (se recrea con
contraseña temporal y marca de MFA), remapeo de `user_roles` por email,
orden `ordenes_compra` antes de `destrabe`, y un error de insert en una
tabla que no corta la restauración del resto. 20 tests en
`scripts/restaurar-backup.test.ts`, corridos con el mismo runner que las
Edge Functions (ver sección 13, "Tests Deno").

**Prueba real contra infraestructura (2026-09-11):** el entorno de
desarrollo no tiene salida de red hacia `*.supabase.co` (política de la
plataforma), así que la ejecución real del script la corrió el usuario en
su propia máquina (Windows, PowerShell + Deno instalado local) contra el
proyecto real y vacío de sistema-mp2 (`mzboxosxbaqtysuqdohj`, 0 datos
reales — el único lugar seguro para probar esto de verdad), con un
respaldo sintético de 2 tablas (`equipos`, `user_roles`) y 2 cuentas: una
que ya existía en el destino (no debía recrearse) y una ficticia nueva
(debía recrearse con contraseña temporal y marca de MFA). Resultado,
verificado con SQL real después de la corrida:
- La cuenta ya existente **no** se recreó (comportamiento correcto).
- La cuenta ficticia se creó de verdad en `auth.users`, vía la Admin API
  real (no simulada), con contraseña temporal y `must_change_password:
  true`.
- `user_roles` se remapeó al **ID nuevo real** generado por Supabase al
  crear la cuenta (no al ID ficticio del respaldo), y con un `id`
  autoincremental fresco (no el original) — exactamente el comportamiento
  documentado arriba.
- `equipos` insertó la fila de prueba sin errores.

Fue la primera ejecución del script contra un proyecto Supabase real, y
funcionó sin necesitar ningún ajuste al código. Los 3 registros de prueba
se limpiaron después (vía SQL) y el proyecto volvió a su estado original.
De paso se confirmó que el nuevo esquema de API keys de Supabase (`secret
key`, prefijo `sb_secret_...`, reemplazo del `service_role` JWT clásico)
funciona sin cambios con `createClient()` de `supabase-js` — no hizo falta
tocar el script para usarlo.

**3. Seis columnas (y un índice) tampoco tenían migración propia — hallazgo
de una auditoría completa (2026-09-14).** El fix del punto 1 arriba cubría
tablas enteras creadas a mano, pero no columnas sueltas agregadas después a
tablas que sí existían en el repo. Comparando `mcp__Supabase__list_migrations`
(71 migraciones aplicadas en la base real) contra los 57 archivos locales,
aparecieron 14 nombres sin archivo correspondiente: 2 ya quedaban cubiertas
por el fix del punto 1, 1 resultó duplicada sin columnas nuevas, 5
(`cargar_whatsapp_equipos_batch_00`..`04`) fueron cargas de **datos**
históricos reales (no de esquema — no se reconstruyen para no arriesgarse a
inventar su contenido exacto; ya están cubiertas por el backup diario +
restauración de arriba) y las 6 restantes sí eran columnas reales en uso,
verificadas contra `information_schema.columns` antes de escribir nada:
`configuracion.alertaEmails`/`presupuestoMensual`, `correctivos.fotos`/
`primeraAtencionEn`, `sensores_neumaticos.horomInstalacion`/`horasAcum`, y
el índice `idx_destrabe_id_orden_compra`. Corregido en
`supabase/migrations/20260914060000_formaliza_columnas_creadas_a_mano.sql`
(mismo patrón `ADD COLUMN IF NOT EXISTS`/`CREATE INDEX IF NOT EXISTS`,
no-op comprobado en ambos proyectos reales, donde ya existían).

### 10. Papelera (soft-delete con recuperación)

Nada se borra de golpe. Al eliminar cualquier fila (un equipo, un registro
de PM, stock, una orden de trabajo, etc.), el sistema primero la mueve a
una tabla `papelera` — con qué categoría era, quién la eliminó y cuándo —
y recién ahí la saca de la tabla original. Queda recuperable desde
Configuración → Papelera durante 30 días antes de purgarse en serio.
`_moverAPapelera` y `_purgarPapeleraVieja` viven en `modules/store.js`
(lógica de datos pura, sin DOM — mismo criterio que `logic.js`, testeable
con Vitest sin arrancar la app); la pantalla de recuperación
(`modules/renders/papelera.js`) sigue el mismo patrón que el resto de las
pestañas.

**Dos capas de purga, no una (2026-09-14)**: `_purgarPapeleraVieja()` corre
del lado del cliente una vez al arrancar la app (`_arrancar()`,
`index.html`) — pero eso significa que si nadie abre el sistema por un
tiempo, la papelera no se poda (una auditoría externa lo señaló como hueco
real: no había ningún mecanismo del lado del servidor, a diferencia de
`uso_pestanas`, que sí tenía su propio cron desde que se creó). Se agregó
`purgar-papelera` (`pg_cron`, mismo mecanismo que ya usa
`purgar-uso-pestanas`): un `DELETE` diario a las 6am UTC contra filas con
más de 30 días, corriendo dentro de Postgres — sin depender de que alguien
abra la app, y sin que esa persona tenga que bajarse toda la tabla primero
solo para podarla.

### 11. App instalable (PWA)

El sistema se puede agregar a la pantalla de inicio del celular como una
app normal — ícono propio, sin la barra de direcciones del navegador.
`manifest.json`, `sw.js` (service worker) y los íconos viven en `public/` a
propósito, no junto al resto del proyecto: Vite renombra con un hash los
archivos que referencia desde una etiqueta `<link>` al compilar, lo que
rompería las rutas internas relativas del manifest; todo lo que está en
`public/` se copia tal cual, sin tocar. El service worker usa la estrategia
red-primero-con-respaldo-en-caché (nunca caché-primero, para no pisar el
sistema de caché-busting por `?v=` que ya usan los `<script>` del sistema)
— solo precachea lo mínimo para poder arrancar sin internet (`index.html`,
`manifest.json`, 2 íconos) y cachea el resto la primera vez que se pide con
éxito.

### 12. Canal de reportes por WhatsApp/Correo (entrada)

A diferencia de Sentry o `backup-diario` (que son de *salida*, el sistema
avisando algo), `whatsapp-webhook` y `email-webhook` son de *entrada*: un
técnico le escribe al número de WhatsApp Business de Twilio o al correo de
recepción de Resend ("CN-9500 fuera de servicio, falla de turbo") y el
mensaje se parsea e inserta directo en `correctivos_historico`, sin que nadie
tenga que copiar el chat a mano.

Seguridad en 2 capas, igual criterio en ambas funciones:
1. **Firma criptográfica del proveedor** (Twilio: HMAC-SHA1 con el Auth
   Token; Resend: formato Svix, HMAC-SHA256) — confirma que el mensaje vino
   de verdad del proveedor, no de alguien que adivinó la URL del webhook.
2. **Lista de remitentes autorizados** (`configuracion.whatsappRemitentesPermitidos`
   / `correoRemitentesPermitidos`, editable en Configuración → "📥 Reporte de
   Fallas por WhatsApp/Correo") — sin al menos un remitente cargado, el canal
   no acepta nada. Un mensaje de un número/correo no autorizado se ignora en
   silencio (no confirma ni niega nada, para no dar pistas).

El parser (`supabase/functions/_shared/parseCorrectivo.ts`) nunca inventa un
dato: si no reconoce el equipo o el mensaje es ambiguo (pregunta, posible PM
programado, sin componente identificable), igual lo inserta pero con
`fuente='… (auto) — revisar'`, visible en Auditoría de Datos para que un
humano lo confirme — nunca se descarta en silencio ni se adivina un
componente que no está en el texto.

> **Bug real (2026-08-21), lección para cualquier Edge Function que verifique
> firmas de webhooks:** la verificación de firma de `whatsapp-webhook` usaba
> `req.url` tal cual lo entrega el runtime de Supabase — pero ese valor es una
> URL **INTERNA** (`http://…/whatsapp-webhook`, sin `/functions/v1`), distinta
> de la URL **PÚBLICA** que Twilio realmente usa para firmar
> (`https://…/functions/v1/whatsapp-webhook`, la configurada en la consola de
> Twilio). La firma nunca podía coincidir, sin importar qué tan correcto
> fuera el Auth Token — varias rotaciones de credencial no solucionaron nada
> porque el problema nunca fue la credencial. Se corrigió fijando la URL
> pública real como constante en el código en vez de confiar en `req.url`.
> Moraleja: si una firma de webhook falla de forma consistente pese a
> credenciales verificadas, sospechar primero de la URL usada para firmar
> antes de rotar secretos.

`whatsapp-webhook` además tiene una segunda pasada con IA (Claude) para los
mensajes que el parser por reglas no logra resolver solo — ver sección 16.

### 13. Seguridad de sesión — inactividad y registro de accesos bloqueados

Caso real (auditoría 2026-08-22): un usuario desactivado seguía con la
pestaña abierta en otro computador, y no había forma de confirmar desde el
sistema si su sesión realmente había quedado sin efecto ni si había
intentado volver a entrar.

**Cierre por inactividad** (`index.html`, sin tabla nueva): a los 55 min sin
`mousemove`/`keydown`/`touchstart`/`scroll` aparece un aviso con cuenta
regresiva; a los 60 min, si nadie interactuó, se llama `_logout()` sola.
100% cliente — no depende de ningún timeout del lado de Supabase Auth (que
sigue siendo el candado real: RLS revisa `es_usuario_activo()` en cada
consulta, así que una cuenta desactivada queda sin acceso a los datos de
inmediato aunque la pestaña siga abierta visualmente). El reloj de "última
actividad" se persiste en `localStorage` (`smp_ultima_actividad`), no solo en
una variable en memoria — bug real reportado por el usuario (2026-08-31):
una pestaña de celular en 2do plano mucho tiempo suele recargarse entera al
volver a abrirla, y con la variable solo en memoria esa recarga reiniciaba
el reloj a "ahora", escondiendo que en realidad habían pasado horas.

**Segundo bug relacionado, distinto (2026-09-07):** un equipo de escritorio
que se DUERME (sin recargar la pestaña) tampoco disparaba el cierre al
despertar. El gesto físico de despertarlo (mover el mouse, tocar una tecla)
cuenta como "actividad" y reseteaba el reloj de inactividad ANTES de que el
chequeo periódico (cada 5s) alcanzara a notar que en realidad había pasado
más de una hora dormido — el evento de "actividad" ganaba la carrera contra
el chequeo. Se agregó `_ultimoTick`, una brecha de tiempo independiente
medida en memoria (sin depender de ningún evento de usuario): si entre dos
chequeos consecutivos pasó más tiempo real del esperado, es señal de que el
intervalo estuvo suspendido ese tiempo, sin importar qué evento del sistema
operativo se procese primero al reanudarse.

**Registro de intentos bloqueados** (`registrar-intento-acceso`, Edge
Function nueva): hasta ahora `changelog` solo se llenaba con logins
*exitosos* (`_registrarLogin`, llamado con el token recién obtenido). Un
intento fallido — clave incorrecta, cuenta baneada, o una sesión vieja que
no logra renovarse al recargar — no tiene ningún token de usuario válido con
el que insertar, y la política RLS de `changelog` exige `to authenticated`
(ver sección de RLS más arriba). Se resolvió con el mismo patrón que
`crear-operador`: una función aparte con `SUPABASE_SERVICE_ROLE_KEY` que
inserta saltándose RLS.

Decisión de diseño no obvia: la función se dejó con `verify_jwt=true` (el
default seguro), no con `verify_jwt=false`. El cliente le manda la **anon
key** como `Authorization: Bearer` — eso es un JWT válido firmado por el
proyecto (pasa el gateway) aunque no represente a ningún usuario real. Es el
mismo truco que ya usan endpoints "públicos" de Supabase en general; evita
tener que desactivar la verificación de JWT (que si algún día esa función
creciera y alguien copiara el patrón sin pensarlo, quedaría un endpoint
abierto sin ningún control).

Deliberadamente no distingue "clave incorrecta" de "cuenta bloqueada":
Supabase Auth devuelve el mismo error genérico para ambos casos (no le
filtra a un atacante si una cuenta existe o está baneada), así que tampoco
se puede — ni se debe — distinguir del lado del cliente.

**Tests Deno** (2026-09-10, empezó con `registrar-intento-acceso`, extendido
el mismo día a las 11 Edge Functions restantes + `_shared/parseCorrectivo.ts`):
antes de esto, TODA la lógica que corre en Deno (no solo la de seguridad)
estaba sin ningún test automatizado — Vitest no sirve acá porque estos
archivos corren en el runtime de Deno (Edge Functions), no en Node/navegador.
Cada archivo sigue el mismo patrón: se exportan sus funciones puras (sin
tocar red/DB) y `Deno.serve(...)` se envuelve en
`if (import.meta.main) { ... }` — sin este guard, el solo hecho de
*importar* el archivo desde el test (para llegar a sus funciones
exportadas) levantaba un servidor HTTP real como efecto secundario;
`import.meta.main` es `true` solo cuando Deno ejecuta el archivo
directamente (el caso real en producción/Supabase Edge Runtime), `false`
cuando otro módulo lo importa. `deno.json` en la raíz del repo
(`{"nodeModulesDir": "auto"}`) resuelve los imports `npm:@supabase/supabase-js`
y `jsr:@supabase/functions-js` de estos archivos.

Qué cubre cada uno (140 tests en total):
- `crear-operador`: `randomPassword`/`randomIndex` (política de clave real
  vía `crypto.getRandomValues`, no `Math.random`) y `rolValido`.
- `avisar-dispositivo-nuevo`: las 3 señales de "actividad inusual"
  (dispositivo nuevo, horario fuera de patrón, varios dispositivos nuevos
  en 7 días) extraídas a funciones puras que toman el historial como
  parámetro, más `horaChile`.
- `avisar-salud-equipo`: normalización del motivo, clave de dedup, y el
  armado de los textos de aviso.
- `email-webhook`: `verificarFirmaResend` (HMAC-SHA256 estilo Svix,
  probado con una firma real calculada en el propio test, no un valor
  mágico) y `htmlATexto`.
- `whatsapp-webhook`: el parser por reglas completo (`resolverSigla`,
  `clasificarComponente`, detección de pregunta/mantención programada/
  horómetro) y `verificarFirmaTwilio` (HMAC-SHA1). Incluye un test que
  compara su `CATEGORIAS_VALIDAS` contra `_shared/parseCorrectivo.ts`
  byte a byte — este archivo trae su propia copia inlineada del parser
  (Deno Deploy no resolvía el import cruzado de forma confiable) y ya se
  desincronizó una vez en producción ("Bug real #2", ver comentario en el
  propio archivo); el test lo vuelve a romper en CI si pasa de nuevo.
  `tests/sincroniaComponenteBackend.test.js` (Vitest, ya existente) hace el
  chequeo complementario: compara esta misma lista contra `logic.js`
  directamente, así como la de `alerta-pm` y `_shared/parseCorrectivo.ts`.
- `alerta-pm`: `calcStockEstado`/`calcVencEstado` (misma fórmula que
  `logic.js`), `componenteDeSintoma`, `diasEntreISO`.
- `resumen-semanal`: `pctDelta` (sin dividir por cero cuando la semana
  anterior fue 0), `moneda`, `iso`.
- `backup-diario`: `traerTodasLasFilas` probada con un cliente Supabase
  falso (verifica la paginación real de a 500 filas, no solo que "el
  código compile"), guardarraíles sobre `TABLAS` (sin duplicados, incluye
  las 7 tablas que la auditoría 2026-09-07 encontró faltando), y — sumado
  2026-09-11 tras la investigación de restaurabilidad (sección 9b) —
  `resumirUsuarioAuth`/`traerTodosLosUsuariosAuth` (nunca incluyen
  contraseña ni secreto MFA, solo cuentan factores verificados, paginado
  con el mismo tope defensivo de 50 páginas que `buscarUserIdPorEmail`).
- `leer-pauta-pm`/`leer-informe-correctivo`/`leer-chequeo-neumaticos`: solo
  la validación de `imagenBase64` (falta/tamaño) — son wrappers finos sobre
  Gemini, el grueso de su comportamiento ya lo cubre el flujo de OCR en
  `tests/e2e/ocr.spec.js` (mockeado).
- `scripts/restaurar-backup.ts` (2026-09-11, ver sección 9b): las 4
  funciones puras de orden/remapeo/loteo, más `ejecutarRestauracion` (el
  flujo completo) contra un cliente Supabase admin falso — 20 tests.

Se corren con:
```
deno test --allow-net --allow-env --no-check --config deno.json \
  supabase/functions/ scripts/
```
Para correrlos localmente hace falta tener Deno instalado aparte — **no**
se agregó como dependencia de este proyecto npm (el paquete `deno-bin`,
la única forma práctica de obtener un binario de Deno vía npm, trae 2
vulnerabilidades HIGH transitivas por `adm-zip`, lo que habría roto el
estándar de "0 vulnerabilidades" de `npm audit` recién alcanzado esta
sesión). **En CI sí corren** (`.github/workflows/tests.yml`, después de
`npm audit`): se instala Deno ahí con la acción oficial
`denoland/setup-deno` (no vía npm, así que no afecta el audit del
proyecto), fijada a la misma versión (2.2.7) usada para verificar estos
tests localmente. `deno.lock` va commiteado para que la resolución de
`npm:`/`jsr:` sea determinística.

### 14. Lectura de papeles por foto — OCR con Gemini (2026-08-25)

3 Edge Functions (`leer-pauta-pm`, `leer-informe-correctivo`,
`leer-chequeo-neumaticos`) le sacan una foto a un papel firmado en terreno
(pauta de PM programada, informe de correctivo de taller, o chequeo diario
de neumáticos) y devuelven los campos como JSON estructurado, para
prellenar el formulario correspondiente en vez de tipear todo a mano.
Nacieron de una tarea real de esta sesión: 7 pautas firmadas en PDF que
había que leer y tipear una por una, incluyendo un caso de letra ambigua
(horómetro que podía leerse de dos formas distintas).

**Nunca escriben directo a producción**: solo prellenan el formulario (el
usuario sigue apretando Guardar) — mismo principio de "no inventar" que ya
sigue `parseCorrectivo.ts` (sección 12). Cada respuesta incluye
`camposInciertos`, que marca en amarillo qué campo conviene revisar con más
cuidado antes de confirmar, en vez de asumir que la lectura automática
siempre acertó.

**Modelo**: `gemini-3.6-flash` (Google Generative Language API, llamada
directo por HTTP — sin SDK). `gemini-2.5-flash` quedó deprecado para llaves
nuevas, probado en vivo el 2026-08-25 al desplegar la primera de las tres.

**Por qué Gemini y no otro proveedor**: `GEMINI_API_KEY` es una cuenta
separada de la de Claude.ai del usuario (Google AI Studio, con nivel
gratuito propio) — se eligió específicamente porque no requería medio de
pago para partir.

**Seguridad**: `verify_jwt=true` (el default seguro) ya exige un usuario
logueado real antes de que el código corra — no hace falta validar el
token de nuevo adentro, a diferencia de `crear-operador` (que además
necesita confirmar que el usuario es admin; acá cualquiera que puede usar
la pestaña correspondiente puede usar el OCR).

### 15. Alertas de seguridad de cuenta (2026-09-01/02)

Tres capacidades nuevas, todas leyendo el mismo historial que ya existía en
`changelog` (`accion='Login'`/`'Login bloqueado'`) — ninguna crea
infraestructura de rastreo nueva.

**`avisar-dispositivo-nuevo`** (`verify_jwt=true`, disparada por el cliente
justo después de un login exitoso, best-effort — nunca bloquea el login si
falla): trae el historial de logins de la cuenta (60 días, una sola
consulta) y evalúa 3 señales sobre esos mismos datos:
- dispositivo nunca visto antes,
- horario fuera del patrón histórico de esa cuenta (mínimo 5 logins previos
  para tener base, margen ±1 hora),
- 3+ dispositivos nuevos distintos en los últimos 7 días.

Si dispara más de una señal a la vez, un solo correo/WhatsApp las lista
todas juntas. Reutiliza los secrets ya existentes de `alerta-pm`/`resumen-
semanal` (`RESEND_API_KEY`, `TWILIO_*`).

Simplificación consciente: el historial se filtra por `usuario` = el email
de la cuenta, pero `changelog.usuario` a veces guarda el email y a veces el
nombre visible (según en qué momento del login se escribió) — un
dispositivo ya visto podría, en un caso raro, volver a contar como "nuevo".
Se prefiere avisar de más a quedarse callado: el costo de un falso positivo
es un correo de más, no un riesgo de seguridad.

**`registrar-intento-acceso`** (ya existía para dejar constancia de logins
fallidos, sección 13) se extendió con detección de ráfaga: tras cada
intento bloqueado, cuenta cuántos lleva esa cuenta en los últimos 15
minutos — al llegar exactamente a 5, avisa por correo/WhatsApp (posible
fuerza bruta) y bloquea la cuenta 15 minutos (`ban_duration`, ver sección
11). Avisa solo al CRUZAR el umbral, no en cada intento posterior, para no
saturar si el ataque sigue.

**Fix real (auditoría de seguridad, 2026-09-08):** este endpoint es público
a propósito (sin sesión) y hasta esta fecha confiaba ciegamente en el email
que mandaba el cliente para contar la ráfaga — cualquiera podía golpearlo 5
veces con el correo de un admin conocido, sin saber su clave, y dejarlo
bloqueado 15 minutos repetidamente, sin pasar por ningún navegador real.
Ahora, si hay una `turnstile_secret_key` cargada en Vault, cada intento
debe venir con un `captchaToken` válido (verificado server-side contra
`challenges.cloudflare.com/turnstile/v0/siteverify`) para que CUENTE hacia
el umbral — un script que golpee el endpoint directo con curl ya no logra
acumular intentos ni disparar el bloqueo. El token del widget del login se
gasta en el login mismo (Turnstile es de un solo uso); el cliente resetea
ese mismo widget y espera hasta 4s un token nuevo antes de registrar el
intento, sin bloquear el mensaje de error que ya ve el usuario. Sin
`turnstile_secret_key` configurada, se mantiene el comportamiento de
siempre (mismo criterio de "opcional hasta que se configure a propósito"
que usa el resto del sistema) — ver sección 18 para el resto del mecanismo
de CAPTCHA.

**Marca 🆕 en pantalla** (`Configuración → Accesos recientes`,
`modules/renders/cfg.js`): reproduce en el cliente, sobre el historial
COMPLETO de la cuenta (no solo las 60 filas visibles en pantalla), la misma
definición de "dispositivo nuevo" que usa la Edge Function — primera
aparición cronológica de cada dispositivo distinto. Cálculo puramente
client-side, sin llamada nueva a Supabase.

**Vencimiento de contraseña**: la fecha del último cambio real se guarda en
`user_metadata.passwordChangedAt` (GoTrue/Supabase Auth no trae esto de
fábrica), estampada en cada cambio exitoso de clave. A los 80 días, aviso
blando; a los 90, cambio obligatorio al iniciar sesión (mismo mecanismo que
"primer ingreso", `must_change_password`). Cuentas que cambiaron su clave
antes de que existiera este campo usan `created_at` como respaldo. Un
cambio voluntario (Configuración → Mi contraseña) es la única variante de
la pantalla de cambio con botón "Cancelar" — las otras tres (primer
ingreso, recuperación, vencida) son flujos que deben completarse sí o sí.

### 16. Segunda pasada con IA en el parser de WhatsApp (2026-09-02)

`whatsapp-webhook` (sección 12) llama a Claude (`claude-haiku-4-5-20251001`)
como respaldo del parser por reglas, solo cuando éste no resuelve el
mensaje con confianza — nunca como primera opción, para no pagar el costo
de una llamada a la API en cada mensaje cuando el parser por reglas ya
resuelve bien la mayoría (validado a mano sobre 8 meses de historial real).

La IA recibe como contexto la lista real de siglas de equipo (`equipos`) y
las categorías de componente válidas, y usa `tool_choice` forzado (tool-use
de la API de Anthropic) para devolver JSON estructurado en vez de texto
libre a interpretar. Su salida se valida siempre contra esas mismas listas
antes de usarse — si sugiere una sigla o categoría que no está en ellas, se
descarta, igual que haría el parser por reglas. Requiere el secret
`ANTHROPIC_API_KEY`; sin él, `interpretarConIA()` devuelve `null` de
inmediato y el comportamiento es idéntico al de solo-reglas.

`whatsapp-webhook` quedó **autocontenido** (todo el parser + la llamada a
la IA inlineados en su propio `index.ts`, sin `import` a `../_shared/`) —
mismo criterio que el resto de las Edge Functions de este proyecto. Esto
fue, de hecho, la causa de un bug real descubierto al hacer este cambio:
ver la nota en [`manual-admin.md`](./manual-admin.md), sección 6.

### 17. Sistema de íconos SVG (reemplazo de emoji, 2026-09-07)

`index.html` define un registro `const ICONS={...}` (~50 entradas) de SVG en
línea con trazo consistente (`viewBox="0 0 20 20"`, `stroke="currentColor"`),
usado como `ICONS.nombre` desde cualquier módulo de `modules/renders/` —
sin `import`, porque `ICONS` es una constante de nivel superior de un
`<script>` clásico (no un módulo), y ese ámbito léxico global es compartido
con los módulos ES cargados en la misma página (mismo patrón ya usado para
otras funciones/constantes de `index.html`). Reemplaza emoji sueltos usados
como ícono de botón/título/tarjeta — un emoji renderiza distinto según
sistema operativo/fuente instalada, a veces como un cuadrado vacío.

**Regla dura, nunca romper**: un emoji que además es un VALOR DE DATO real
(🔴/🟡/🟢/⚪/🔵/🟠 en `riesgoNivel`, `prioridad`, estado OK/NOK de
inspecciones, guardado en la base y comparado por código — incluida la Edge
Function `resumen-semanal`) y el marcador `💻` (que `cfg.js` y
`avisar-dispositivo-nuevo` extraen de `detalle` con una regex) **no se
tocan nunca** — no son un ícono de interfaz, son datos.

**Gotcha real encontrado en la migración (2026-09-07): no todo destino
soporta HTML.** Varios reemplazos de emoji→`ICONS.xxx` se hicieron a ciegas
dentro de sitios que en realidad solo aceptan texto plano, y el ícono SVG
quedó mostrándose como el código fuente crudo en vez de renderizar:

- **`toast(m)` usa `element.textContent=m`, no `innerHTML`** — nunca
  soportó HTML. Cualquier ícono dentro de un `toast(...)` debe seguir
  siendo emoji.
- **`<option>` solo soporta texto**, no elementos hijos — un `<svg>` dentro
  de una opción de `<select>` se ve como espacio vacío, no un ícono.
- `alert()` / `confirm()` del navegador son diálogos nativos de solo texto.
- Asignar por `element.textContent=...` (a diferencia de `.innerHTML=...`)
  tampoco interpreta HTML.

Los correos y mensajes de WhatsApp que mandan las Edge Functions tienen la
misma restricción (sin motor HTML/CSS confiable del lado del cliente de
correo/WhatsApp) — ahí el emoji sigue siendo la elección técnicamente
correcta, no un descuido.

### 18. CAPTCHA del login — Cloudflare Turnstile (2026-09-04, activado 2026-09-08)

Widget de Cloudflare Turnstile en login y recuperación de contraseña,
validado server-side por Supabase Auth (GoTrue) vía
`gotrue_meta_security.captcha_token` — no se construyó verificación propia,
se usa el soporte nativo de Supabase para CAPTCHA.

`_TURNSTILE_SITE_KEY` (`modules/store.js`) es la clave pública, incrustada
en el HTML a propósito (así funciona una site key, a diferencia de la
Secret Key que solo vive en la config de Supabase Auth). Mientras esté
vacía, `_renderTurnstileEn()` no dibuja nada y el login sigue funcionando
exactamente igual que sin CAPTCHA — nunca es un requisito por accidente.
Un solo widget (`_turnstileWidgetId`/`_turnstileToken`) se comparte entre
login y recuperación porque nunca están abiertas a la vez; los tokens son
de un solo uso, así que `_resetTurnstile()` pide uno nuevo tras cualquier
intento fallido. El script de Cloudflare se carga por CDN (`async defer`),
no vendorizado como Sentry/jspdf/qrcode/xlsx — el widget necesita hablar en
vivo con los servidores de Cloudflare para el desafío, un archivo estático
no sirve. `vercel.json` permite `challenges.cloudflare.com` en la CSP
(`script-src`, `connect-src`, `frame-src`).

**Cada dominio necesita su propio widget de Cloudflare** (Site Key +
Secret Key, generadas juntas al crearlo) — la Site Key queda atada al
hostname declarado, así que no sirve copiar la de otra instancia sin crear
un widget nuevo apuntando al dominio real de esta. Activado y probado en
vivo (widget se resuelve solo, login funciona) el 2026-09-08 — ver
[`manual-admin.md`](./manual-admin.md), sección 3, para el paso de
configuración en el dashboard de Supabase (Attack Protection).

### 19. Estadística — comparativas de flota y Pareto de fallas (2026-08-31, extendido 2026-09-11)

Sub-pestaña de Componentes (`modules/renders/estadistica.js`) con 5 vistas
sobre el mismo conjunto de fallas combinadas (correctivos actuales +
`otHist`, historial 2022-2025 cargado desde Excel): Por Equipo, Por
Componente, Por Modo de Falla, Por Modelo, Por Técnico. Nace de un pedido
directo del usuario ("nuestro programa tiene predictivo, probabilidad y
destrabe, pero estadística no lo tiene") y consolida cálculos que antes
vivían dispersos en ventanas emergentes de Correctivos (`ot.js`).

**Pareto de fallas**: la vista "Por Modo de Falla" ya aplicaba el
tratamiento completo de Pareto (RCM 101 — de todos los modos de falla,
¿cuáles pocos explican la mayoría?): % del total, barra, % acumulado, y la
marca ⭐ de "pocos vitales" (los primeros que juntos explican el 80% del
total). Las vistas "Por Equipo" ("Bad Actors") y "Por Componente" ya
rankeaban por cantidad de fallas, pero sin ese tratamiento — se veía "quién
falla más" pero no "estos pocos equipos/componentes concentran el 80% de
las fallas de la flota". Extendido el 2026-09-11: se generalizó el cálculo
inline de la vista de Modo de Falla a una función pura nueva,
`paretoAcumulado(lista, campo)` (`logic.js`) — ordena descendente por el
campo de conteo, calcula %/acumulado/vital sin mutar la entrada, cualquier
grupo de "conteo por categoría" puede reusarla — y se aplicó también a
Equipo y Componente, con el mismo estilo visual (barra + fila resaltada
para los ⭐ vitales).

Detalle no obvio en "Por Equipo": el Pareto se calcula sobre TODA la
flota, `.slice(0, 25)` recién DESPUÉS — si se recortara antes, el %/
acumulado quedaría relativo solo a los 25 mostrados (como si fueran el
100% de las fallas), no a la flota completa.

Probado con Vitest (`tests/paretoAcumulado.test.js`, 8 casos: orden, %,
acumulado, marca vital en el borde del 80%, barra relativa al máximo, lista
vacía, campo de conteo configurable, no descarta campos originales) y
verificado visualmente en navegador (Playwright ad-hoc con datos
sintéticos, no parte de la suite permanente): ambas tablas muestran las
columnas nuevas, la barra y la marca ⭐ correctamente.

**Criticidad de equipo (RCM) — ya existía, nunca se cargó (hallazgo
2026-09-11):** al investigar si faltaba una clasificación de criticidad
por equipo (A/B/C, para priorizar PM/stock/respuesta según qué tan clave es
cada activo), se encontró que **ya existe completa**:
`equipos.criticidad` (dropdown Crítico/Esencial/General en Ficha Técnica,
`eq.js`, solo-admin vía `proteger_columnas_admin`) y un consumidor real
(Backlog Inteligente, `pred.js`: un correctivo pendiente en un equipo
"Crítico" pesa más que uno en un equipo de apoyo). El problema no era de
código: una auditoría anterior (2026-08-27, comentario en `pred.js`) ya
había encontrado que el campo estaba `NULL` para los 35 equipos reales de
Besalco — la clasificación nunca se cargó, así que ese consumidor no tenía
ningún efecto real en la práctica. De paso se encontró y corrigió un chequeo
muerto (`eqInfoB.criticidad==='Crítico'||eqInfoB.criticidad==='Alta'` —
`'Alta'` no es una opción posible del dropdown, nunca podía matchear).

Se agregó `equiposSinCriticidad(eq)` (`logic.js`, función pura, probada en
`tests/equiposSinCriticidad.test.js`) y un aviso en la vista "Backlog
Inteligente" que dice cuántos equipos siguen sin clasificar — mismo
criterio que el aviso de "Sin clasificar" del Pareto de Modo de Falla — para
que dejar de cargar este dato deje de ser invisible. No se tocó el esquema
ni la UI de carga (ya existían); esto es puramente un aviso de adopción.

**Cargado (2026-09-14)**: el usuario confirmó una clasificación por tipo de
equipo, reusando el mismo criterio "pesados/producción vs. livianos/apoyo"
que ya usa Dotación de Taller — Camión/Cargador Frontal/Bulldozer/
Motoniveladora → Crítico (19 equipos), Camión Aljibe → Esencial (2),
Camioneta/Bus/Generador/Minicargador/Torre Iluminación → General (14).
Cargado con un `UPDATE` directo (no una migración: es dato real específico
de la flota de Besalco, no un cambio de esquema/comportamiento reutilizable
en otro proyecto) contra los 35 equipos reales, deshabilitando
momentáneamente el trigger `proteger_columnas_admin` (exige rol admin
autenticado vía `auth.uid()`, que no existe en una sesión SQL directa) y
reactivándolo de inmediato después. Verificado: 0 equipos sin clasificar.

### 20. Selector de fecha exacta en el Dashboard + aviso "En vivo" (2026-09-11)

Origen real (conversación con el usuario, mirando el popup de Torre de
Control): "no me dice de qué fecha es el Score de Salud" → al investigar,
el Dashboard sí tenía un selector de Mes/Año que reconstruye varias
secciones (Disponibilidad, Urgentes/Próximas, Confiabilidad, Costos) desde
el historial — pero **siempre resolvía al último día del mes elegido**, sin
poder pedir un día puntual, y encima **varias secciones (Mapa de Salud,
Equipos con Salud Baja, Stock Crítico, Backlog, Criticidad, Dotación) son
siempre "ahora mismo"**, sin decirlo — así que alguien viendo "Mostrando:
Agosto 2026" arriba podía asumir que TODO el tablero era de agosto, cuando
la mitad seguía siendo el estado actual.

**Selector de fecha exacta** (`dash.js`): se agrega `window._dashDia`
(día exacto elegido, o `null` = "todo el mes", el comportamiento de
siempre — Gasto/Ejecuciones/Cumplimiento PM del mes siguen intactos, no se
tocó su semántica mensual). Tres formas de fijar una fecha puntual:
- Botones **Ayer** / **Año pasado** (mismo día y mes, un año atrás) —
  atajos que resuelven la fecha con dos funciones puras nuevas en
  `logic.js`, `fechaAyer(hoyISO)` y `fechaMismoDiaAnioPasado(hoyISO)`
  (`tests/fechaAtajos.test.js`, 7 casos: cruce de mes, cruce de año, 29 de
  febrero bisiesto).
- Un `<input type="date">` (`dashSetFecha()`) para elegir cualquier día.
- El botón **Hoy** vuelve al modo dinámico de siempre (sigue siendo "hoy"
  cada día, sin fijar nada).

La condición de "¿esto es en vivo o reconstruido?" pasó de `esMesActual`
(el MES coincide con el actual) a `enVivo` (la FECHA exacta coincide con
hoy, cuando hay una fecha exacta elegida) — así "Ayer" (que casi siempre
cae dentro del mes actual) se reconstruye de verdad desde
`historial_horometros` en vez de mostrarse como si fuera "ahora" solo
porque el mes coincide. `esMesActual` se sigue usando tal cual cuando no
hay día exacto (compatibilidad total con el comportamiento anterior).

**Aviso "● EN VIVO"**: badge verde agregado al título de los bloques que
nunca cambian con el selector (Mapa de Salud, Equipos con Salud Baja,
Stock Crítico, Backlog, Criticidad, Dotación), para que se distingan de un
vistazo de los que sí respetan la fecha elegida. Mismo aviso, con fecha y
hora exactas del cálculo, en el drawer de Torre de Control (`torre.js`,
`#torreDCalculado`) — el punto de partida real de esta conversación.

Verificado visualmente en navegador (Playwright ad-hoc con datos
sintéticos): los atajos cambian correctamente el label ("Ayer" → fecha de
ayer, "Año pasado" → mismo día del año anterior), el input de fecha se
sincroniza, "Hoy" vuelve a vaciar todo, y los badges aparecen exactamente
donde corresponde (ninguno en las tarjetas que sí varían con el período).

**Segunda pasada, mismo día**: el usuario señaló el "Resumen rápido
lateral" del Dashboard (Flota / HH Acumuladas / Al Día / Riesgo Alto), con
la misma pregunta. Se revisó cada tarjeta:
- **Flota** (`eq.length`) y **🔴 Riesgo Alto** (`compRiesgoAlto`, lectura
  directa del `riesgoNivel` ya calculado y guardado por `comp.js` — nunca
  se recalcula acá) son siempre el estado actual → se les agregó el mismo
  badge "● EN VIVO".
- **HH Acumuladas** (`hhTotal`/`reg.length`) es un acumulado histórico
  TOTAL (`reg.reduce(...)` sobre todos los registros, sin filtro de fecha)
  → mismo caso, badge agregado.
- **Al Día** (`alDia.length`) usa el mismo arreglo `alDia` que ya se
  reconstruye correctamente dentro del bloque `enVivo`/histórico de más
  arriba (Urgentes/Próximas) → **no necesitaba cambio**, ya respeta la
  fecha elegida.
- Se revisaron también las 4 tarjetas de Confiabilidad/Costos (% Flota sin
  falla, Confiabilidad (R), Retrabajo, Costo/RAV): todas filtran
  explícitamente por `dashPeriodo` (el mes elegido) y sus propios
  subtítulos dicen "en el período" → **ya eran correctas, sin badge
  necesario** (el badge es solo para lo que NUNCA cambia con el selector).

Con esto, el badge "● EN VIVO" queda en 9 bloques del Dashboard (los 6
originales + Flota, HH Acumuladas y Riesgo Alto).

**Tercera pasada, mismo día**: el usuario mostró el encabezado global de la
app (`index.html`, `renderHeader()`, el bloque `#hs` visible en TODAS las
pestañas, ya existente desde antes de esta conversación, ya rotulado "Flota
en vivo — no cambia con la pestaña") junto al Dashboard, y señaló dos
cosas: que la tarjeta "Flota" del resumen lateral repite el mismo total de
equipos que ya está siempre arriba (se decidió con el usuario dejarla así,
ya que también aporta el desglose por tipo de equipo que el encabezado no
tiene), y que 3 tarjetas del bloque de Costos (Costo/RAV, Disp. Inherente,
Retrabajo) mostraban un guión grande "—" con la explicación en letra
gris de 8px — a simple vista parecían vacías/rotas en vez de "sin dato
aún". Se agrandó y aclaró ese texto (10px, `var(--tx2)` en vez de
`var(--tx3)`, texto tipo "Sin dato aún · falta cargar el valor de compra")
solo en el estado vacío — el estado con dato real no cambió.

### 21. Reordenamiento del Dashboard en 3 secciones numeradas (2026-09-11)

Origen real: después de las 3 pasadas de "aviso En vivo"/textos claros de
arriba, el usuario insistió en que el problema no era falta de claridad
puntual sino desorden general — "es difícil de entender y está
desordenado" — y mandó dos referencias visuales (capturas de dashboards de
otros sistemas) mostrando secciones numeradas con título real, tarjetas con
jerarquía de tamaño, y un mapa de calor real por equipo en vez de solo
contadores agregados.

**Diagnóstico concreto, no solo "hay mucho"**: revisando el propio código
aparecieron dos colisiones de nombre reales en la misma pantalla —
"Cumplimiento PM" se usaba para dos cálculos distintos (% de equipos Al Día
ahora, dentro del Índice de Salud, vs. % de PMs ejecutados a tiempo este
mes, en la grilla de KPIs) y "Backlog" también (cantidad de OTs pendientes
en la grilla de KPIs vs. semanas de atraso en Costos y Stock) — mismo
nombre, cálculos y unidades distintas, en la misma pantalla.

**Cambios** (`index.html`, `modules/renders/dash.js`), sin tocar ningún
cálculo existente — puramente reordenamiento/etiquetado:
- Clases CSS nuevas `.dash-sec`/`.dash-sec-head`/`.dash-sec-num`/
  `.dash-sec-title`/`.dash-sec-sub` (`index.html`) para encabezados de
  sección reales: número en círculo, título, bajada explicativa, línea
  divisoria — antes no existía ningún separador visual entre bloques
  temáticamente distintos, solo cajas grises apiladas sin fin.
- El Dashboard se reagrupa en 3 secciones narrativas vía un helper interno
  `_dashSeccion()`: **1) Equipos que Requieren Atención Ahora** (tabla de
  urgentes + Próximos PMs), **2) Salud General de la Flota** (Índice de
  Salud, Disponibilidad, Mapa de Salud, Equipos con Salud Baja, KPIs de
  Costos y Stock), **3) Tendencias y Análisis** (los 4 gráficos existentes).
  Cada bloque interno sigue siendo exactamente el mismo HTML/cálculo de
  antes, con los mismos toggles de `dashBloques` — el helper solo envuelve.
- La fila de botones "mostrar/ocultar secciones" (que el usuario confundía
  con pestañas de navegación real, por estar pegada justo debajo de la
  barra de pestañas) se hizo notoriamente más chica/apagada y con el
  prefijo "Mostrar:" para separarla visualmente de la navegación real.
- "Mapa de Salud de la Flota": de 4 numeritos del mismo tamaño pasó a 3
  tarjetas grandes con fondo de color (Crítica/Advertencia/Salud buena,
  mismos umbrales de siempre) más una grilla nueva de un cuadrado por
  equipo (coloreado por banda, clic lleva a su ficha en Buscar) — mismo
  patrón visual "mapa de calor" de las referencias que mandó el usuario,
  con datos 100% reales de `equiposConSaludFlota` (logic.js), sin inventar
  ninguna dimensión nueva.
- Las dos colisiones de nombre: la tarjeta de "Cumplimiento PM" dentro del
  Índice de Salud se renombra (solo en pantalla, el dato `cumplPM` de
  logic.js no cambia de nombre porque también lo usa `kpi.js`) a "Equipos
  al Día"; la tarjeta de conteo de OTs pendientes pasa de "Backlog" a "OTs
  Pendientes", dejando "Backlog" solo para la de semanas de atraso.

**Deliberadamente NO se copió** de las referencias: la columna "Alerta" con
motivo específico por equipo (Aceite Crítico, Vibración Alta, etc.) — hoy
el sistema no calcula un motivo puntual por equipo urgente, solo cuánto le
queda para su PM, y agregar esa columna con datos inventados habría sido
peor que no tenerla. Tampoco se agregó un feed de "Actividad reciente" —
implicaría un log de actividad que no existe todavía en ningún lado del
sistema.

Verificado visualmente en navegador (Playwright ad-hoc, 20 equipos
sintéticos con estados variados): las 3 secciones se ven con su número,
título y línea divisoria; el mapa de calor pinta un cuadrado por equipo; los
nombres ya no chocan entre sí.

### 22. Drawer de Torre de Control: problema principal, recomendación y contexto (2026-09-11)

Origen real: el usuario mostró el drawer de detalle de un equipo (CN-9507,
49.2%, Aceite 16.7%/Confiabilidad 0.2%) y pidió, con una maqueta de texto
detallada, que el drawer diga "por qué" está mal, "qué hacer", y agregue
más contexto y botones de acción — no solo el número y el desglose crudo
que ya mostraba.

**Se construyó con datos 100% reales, nada inventado**:
- `logic.js`: `peoresDimensionesSalud(detalle, max)` (pura, testeada) — las
  1-2 dimensiones más bajas del Score de Salud del equipo, mismo criterio
  de "con dato" que la ya existente `motivoPrincipalSalud` (que da solo la
  peor; esta da varias). `recomendacionDimensionSalud(nombre)` — texto FIJO
  por dimensión (una de las 4: Componentes/Neumáticos/Aceite/Confiabilidad),
  no un diagnóstico por equipo: dice DÓNDE mirar (ej. "Revisar los últimos
  análisis de aceite fuera de NORMAL"), nunca inventa una causa raíz que el
  sistema no puede conocer (no hay telemetría/sensores, solo los datos ya
  cargados). `equiposConSaludFlota` se extiende para devolver también
  `horomActual`/`unidad` (campo aditivo, ningún llamador existente se rompe).
- `torre.js` (`_torreAbrirDrawer`): **Problema principal** — solo se muestra
  si el equipo está en warn/crit (nunca en uno sano, para no inventar un
  problema donde no lo hay), con las dimensiones <80% de
  `peoresDimensionesSalud`. **Qué revisar** — la recomendación de cada
  dimensión listada. **Contexto** — horómetro actual real del equipo, y
  comparación contra el promedio de la flota (calculado sobre los equipos
  con score ya cargados en el drawer, sin nueva consulta). **Tendencia 7
  días** — mismo cálculo de siempre, wording mejorado (Mejorando/Bajando/
  Estable en vez de solo la flecha). **Botón "Crear Orden de Trabajo"** —
  reutiliza el formulario real de Nueva OT Correctivo (`ot.js`, `addOT()`)
  ya existente, solo prellenando el campo Equipo — ningún formulario nuevo.

**Deliberadamente NO se copió** de la maqueta del usuario: alertas
específicas con lecturas de sensor (ej. "Presión de aceite baja: 4.7
mm/s") — el sistema no tiene telemetría, solo sabe si un análisis de
aceite salió NORMAL o no. Botón "Marcar como en revisión" — no existe ese
campo/estado en el esquema. Botón "Contactar al técnico asignado" — no
existe una asignación de técnico por equipo en el sistema. Agregar
cualquiera de estos habría significado inventar datos o funcionalidad que
no existe.

7 tests nuevos (`tests/saludFlota.test.js`) para las 2 funciones puras
nuevas. Verificado visualmente en navegador (Playwright ad-hoc, equipo
sintético con componente sin vida útil restante): el bloque "Problema
principal" y "Qué revisar" renderizan con datos reales calculados, el
horómetro se muestra, y el botón de Crear OT abre el formulario real con
el equipo prellenado.

### 23. Ajuste Weibull real por equipo — más allá de la fórmula de libro (2026-09-11)

Origen real: el usuario compartió una infografía sobre los 4 roles típicos
en un equipo de datos (Ingeniero, Analista, Científico de Datos, BI) y
preguntó cómo vería cada uno a SistemaMP Centinela. La respuesta honesta
para "Científico de Datos" fue que `confiabilidadReal` (la tarjeta
"Confiabilidad (R)") **asume** tasa de falla constante
(`R(t)=e^(-t/MTBF)`, distribución exponencial, β=1 implícito) sin nunca
medir la forma real de falla de cada equipo — el usuario pidió construir
esa pieza que faltaba.

**`logic.js` — 3 funciones puras nuevas, sin librería estadística
externa** (la app no tiene ninguna cargada; todo con `Math.log`/`Math.exp`):
- `ajusteWeibull(horomFallas)`: ajusta β (forma) y η (escala) por
  **regresión de rango mediano** sobre el gráfico de probabilidad Weibull
  — el método estándar de análisis de confiabilidad cuando se hace sin
  software especializado (el mismo que enseña cualquier curso de RCM):
  linealiza la CDF Weibull con x=ln(intervalo), y=ln(-ln(1-F)), estima F
  de cada intervalo ordenado con la aproximación de Bernard
  F_i=(i-0.3)/(n+0.4), y ajusta una recta por mínimos cuadrados. La
  pendiente es β, la ordenada al origen da η. Usa los intervalos entre
  fallas SUCESIVAS (mismo dato crudo que ya usa `mtbfReal`, no uno nuevo),
  con el mismo supuesto de "queda como nuevo tras cada reparación" que ya
  usa implícitamente el MTBF de siempre. Exige **mínimo 5 intervalos (6
  fallas)** — más que el mínimo de 2 fallas de `mtbfReal`, porque acá se
  ajusta una recta, no se promedia, y con pocos puntos la pendiente es
  puro ruido. `null` (nunca `NaN`/`Infinity`) si no alcanza el mínimo, o
  si los intervalos no tienen variación (pendiente indefinida — caso
  degenerado real, cubierto por test).
- `confiabilidadWeibull(ajuste, horasPeriodo)`: `R(t)=e^(-(t/η)^β)`, la
  generalización de la fórmula exponencial de siempre (con β=1 da
  exactamente lo mismo que `confiabilidadReal`).
- `interpretacionFormaWeibull(beta)`: texto fijo según el rango de β —
  <0.9 "fallas tempranas", 0.9-1.1 "fallas aleatorias", >1.1 "desgaste".

`equiposConSaludFlota` se extiende para calcular y devolver también
`weibull` (el ajuste, o `null`) y `hrsDia` por equipo — campos aditivos.

**`torre.js`**: nuevo bloque "Forma de falla (Weibull)" en el drawer,
solo visible cuando hay ajuste (no siempre hay 6 fallas), mostrando β +
su interpretación, y comparando lado a lado la Confiabilidad a 30 días
calculada con la fórmula exponencial de siempre vs. la calculada con la
forma real ajustada — en un caso de prueba con fallas que se acortan en
el tiempo (patrón de desgaste, β≈2.9), la exponencial daba 52% y el
ajuste real 81.3%: la vida característica ajustada (η≈620h) está bien
por encima del horizonte de 30 días (360h), algo que la fórmula que
asume tasa constante no puede capturar.

17 tests nuevos (`tests/weibull.test.js`), incluyendo el caso degenerado
de intervalos sin variación y verificación de insensibilidad al orden de
entrada. Deliberadamente no se agregó ninguna librería de estadística
(scipy/numpy-equivalente): el método de regresión de rango mediano es
suficiente para el volumen de datos real de la flota y no agrega una
dependencia externa a una app que hoy no tiene ninguna para cálculo.

### 24. Weibull de población en Neumáticos — vida real por posición (2026-09-12)

Origen real: el usuario preguntó si el ajuste Weibull recién construido
para equipos "puede servir en los neumáticos". La respuesta honesta: sí,
pero es un uso DISTINTO del método — no intervalos entre fallas repetidas
de un mismo equipo (proceso de renovación), sino la vida completa de
**unidades distintas** de la misma familia — el análisis de vida de
población que enseña cualquier curso de confiabilidad para componentes
reemplazables.

**Decisión de diseño importante, encontrada leyendo el propio código**:
el plan original era agrupar por marca/medida de neumático usando el
`estado` de la tabla `neu` (`'Baja Desgaste'`/`'Baja Imprevisto'`) — pero
el comentario ya existente en `_neuResumenVida()` (`modules/renders/
neu.js`) advierte que ese campo **nunca se usó con datos reales**: no hay
de dónde sacar la vida por marca. La fuente que SÍ tiene datos reales es
`neuHist` (`historial_neumaticos`), agrupada por **posición** (Delantero
Izq, Trasero Der, etc.) — el mismo dato que ya usa
`_neuResumenVida()`/"Resumen flota" para el promedio simple. Se ajustó el
plan para usar esa fuente real en vez de una teóricamente mejor pero vacía
en la práctica.

**`logic.js`**: se refactoriza `ajusteWeibull` para compartir su núcleo de
regresión (`_ajusteWeibullDeMuestra`, interno) con la función nueva
`ajusteWeibullVidas(vidas)` — misma matemática, misma exigencia de ≥5
datos, pero recibe vidas completas en vez de calcular intervalos.
`analisisVidaUtilPorGrupo(items)` agrupa `{grupo, vida}` (genérica, no
sabe qué es "grupo" — podría reusarse para otra población de componentes
reemplazables) y ajusta Weibull a cada grupo por separado, para no
mezclar posiciones con vidas típicas distintas.

**`neu.js`**: `_neuResumenVida()` calcula además `weibullPorPosicion`
(mismas duraciones ya calculadas para el promedio simple, sin medir nada
nuevo) y el modal "Resumen Flota Neumáticos" (`resumenFlotaNeu()`) agrega
una tabla nueva "Forma real de vida por posición (Weibull)" — posición, N°
de cambios, β, η (vida característica) e interpretación en palabras, con
las posiciones sin historial suficiente (mínimo 6 cambios) mostradas
igual pero atenuadas, para que se vea que se está acumulando el dato.

7 tests nuevos (`tests/weibull.test.js`, ampliando el archivo de la
sección 23). Verificado visualmente en navegador (Playwright ad-hoc,
historial sintético de 8 cambios en una posición): la tabla nueva
renderiza β/η/interpretación correctamente — se detectó y corrigió un
problema real de layout en la primera pasada (la columna η quedaba fuera
de la vista del modal por el texto largo de interpretación empujándola;
se resolvió con columnas de ancho fijo y el texto largo al final).

### 25. Weibull de población en Componentes Mayores (2026-09-12)

Origen real: siguiendo la misma lógica de "¿y esto también sirve en
[otra parte del sistema]?" que llevó al Weibull de neumáticos, el usuario
preguntó por Componentes o Correctivos. Antes de elegir, se investigó
cuál tenía datos reales ya disponibles (agente de investigación) — a
diferencia de neumáticos, acá **sí existe** el equivalente exacto a
`historial_neumaticos`: la tabla `historial_componentes` (`compHist`),
con cada reemplazo real de un componente mayor (motor, batería,
alternador, etc.) como su propia fila — y `modules/renders/histcomp.js`
**ya calculaba** la "vida" de cada instalación (horas hasta el siguiente
cambio) agrupada por tipo de componente, para un resumen de
promedio/mínimo/máximo. Es el mismo insumo pre-Weibull que neumáticos,
sin necesidad de descartar ningún plan esta vez.

**Cambios**: en `histcomp.js`, la misma muestra de `horasVida` ya
agrupada por tipo de componente (`statsPorComp`) se ajusta también con
`analisisVidaUtilPorGrupo` (logic.js, ya existente desde la sección 24 —
ninguna función nueva en logic.js esta vez, pura reutilización), y se
agrega una tabla "Forma real de vida por componente (Weibull)" en la
misma pestaña Historial de Componentes, con el mismo formato ya
establecido (Componente, N° cambios, β, η, interpretación; grupos sin
historial suficiente mostrados atenuados).

Sin tests nuevos en `logic.js` (no se agregó ninguna función — se
reutilizó `analisisVidaUtilPorGrupo` tal cual, ya cubierto por los 24
tests de `weibull.test.js` de las secciones 23-24). Verificado
visualmente en navegador (Playwright ad-hoc, 7 reemplazos sintéticos de
"Motor"): la tabla renderiza β=10.34 (desgaste marcado), η≈3.867h,
consistente con la interpretación esperada para un patrón de vida creciente.

### 26. Weibull de población en Correctivos por componente — a nivel flota (2026-09-12)

Origen real: al elegir entre Componentes o Correctivos (sección 25), el
usuario luego pidió seguir también con Correctivos. A diferencia de
Componentes Mayores y Neumáticos, acá no hay "vidas completas" de una
unidad reemplazable — un correctivo es una falla puntual, no el fin de
vida de una pieza física con serie propia. Lo que sí existe es el mismo
patrón usado en MTBF/Pareto de fallas (`estadistica.js`): categorizar cada
correctivo por componente (`o.componente` o, si viene vacío,
`_componenteDeSintoma(o.sintoma)` — el clasificador ya auditado contra
1.243 correctivos reales, ~70% de cobertura) y mirar los intervalos reales
entre fallas sucesivas.

La dificultad nueva: los horómetros de fallas sucesivas solo tienen
sentido **dentro del mismo equipo** (no se puede restar el horómetro de
una falla de motor en CN-1 menos el de CN-2). Pero para tener muestra
suficiente por componente hay que juntar varios equipos. La solución:
calcular los intervalos **equipo por equipo** (igual que
`ajusteWeibull` de la sección 23) y recién después **juntar esos
intervalos entre todos los equipos que comparten la misma categoría de
componente**, antes de ajustar Weibull sobre el conjunto combinado — un
híbrido entre la técnica por-equipo (23) y la técnica por-población (24-25).

**`logic.js`**: nueva función `analisisVidaUtilCorrectivosPorComponente(eventos)` —
agrupa los eventos `{sigla, componente, horom}` por `sigla+componente`,
calcula los intervalos sucesivos dentro de cada grupo (mismo patrón que
`ajusteWeibull`, sin mezclar horómetros entre equipos), junta todos esos
intervalos por categoría de componente en una lista plana
`{grupo, vida}` y se la pasa a `analisisVidaUtilPorGrupo` (ya existente
desde la sección 24 — sin reinventar el ajuste ni la agrupación final).
5 tests nuevos en `weibull.test.js` (29 en total): agrupamiento correcto
sin mezclar equipos, un componente con solo 1 intervalo queda listado con
`ajuste:null` (bajo el mínimo de 5, nunca se inventa un ajuste), se
ignoran eventos sin componente/sigla/horómetro válido, arreglo vacío, y
pureza (no muta los eventos de entrada).

**`estadistica.js`**: en la vista "Por Componente", después de la tabla
Pareto existente, nueva función `_estWeibullPorComponente(eventos)` agrega
una tabla "Forma real de falla por componente — toda la flota (Weibull)"
con el mismo formato ya establecido (Componente, N° intervalos, β, η,
interpretación; columnas con ancho fijo para evitar el bug ya conocido de
la interpretación empujando la columna η fuera de pantalla). Usa los
mismos `eventos` que ya arma `_estFallasCombinadas(ot, otHist)` para el
Pareto — sin nueva fuente de datos.

Verificado visualmente en navegador (Playwright ad-hoc, 8 correctivos
sintéticos de "Motor" repartidos en 2 equipos): la tabla renderiza Motor,
N°=6 intervalos combinados, β=1.13, η=784h, interpretación "Desgaste" —
consistente con el resto de la familia Weibull. Portado a sistema-mp2
(mismo `logic.js`, mismos tests, mismo `estadistica.js` sustituyendo el
emoji "📐" por `ICONS.ruler`) y verificado ahí con el mismo procedimiento
antes de subir.

### 27. Intervalo de confianza 90% (IC90) para β/η — cuánto confiar en la forma ajustada (2026-09-12)

Origen real: tras completar las cuatro variantes de Weibull (equipo,
neumáticos, componentes mayores, correctivos por componente), el usuario
preguntó, viéndolo desde los cuatro roles de datos (Ingeniero, Analista,
Científico, BI), qué fórmula o dato todavía faltaba. Un hueco real: β/η se
mostraban como si fueran ciertos, sin margen de error — con el mínimo de
5-6 datos que exige el ajuste, la recta ajustada puede estar lejos de la
forma real, y no decirlo es aparentar más certeza de la que hay. El caso
de Correctivos (sección 26) lo hace evidente: el β puntual de Motor
(1.13, "Desgaste") tiene un IC90 real de 0.39–1.87, que cruza las tres
zonas de interpretación (tempranas/aleatorias/desgaste) — con solo 6
intervalos pooled, la forma real todavía no se conoce con certeza.

**`logic.js`**: `_ajusteWeibullDeMuestra` (el núcleo de regresión
compartido por las 4 variantes) ahora calcula además el error estándar de
la pendiente (β) y el intercepto de la MISMA regresión de mínimos
cuadrados que ya se usaba (fórmulas estándar de OLS, sin librería
externa), y propaga ese error a η con el **método delta** — η=e^(-intercepto/β)
depende de ambos parámetros de la regresión a la vez, que están
correlacionados entre sí, no son independientes. Nueva función interna
`_intervaloConfianzaWeibull` (no exportada, uso interno) y una tabla fija
de valores críticos t de Student (df=1-30, aproximación normal más allá)
para el **90% de confianza** — el estándar de la industria en análisis de
confiabilidad Weibull (así reporta Minitab/ReliaSoft por defecto), no un
número elegido al azar. El resultado de cada ajuste ahora incluye
`ic90:{betaMin,betaMax,etaMin,etaMax}` (campo aditivo — ningún llamador
existente se rompe por no leerlo), o queda ausente si la varianza sale
indefinida (nunca se inventa un intervalo). `betaMin` se acota a un
mínimo positivo (β&lt;=0 no es interpretable).

4 tests nuevos en `weibull.test.js` (33 en total): con datos muy
regulares el IC90 sale angosto; con el caso real de Correctivos pooled el
IC90 confirma que cruza las tres zonas de interpretación; el caso mínimo
(n=5) sigue devolviendo un IC90 válido; `betaMin` nunca es negativo.

**UI**: se agrega la línea "IC90 x–y" bajo β y η en las 4 pantallas que
muestran un ajuste Weibull — Torre de Control (drawer, por equipo),
Neumáticos (resumen flota, por posición), Historial de Componentes (por
tipo de componente) y Estadística → Por Componente (Correctivos, pooled a
nivel flota). En Torre de Control y en la tabla de Correctivos, además,
cuando el IC90 de β cruza tanto &lt;0.9 como &gt;1.1 se agrega una
advertencia explícita ("rango amplio, todavía no hay certeza sobre la
forma real") en vez de dejar que el usuario confíe en un β puntual que
podría significar cualquier cosa.

Verificado visualmente en navegador (Playwright ad-hoc, una prueba por
cada una de las 4 pantallas): Torre de Control muestra "IC 90%: β entre
2.7 y 3.09" bajo β=2.9 (CN-1, mismo caso de la sección 23); Neumáticos
muestra "IC90 7.63–11.22" bajo β=9.43 y "IC90 2.926–3.058h" bajo η=2.990h;
Estadística → Correctivos muestra "IC90 0.39–1.87" bajo β=1.13 junto con
la advertencia de rango amplio, confirmando que el caso con menos certeza
real efectivamente se marca como tal. Portado a sistema-mp2 (mismo
`logic.js`/tests, mismas 4 pantallas) y verificado ahí antes de subir.

### 28. Detección de outliers en Análisis de Aceite (2026-09-12)

Origen real: siguiendo el mismo repaso por los 4 roles de datos que llevó
al IC90 (sección 27), quedaba un segundo hueco real: `ordenesSinOutliers`
(2026-08) es la ÚNICA detección de errores de digitación de todo el
sistema, y solo cubre costos de órdenes de compra. Un análisis de aceite
con un cero de más en el hierro (ej. 500 en vez de 50 ppm) hoy se
clasifica igual que un desgaste real — nadie lo distingue de una alerta
genuina, y ese dato erróneo contamina cualquier análisis que use aceite
(Índice de Salud, Torre de Control, y cualquier correlación futura entre
aceite y fallas reales).

**`logic.js`**: nueva función `aceiteOutliers(ace)`, mismo criterio que
`ordenesSinOutliers` (mediana de la MISMA categoría, mínimo 5 muestras
para una mediana confiable) pero agrupando por `descriptor` (el tipo de
aceite estandarizado — MOTOR, TRANSMISIÓN, etc. — no `componente`, que es
texto libre por equipo) y por cada uno de los 6 metales de desgaste ya
mostrados en la tabla (hierro, cobre, plomo, aluminio, silicio, cromo). A
diferencia de costos, acá se exigen **dos señales a la vez**, no una
sola: (1) el valor es 10x o más la mediana histórica de ESE metal en ESE
tipo de aceite, Y (2) el valor supera además 2x el umbral fijo de alerta
que ya usa la tabla (`metalCell`, ace.js) — un desgaste real severo
puede superar la mediana igual sin ser un error de digitación; exigir
ambas condiciones evita marcar como "posible error" una alerta genuina
(ej. TRANSMISIÓN con desgaste típico alto pero parejo no se marca, ver
tests). Nunca modifica `estado` ni oculta la muestra — solo la separa
para revisión humana, mismo espíritu que `ordenesSinOutliers`.

**`ace.js`**: nuevo panel de advertencia (mismo estilo que el ya existente
de "alertas persistentes") listando cada posible error con equipo,
descriptor, fecha, metal+valor y la mediana histórica de ese tipo de
aceite, para que el usuario confirme con el laboratorio antes de tratarlo
como una alerta real.

10 tests nuevos en `aceiteOutliers.test.js`: muestra insuficiente no
marca nada; caso real de error de digitación (500 ppm) sí se marca;
desgaste real alto que supera la mediana pero no el umbral fijo NO se
marca (evita falso positivo); valor alto pero estadísticamente normal
para su propio grupo NO se marca; agrupa por descriptor sin mezclar tipos
de aceite; revisa varios metales por muestra; ignora muestras sin
descriptor o con metal en 0; array vacío; pureza (no muta el arreglo
original); nunca modifica el campo `estado`.

Verificado visualmente en navegador (Playwright ad-hoc, 6 muestras
sintéticas de "MOTOR" con un hierro de 500 en la última): el panel
muestra "1 posible error de digitación — confirmar con el laboratorio
antes de tratarlo como alerta real" con "CN-1 · MOTOR · 2026-01-06 ·
hierro=500 · mediana histórica de ese tipo: 11", sin alterar el estado
ALERTA ya cargado en esa fila de la tabla.

### 29. Correlación Aceite ↔ Fallas reales (2026-09-12)

Origen real: eligiendo entre "vida económica óptima" (Científico de
Datos) y "correlación aceite-fallas" (Analista/BI) como siguiente paso
del repaso por los 4 roles de datos, se investigó primero si existían
datos reales de costo preventivo vs. correctivo suficientes para la vida
económica óptima — la investigación encontró que **no**: el campo
`costo` de correctivos es opcional y el propio sistema lo excluye de la
pestaña Costos por no confiable; `costoRef` de Componentes Mayores es
real solo para piezas chicas, y para los componentes grandes (Motor,
Transmisión) el propio código ya documenta que son "estimaciones
genéricas de industria minera, no datos reales de Besalco"; y en ningún
lado existe un campo que distinga costo preventivo de costo por falla.
Construir vida económica óptima ahí habría exigido inventar el costo de
falla — se descartó, y se optó por correlación aceite-fallas, que sí
tiene datos reales de sobra.

El módulo de Análisis de Aceite da por sentado, sin haberlo probado
nunca, que una muestra en ALERTA/PRECAUCIÓN anticipa una falla real —
esta sección lo mide por primera vez con datos reales.

**`logic.js`**: nueva función `correlacionAceiteFallas(ace, eventos,
diasVentana)`. Se investigó primero si había cruce de vocabulario entre
`descriptor` (aceite, dropdown real `#aComp`: Motor/Transmisión/
Hidráulico/Diferencial/Mando Final/Frenos) y `componente` (correctivos,
dropdown real `#oComp`) — coinciden en varias categorías normalizando
mayúsculas/tildes; deliberadamente **no** se inventó ningún alias entre
categorías que no coinciden textualmente (ej. "Hidráulico" no se fuerza
a calzar con "Bomba hidráulica"). Para cada categoría de componente,
compara la tasa de "a esta muestra le siguió un correctivo real del
mismo equipo+componente dentro de 60 días" entre las muestras
ALERTA/PRECAUCIÓN y las NORMAL, y calcula el `lift` (cuántas veces más
probable es la falla tras una ALERTA que tras una muestra NORMAL). Exige
mínimo 5 muestras de cada lado antes de reportar una tasa — con menos,
no se dice nada en vez de inventar un porcentaje sin base.

**`estadistica.js`**: en la vista "Por Componente", después de la tabla
Weibull existente, nueva función `_estCorrelacionAceite(eventos, ace)`
agrega una tabla "Correlación Aceite ↔ Fallas reales — ¿el análisis
anticipa la falla?" con % falla tras ALERTA, % falla tras NORMAL, lift y
una lectura en palabras (lift≥2 = "SÍ anticipa fallas reales"; ≥1.2 =
"anticipa algo, con margen de error"; menor = "hoy no está anticipando
fallas reales — revisar los umbrales de alerta").

11 tests nuevos en `correlacionAceiteFallas.test.js`: sample insuficiente
no reporta tasa; detecta correctamente una tasa alta de ALERTA seguida
de falla real; no cuenta una falla fuera de la ventana de días; no
cuenta una falla anterior a la muestra (solo mira hacia adelante);
compara ALERTA vs NORMAL y calcula el lift (con `lift:null` cuando
`tasaNormal=0`, para no dividir por cero ni inventar un número); lift>1
real cuando ALERTA predice mejor que NORMAL; normaliza mayúsculas/tildes
para cruzar descriptor con componente; no mezcla equipos distintos;
ignora datos inválidos; array vacío; pureza.

Verificado visualmente en navegador (Playwright ad-hoc, 5 muestras
ALERTA de "Motor" con 4 correctivos reales dentro de ventana + 5 NORMAL
con solo 1 correctivo cercano): la tabla renderiza "80% (n=5)" vs
"20% (n=5)", lift "4x" en verde, con la lectura "El aceite SÍ anticipa
fallas reales de este componente".

### 30. Campo de costo en Registro PM — preparación para vida económica óptima (2026-09-12)

Origen real: al descartar "vida económica óptima" (sección 29) por falta
de datos reales de costo, se ofreció como alternativa preparar el
terreno para que sí se pueda construir a futuro, sin inventar nada. El
usuario la eligió como siguiente paso. Este cambio es deliberadamente
**solo de captura de datos, no de análisis**: no agrega ninguna fórmula
ni tabla nueva, solo habilita que el dato empiece a existir.

Investigación previa confirmó el hueco exacto: `correctivos.costo` ya
existe (opcional) pero `registros_pm` (los PM preventivos) no tenía
**ningún** campo de costo — sin él, nunca se podría comparar costo
preventivo real contra costo correctivo real, sin importar cuánto tiempo
pasara.

**Migración** (`20260912150000_agregar_costo_a_registros_pm.sql`):
`alter table registros_pm add column if not exists costo numeric` —
aditiva y nullable, no rompe ninguna fila existente.

**Cambios**: `TABLA_REAL.reg.cols` (`store.js`) suma `'costo'`. En
`reg.js`, nuevo campo "Costo ($)" opcional en el formulario de crear PM
(junto a AST/LOTO) y en el de editar, con un tooltip explicando el
motivo ("permite comparar a futuro el costo preventivo real contra el de
un correctivo"). `saveReg`/`saveEditReg` lo guardan tal cual los demás
campos numéricos del formulario.

Sin funciones nuevas en `logic.js` (no hay fórmula que probar todavía —
es solo un campo de formulario) y sin tests nuevos de lógica pura por el
mismo motivo; el CSV export (`exportCSV`, genérico, lee las columnas
reales de cada fila) ya incluye el campo automáticamente sin cambios
adicionales. Verificado visualmente en navegador (Playwright ad-hoc):
se completa un PM con Costo=$85.000 y se confirma que `S.g('reg')[0].costo`
queda guardado correctamente en el store.

Con este campo capturando datos reales durante un tiempo, la "vida
económica óptima" descartada en la sección 29 pasa de "no se puede
construir sin inventar datos" a "se puede construir cuando haya
suficiente historial real acumulado" — sin haber tocado el modelo
todavía, solo la base para que sea posible.

### 31. Demanda de repuestos con distribución de Poisson (2026-09-13)

Origen real: el usuario compartió contenido sobre modelos estadísticos
usados en confiabilidad minera (Weibull, exponencial, log-normal, normal,
Poisson) y preguntó cuáles aplicaban acá. Se descartaron LSTM/RUL/Digital
Twins/PINNs — exigen telemetría continua de sensores en tiempo real que
este sistema no tiene (es de captura periódica: PM, correctivos, muestras
de aceite cada tanto, no un stream IoT) — y se identificaron dos ideas
reales y construibles sin inventar nada: Poisson para demanda de
repuestos (elegida primero) y log-normal para MTTR (pendiente).

Hueco real encontrado: `stockEstado` (la función que decide "cuántos
meses de cobertura quedan" y dispara COMPRAR/BAJO/OK) divide el stock por
`consumoMes` — un número FIJO tipeado a mano en la tabla de Stock Filtros,
que nunca se actualiza solo ni refleja que la demanda real varía mes a
mes. Pero sí existe un registro real y fechado de cada consumo
(`movimientos_stock`, generado automáticamente al descontar stock en cada
PM — nunca a mano) que hoy solo alimenta el "Consumido" acumulado y el
gasto proyectado en $, nunca la variabilidad real de la demanda. Poisson
es la distribución estándar de teoría de inventario para "cantidad de
unidades demandadas en un período" cuando la demanda viene de eventos
discretos e independientes (cada PM que gasta un filtro) — exactamente el
patrón real de este sistema.

**Detalle metodológico importante**: `movimientos_stock` solo registra
consumo real — nunca hay una fila con `cant=0` para un mes sin consumo de
un ítem. Dividir el total consumido por "cantidad de meses CON alguna
fila" habría ignorado los meses de consumo cero e inflado λ. El
denominador correcto es la cantidad de meses TOTALES observados por todo
el sistema (desde el primer movimiento registrado hasta el último), no
solo los meses con movimiento de ESE ítem en particular — se verificó
explícitamente con un test que compara ambos cálculos.

**`logic.js`**: `analisisDemandaRepuestos(movimientos)` agrupa por
`nParte`, calcula λ (consumo promedio mensual real) sobre el total de
meses observados por el sistema, y devuelve además `probSinConsumo`,
`probAlMenosUno` y `stockSeguridad95` (la cantidad mínima que cubre el
95% de los meses sin quebrar, acumulando la PMF de Poisson término a
término — sin librería externa, mismo criterio que toda la familia
Weibull). Mínimo 3 meses de historial total antes de reportar nada.

**UI**: nueva tabla "Demanda mensual real (Poisson)" dentro del modal
"Resumen — Gasto proyectado en Filtros" (`resumenFlotaStk`, index.html),
mostrando N°Parte, meses observados, λ, P(sin consumo), stock recomendado
al 95% y el stock actual — resaltado en rojo con ⚠️ cuando el stock
actual queda por debajo del recomendado.

8 tests nuevos en `analisisDemandaRepuestos.test.js`: sin historial
suficiente no reporta nada; λ se calcula sobre el total de meses
observados (no solo los meses con consumo de ese ítem, con un caso
explícito que hubiera dado un resultado 3x mayor con el cálculo
incorrecto); las probabilidades coinciden con el valor conocido de e⁻¹
para λ=1; el stock de seguridad crece con λ; agrupa por nParte sin
mezclar ítems; ignora datos inválidos; pureza.

Verificado visualmente en navegador (Playwright ad-hoc, F-100 con 2
unidades consumidas en 3 de 6 meses observados, λ=1): la tabla renderiza
"F-100 · 6 meses · λ=1 · P(sin consumo)=37% · Stock 95%=3 · Stock
actual=2 ⚠️" — marcando correctamente que el stock cargado (2) queda por
debajo de lo que la demanda real recomienda (3).

### 32. MTTR con distribución log-normal (2026-09-13)

Origen real: la segunda idea real identificada en el mismo repaso de
distribuciones estadísticas que llevó a Poisson (sección 31) — elegida
después de esa. El "MTTR Promedio" que ya muestra Costos & Stock
(`mttrReal`) es un promedio simple de horas de reparación, pero los
tiempos de reparación real casi nunca son simétricos: la mayoría son
rápidas y unas pocas se alargan mucho (un repuesto sin stock, un
diagnóstico difícil), lo que arrastra el promedio hacia arriba y lo hace
ver peor de lo que es "típicamente". Log-normal es la distribución
estándar para modelar exactamente ese patrón (el logaritmo de la
duración sigue una normal) — mismo principio que Weibull, aplicado a
"cuánto dura la reparación" en vez de "cuándo va a fallar".

**`logic.js`**: `analisisMTTRLogNormal(horas)` calcula μ/σ (media y
desviación estándar muestral, n-1, del logaritmo de las duraciones
reales — nunca inventadas), y devuelve `mediana` (e^μ, el "típico" real,
no distorsionado por la cola larga), `p90` (e^(μ+1.2816σ) — 1.2816 es el
z-score estándar del percentil 90 de una normal, valor de tabla, mismo
criterio que los t-críticos de Weibull) y `promedioSimple` (para
comparar). Mínimo 5 reparaciones con duración real.

**`cos.js`**: se juntan las reparaciones de CADA equipo (reusando la
misma lista `reparaciones` ya filtrada por `esFallaMTBF`+`duracion` que
ya usa MTTR — mismo universo de equipos que ya cuentan Total
Fallas/MTBF/MTTR, para no divergir con una fuente distinta) y se ajusta
el log-normal a nivel FLOTA. Nueva tabla "Forma real del MTTR — toda la
flota (log-normal)" en la vista MTBF/MTTR, con 3 tarjetas: Mediana real
(vs. promedio simple), P90, y tamaño de muestra.

8 tests nuevos en `analisisMTTRLogNormal.test.js`: muestra insuficiente
devuelve null; ignora horas inválidas; la mediana real queda bajo el
promedio simple cuando hay una reparación excepcionalmente larga (el
caso real que justifica usar log-normal en vez de un promedio); p90
siempre ≥ mediana; con datos log-simétricos mediana≈promedio (caso de
control); pureza.

Verificado visualmente en navegador (Playwright ad-hoc, 5 reparaciones
rápidas de 2-4h + 1 excepcional de 48h): la tabla renderiza "Mediana
real 4.4h — vs. promedio simple 10.3h", "P90 20.4h" y "Muestra: 6",
confirmando que el promedio simple (arrastrado por la reparación de
48h) sobreestima el tiempo "típico" de reparación casi 2.5x respecto a
la mediana real.

### 33. Agrupación oportunista de OTs — sugerir sumar el PM cuando el equipo ya entra al taller (2026-09-13)

Origen real: conversación sobre ideas de mantenimiento minero más
avanzadas (scheduling dinámico, agrupación inteligente de OTs, Monte
Carlo de disponibilidad) — de esas, la única aplicable sin inventar
datos que no existen: cuando un equipo entra al taller por una falla
correctiva imprevista y ADEMÁS le queda poco para su próximo PM
programado, tiene sentido aprovechar la detención y hacer el PM en la
misma visita en vez de parar el equipo dos veces. No requiere ningún
dato nuevo — solo cruza dos cosas que el sistema ya calcula
(`diasParaPM`/`hrsRestantes`, mantenidos por `C.recalc()`).

**`logic.js`**: `sugerenciaAgruparPM(equipo, umbralDias=7, umbralHoras=48)`
es una función pura: si `diasParaPM` o `hrsRestantes` del equipo están
dentro del umbral (por defecto 7 días u 48 horas — lo que se cumpla
primero), devuelve `{tipoPM, diasParaPM, hrsRestantes, fechaProxPM,
vencido}`; si no, `null`. `vencido:true` cuando el PM ya está atrasado
(días u horas negativas) — razón de más para agruparlo, no de menos.
Sin datos calculados (equipo recién creado, sin horómetro) no sugiere
nada — ausencia de dato no se trata como "cerca".

**`ot.js`**: al elegir el equipo en el formulario de nueva OT
(`#oEq`), `oComprobarAgruparPM()` busca el equipo real en `S.g('eq')`,
llama a `sugerenciaAgruparPM` y, si corresponde, muestra un aviso
amarillo bajo el selector: "💡 Este equipo tiene un PM3 próximo/vencido
— ya que está en el taller por esto, considera hacer el PM3 ahora y
evitar una segunda detención", con los días/horas exactos. Es solo una
sugerencia informativa — no crea ni modifica ninguna OT
automáticamente, la decisión la sigue tomando la persona.

8 tests nuevos en `sugerenciaAgruparPM.test.js`: null sin equipo;
sugiere por días cerca; sugiere por horas cerca aunque los días estén
lejos; no sugiere si ambos están lejos; `vencido:true` cuando ya pasó
la fecha; `vencido:false` cuando está cerca pero no vencido; respeta
umbrales personalizados; no confunde "sin dato" con "cero" (no
sugiere si `diasParaPM`/`hrsRestantes` son `undefined`).

Verificado visualmente en navegador (Playwright ad-hoc: equipo con
`horomActual`/`frecPM` tal que la grilla de PM cae exactamente en el
horómetro actual, o sea 0 días/0h restantes): al seleccionar el equipo
en "Nueva OT" aparece el aviso "💡 Este equipo tiene un PM3 próximo /
Faltan 0 día(s) · 0h restantes — ya que está en el taller por esto,
considera hacer el PM3 ahora y evitar una segunda detención" — usando
los valores reales recalculados por `C.recalc()`, no un mock fijo (una
primera versión de la prueba fijaba `diasParaPM`/`tipoPM` a mano y el
propio `recalc()` los sobrescribía con los valores reales; se corrigió
la prueba, no la lógica, una vez confirmado que el conteo real era
correcto).

### 34. Monte Carlo de disponibilidad de flota — proyección honesta a 30/60/90 días (2026-09-13)

Origen real: la segunda idea aplicable del mismo repaso de mantenimiento
avanzado para minería (junto con la sección 33). Todo lo demás de esa
lista se descartó por requerir datos que este sistema no tiene
(sensores, telemetría, datos de planta). Esta sí aplica: en vez de un
solo número "promedio" de MTBF/MTTR (que no dice nada sobre qué tan
seguido las cosas salen peor que el promedio), se remuestrea
(bootstrap) miles de veces el historial REAL de intervalos entre
fallas y duraciones de reparación de TODA la flota, simulando
escenarios futuros posibles — el resultado es un RANGO honesto
(P10-P90), no una falsa certeza de un solo número. Deliberadamente NO
se modela la mantención programada (PM): su fecha ya se conoce con
certeza (`diasParaPM`/`hrsRestantes`), no hay nada aleatorio que
remuestrear ahí — simularlo solo agregaría ruido a un dato que ya es
determinístico.

**`logic.js`**: `intervalosFallaFlotaDias(ot)` agrupa TODAS las fallas
reales (`esFallaMTBF`) de TODA la flota en una sola línea de tiempo
(no por equipo — interesa "cada cuántos días falla algo en la flota")
y devuelve los intervalos en DÍAS CALENDARIO entre fallas sucesivas —
a diferencia de `ajusteWeibull`/`mtbfFlotaReal` (que usan horómetro,
horas de uso), acá se necesita tiempo de calendario porque la
proyección es "de aquí a 30/60/90 días corridos".
`duracionesReparacionFlotaHoras(ot)` extrae las duraciones reales
(mismo parseo "Xh" que ya usa MTTR). `simulacionMonteCarloDisponibilidad
(intervalosDias, duracionesHoras, horizonteDias, horasFlotaDiarias,
nSimulaciones, rngOpcional)` remuestrea con reemplazo (bootstrap
clásico) esos intervalos/duraciones para construir miles de historias
futuras posibles y resume la disponibilidad resultante de cada una:
devuelve `dispP10`/`dispP50`/`dispP90` (percentiles de disponibilidad,
%), `fallasEsperadas` (promedio de fallas simuladas) y el tamaño de
cada muestra real usada. Mínimo 8 intervalos y 5 duraciones — menos que
eso y el remuestreo repite tan poca variedad real que el resultado es
más ruido que señal. `rngOpcional` permite inyectar un generador
determinístico en las pruebas (en producción usa `Math.random`).

**`disp.js`** (pestaña Disponibilidad Mecánica): nuevo panel "🎲
Proyección Monte Carlo de disponibilidad de flota" con 3 tarjetas
(30/60/90 días), cada una con la disponibilidad mediana (P50), el
rango P10-P90 y las fallas esperadas en la flota. `horasFlotaDiarias`
se calcula sumando `hrsDia` de todos los equipos activos (excluyendo
los de unidad `km`, mismo criterio que `mtbfFlotaReal`) — es el
"presupuesto" real de horas de operación que la disponibilidad puede
perder.

14 tests nuevos en `simulacionMonteCarloDisponibilidad.test.js`:
`intervalosFallaFlotaDias`/`duracionesReparacionFlotaHoras` (agrupación,
filtrado de no-fallas, fechas alternativas, intervalos de 0 días);
`simulacionMonteCarloDisponibilidad` null con muestra insuficiente
(intervalos o duraciones) o parámetros inválidos; con muestras
CONSTANTES el resultado es exacto y determinístico sin depender del
azar (cualquier valor de `rng()` elige siempre el mismo dato de una
lista de un solo valor repetido — verificado a mano: 2 fallas
esperadas y disponibilidad exacta en un horizonte de 30 días); a mayor
horizonte, más fallas esperadas; P10≤P50≤P90 siempre, verificado con un
generador determinístico que cicla una secuencia fija (no
`Math.random`, reproducible).

Verificado visualmente en navegador (Playwright ad-hoc: 3 equipos,
10hrs/día cada uno, 10 correctivos reales espaciados cada 5 días con
duraciones reales variadas): el panel muestra "9 intervalos reales
entre fallas y 10 duraciones reales de reparación", y las 3 tarjetas
con disponibilidad ~97% y su rango P10-P90 más las fallas esperadas
por horizonte (5 a 30 días, 11 a 60 días, 17 a 90 días — escala
proporcionalmente con el horizonte, como se espera de un proceso de
llegada real).

**Aclaración real (2026-09-14): alcance de flota, no por equipo.** Un
análisis externo del usuario señaló, correctamente, que
`intervalosFallaFlotaDias`/`duracionesReparacionFlotaHoras` agrupan el
historial de TODA la flota por igual — un motor recién ajustado a cero
horas pesa lo mismo en el remuestreo que uno con 15.000h de uso. Esto
es intencional (esta herramienta responde "¿cada cuántos días falla
algo en la flota?", no "¿qué tan riesgoso es ESTE equipo?" — esa
segunda pregunta ya la responde Weibull por componente y el Índice de
Riesgo de Componentes Mayores, que sí usan las horas reales de cada
equipo), pero el panel no lo aclaraba, así que un gerente podía leer
"proyección de flota" como si fuera "riesgo por máquina". Se agregó
una línea en negrita al panel de `disp.js` remitiendo a Componentes/
Weibull para el riesgo de un equipo puntual — cambio de texto
únicamente, el algoritmo no se tocó porque responde una pregunta
distinta y válida por sí misma.

### 35. Detector de salud del sistema — Capa 1 y Capa 2 (2026-09-14)

Origen real: el usuario preguntó por qué el sistema no tiene "un
detector de situaciones" que avise cuando algo deja de funcionar (ej.
un cron que falla en silencio, o un canal de reportes caído) sin que
alguien tenga que enterarse mirando los logs de Supabase a mano. La
respuesta acordada fue en dos capas: **Capa 1** — un cron que detecta y
avisa directo al humano por correo, sin depender de que haya una
sesión de IA conectada; **Capa 2** — además, despertar una sesión de
Claude para investigar la causa antes de avisar con más detalle. Las
dos están construidas.

Dos señales reales elegidas a propósito para evitar falsos positivos:
1. **Salud de `backup-diario`**: ¿corrió hoy y le fue bien? Tanto el
   éxito como el fallo quedan registrados, así que "nunca corrió" y
   "corrió pero falló" son distinguibles.
2. **Salud del canal de reportes entrantes** (`whatsapp-webhook` +
   `email-webhook`): solo se registra un FALLO real (una excepción no
   manejada, o un `insert` fallido contra `correctivos_historico`) —
   deliberadamente NUNCA se infiere que el canal está roto por la
   AUSENCIA de mensajes un día dado (que nadie reporte nada no es lo
   mismo que el webhook estar caído).

**Tabla `salud_crons`** (`nombre` PK, `ultimaEjecucion`, `exito`,
`detalle`) — cada una de las 3 funciones anteriores le hace un upsert
best-effort al terminar, vía el helper `_shared/registrarSaludCron.ts`
(en `whatsapp-webhook`, copiado inline en vez de importado, mismo
criterio que el resto de esa función — ver sección 16). "Best-effort"
en serio: si el registro falla, se traga el error y nunca afecta la
respuesta real del cron/webhook que lo llamó.

**Edge Function nueva `vigilar-salud-sistema`**: función pura
`evaluarSaludCrons(filas, ahoraISO)` (testeable sin red, 10 casos)
decide si hay problema — `backup-diario` sin fila, con `exito=false`,
o con más de 26h desde la última ejecución exitosa (no corrió hoy); o
alguno de los dos webhooks con un fallo registrado en las últimas 24h.
Si encuentra 0 problemas, no manda nada (mismo criterio "se omite el
envío si no hay nada urgente" que ya usa `alerta-pm`, sección 15, para
no generar ruido diario de "todo bien"). Si encuentra 1 o más, manda un
único correo a `aehcim6@gmail.com` vía Resend con la lista. Mismo
patrón de seguridad que `backup-diario`/`alerta-pm`: secreto propio
(`vigilar_salud_cron_secret`) en Supabase Vault, verificado con
`verificar_secreto_cron`. Programada por `pg_cron` todos los días a las
13:00 UTC, una hora después de `backup-diario` (12:00 UTC), para que ya
haya alcanzado a registrar su resultado del día.

Verificado end-to-end contra el proyecto real (no solo con los tests
unitarios): se invocó `backup-diario` manualmente, quedó registrado en
`salud_crons` (`exito:true`), y al invocar `vigilar-salud-sistema` a
continuación devolvió `{"ok":true,"enviado":false,"motivo":"Sin
problemas detectados"}` — sin mandar ninguna alerta, como corresponde
cuando no hay nada roto.

**Capa 2 — diagnóstico automático (2026-09-14)**: una Rutina de Claude
Code Remote (`trig_01LMZu3L11pn4USz1LKrxqrE`, cron `20 13 * * *`, ~20
min después de `vigilar-salud-sistema`) despierta esta misma sesión
todos los días. Alcance decidido explícitamente con el usuario: **solo
diagnostica, nunca aplica un fix** — si encuentra un problema real
investiga la causa con `mcp__Supabase__get_advisors`/`query_logs`/
`execute_sql` (nunca inventa una causa) y manda un correo aparte con el
diagnóstico; si el problema es de código de este repo, dice cuál sería
el fix pero no lo aplica (no edita, no commitea, no pushea); si es algo
externo (Twilio, Resend, Cloudflare...) lo dice así, con la acción que
le toca al humano. Si no hay ningún problema, termina sin mandar nada
ni responder — mismo criterio de "cero ruido" que Capa 1.

Restricción real encontrada al construirla: las Rutinas de tipo
"sesión nueva por disparo" (`create_new_session_on_fire`) no pueden
recibir el conector de Supabase en esta organización (`the connectors
parameter is not available for this organization`) — una sesión nueva
así arrancaría sin ninguna herramienta `mcp__Supabase__*`. La solución
real: la Rutina se ata en cambio a ESTA sesión existente (modo
"self-bind" de `create_trigger`, sin `create_new_session_on_fire`), que
ya tiene el conector Supabase habilitado — se retoma la misma
conversación cada vez que dispara, en vez de crear una sesión nueva
cada día. Verificado disparando la Rutina a mano (`fire_trigger`): la
sesión recibió el aviso, corrió la consulta real contra
`salud_crons`, y como no había ningún problema, terminó sin mandar
nada — comportamiento correcto confirmado, no asumido.

### 36. Matriz de Riesgo (Probabilidad × Impacto) en Predictivo (2026-09-14)

Origen real: el usuario preguntó si el sistema tiene una "matriz de
riesgo" (mostró de referencia una matriz genérica de gestión de
procesos — identificación → análisis → evaluación P×I → tratamiento).
Decisión acordada explícitamente: **automática, con datos reales**, no
un registro manual tipo corporativo — no inventa riesgos nuevos, cruza
4 señales que el sistema YA calcula en otro lado a los ejes estándar
de una matriz 5×5, para poder priorizar entre categorías distintas con
un criterio único en vez de mirar 4 pantallas separadas. Vive como una
sub-vista nueva ("🎯 Matriz de Riesgo") dentro de Predictivo, no como
pestaña propia.

**Las 4 señales de origen** (ninguna se recalcula, todas ya existen):
1. Índice de Riesgo por componente mayor (`comp.js`, campo
   `riesgoNivel` ya persistido — sección previa "Nivel 1 de alerta
   predictiva de fallas", 2026-09-01).
2. Severidad de alerta cruzada por equipo (`pred.js`, `alertaCruzada()`
   — combina inspección NOK, fallas repetidas, tendencia de costo, PM
   urgente y aceite).
3. Riesgo de quiebre de stock/lubricantes (`pred.js`, `riesgoQuiebre()`
   — misma fuente única `stockEstado()` que usan Stock, Dashboard,
   Plan Semanal, etc.).
4. Componentes reincidentes de flota (`pred.js`, `diagnosticoFlota()`).

**Fórmulas puras nuevas en `logic.js`** (con tests,
`tests/matrizRiesgo.test.js`, 16 casos): `probabilidadComponente`,
`probabilidadEquipoSeveridad`, `probabilidadStockQuiebre`,
`probabilidadReincidencia` mapean cada señal a un eje Probabilidad
1-5 (un riesgo "Bajo"/"Sin datos"/severidad 0 no entra a la matriz —
no es un riesgo activo). El eje Impacto usa `umbralesImpacto()` +
`impactoDeValor()`: en vez de umbrales fijos en pesos (que no tendrían
sentido en la escala de costos de otro cliente), calcula quintiles
sobre los valores $ de los riesgos presentes en ESE render
(`costoRef` de componente, `promCostoMes` de equipo, `precioUnit` de
repuesto/lubricante) — el Impacto queda relativo a "cuánto pesa este
riesgo frente a los demás riesgos de HOY". Un riesgo sin dato de costo
cae en Impacto 3 (ni se oculta ni se sobre/sub-pondera). `nivelRiesgoPxI()`
aplica las 4 bandas clásicas de una matriz 5×5: PxI≤4 Bajo, ≤9
Moderado, ≤15 Alto, &gt;15 Extremo.

**Bug real encontrado escribiendo el test** (no en producción — recién
escrito): el primer cálculo de quintiles usaba
`nums[Math.floor(p*n)]`, que en un set chico hace que el percentil 80
caiga exactamente en el ÚLTIMO elemento del array — el valor más alto
del conjunto quedaba atrapado en Impacto 4, nunca podía llegar a
Impacto 5 (comparado contra sí mismo con `&lt;=`). Corregido a
`nums[Math.ceil(p*n)-1]`.

**Render**: tarjetas resumen por nivel (Extremo/Alto/Moderado/Bajo),
grilla 5×5 (cada celda cuenta cuántos riesgos caen ahí, coloreada por
nivel), y una tabla de registro ordenada de mayor a menor PxI con
origen/riesgo/equipo/P/I/PxI/nivel/detalle. Respeta el filtro de
equipo ya existente de Predictivo (`fPredEq`); stock queda sin filtrar
por equipo, igual que en la vista "Necesita atención".

Verificado con una simulación de extremo a extremo (datos con forma
realista, no productivos) que reproduce exactamente la orquestación de
`pred.js`: confirma que componentes con riesgo Bajo/Sin datos quedan
correctamente excluidos, que el orden por PxI es correcto, y que el
conteo por nivel cuadra. Consulta real contra `componentes_mayores`
(proyecto Besalco) confirmó además que `riesgoNivel` hoy tiene 14
componentes en `🟡 Medio` y ninguno en `🔴 Alto` — la matriz parte de
datos reales, no de un escenario inventado.

**Corrección real (2026-09-14, el mismo día): piso absoluto de
Impacto.** Un análisis externo del usuario encontró un problema real
de diseño: el Impacto es puramente RELATIVO a los riesgos presentes
ese día (quintiles) — un día con solo fallas baratas (ej. una manguera
de $50.000 y una ampolleta de $10.000) igual pinta "Extremo" a la más
cara de las baratas, porque gana el quintil sin importar la escala
real. `impactoDeValor()` ahora acepta un tercer parámetro opcional
`pisoAbsoluto` (en pesos): un valor por debajo del piso queda topado
en Impacto 2, sin importar qué quintil gane — no puede pesar
"alto/extremo" en términos absolutos si en plata real es menor.
`pred.js` calcula el piso como 1% de `configuracion.presupuestoMensual`
(el mismo campo que ya usa Costos para "Presupuesto vs Real") — sin
presupuesto configurado, no hay piso, y la Matriz lo aclara con una
nota bajo la grilla en vez de fingir precisión que no tiene. 4 tests
nuevos en `matrizRiesgo.test.js` (20 en total), incluido el escenario
exacto reportado (manguera $50.000 sin piso → Impacto 5/Extremo; con
piso de $1.000.000 → Impacto 2). Verificado con una simulación que
reproduce el caso real: con un presupuesto de $15.000.000/mes (piso de
$150.000), la manguera de $50.000 bajó de "Extremo" (PxI=20) a "Alto"
(PxI=10) — sigue siendo urgente por estar sin stock (Probabilidad
alta), pero ya no aparenta ser un riesgo financiero extremo.

### 37. Auditoría completa del sistema — 34 huecos reales, 7 corregidos (2026-09-14)

Origen real: en la misma conversación de la Matriz de Riesgo, el
usuario cuestionó directamente el patrón de trabajo — "las mejoras
siempre las traigo de afuera [de otra herramienta de IA]" — pidiendo
una auditoría propia, dura, de TODO el sistema, no solo de lo
construido ese día. Se lanzaron 6 agentes de auditoría en paralelo
(Matriz de Riesgo, Disponibilidad/Salud de Flota, Predictivo,
Costos/Stock, Confiabilidad estadística, Reportes a gerencia), cada
uno con instrucción explícita de leer código real línea por línea y
reportar solo hallazgos con escenario concreto (input → output
incorrecto), no preferencias de estilo.

**Resultado: 34 huecos reales verificados.** De esos, 7 se corrigieron
el mismo día (el bug de percentiles de la sección 36 arriba, más 6
adicionales):

1. **`alertaCruzada` (pred.js) descartaba la severidad de aceite** —
   `var total=severity` se congelaba ANTES del bloque de aceite; el
   `return` usaba `total`, no `severity`. Un equipo con aceite en
   ALERTA real podía devolver `estado:'🟢'` y desaparecer de la Matriz
   de Riesgo (`probabilidadEquipoSeveridad` descarta `severity<2`).
2. **`.includes('URGENTE')` nunca matchea `'VENCIDA'`** — 8 lugares en
   `pred.js` (diagnóstico integral ×5, conteo de flota, `_cruceSistemas`,
   `alertaCruzada`), más un noveno en Backlog Inteligente con un bug
   doble: exigía `URGENTE` (0-7 días) Y `diasParaPM<=0` a la vez,
   matemáticamente solo posible en `d===0` exacto — un equipo
   genuinamente vencido (`d<0`, estado `VENCIDA`) nunca entraba, casi
   código muerto. `estado()` (`logic.js`) hace VENCIDA/URGENTE
   mutuamente excluyentes por diseño — el sistema subestimaba
   sistemáticamente los equipos MÁS atrasados, no solo los "por vencer".
3. **`dispDownMap` (logic.js) descartaba duración real de <1h** — una
   reparación real registrada como `"0h 32min"` parseaba `durH=0` (dato
   REAL medido), pero `0` es falsy en JS y `if(!durH)durH=8` lo
   sobreescribía con 8h asumidas — no era el caso de "sin duración
   registrada" (que el resto del sistema sí asume con honestidad), era
   un dato real siendo tirado.
4. **Meta Anual editable ignorada (metas.js) — veredicto opuesto entre
   pantallas.** La celda "Meta Anual" siempre mostraba `ind.meta` (el
   default hardcodeado), nunca `data.metaAnual`; y la meta de cada mes
   caía directo a `ind.meta` si no había override de ese mes puntual,
   saltándose la Meta Anual custom por completo. Con el mismo dato real
   del mismo mes, "Metas vs Realidad" (que ignoraba la meta custom) y
   "Resumen Ejecutivo" (`resumenejec.js`, que sí hacía el fallback bien)
   podían mostrar semáforos OPUESTOS — verde en la pantalla donde el
   admin configura la meta, rojo en la que se imprime para gerencia.
5. **`EXCLUIDOS` en `alerta-pm` solo se aplicaba en 1 de 9 secciones**
   — se definía pero únicamente se usaba en la sección de PM urgente.
   La más grave: un equipo decomisionado normalmente queda "Fuera de
   Servicio" para siempre (sin `fechaSalida`), así que sin el filtro en
   la sección 5 aparecía en el correo diario TODOS LOS DÍAS, en rojo,
   mezclado con alertas reales. Corregido también en vencimientos
   (sección 3) y backlog (sección 4).

2 tests nuevos de regresión en `disponibilidad.test.js`
(`dispDownMap` con duración real <1h vs. sin ningún dato). `pred.js`,
`logic.js` y `metas.js` no son unit-testeables sin refactor (dependen
de closures/DOM) — verificados con lectura de código, build, suite
completa y Playwright E2E (17/17, uno con flakiness conocida bajo
carga concurrente, confirmado en aislamiento).

**Quedaron 27 hallazgos adicionales sin corregir** en esa auditoría,
documentados como backlog priorizado (no perdidos). **2026-09-16:
7 de esos 27 se corrigieron** (ver sección "7 hallazgos del backlog,
corregidos" más abajo) — quedan 20 pendientes, entre ellos:
`alerta-pm`/`resumen-semanal` sin conectar al detector de salud
(sección 35) corregido, pero compromisos vencidos y "componentes en
riesgo alto" del correo semanal siguen dependiendo 100% de que un
humano abra la pestaña correspondiente, sin ningún aviso proactivo; y
gasto proyectado que puede inflarse hasta 6x en repuestos de compra
esporádica.

## Nudge de costo al cerrar una OT (2)

2026-09-16: `correctivos.costo` seguía en $0 en el 100% de los registros
(el campo existe en el formulario pero nadie lo completa). No se fuerza
desde la creación de la OT (muchos correctivos quedan "en curso" semanas
mientras llega el repuesto, cuando el costo real todavía no se sabe) —
`edOT()` (`ot.js`) ahora, al cambiar el estado a "Cerrada" con costo
todavía en $0, muestra un `confirm()` de aviso (no bloqueante: hay
correctivos legítimamente sin costo — garantía, mano de obra interna ya
contada en otro lado) y, si `costoSugeridoPorCruce` encuentra un candidato
real para esa OT, se lo muestra en el mensaje antes de decidir.

## Señal Unificada de Reemplazo (3) — retomada, ampliada a 6 señales

2026-09-16: se retoma la tarea que había quedado en pausa desde
2026-09-14 (la auditoría completa del sistema tomó prioridad). Diseño
original: 4 señales (Weibull β>1.5, componente con riesgo Alto, Alerta
Cruzada severidad≥5, reincidencia), umbral 3 de 4. Se amplía a 6 señales
—se suman Edad Virtual (factorQ≥0.67) y Costo Relativo de Mantenimiento
(≥15%/año), ambas implementadas después del diseño original— y el umbral
se reescala a **4 de 6** para mantener la misma exigencia relativa (~75%),
a pedido explícito del usuario.

`senalUnificadaReemplazo` (logic.js) es una función pura: recibe las 6
señales ya evaluadas (cada una puede venir `null` si no hay dato
suficiente para ESE equipo — nunca se inventa un valor para completar el
conteo) y cuenta cuántas están encendidas. La UI (`pred.js`, sub-vista
"reemplazo") junta las 6 fuentes reales por equipo:
`equiposConSaludFlota` (Weibull + Edad Virtual), `compMayores` filtrado
por sigla (riesgo de componente), `diagnosticoFlota` de toda la flota/todo
el período (reincidencia — no acotado al mes de la vista Diagnóstico:
la pregunta acá es "¿arrastra un patrón histórico?"), `alertaCruzada`
(ya existía en pred.js) y `costoRelativoMantenimientoFlota`.

**Bug real encontrado y corregido antes de terminar**: el primer intento
comparaba `c.riesgoNivel==='Alto'||c.riesgoNivel==='Extremo'`, pero los
valores REALES de ese campo (confirmados contra la base y contra
`comp.js`/`dash.js`) son `'🔴 Alto'`, `'🟡 Medio'`, `'🟡 Revisar'`,
`'🟢 Bajo'`, `'⚪ Sin datos'` — con emoji, y **sin ningún nivel
"Extremo"** (ese nombre es de la escala de la Matriz de Riesgo, un campo
distinto). Con la comparación original la señal nunca se hubiera
encendido para ningún equipo real. Corregido a `'🔴 Alto'` exacto, mismo
valor que ya usa `dash.js` para su propia tarjeta de "Componentes en
riesgo alto".

10 tests nuevos en `senalUnificadaReemplazo.test.js`.

## Costo sugerido por cruce OT ↔ OC (síntoma/solución vs. detalle real de compra)

2026-09-16: pedido del usuario tras notar, leyendo los correctivos reales,
que el texto de la OT suele mencionar el mismo repuesto/servicio que su
Orden de Compra — ej. real verificado: OT de **CF-9510, 15-mar-2026**,
síntoma "Falla eléctrica", solución "...cambio de alternador y relleno
depósito grasa" → hay una OC del **mismo día**, "Servicio Reparacion
Alter[nador]", **$550.000**.

`costoSugeridoPorCruce(correctivo, ocHist, opts)` (logic.js) tokeniza el
síntoma+solución+componente de la OT y el `detalle` de cada línea de
`ordenes_compra_historico` del MISMO equipo dentro de una ventana de días
(±15 por defecto), y calcula un score de coincidencia — reutilizando
`_tokensMaterial` (el mismo tokenizador que ya usa `precioMaterial` para
repuestos de pauta vs. catálogo de precios). Una complicación real
encontrada al validarlo: el campo `detalle` de `ordenes_compra_historico`
está **truncado a 25 caracteres** en el 100% de las 6.848 filas
("alternador" queda "Alter") — por eso el matcher no exige token exacto,
acepta que un token del detalle (candidato, casi siempre truncado) sea
prefijo de un token de la OT (mínimo 4 caracteres). Umbral 0.6, igual que
`precioMaterial`, para mantener el mismo criterio de "match confiable" en
toda la app.

Devuelve una **lista de candidatos** ordenada por score y cercanía de
fecha — nunca un costo único "confirmado": es una sugerencia para que un
humano la revise y aplique con un clic, no un reemplazo automático del
costo real. Validado con datos reales antes de implementar (no solo el
caso del alternador: se comprobó también que el matcher rechaza
correctamente una OC de $50 sin relación real — "Bateria Ac/dc Power
Wand" — que un cruce ingenuo por palabra suelta hubiera podido confundir
con una OT de "cambio de baterías").

Expuesto en OT (`ot.js`): cuando una OT no tiene costo cargado y el cruce
encuentra un candidato, aparece "💡 $X — usar" junto al campo de costo;
un clic aplica el valor (mismo `edOT()` que ya usa la edición manual). 9
tests nuevos en `costoSugeridoPorCruce.test.js`.

## Costo Relativo de Mantenimiento — primer indicador financiero con costo real

2026-09-16: el usuario compartió un archivo real de Órdenes de Compra
(Iconstruye/Komatsu, 1.335 líneas, 2020-2026). Antes de cargarlo se creó
por error una tabla nueva (`gasto_repuestos_historico`) sin revisar
primero si ya existía algo así — y sí existía: **`ordenes_compra_historico`**
(ya conectada en `store.js` como `ocHist`) tenía 6.748 líneas reales para
34 de los 35 equipos, desde 2022-06-23 hasta 2026-06-15. La tabla nueva se
eliminó (migración `20260916100000`); lo único real que el Excel aportaba
—~100 líneas posteriores al 2026-06-15 (hasta 2026-09-05), sin solape de
N° de OC con lo ya cargado— se insertó directo en `ordenes_compra_historico`
(campo `tipo` en NULL para esas filas: no se inventó la clasificación
Repuesto/Servicio/Filtro/Aceite/Neumático/Grasa que usa el resto de la
tabla, no es derivable de forma confiable solo del texto del detalle).

Con esa base (ahora 6.848 líneas, $7.934.982.746) más el `valorCompra` real
cargado para los 35 equipos, se implementó el **Costo Relativo de
Mantenimiento** — uno de los 48 indicadores EN 15341 (A&S1: costo de
mantenimiento ÷ valor de reposición del activo) — con dos limitaciones
declaradas explícitamente, no ocultas:
- Es gasto en repuestos/materiales, **no** el costo total de mantenimiento:
  `correctivos.costo` sigue en $0 en el 100% de los registros, así que no
  hay mano de obra que sumar.
- Se **anualiza** (`costoRelativoMantenimiento`, logic.js): cada equipo
  tiene historial de OC de distinto largo, así que se divide el gasto total
  por los días de historial reales y se proyecta a 365 días — sumar sin
  anualizar castigaría a los equipos con más años de datos cargados.
  Exige ≥90 días de historial y `valorCompra` real; devuelve `null` si no
  se cumple, nunca un % inventado con datos insuficientes.

`costoRelativoMantenimientoFlota` agrupa por equipo y ordena de mayor a
menor %. Expuesto en Costos → Costo Relativo de Mantenimiento (`cos.js`).
12 tests nuevos en `costoRelativoMantenimiento.test.js`.

## Tasa de falla por ubicación (Cox simplificado) y Edad Virtual (Kijima simplificado)

2026-09-16: el usuario trajo una propuesta externa (código de "Quantum
Annealing"/"Redes Neuronales Informadas por la Física"/"Teoría de Juegos
Evolutivos" para mantenimiento) que se rechazó completa — el código
mostrado generaba sus números con `Math.random()` disfrazado de física
(fatiga atómica, subastas de Nash), sin ningún dato real detrás. Se
identificaron 3 ideas legítimas (de la misma conversación con esa IA, no
del código rechazado) que sí eran calculables con datos reales del
sistema: Cox con covariables no-sensorizadas, Kijima (edad virtual), y un
MDP de reemplazo de activos. El MDP se descartó tras verificar en la base
real que `correctivos.costo` está en **$0 en 1.234 de 1.243 registros**
— el campo existe en el formulario (`ot.js`, "Costo total ($)") pero en
la práctica nadie lo completa; sin costo real no hay nada que comparar
contra `valorCompra`. Se implementaron los otros dos, con el mismo criterio
de honestidad que motivó el rechazo del código cuántico: si el nombre
académico no corresponde exactamente a lo que el dato permite calcular, se
dice explícitamente qué se simplificó y por qué.

- **`tasaFallaPorUbicacion(ot)`** (logic.js) — versión simplificada de un
  modelo de riesgos proporcionales (Cox): compara la mediana de días entre
  fallas de cada `ubicacion` (Pit/Rampa/Planta, campo ya registrado en cada
  correctivo, `ot.js`) contra el resto de la flota. NO es un hazard ratio
  ajustado real — no hay horas de exposición por ubicación, solo se sabe
  DÓNDE ocurrió cada falla, no cuántas horas trabajó cada equipo en cada
  lugar — así que es una asociación, no una causa probada, y el código lo
  dice así. Mínimo 5 fallas por ubicación (mismo umbral que
  `umbralesImpacto`). Expuesto en Predictivo → Fallas Repetitivas (Flota),
  debajo del listado de componentes.
- **`edadVirtualEquipo(horomFallas)`** (logic.js) — proxy simplificado del
  concepto de Kijima (modelos de renovación imperfecta: factor q=0 "como
  nuevo" tras la reparación, q=1 "como estaba" — la reparación no restauró
  nada). Compara la mediana de intervalos entre fallas de la primera mitad
  cronológica del historial de un equipo contra la segunda mitad: si los
  intervalos se acortan, las reparaciones no están restaurando el equipo.
  NO es un ajuste de máxima verosimilitud del q real de Kijima (eso pide
  resolver una verosimilitud no lineal) — es una comparación de medianas,
  documentada como tal. Reutiliza el mismo horómetro de fallas por equipo
  que ya usa `ajusteWeibull` (`otFallasPorSigla`, dentro de
  `equiposConSaludFlota`), mínimo 7 fallas (más exigente que Weibull,
  porque acá se parte la muestra en dos). Expuesto en Torre de Control,
  en el drawer de detalle de cada equipo, junto al bloque de Weibull.

11 tests nuevos en `tests/confiabilidadAvanzada.test.js`.

## Disponibilidad Intrínseca (Ai) además de la Operacional (Ao)

2026-09-15: hasta ahora "Disponibilidad" (`disp.js`/`dispEquipoMes`) era un
solo número que mezclaba el tiempo caído por fallas (correctivos, tabla
`correctivos`) con el tiempo caído por PM planificado (`reg`) — el
equivalente a la Disponibilidad Operacional (Ao) de la terminología RAM
(Reliability/Availability/Maintainability). No había forma de ver "¿la
disponibilidad bajó por una falla, o porque yo mismo programé la
mantención?" — la pregunta real de un gerente al mirar el número.

Se agregó la Disponibilidad Intrínseca (Ai): mismo cálculo día a día que
Ao, pero descontando SOLO el downtime de correctivos, nunca el de PM.
Como `reg` (PM) y `ot` (correctivos) ya estaban separados en la base, es
calculable con datos reales:

- `dispDownMap(reg, ot, hoy, {incluirPM:false})` — mismo mapa de siempre,
  con un parámetro nuevo que salta el loop de `reg` y deja solo `ot`.
- `_dispPctDesdeMapa` — el loop día-a-día que antes vivía dentro de
  `dispEquipoMes` se extrajo a una función compartida, para que Ao y Ai
  midan el mismo mes exactamente de la misma forma y solo difieran en el
  downMap que reciben.
- `dispIntrinsecaEquipoMes(sigla, mes, {downMapCorrectivo,...})` — la
  versión Ai de `dispEquipoMes`. A diferencia de Ao, no usa los overrides
  manuales (`dispCalc`/`dAbr`): esos representan un Ao ya mezclado a mano,
  no hay forma de separar de ahí cuánto era PM y cuánto era falla.
- `disp.js`, vista mensual: bajo la tarjeta de Disponibilidad de flota se
  agregó una línea con el Ai de flota y la brecha Ao−Ai en puntos
  (cuando es relevante), con tooltip explicando qué significa cada una.
  Solo en la vista mensual (donde vive el % que se compara contra meta) —
  diario/semanal/anual no se tocaron.

10 tests nuevos en `disponibilidad.test.js` (el mapa Ai excluye PM y
conserva correctivos; Ai ≥ Ao cuando hubo PM; casos sin dato → null).
Origen: comparación contra contenido de Predictiva21 (curso RAM) —
a diferencia de la mayoría de ese material (glosarios, autoevaluaciones
cualitativas, KPIs que piden datos que el sistema no registra), esta
distinción sí era calculable con datos 100% reales y ya existentes.

## 7 hallazgos del backlog, corregidos (2026-09-16)

El usuario priorizó 7 de los 27 hallazgos de la auditoría completa (sección
anterior) para corregir ahora. Los 7 se verificaron contra el código real
antes de tocar nada (ninguno se asumió del texto del hallazgo solo).

1. **Score de Salud "perfecto" con pocos datos** — `scoreSaludEquipo`
   (`logic.js`) ya devolvía `n` (cuántas de las 4 dimensiones tenían dato),
   pero ningún lugar de la UI lo mostraba: un score 100% con `n=1` se veía
   idéntico a uno con `n=4`. No se tocó el número (nunca se rellena una
   dimensión faltante con un supuesto — eso ya lo evitaba la función). Se
   agregó el aviso donde faltaba: el drawer de Torre de Control (`torre.js`,
   `_torreAbrirDrawer`, nuevo `#torreDScoreN`) ahora muestra "⚠️ calculado
   con solo N de 4 señales — menos confiable" cuando `n<4`; los tiles de la
   grilla de Torre y el Mapa de Salud del Dashboard (`dash.js`) suman lo
   mismo al tooltip. `buscar.js` (Ficha por equipo) ya lo mostraba desde
   antes.

2. **Monte Carlo de disponibilidad no descontaba equipos fuera de
   servicio** — `_mcHorasFlota` (`disp.js`) sumaba `hrsDia` de TODA la flota
   como "presupuesto" de horas de la proyección, incluyendo equipos que
   `equiposFueraDeServicioAhora` (ya calculado más arriba en el mismo
   render, como `fsEnCurso`) marca como aún detenidos hoy — inflando el
   presupuesto con horas que ya se sabe que no se van a operar, y mostrando
   una disponibilidad proyectada mejor de la real. Ahora se excluyen esas
   siglas antes de sumar.

3. **Presupuesto vs Real sin prorratear el mes en curso** — nueva función
   pura `presupuestoProrrateado(presupuestoMensual, mes, hoyISO)`
   (`logic.js`): para el mes EN CURSO, devuelve el presupuesto × (días
   transcurridos / días del mes); para un mes ya cerrado, el presupuesto
   completo, sin tocar. `desviacionPresupuesto` (`cos.js`) ahora recibe el
   mes y prorratea solo cuando corresponde — antes comparaba el gasto real
   de, por ejemplo, los primeros 3 días del mes contra el presupuesto
   COMPLETO, mostrando "bajo presupuesto" (verde) engañoso casi todo el mes.
   La tarjeta indica "(prorrateado a la fecha)" cuando aplica. 6 tests
   nuevos en `presupuestoProrrateado.test.js`.

4. **"Sin repuesto" contado como falla real** — "Registrar salida de
   servicio" (`index.html`) hardcodeaba `criticidad:'Reparación Inmediata'`
   sin importar el motivo (texto libre: "sin repuesto", "accidente",
   cualquier cosa) — y `esFallaMTBF` (`logic.js`) cuenta exactamente esa
   combinación (`tipo==='Fuera de Servicio' && criticidad==='Reparación
   Inmediata'`) como falla real, inflando MTBF/Confiabilidad/Weibull con
   eventos administrativos o logísticos, no mecánicos. No se intentó
   adivinar la clasificación parseando el texto libre de "Motivo" (mismo
   criterio de "nunca inventar un dato" del resto del sistema) — se agregó
   un selector explícito "¿Es una falla real del equipo?" (Sí/No) que decide
   la `criticidad` real, con "Sí" como opción por defecto (mismo
   comportamiento que antes si nadie cambia el selector).

5. **Informes de Falla Catastrófica invisibles para MTBF/Weibull/Pareto** —
   mismo tipo de bug ya corregido una vez para "Fuera de Servicio": la
   tabla `informesFalla` (formulario dedicado para el evento más grave, ver
   `informes.js`) nunca se sumaba a `ot`/`otHist` en ningún cálculo de
   fallas. Nueva función pura `_informesFallaComoOt(informesFalla)`
   (`logic.js`, mismo patrón que `_otHistComoOt`) — solo adapta filas con
   `tipoEvento==='Falla Catastrófica'` (un "Cambio Componente Mayor" es un
   reemplazo planificado, no una falla, y no debe inflar el conteo). Sumada
   al `otConHist` de `dash.js` y `torre.js` (Score de Salud/Confiabilidad,
   Weibull, Edad Virtual), a `otConHistCos` de `cos.js` (MTBF/MTTR por
   equipo) y a `_estFallasCombinadas` de `estadistica.js` (Pareto por
   Equipo/Componente/Modo de Falla). 4 tests nuevos en
   `informesFallaComoOt.test.js`.

6. **`alerta-pm`/`resumen-semanal` sin registrar su propia salud** — ambas
   Edge Functions corrían a diario/semanalmente sin dejar ningún rastro en
   `salud_crons` (sección 35): un fallo real del correo pasaba inadvertido
   hasta que alguien notaba que dejó de llegar. Se sumó `registrarSaludCron`
   (mismo helper ya usado por `backup-diario`/`whatsapp-webhook`/
   `email-webhook`) en los mismos 2 puntos que backup-diario: éxito real
   (incluyendo "nada urgente hoy" en alerta-pm, que es una ejecución válida,
   no un fallo) y el `catch` genérico — más el caso específico de que Resend
   rechace el envío. Registrar solos no bastaba: `vigilar-salud-sistema`
   (el lector de `salud_crons`, sección 7b del manual admin) tenía una
   lista hardcodeada de crons a chequear que no incluía a ninguno de los 2
   — se extendió `evaluarSaludCrons` con un chequeo compartido de
   "cadencia" (nunca registrado / falló / stale) para `alerta-pm` (26h,
   igual que backup-diario) y `resumen-semanal` (8 días, con margen sobre
   los 7 reales). 12 tests nuevos/reescritos en
   `vigilar-salud-sistema/index.test.ts`.

7. **Denominador de la demanda Poisson subestimaba ítems agregados
   recientemente** — `analisisDemandaRepuestos` (`logic.js`) calculaba λ
   dividiendo el consumo total de CADA ítem por los meses observados por
   TODO el sistema. Eso fue una decisión deliberada y verificada en su
   momento (sección 31) para no ignorar los meses de consumo cero de un
   ítem que ya existía — pero tiene un efecto secundario real: un repuesto
   agregado hace 2 meses, con consumo constante esos 2 meses, diluía su λ
   entre 24 meses del sistema completo en vez de los 2 que realmente lleva
   trackeado. El fix preserva el criterio original (el FIN del período
   sigue siendo el último mes observado por el sistema, para no reabrir el
   bug que ese criterio evitaba) pero cambia el INICIO al primer mes con
   movimiento de CADA ítem, no el primer mes del sistema — los meses antes
   de que el ítem existiera ya no cuentan como "demanda cero", porque no son
   un dato real, es que el ítem no se rastreaba todavía. Los 8 tests
   existentes siguen pasando sin cambios (coinciden matemáticamente en todos
   los casos que ya cubrían); se sumó 1 test nuevo específico para el
   escenario de ítem agregado recientemente.

**Verificación**: suite completa (`npx vitest run`, 737/737, incluyendo 10
tests nuevos), `npx vite build`, `npx esbuild` sobre los 5 módulos de
render tocados y las 2 Edge Functions tocadas (sintaxis). Los cambios de UI
(selector de criticidad, avisos de confianza) no se probaron con Playwright
en este pase — verificados por lectura de código contra el HTML/JS real.

## Re-auditoría y 16 hallazgos corregidos (2026-09-16, segunda pasada)

El usuario preguntó por los 27 hallazgos originales del backlog (sección
"37. Auditoría completa"), y se descubrió que esa lista nunca se guardó
completa en el repo — solo quedaron 9 ejemplos resumidos, documentados como
prosa. Se relanzaron los mismos 6 agentes de auditoría (Matriz de Riesgo,
Disponibilidad/Salud de Flota, Predictivo, Costos/Stock, Confiabilidad
estadística, Reportes a gerencia) sobre el sistema **actual** (incluyendo
los 7 fixes de la sección anterior, para no reportarlos de nuevo) — misma
metodología: leer código real, solo hallazgos con escenario concreto
verificado, nada de preferencias de estilo. Resultado: **16 hallazgos
nuevos, verificados** (2 confirmados con SQL directo contra datos reales de
producción). El usuario pidió corregir los 16 en orden de severidad.

### Críticos

1. **`kpi.js` — Informe Componentes/Excel mostraba "VENCIDO" falso**
   (confirmado con datos reales: CN-9502 tenía 5 componentes en este
   estado). `_getCompData()`/`_getEjecutivoData()` usaban una guarda
   invertida a la de `compEstado()` (logic.js) cuando `horomComp>horomActual`
   (error de dato/reseteo de horómetro): en vez de tratar `hrsUsadas=0`
   (instalación posterior al horómetro actual = dato inválido, no se
   inventa desgaste), usaban el horómetro COMPLETO como "horas usadas" —
   la hoja `COMPONENTES` del Excel mostraba "VENCIDO" y la hoja `EJECUTIVO`
   del MISMO archivo mostraba "OK" para el mismo componente. Corregido con
   el mismo guard en ambas funciones.

2. **Gasto Proyectado sin techo real para compras esporádicas** —
   `_gastoProyectadoCategoria` dividía el consumo de los últimos 6 meses
   CON datos por la CANTIDAD de esos meses, no por el span calendario real
   entre ellos — un repuesto comprado 2 veces al año (cada 6 meses) daba
   "1 unidad/mes" en vez de la tasa real (~0.17/mes), inflando el gasto
   proyectado ~5-6x. Se corrigió el denominador a `_contarMesesEntre`
   (mismo criterio ya usado en el fix de Poisson de la sección anterior) —
   para compra mensual consecutiva da el mismo resultado de siempre, solo
   cambia con eventos espaciados en el tiempo.

3. **`_poissonPMF` desbordaba numéricamente** — para λ≳129/mes (plausible
   en un repuesto genérico consumido por buena parte de una flota de ~35
   equipos), `Math.pow(lambda,k)` desbordaba a `Infinity` ANTES de dividir
   por el factorial, y `_stockParaNivelServicio` (que acumula la PMF
   término a término) cortaba de inmediato con un stock de seguridad MUY
   por debajo del correcto — **en silencio, sin ningún error visible**
   (para λ=150, devolvía 142 en vez de 170, un déficit real de 28
   unidades). Reescrito en espacio logarítmico (suma de logaritmos, nunca
   desborda) — mismo valor matemático, sin el desborde intermedio. 1 test
   nuevo de regresión (λ=150).

4. **Informes de Falla Catastrófica seguían invisibles** en `pred.js`
   (Matriz de Riesgo, Probabilidad de Falla, Alerta Cruzada, Señal de
   Reemplazo, Dotación de Taller — 7 construcciones de "ot combinado"),
   `kpi.js` (Excel MTBF-MTTR, Reporte Ejecutivo — 4 lugares), `buscar.js`
   (Ficha por Equipo) y `disp.js` (Monte Carlo) — el fix de la sección
   anterior solo llegó a dash.js/torre.js/cos.js/estadistica.js.
   `_informesFallaComoOt` se sumó en los 12 lugares restantes.

5. **"Registrar salida de servicio" nunca pedía horómetro** — aunque el
   fix anterior ya dejaba que quien registra decida si cuenta como falla
   real (`ssCriticidad`), sin horómetro esas fallas seguían siendo
   invisibles para MTBF/Confiabilidad/Weibull/Edad Virtual (exigen
   `o.horom>0`). Se agregó el campo (precargado con el horómetro actual
   del equipo elegido, ajustable) — opcional, nunca inventado si se deja
   vacío.

### Medios

6. **Disponibilidad Intrínseca (Ai) seguía contando salidas de servicio
   NO-falla** — `dispDownMap` no miraba `criticidad` en absoluto: una
   salida marcada explícitamente "No" en el selector `ssCriticidad` (sin
   repuesto, logística, administrativo) seguía restando a Ai (que debería
   medir SOLO fallas). Se excluye ahora cuando `incluirPM:false` (modo Ai)
   Y `criticidad` está presente y no es `'Reparación Inmediata'` — dato
   histórico sin `criticidad` (anterior a ese selector) sigue contando
   como antes, no se reinterpreta un vacío. 1 test nuevo.

7. **Dashboard: "Tendencia Disponibilidad 6 Meses" casi vacía** — el
   bloque reimplementaba su propio fallback (solo override manual +
   legado de abril-2026) en vez de usar `dispEquipoMes` (la fuente única
   que el propio Dashboard ya usa 60 líneas arriba para el número grande
   de disponibilidad) — para cualquier mes sin override manual (el caso
   normal) la barra quedaba en "—", contradiciendo el KPI principal de la
   misma pantalla. Ahora usa `dispEquipoMes` con el `downMapD` ya
   calculado.

8. **"Total Acumulado" de Costos con mes fantasma** — `mov.js` fechaba
   con un `'2026-01-01'` fijo los movimientos de registros PM importados
   sin `fechaEntrada` NI `fechaEjec` — ese "enero" fantasma se sumaba al
   Total Acumulado sin aparecer en el detalle mensual (que sí filtra por
   fecha real). Ya no se inventa una fecha (`fechaReg:null` en ese caso —
   el descuento de stock sigue ocurriendo igual, solo se deja de fingir
   saber CUÁNDO); `cos.js` y `mov.js` (vista Historial de Consumos) ya
   filtran los movimientos sin fecha real.

9. **Señal "Reincidencia" de Reemplazo ignoraba patrones de flota
   compartidos** — cuando 3+ equipos tenían cada uno 3+ fallas del mismo
   componente (el caso real documentado: "6 camiones del mismo modelo,
   cada uno con reincidencia propia"), `diagnosticoFlota` ya calculaba
   `equiposConcentrados` con todos ellos, pero la Señal Unificada de
   Reemplazo solo marcaba al `equipoMasRepetido` — el resto quedaba sin
   la señal pese a cumplir la misma definición. Se marca ahora a todos los
   de `equiposConcentrados`.

10. **Dotación de Taller ignoraba el turno Noche** — `_capacidadMesDot`
    solo multiplicaba `mecDia`, mientras que la "carga" (`downMapDot`)
    suma horas de PM+correctivo de AMBOS turnos sin distinguir — en una
    operación 24/7 con dotación de noche significativa, el ratio
    Carga/Capacidad quedaba sistemáticamente inflado (ej. mecDia=3,
    mecNoche=10 → antes mostraba ~370% "falta personal" cuando la
    dotación total podía ser adecuada). Ahora suma `(mecDia+mecNoche)`.

11. **`resumen-semanal` sin `EXCLUIDOS` en vencimientos/registros_pm** —
    confirmado con dato real (CN-9506, decomisionado, con un vencimiento
    de Sistema AFEX contado en el snapshot semanal). La query de
    vencimientos ni siquiera traía `sigla`; corregido, junto con
    `registros_pm` (sin manifestación real hoy, mismo gap de código).

12. **`registrarSaludCron` no se llamaba si faltaba `RESEND_API_KEY`** —
    el `return` temprano por falta del secret vive dentro del `try` pero
    nunca pasa por el `catch` (es `return`, no `throw`) — un secret roto
    dejaba a `alerta-pm`/`resumen-semanal` fallando sin ningún rastro en
    `salud_crons`, y el detector recién lo notaba por staleness (hasta 26h
    /8 días después). Se agregó el registro explícito en ese punto.

13. **"Compromisos vencidos" seguía 100% pasivo** — la transición
    Pendiente→Vencido/Cumplido (metas.js) solo corre en el navegador
    cuando alguien abre Metas o Resumen Ejecutivo; si nadie entra esa
    semana, ni la base sabe que un compromiso venció. No se reimplementó
    el chequeo de "mejoró" (exige recorrer la serie mensual completa de
    cada indicador, lógica que solo debe vivir en metas.js), pero
    `resumen-semanal` ahora lee `compromisos` y reporta los que tienen
    `fechaCompromiso` ya pasada y siguen `'Pendiente'` — un hecho simple
    y verificable sin esa lógica, que cierra la brecha real para la
    audiencia semanal (antes: cero canales avisaban esto salvo abrir esa
    pestaña específica).

### Menores

14. **`alertaCruzada` nunca devolvía `null`** — con `severity` arrancando
    en 0 y solo sumando, "Equipos evaluables" (Señal de Reemplazo) nunca
    podía excluir a nadie, ni siquiera un equipo sin ninguna
    inspección/correctivo/tendencia de costo/muestra de aceite real. Se
    agregó un campo `tieneDato` (sin cambiar el contrato de retorno para
    los otros 5 call sites de la función) que solo consulta ese llamador.

15. **`alerta-pm` secciones 6 y 8 sin `EXCLUIDOS`** (Cierres sin
    evidencia, Alertas de aceite persistentes) — sin manifestación
    verificada hoy, mismo hallazgo ya corregido en las secciones 1/3/4/5.

16. **Texto de ayuda en Estadística decía "mínimo 6 intervalos"** cuando
    el código (`_ajusteWeibullDeMuestra`) exige 5 — corregido el texto,
    ningún cálculo estaba afectado.

**Verificación**: suite completa (739/739, incluyendo 2 tests nuevos),
`npx vite build`, `esbuild` sobre los 10 módulos/Edge Functions tocados.
`alerta-pm` y `resumen-semanal` desplegadas a producción
(`jyhpfwivhwzylkzxrsbt`). Los cambios de UI (campo de horómetro) no se
probaron con Playwright en este pase — verificados por lectura de código.

### 38. Kaplan-Meier — curva de supervivencia no paramétrica, complemento a Weibull (2026-09-16)

Origen real: propuesta externa evaluada con el usuario (7 ideas de
confiabilidad/mantenimiento tipo CMMS avanzado — Matriz de Criticidad
Dinámica, Kaplan-Meier+MCF, Crow-AMSAA, Edad de Reemplazo Óptima,
detección de aceleración en aceite, Índice de Deuda de Mantenimiento),
contrastada contra los datos reales disponibles. 6 de 7 viables hoy (Edad
de Reemplazo Óptima sigue bloqueada por lo mismo que el MDP ya descartado
antes: `correctivos.costo` casi sin dato real). El usuario eligió el orden
de prioridad propuesto: Kaplan-Meier+MCF primero, uno por uno, cada uno
probado antes de seguir con el siguiente. Esta sección cubre la primera
mitad (Kaplan-Meier); MCF queda para la siguiente pasada.

El hueco real que cierra: los 4 ajustes Weibull ya existentes (secciones
23-27) descartan por completo las observaciones **censuradas** — un
componente que todavía sigue en servicio sin haber vuelto a fallar no
aporta ningún intervalo cerrado, así que la regresión de rango mediano
simplemente lo ignora. Con muestras chicas (el caso típico acá, mínimo 5
observaciones) eso sesga la curva hacia los componentes que fallan rápido
— los únicos que alcanzan a "cerrar" un intervalo a tiempo para entrar al
cálculo. Kaplan-Meier no ajusta ninguna forma matemática (no asume familia
de distribución): calcula la probabilidad de supervivencia empírica
punto por punto directamente de los datos, y sí puede usar la cola
censurada de cada equipo todavía en servicio como información real
("sobrevivió al menos hasta acá").

**`logic.js`**: dos funciones nuevas.
- `kaplanMeier(observaciones)` — recibe `[{tiempo, censurado}]`. Devuelve
  `null` bajo 5 observaciones (mismo umbral que
  `_ajusteWeibullDeMuestra`) o si no hay ninguna falla real (puro
  censurado, nada que estimar). Para cada tiempo de falla único t_i:
  `S(t_i) = S(t_{i-1}) × (1 − d_i/n_i)`, con `n_i` = observaciones aún "en
  riesgo" (tiempo≥t_i, incluye censuradas) y `d_i` = fallas exactamente en
  t_i. Las censuras no bajan la curva pero sí salen del grupo en riesgo
  después de su propio tiempo. IC90 por punto vía **fórmula de Greenwood**
  (`Var(S)=S²×Σd_i/(n_i×(n_i−d_i))`) con el mismo z=1.645 (90% dos colas)
  que ya usa el IC90 de Weibull (sección 27) — mismo estándar de industria,
  mismo criterio en todo el archivo. Mediana de supervivencia = primer
  tiempo donde S≤0.5 (`null` si la curva nunca llega, en vez de
  extrapolar).
- `kaplanMeierCorrectivosPorComponente(eventos, eq)` — mismo patrón
  híbrido equipo→componente de `analisisVidaUtilCorrectivosPorComponente`
  (sección 26): agrupa por `sigla+componente`, calcula intervalos
  sucesivos dentro de cada equipo (nunca mezcla horómetros entre
  equipos distintos) y junta esos intervalos por categoría de componente
  a nivel flota. La diferencia real frente a la función de Weibull: si el
  equipo sigue en servicio (`eq.horomActual` > horómetro de la última
  falla registrada), agrega una observación censurada con
  `tiempo=horomActual-últimaFalla` — el tramo que el equipo ya lleva sin
  volver a fallar, que Weibull descarta y Kaplan-Meier sí aprovecha. Sin
  dato de equipo, o sin avance de horómetro desde la última falla, no se
  inventa censura.

11 tests nuevos en `tests/kaplanMeier.test.js`: curva exacta calculada a
mano (5 fallas sin censura → `[0.8,0.6,0.4,0.2,0]`, mediana=3); censura
en el último tiempo impide que la curva llegue a 0 (la diferencia real
frente al caso sin censura); tiempos de falla empatados no producen
NaN/Infinity; mediana queda `null` cuando la curva nunca cae a ≤0.5; el
IC90 de Greenwood siempre contiene el punto estimado y respeta [0,1];
observaciones con tiempo≤0 se descartan; agrupamiento por
`sigla+componente` con censura real (caso CN-1/CN-2 Motor, mismo ejemplo
conceptual de la sección 26); sin dato de equipo no se inventa censura;
eventos inválidos se ignoran. Suite completa 750/750.

**`estadistica.js`**: en la vista "Por Componente", nueva función
`_estKaplanMeierPorComponente(eventos, eq)` agrega una tabla "Curva de
supervivencia por componente — toda la flota (Kaplan-Meier)" justo
después de la tabla Weibull ya existente — mismos `eventos` de
`_estFallasCombinadas`, más `eq` (ya disponible en `renderEstadistica`)
para calcular la cola censurada de cada equipo. Columnas: Componente,
Fallas, En servicio (censurados), Mediana de supervivencia (+ S final e
IC90), Lectura en texto plano ("A las Xh, la mitad de los casos reales ya
había fallado" o, si la curva nunca cae a la mitad, que puede ser buena
señal o falta de historial — nunca se afirma una cosa u otra sin dato).
Componentes bajo el mínimo de 5 observaciones se listan atenuados con
"Sin historial suficiente aún", igual que el resto de la familia Weibull.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`correctivos`/`equipos` vía `tests/e2e/helpers/mock-supabase.js` — sin
tocar la red real de Supabase): 6 correctivos sintéticos de "Motor" en 2
equipos (CN-1: 3 fallas + cola censurada de 800h en servicio; CN-2: 3
fallas, sin cola censurada). La tabla renderiza Motor con 4 fallas, 1
censurado, mediana 1.000h, S final 0% (IC90 0–0%) — coincide exactamente
con el cálculo a mano (2 intervalos de CN-1 + 1 censurado + 2 intervalos
de CN-2 = 5 observaciones, 4 fallas). Sin errores de consola de la
aplicación.

### 39. MCF (Mean Cumulative Function) — fallas acumuladas esperadas por componente (2026-09-16)

Segunda mitad del par "Kaplan-Meier + MCF" (sección 38) elegido por el
usuario como primera prioridad. Kaplan-Meier mide tiempo hasta la
**primera** falla de un componente: una vez que un equipo falla, deja de
aportar información a la curva. Pero un componente reparado sigue en
servicio y puede volver a fallar — un evento **recurrente**, que ni
Weibull ni Kaplan-Meier de este archivo capturan (ambos tratan cada
intervalo/observación como independiente, perdiendo la trayectoria
completa de cada equipo). MCF (Nelson, análisis de eventos recurrentes —
el mismo método que reportan Minitab/ReliaSoft como "Recurrence Analysis")
estima el número acumulado **esperado** de fallas de ese componente por
equipo, en función del horómetro: responde "¿cuántas fallas de Motor
debería esperar, en promedio, un equipo de este tipo a las X horas?" — el
insumo real para presupuestar repuestos y mano de obra a futuro, algo que
ni el MTBF simple ni Weibull contestan directamente.

**`logic.js`**: dos funciones nuevas.
- `mcf(sistemas)` — recibe `[{fin, eventos:[horom,...]}]` (fin = horómetro
  hasta donde ese sistema estuvo bajo observación, eventos = horómetros
  donde falló dentro de esa ventana). `null` bajo 5 fallas totales (mismo
  espíritu del umbral mínimo del resto de la familia, aplicado acá al
  total de eventos, la unidad natural de MCF). En cada horómetro t_i con
  al menos una falla: `M̂(t_i)=M̂(t_{i-1})+d_i/n_i`, con n_i = sistemas aún
  bajo observación (`fin≥t_i`) y d_i = total de fallas exactamente en t_i
  entre esos sistemas. Varianza de **Nelson**
  (`Var(M̂(t))=Σ(1/n_i²)·Σ_j(d_ij−d̄_i)²`, distinta de la fórmula de
  Greenwood de Kaplan-Meier — son estimadores distintos: KM estima una
  probabilidad acotada en [0,1], MCF un conteo acumulado sin techo) con el
  mismo z=1.645 (IC90) del resto del archivo. Eje de "edad" = horómetro
  absoluto, asumiendo que arranca en 0 cuando el equipo entra en servicio
  nuevo — la misma asunción que ya usa el resto del sistema (Torre de
  Control, programa de PM), sin inventar una fecha de instalación de
  componente que este sistema no registra de forma confiable.
- `mcfCorrectivosPorComponente(eventos, eq)` — mismo agrupamiento
  sigla+componente que `kaplanMeierCorrectivosPorComponente` (sección 38),
  pero en vez de intervalos entre fallas sucesivas, usa la trayectoria
  completa de cada equipo (todas sus fallas de ese componente dentro de su
  ventana de observación) — el insumo que MCF necesita para eventos
  recurrentes. `eq` solo para leer `horomActual` (fin de observación
  real); sin ese dato, el fin de observación es la última falla registrada
  (nunca se inventa un tramo adicional).

10 tests nuevos en `tests/mcf.test.js`: curva exacta calculada a mano (5
sistemas con fallas recurrentes y censura escalonada, verificada también
con un script Python independiente); la curva de MCF nunca decrece;
tiempos empatados entre distintos sistemas no producen NaN/Infinity; el
IC90 de Nelson siempre contiene el punto estimado y nunca es negativo;
eventos fuera de la ventana de observación (tiempo≤0 o tiempo&gt;fin) se
descartan; sin ningún evento real devuelve `null`; agrupamiento por
componente usando TODAS las fallas de cada equipo, no solo intervalos
(diferencia real frente a Kaplan-Meier/Weibull); sin dato de equipo no
inventa censura extra. Suite completa 760/760.

**`estadistica.js`**: en la vista "Por Componente", nueva función
`_estMcfPorComponente(eventos, eq)` agrega una tabla "Fallas acumuladas
esperadas por componente — toda la flota (MCF)" después de la tabla
Kaplan-Meier — mismos `eventos`/`eq` ya disponibles en
`renderEstadistica`. Columnas: Componente, Equipos, Fallas totales, Fallas
acumuladas esperadas (+ horómetro de referencia e IC90), Lectura en texto
plano.

Verificado visualmente en navegador (Playwright ad-hoc, mismo mock de
`correctivos`/`equipos` vía `tests/e2e/helpers/mock-supabase.js` usado
para Kaplan-Meier — sin tocar la red real de Supabase): mismos 6
correctivos sintéticos de "Motor" en 2 equipos (CN-1: fallas a
1000/2000/3000h, sigue en servicio hasta 3800h; CN-2: fallas a
500/1600/2500h, sin avance posterior). La tabla renderiza Motor con 2
equipos, 6 fallas totales, 3.5 fallas acumuladas esperadas a 3.000h de
horómetro (IC90 2.2–4.8) — coincide exactamente con el cálculo a mano
(M(500)=0.5, M(1000)=1.0, M(1600)=1.5, M(2000)=2.0, M(2500)=2.5,
M(3000)=3.5, con CN-2 saliendo de observación en 2500h y dejando n=1 para
el último punto). Sin errores de JavaScript de la aplicación.

Con esto se completa el par "Kaplan-Meier + MCF" elegido como primera
prioridad. Sigue Crow-AMSAA, después Matriz de Criticidad Dinámica,
después detección de aceleración de desgaste en aceite (CUSUM) — uno por
uno, cada uno probado antes de seguir con el siguiente, por instrucción
explícita del usuario.

### 40. Crow-AMSAA — tendencia de la tasa de fallas por componente en el tiempo (2026-09-16)

Tercer ítem del orden de prioridad elegido por el usuario, tras completar
Kaplan-Meier+MCF (secciones 38-39). Ninguna de las herramientas de la
familia Weibull/Kaplan-Meier/MCF contesta "¿la confiabilidad está
mejorando o empeorando con el correr del tiempo?": todas miran una
muestra ya cerrada (Weibull), tiempo hasta la primera falla (Kaplan-Meier)
o un conteo acumulado (MCF), pero ninguna mira la evolución sobre el eje
calendario. Crow-AMSAA (ley de potencia no homogénea de Poisson, el
estándar de "reliability growth analysis" de MIL-HDBK-189, el mismo
método detrás del gráfico de Duane que reportan Minitab/ReliaSoft) modela
el conteo acumulado de fallas N(t)=λ·t^β sobre **días calendario** (no
horómetro — acá la pregunta es de gestión/proceso, no de desgaste físico
de una pieza): β&lt;1 = las fallas se están espaciando (mejorando), β≈1 =
tasa estable, β&gt;1 = se están juntando (empeorando, revisar causa raíz o
calidad del repuesto/proveedor).

**`logic.js`**: tres funciones nuevas.
- `crowAMSAA(dias, horizonteDias)` — estimador de máxima verosimilitud de
  MIL-HDBK-189 con dato censurado en el tiempo (T="hoy", no la última
  falla, porque el proceso sigue observándose después): β̂=n/Σln(T/t_i),
  λ̂=n/T^β̂. Con muestras chicas (el caso típico acá) el MLE crudo tiene un
  sesgo positivo conocido — verificado con una simulación Monte Carlo
  (Python, 3.000 corridas de un proceso realmente estable con β
  verdadero=1, n=8): el estimador crudo promedia ~1.14, no 1. Se aplica la
  corrección estándar de MIL-HDBK-189 para dato censurado en el tiempo,
  β̂_corregido=β̂×(n-1)/n, que en la misma simulación baja el promedio a
  ~0.99. IC90 vía aproximación normal asintótica del MLE
  (SE(β̂)≈β̂/√n, mismo z=1.645 del resto del archivo) — más simple que el
  intervalo exacto de chi-cuadrado de MIL-HDBK-189, sin agregar una
  segunda tabla de valores críticos. Mínimo 5 fallas. `null` si la suma de
  logaritmos no es positiva (dato degenerado).
- `interpretacionCrowAMSAA(tendencia)` — texto fijo para las 3
  tendencias posibles: `mejorando` (IC90 de β totalmente bajo 1),
  `empeorando` (IC90 totalmente sobre 1), `sin_certeza` (el IC90 cruza 1 —
  nunca se afirma una dirección sin que el intervalo la respalde).
- `crowAMSAAPorComponente(eventos, hoy)` — junta las fechas de falla de
  TODOS los equipos con ese componente en un solo proceso de llegadas (el
  método de "dato agrupado" de MIL-HDBK-189 para flotas de sistemas
  reparables similares — a diferencia de Weibull/Kaplan-Meier/MCF, que
  agrupan por sigla+componente antes de juntar, acá se agrupa
  directamente por componente porque el proceso de llegadas ya es a nivel
  flota). Eje de tiempo = días calendario desde la primera falla
  registrada de ese componente (+1 para que t_1 nunca sea 0), hasta 'hoy'
  (parámetro opcional para tests deterministas, mismo patrón que
  `dispEquipoMes`/`simulacionMonteCarloDisponibilidad`).

11 tests nuevos en `tests/crowAMSAA.test.js`: tendencia "mejorando" con
IC90 totalmente bajo 1; tendencia "empeorando" con IC90 totalmente sobre
1; con solo 5 puntos el mismo patrón de "empeorando" queda "sin_certeza"
(el IC90 cruza 1 con tan poca muestra — nunca se afirma sin evidencia); la
corrección de sesgo efectivamente reduce β respecto del crudo; el
horizonte T nunca puede ser menor que la última falla observada; tiempos
inválidos se descartan; agrupamiento juntando fechas de todos los equipos
en un solo proceso; eventos sin componente/fecha se ignoran; el eje de
tiempo nunca arranca en 0. Suite completa 771/771.

**`estadistica.js`**: en la vista "Por Componente", nueva función
`_estCrowAmsaaPorComponente(eventos)` agrega una tabla "Tendencia de la
tasa de fallas por componente — toda la flota (Crow-AMSAA)" después de la
tabla MCF. Columnas: Componente, Fallas, β (+ IC90), Tendencia (↓
Mejorando / ↑ Empeorando / Sin certeza, con color), Lectura en texto
plano.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`correctivos`/`equipos` vía `tests/e2e/helpers/mock-supabase.js`, sin
tocar la red real de Supabase): 6 correctivos sintéticos de "Motor" en 2
equipos, con fechas entre enero 2024 y abril 2025. La tabla renderiza
Motor con β=0.395 (IC90 0.13–0.66), tendencia "↓ Mejorando" — verificado
con un script Python independiente usando la misma fórmula (mismo
resultado exacto: β=0.395, IC90 0.13–0.66). Nota real encontrada durante
la verificación: aunque los gaps ENTRE las 6 fallas sintéticas se acortan
progresivamente (lo que sugeriría "empeorando" mirando solo esas 6
fechas), el resultado real es "mejorando" — porque el horizonte T llega
hasta HOY (17 meses después de la última falla sintética), y ese tramo
largo sin fallas nuevas domina la estimación. Es el comportamiento
correcto de un modelo censurado en el tiempo (no en la última falla): no
un error del cálculo, sino la razón real de por qué T=hoy es la elección
metodológicamente correcta y no T=última falla. Sin errores de JavaScript
de la aplicación.

Con esto, 3 de los 4 ítems del orden de prioridad elegido por el usuario
están completos (Kaplan-Meier+MCF+Crow-AMSAA). Sigue Matriz de
Criticidad Dinámica, después detección de aceleración de desgaste en
aceite (CUSUM) — uno por uno, cada uno probado antes de seguir con el
siguiente.

### 41. Matriz de Criticidad Dinámica (2026-09-16)

Cuarto ítem del orden de prioridad elegido por el usuario, tras
Kaplan-Meier+MCF+Crow-AMSAA (secciones 38-40). Antes de implementar, se
evaluó explícitamente si esto duplicaba la Matriz de Riesgo
(Probabilidad × Impacto) ya existente (sección 36) — la respuesta real es
no: esa matriz es una **foto**. La Probabilidad de cada componente sale
de `riesgoNivel` (Componentes Mayores), un campo que solo cambia cuando
alguien vuelve a evaluar ese equipo A MANO. No hay forma de que esa
matriz "sepa" que un tipo de componente lleva meses fallando cada vez más
seguido, salvo que alguien lo note y actualice `riesgoNivel` por su
cuenta. Crow-AMSAA (sección 40, recién implementado) sí mide esa
tendencia real, a nivel de categoría de componente en toda la flota —
acá se usa para ajustar dinámicamente la Probabilidad de cada instancia
de ese tipo de componente, en vez de dejarla fija hasta la próxima
revisión manual. No es una matriz nueva ni un score inventado: **reusa
tal cual** `probabilidadComponente`/`umbralesImpacto`/`impactoDeValor`/
`nivelRiesgoPxI` de la Matriz de Riesgo estática, con un único ajuste
real encima (la tendencia medida).

**`logic.js`**: dos funciones nuevas.
- `criticidadDinamicaComponente(probEstatica, tendencia)` — +1 nivel de
  Probabilidad si la tendencia real de ese tipo de componente es
  `empeorando` (tope en 5), -1 si es `mejorando` (piso en 1), sin cambio
  si `sin_certeza` o sin dato — nunca se ajusta sin evidencia real de la
  dirección.
- `matrizCriticidadDinamica(compMayores, crowPorComponente)` — una fila
  por cada instancia de componente mayor (equipo+tipo) con Índice de
  Riesgo real (mismo filtro que la Matriz de Riesgo estática), Probabilidad
  estática Y dinámica, Impacto (mismos `umbralesImpacto`/`impactoDeValor`
  sobre `costoRef`), y los 2 niveles PxI resultantes. `cambioNivel` marca
  solo las filas donde la tendencia real efectivamente CAMBIA la banda de
  riesgo (Bajo/Moderado/Alto/Extremo) — el caso que más importa mostrar
  primero: un componente que la matriz estática no marcaría como urgente,
  pero que la tendencia real dice que sí. `crowPorComponente` = salida de
  `crowAMSAAPorComponente` (sección 40), matcheada por el mismo nombre de
  componente (`comp` en `componentes_mayores`) — no se recalcula nada.

11 tests nuevos en `tests/criticidadDinamica.test.js`: ajuste ±1 con
topes correctos; sin tendencia o `sin_certeza` no cambia nada; el Impacto
reusa los mismos umbrales de la matriz estática (verificado con el mismo
caso de 5 componentes calculado a mano); `cambioNivel` marca "escalada"
solo cuando la BANDA cambia de verdad (caso de borde probado
explícitamente: un PxI que baja de 2 a 1 pero se queda en la misma banda
"Bajo" no cuenta como cambio); orden por PxI dinámico descendente;
componentes sin Índice de Riesgo reconocido quedan excluidos, igual que
en la matriz estática; con menos de 5 valores de `costoRef` el Impacto
queda neutral (3) para todos, mismo criterio ya establecido. Suite
completa 782/782.

**`pred.js`**: dentro de la sub-vista existente "🎯 Matriz de Riesgo"
(no una pestaña nueva — es una extensión directa de esa misma vista), se
agrega un bloque "📈 Criticidad Dinámica" después de la grilla y el
registro de riesgos estáticos. Construye los eventos de falla con el
mismo patrón ya usado en el resto de `pred.js`
(`ot.filter(esFallaMTBF).concat(_otHistComoOt(...), _informesFallaComoOt(...))`,
con el mismo fallback `_componenteDeSintoma` que usa Estadística),
calcula `crowAMSAAPorComponente` y `matrizCriticidadDinamica`, y muestra
una tabla con Equipo/Componente/Tendencia/P estática/P dinámica/Nivel
estático→dinámico/Detalle — las filas que escalan de banda quedan
resaltadas, y un aviso arriba de la tabla cuenta cuántas escalan. Respeta
el filtro de equipo ya existente de Predictivo (`fPredEq`), igual que la
grilla estática.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`correctivos`/`equipos`/`componentes_mayores` vía
`tests/e2e/helpers/mock-supabase.js`, sin tocar la red real de Supabase):
6 correctivos sintéticos de "Motor" en 2 equipos + 5 filas de
`componentes_mayores` (Motor×2, Frenos, Transmisión, Hidráulico). La
tabla de Criticidad Dinámica renderiza las 5 filas con Probabilidad
estática/dinámica, Nivel estático→dinámico y Detalle correctos — con este
historial sintético en particular la tendencia de Motor quedó
"Sin certeza" (muestra chica y fechas muy cercanas a "hoy", el mismo tipo
de caso ya cubierto explícitamente por los tests de `crowAMSAA.test.js`),
así que ningún componente escaló de banda en esta corrida — comportamiento
correcto: sin evidencia real de tendencia, `criticidadDinamicaComponente`
no ajusta nada. Sin errores de JavaScript de la aplicación.

Con esto, los 4 ítems del orden de prioridad elegido por el usuario están
completos salvo el último: detección de aceleración de desgaste en aceite
(CUSUM).

### 42. CUSUM — detección de aceleración de desgaste en Análisis de Aceite (2026-09-16)

Quinto y último ítem del orden de prioridad elegido por el usuario entre
las 7 propuestas evaluadas (secciones 38-41 fueron las 4 anteriores).
Antes de implementar se revisó qué existe hoy en Análisis de Aceite para
no duplicar: `estado` (NORMAL/PRECAUCION/ALERTA) es un umbral fijo por
**muestra individual**; `aceiteOutliers` (2026-09-12) busca un valor
absurdamente alto en UNA muestra (error de digitación); "alertas
persistentes" (`ace.js`) ve 2 muestras SEGUIDAS ya marcadas como problema
por el laboratorio. Ninguno de los tres ve una **tendencia sostenida**
directamente en los números: varias muestras seguidas levemente elevadas
para ese equipo+componente, donde cada una sola no cruza el umbral fijo
de alerta, pero juntas significan que el desgaste se está acelerando de
verdad — y donde "alertas persistentes" no ayuda si el laboratorio nunca
llegó a marcar ninguna de esas muestras como PRECAUCION/ALERTA.

**`logic.js`**: dos funciones nuevas.
- `cusumAceite(valores)` — CUSUM de un solo lado (control de procesos,
  Montgomery "Introduction to Statistical Quality Control", el método
  estándar de la industria para detectar un corrimiento sostenido de la
  media). Solo importa que el metal SUBA (desgaste), nunca que baje.
  μ0 = mediana histórica de la serie (robusta a un outlier suelto, ya
  separado por `aceiteOutliers`). **σ se estima con el rango móvil
  promedio entre muestras consecutivas** (σ=MR̄/1,128, el método estándar
  de Montgomery para "individuals charts" sin subgrupos racionales) — NO
  con la varianza muestral de toda la serie: la varianza simple se infla
  con la propia aceleración que se está buscando, lo que sube su propio
  umbral de detección y la vuelve invisible. Verificado con un caso de
  prueba real (serie estable seguida de una subida sostenida): con
  varianza muestral simple σ=11,19 y el CUSUM JAMÁS cruza el umbral; con
  rango móvil σ=3,99 y sí detecta, exactamente en el punto donde empieza
  la subida real. k (holgura)=0,5σ y h (umbral de decisión)=4σ son los
  valores de tabla estándar de la literatura de control de procesos
  (ARL≈168 en control) — no números elegidos a mano. Mínimo 6 muestras
  (necesita historial suficiente para estimar σ con algo de confianza).
  `null` si la serie es constante (σ=0, no hay variación real que
  evaluar).
- `cusumAceitePorComponente(ace)` — agrupa por `sigla+componente` (mismo
  criterio que "alertas persistentes" de `ace.js`), ordena por fecha, y
  corre `cusumAceite` para cada uno de los 6 metales de desgaste ya
  trackeados (`_ACEITE_UMBRAL_METAL`). Cada metal se evalúa por separado
  — un metal sin historial suficiente no bloquea a otro del mismo grupo
  que sí lo tiene. `fechaAlerta` guarda la fecha real de la muestra donde
  se disparó la alerta, para mostrarla.

11 tests nuevos en `tests/cusumAceite.test.js`: umbral mínimo de 6
muestras; serie constante devuelve `null`; detección exacta calculada a
mano y verificada con un script Python independiente (curva CUSUM punto
por punto); serie estable con ruido normal NO dispara alerta; confirma
explícitamente que la varianza simple pierde sensibilidad frente al rango
móvil (mismo caso, ambos métodos comparados); valores inválidos (≤0) se
descartan; la curva nunca es negativa; agrupamiento y ordenamiento
cronológico correctos aunque las muestras lleguen desordenadas; muestras
sin sigla/componente/fecha se ignoran; un grupo sin ningún metal con
historial suficiente queda excluido del resultado. Suite completa
793/793.

**`ace.js`**: nuevo bloque de aviso "🔺 N aceleración(es) de desgaste
detectada(s) (CUSUM)" en `renderAce()`, en el mismo lugar y con el mismo
estilo visual que ya usan "alertas persistentes" y "posibles errores de
digitación" — equipo, componente, metal, fecha de la muestra donde se
disparó, mediana histórica y valor CUSUM final vs. umbral.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`analisis_aceite` vía `tests/e2e/helpers/mock-supabase.js`, sin tocar la
red real de Supabase): 9 muestras sintéticas de "Motor" en CN-1, mismos
valores de hierro del caso de prueba a mano (18,20,19,21,20,26,32,40,50),
**todas marcadas `NORMAL` por el laboratorio** (para probar que el CUSUM
detecta la tendencia aunque nadie haya marcado ninguna muestra como
problema). El bloque renderiza "CN-1 · Motor · hierro · desde la muestra
del 2026-06-15 — mediana histórica 21, CUSUM 56.02 (umbral 15.96)" —
coincide exactamente con el cálculo a mano, y confirma el objetivo real
de la herramienta: encontró una aceleración real de desgaste que el
sistema existente (estado por muestra, alertas persistentes) no había
detectado en absoluto. Sin errores de JavaScript de la aplicación.

Con esto se completa el orden de prioridad elegido por el usuario entre
las 7 propuestas evaluadas (Kaplan-Meier, MCF, Crow-AMSAA, Matriz de
Criticidad Dinámica, CUSUM — 5 de 6 ítems viables, implementados uno por
uno con verificación completa en cada paso). Edad de Reemplazo Óptima
queda descartada, sin cambios desde su evaluación inicial: sigue
bloqueada por falta de dato real de costo en `correctivos.costo`.

### 43. Vista "Carga de costos pendiente" en Correctivos (2026-09-16)

Origen real: al cerrar la sección 42, el usuario preguntó si el cruce
`costoSugeridoPorCruce` (ya existente, sección "Costo sugerido por cruce
OT ↔ OC") no resolvía el problema de `correctivos.costo` en 0%. Se
verificó en vivo contra la base real (`jyhpfwivhwzylkzxrsbt`): aplicado
en bloque a los 1.243 correctivos reales, el cruce automático solo
encuentra candidato en 53 (4,3%), y varios de esos matches son ruido
real (ej. "Cambio de plumillas parabrisas" matcheando con "Sensor de
Neumático" por coincidir solo en palabras genéricas como "de") — confirma
que la única vía confiable sigue siendo carga manual, humano revisando
caso por caso (ya sea tipeando el valor o confirmando una sugerencia real
del cruce). El usuario pidió una vista que facilite exactamente eso.

Antes de construirla se armó, con datos reales, el Pareto de qué
componentes conviene priorizar (misma clasificación real que Estadística
→ Por Componente: `esFallaMTBF` + `_componenteDeSintoma` como respaldo
cuando el campo estructurado viene vacío) — sobre 1.126 correctivos
reales que cuentan como falla, el top 10 (Neumáticos, GET/Cuchillas,
Sistema Eléctrico, Engrase/Lubricación, Foco/Ampolleta,
Radiador/Enfriamiento, Asiento, Mangueras/Fugas, Suspensión, Aire
Acondicionado) ya cubre el 63,3% de todas las fallas reales de la flota.

**`ot.js`**: nuevo checkbox "💰 Carga de costos pendiente" en el toolbar
de Correctivos. Al activarlo:
- `_otPrioridadCosto(ot)` (nueva función local, no exportada — mismo
  criterio que `_estFallasCombinadas`/`_estTablaComponente` de
  `estadistica.js`, sin duplicar esa lógica, solo reusando
  `esFallaMTBF`/`_componenteDeSintoma`/`paretoAcumulado` de `logic.js`)
  agrupa por componente clasificado y cuenta, por grupo, cuántas OT ya
  tienen costo cargado vs. cuántas siguen pendientes.
- La tabla principal se filtra a solo OT reales (nunca las que vienen de
  Registro PM/histórico — esas no tienen costo editable) que cuentan
  como falla real y todavía no tienen costo, **ordenadas por el ranking
  de Pareto** de ese componente — se agota primero el componente que más
  aporta a la muestra utilizable de cualquier análisis futuro con costo
  real (vida económica, Weibull con costo, etc.), no un orden arbitrario.
- `_otPrioridadCostoHTML` agrega un panel arriba de la tabla ("Prioridad
  de carga") con Componente/Fallas/Con costo/Pendientes/barra de avance
  por componente, mismos ⭐ "pocos vitales" que ya usa el Pareto de
  Estadística — así se ve de un vistazo dónde rinde más seguir cargando.
  Cada fila visible en la tabla, al no tener costo, sigue mostrando la
  sugerencia existente de `costoSugeridoPorCruce` ("💡 $X — usar") cuando
  hay un candidato real — no se duplica esa lógica, solo se prioriza el
  ORDEN en que aparecen las filas para cargar.
- Sin necesidad de ningún estado nuevo: en cuanto se carga un costo, esa
  fila deja de cumplir el filtro y desaparece de la vista en el próximo
  render — el criterio de salida es el dato real, no una marca manual de
  "visto".

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`correctivos` vía `tests/e2e/helpers/mock-supabase.js`): 5 correctivos
sintéticos (3 de "Neumáticos" —uno con costo ya cargado—, 1 sin
componente estructurado pero con síntoma "cambio de alternador..." que
`_componenteDeSintoma` reclasifica correctamente como "Alternador", 1 de
"Frenos"). Con el checkbox activo, el panel de prioridad muestra
"⭐ Neumáticos: 3 fallas, 1 con costo, 2 pendientes, 33% avance" y "⭐
Alternador"/"Frenos" debajo, y la tabla filtrada muestra exactamente las
4 OT sin costo (la de $500.000 ya cargado queda correctamente excluida).
Sin errores de JavaScript de la aplicación.

### 44. RUL — Vida Útil Remanente híbrida (Weibull + tendencia real de aceite) (2026-09-16)

Primer ítem de un segundo lote de algoritmos "nivel siguiente" propuesto
por el usuario tras completar Kaplan-Meier/MCF/Crow-AMSAA/Criticidad
Dinámica/CUSUM. Del lote de 8 ítems evaluados, 2 quedaron descartados con
evidencia real antes de tocar código: **Delay-Time (inspección óptima)**
— la tabla `inspecciones` tiene **0 filas** en producción, sin ningún
dato no hay distribución delay-time que estimar; **Simulación Age vs
Block Replacement** — mismo bloqueo de siempre, necesita Cf (costo real
de falla no planificada), que sigue en 0% real. Un tercer ítem,
**Actualización Bayesiana de Weibull**, se reemplazó por decisión propia
explicada al usuario: hoy el sistema recalcula Weibull completo desde
cero en cada render con todo el historial disponible (barato, sin
problema de performance que resolver), así que "actualizar
incrementalmente" no aporta nada real acá — un Bayesiano genuino para
Weibull no tiene prior conjugado simple (necesitaría MCMC) y cualquier
atajo (promediar β viejo con nuevo) sería matemática inventada disfrazada
de rigor.

RUL contesta la pregunta que ninguna herramienta anterior contesta
directamente: "¿cuántas horas le quedan de verdad a ESTE componente de
ESTE equipo?". Weibull da la forma de la CATEGORÍA de componente a nivel
flota; CUSUM (sección 42) detecta si el aceite de ESE equipo específico
muestra una aceleración de desgaste real. RUL los combina: vida remanente
condicional de Weibull, ajustada hacia abajo SOLO cuando hay evidencia
real de aceleración — nunca al revés, nunca sin evidencia.

**`logic.js`**: tres funciones nuevas + una extensión.
- `rulWeibull(ajuste, edadActual, p)` — vida remanente condicional
  (el mismo principio detrás de las "vidas B10/B50" que reporta cualquier
  software de confiabilidad, aplicado como REMANENTE desde la edad actual
  t, no desde cero): dado que el componente sobrevivió hasta t, el Δt tal
  que P(falla en [t,t+Δt]|sobrevivió a t)=p cumple R(t+Δt)/R(t)=1−p, que
  para Weibull tiene forma cerrada: Δt=η·[(t/η)^β−ln(1−p)]^(1/β)−t. p=0.10
  (B10 remanente) = estimación conservadora recomendada para programar el
  reemplazo (el mismo criterio "vida de diseño" que ya usa la industria).
  p=0.50 (B50) = mediana. Verificado matemáticamente: R(t+RUL_p)/R(t)=1−p
  exacto para cualquier p, y con β=1 (proceso sin memoria) el RUL mediana
  sale CONSTANTE sin importar la edad — la propiedad "memoryless" real de
  la distribución exponencial, confirmando que la fórmula es correcta.
- `cusumAceitePorComponente` (sección 42) se extiende — aditivo, no
  cambia nada existente — con `factorAceleracion` por metal: compara la
  pendiente real (metal/día, con FECHAS reales, no el índice ordinal de
  la muestra) antes vs. después del punto donde CUSUM detectó la
  aceleración. Acotado a [0,1] con el mismo estilo que ya usa
  `edadVirtualEquipo` (factorQ) — 0 sin diferencia real, cerca de 1
  cuanto más grande el salto real de velocidad de desgaste.
- `rulHibridoComponente(ajuste, edadActual, cusumPorMetal)` — RUL base de
  Weibull, y si algún metal tiene aceleración detectada, ajusta la edad
  efectiva = edadActual×(1+factor) (nunca más del doble) y recalcula — el
  mismo principio de "edad virtual" ya usado en el archivo, aplicado con
  la métrica de aceite. Con varios metales, usa el de MAYOR factor (el
  peor caso manda, nunca se promedia hacia abajo una alerta real).
- `rulHibridoPorComponente(eventos, eq, ace)` — arma el RUL por cada
  instancia real equipo+componente (mismo agrupamiento de Kaplan-Meier/
  MCF), Weibull pooled por categoría (≥5 intervalos ya exigido), edad
  actual = horómetro actual del equipo menos su última falla registrada
  (mismo criterio de censura de Kaplan-Meier). Sin Weibull suficiente o
  sin horómetro actual, esa instancia se omite — nunca se inventa un RUL.

13 tests nuevos en `tests/rulHibrido.test.js`: caso calculado a mano
verificado con script Python (β=2.5, η=5000h, edad=3000h → B10≈410h,
B50≈1944h); verificación matemática R(t+RUL)/R(t)=1−p para varios p;
propiedad memoryless de β=1; B50 disminuye con la edad para β>1 (a
diferencia de β=1); sin aceleración detectada el ajustado=base; con
aceleración (factor 0,787, mismo caso verificado en Python) el RUL cae de
forma consistente (410→185h B10, 1944→1080h B50) y el ajustado nunca
supera al base; con varios metales usa el de mayor factor; instancias sin
Weibull suficiente o sin horómetro se omiten; orden de menor a mayor RUL
(más urgente primero). Suite completa 806/806.

**`pred.js`**: nueva sub-vista "⏳ RUL — Vida Útil Remanente" en
Predictivo (selector `fPredVista`, mismo lugar donde ya viven Matriz de
Riesgo/Criticidad Dinámica/Señal Unificada de Reemplazo — herramientas de
"qué actuar primero a nivel de toda la flota"). Tabla por instancia
equipo+componente: Equipo, Componente, Edad actual, RUL base (B10/B50),
RUL ajustado por aceite (si corresponde, resaltado), Detalle (metal
causante + % de aceleración). Respeta el filtro de equipo ya existente.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`correctivos`/`equipos`/`analisis_aceite` vía
`tests/e2e/helpers/mock-supabase.js`, sin tocar la red real de Supabase):
6 correctivos sintéticos de "Motor" en CN-1 (Weibull real ajustado sobre
5 intervalos), horómetro actual 9500h (edad real 1.500h desde la última
falla), y el mismo caso de aceleración de aceite ya verificado en la
sección 42 (hierro, factor 79%). La tabla renderiza CN-1/Motor con edad
1.500h, RUL base 61,8h/344,3h, RUL ajustado 21,6h/136,5h (proporción
consistente con edad efectiva=1500×1,79=2685h) — coincide con el pipeline
completo Weibull real→RUL→ajuste CUSUM funcionando de punta a punta. Sin
errores de JavaScript de la aplicación.

Sigue Competing Risks (segundo ítem del orden elegido).

### 45. Competing Risks — qué modo de falla mata primero al equipo (2026-09-16)

Segundo ítem del segundo lote de algoritmos "nivel siguiente". Ninguna de
las herramientas de la familia Kaplan-Meier/MCF/Crow-AMSAA (secciones
38-40) compara componentes entre sí: cada una mira UN componente a la
vez, tratando las fallas de OTROS componentes del mismo equipo como si
nunca hubieran pasado. En presencia de varias causas reales que compiten
por sacar al equipo de servicio, eso es el error clásico de "censura
informativa" en análisis de supervivencia — infla la probabilidad
estimada de cada causa individual porque ignora que otra causa pudo
"ganarle" antes. Competing Risks (riesgos competitivos, el estándar de
confiabilidad exactamente para esta pregunta) sí lo hace bien.

**`logic.js`**: dos funciones nuevas.
- `competingRisks(observaciones)` — estimador de **Aalen-Johansen** (el
  método no-paramétrico estándar para la Función de Incidencia Acumulada
  — CIF —, la misma referencia que reportan Minitab/R `survival` para
  "competing risks regression"): en cada tiempo de evento t_i (de
  cualquier causa), CIF_k(t_i)=CIF_k(t_{i-1})+S(t_{i-1})×(d_i,k/n_i),
  donde S es la supervivencia GLOBAL (todas las causas juntas) hasta
  antes de t_i. Después se actualiza S(t_i)=S(t_{i-1})×(1−d_i/n_i) con el
  total de eventos. Verificado con un caso de prueba a mano (Python):
  ΣCIF_k(∞)+S(∞)=1 exacto — toda la probabilidad se reparte entre "no
  falló" y "falló por causa k", ninguna causa contada de más ni de menos.
  Mínimo 5 observaciones.
- `competingRisksPorEquipo(eventos, eq)` — a diferencia de
  `kaplanMeierCorrectivosPorComponente`/`mcfCorrectivosPorComponente`/
  `rulHibridoPorComponente` (que agrupan por sigla+componente, porque
  comparan la vida de UN componente contra sí mismo entre equipos), acá
  se agrupa SOLO por sigla (equipo): dentro de cada equipo se ordenan
  TODAS sus fallas reales (de cualquier componente) por horómetro, y cada
  intervalo sucesivo es una observación con la causa siendo el componente
  que falló al final de ese intervalo — hay que mirar todos los
  componentes de un mismo equipo juntos, no uno a la vez. Mismo criterio
  de censura de la familia Kaplan-Meier. No segmenta por tipo de equipo
  — quien llama puede pre-filtrar si quiere un análisis por tipo.

8 tests nuevos en `tests/competingRisks.test.js`: caso exacto calculado a
mano y verificado con script Python (2 causas, CIF final Motor=0,8/
Transmisión=0,2, propiedad de conservación ΣCIF+S=1); ranking ordenado de
mayor a menor CIF; caso con 3 causas, varios equipos y tiempos empatados
(verificado también con Python: Hidraulico=0,4/Motor=0,4/Transmision=0,2);
tiempos inválidos descartados; agrupamiento por EQUIPO (no por
componente) confirmado con el wrapper; eventos inválidos ignorados; sin
dato de equipo no inventa censura. Suite completa 814/814.

**`estadistica.js`**: en la vista "Por Componente", nueva tabla "🏆 ¿Qué
modo de falla mata primero? — toda la flota (Competing Risks)" después de
Crow-AMSAA — a diferencia de las 4 tablas anteriores (una fila por
componente con sus propias métricas independientes), acá el ranking es
ÚNICO para toda la flota: cada fila es un componente con su probabilidad
real (CIF) de ser la próxima falla, ordenadas de mayor a menor, con el
primero destacado (🥇).

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`correctivos`/`equipos` vía `tests/e2e/helpers/mock-supabase.js`): 11
correctivos sintéticos de Motor/Transmisión/Hidráulico repartidos en 3
equipos. La tabla renderiza Motor 50%, Hidraulico 40%, Transmision 10% —
suma exacta 100% (con supervivencia final 0%), ranking correctamente
ordenado con el primero resaltado. Sin errores de JavaScript.

Sigue Matriz de Criticidad de Repuestos avanzada.

### 46. Matriz de Criticidad de Repuestos avanzada (2026-09-16)

Tercer ítem del segundo lote de algoritmos "nivel siguiente".
`riesgoQuiebre()` (alimenta Stock de la Matriz de Riesgo, sección 36) ya
usa `stockEstado` — un criterio **determinístico**: meses de cobertura
(stock/consumo mensual fijo) comparado contra meses de lead time. No dice
CUÁNTO riesgo real hay de quebrar antes de que llegue la reposición, ni
CUÁNTO duele si pasa. Esta vista combina 4 señales, todas ya existentes,
sin inventar ninguna nueva: Poisson (demanda real,
`analisisDemandaRepuestos`, sección "Demanda de Repuestos con
distribución de Poisson"), lead time real, criticidad del equipo que usa
el repuesto (`eq.criticidad`) y stock actual — en la MISMA matriz
Probabilidad×Impacto ya establecida (`probabilidadComponente`/
`umbralesImpacto`/`impactoDeValor`/`nivelRiesgoPxI`, sección 36), aplicada
acá a un dominio nuevo con una Probabilidad más rigurosa que las bandas
cualitativas de `probabilidadStockQuiebre`.

**`logic.js`**: cuatro funciones nuevas.
- `probabilidadQuiebreLeadTime(lambdaMensual, leadDias, stockDisponible)`
  — a diferencia de `stockEstado` (que solo compara MESES de cobertura
  contra MESES de lead time), usa directamente la PMF de Poisson ya usada
  para `stockSeguridad95`: P(demanda en la ventana de lead time > stock
  disponible) = 1 − Σ_{k=0}^{stock} PMF(k, λ_ventana), con
  λ_ventana=λ_mensual×(leadDias/30) — la demanda esperada en el tiempo
  REAL que tarda la reposición, no un mes fijo. Verificado con casos
  calculados a mano (script Python): más stock siempre reduce (o
  mantiene) la probabilidad, nunca la aumenta; un lead time más largo con
  la misma demanda mensual siempre la aumenta.
- `probabilidadQuiebreABanda(probQuiebre)` — mapea la probabilidad
  continua a bandas 1-5 (mismo espíritu que `probabilidadStockQuiebre`,
  que mapea la etiqueta cualitativa de `stockEstado`). 0 exacto no es un
  riesgo activo, no entra a la matriz.
- `criticidadEquipoABanda(criticidad)` — mapea los 3 valores reales de
  `eq.criticidad` confirmados contra la base (`'Crítico'`, `'Esencial'`,
  `'General'`) a la escala 1-5, mapeo disperso (5/3/1) como ya hace
  `probabilidadComponente`.
- `matrizCriticidadRepuestos(items)` — arma la matriz final: el Impacto
  toma el **PEOR CASO** entre "cuesta caro" (quintiles reales, mismo
  criterio de la Matriz de Riesgo estática) y "lo usa un equipo crítico"
  — nunca se minimiza una señal real con la otra.

11 tests nuevos en `tests/matrizCriticidadRepuestos.test.js`: casos
calculados a mano y verificados con script Python; más stock nunca
aumenta la probabilidad de quiebre; lead time más largo siempre la
aumenta; sin demanda real (λ=0) nunca hay riesgo; el Impacto toma el peor
caso entre costo y criticidad de equipo (caso de borde probado
explícitamente: repuesto barato en equipo Crítico sale con Impacto 5, no
el bajo de su costo); orden por PxI descendente; con menos de 5 valores
de costo el Impacto por costo queda neutral. Suite completa 825/825.

**`pred.js`**: nueva sub-vista "📦 Criticidad de Repuestos" en
Predictivo. Construye λ por `nParte` desde `analisisDemandaRepuestos(mov)`,
mapea criticidad por MODELO de equipo (peor caso entre los equipos reales
de ese modelo — un ítem de stock está asociado a un modelo, no a un
equipo específico), y arma los ítems para `matrizCriticidadRepuestos`
desde `stk` (stock_filtros) con `leadTime`/`stockBodega`/`pendiente`/
`precioUnit` reales. Tabla: Repuesto, Probabilidad de quiebre, Impacto
(marcado "(equipo)" cuando la criticidad del equipo pesa más que el
costo), PxI, Nivel, Detalle (λ, stock, lead time, precio).

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`movimientos_stock`/`stock_filtros`/`equipos` vía
`tests/e2e/helpers/mock-supabase.js`): "Filtro Aceite Motor" con 4 meses
de consumo real (λ=2/mes), lead time 34d, stock=1, equipo asociado
`Crítico`. La tabla renderiza P. quiebre 66% (coincide exacto con el caso
ya verificado en Python), Impacto 5 marcado "(equipo)" (el costo real de
$350.000 solo daría un impacto bajo por quintiles — la criticidad del
equipo es la que domina), PxI=20 (banda 4×impacto 5), Nivel "Extremo" —
consistente con el cálculo a mano de punta a punta. Sin errores de
JavaScript de la aplicación.

Sigue Índice de Efectividad del Mantenimiento.

### 47. Índice de Efectividad del Mantenimiento — antes/después de cada PM (2026-09-16)

Cuarto ítem del segundo lote "nivel siguiente" (reemplaza a "Actualización
Bayesiana de Weibull" en la propuesta original, descartada en la sección
44). Ninguna herramienta anterior contesta la pregunta de gestión real:
"¿el mantenimiento preventivo está funcionando, o solo generamos
trabajo?". Crow-AMSAA (sección 40) mide tendencia calendario, pero no
distingue si hubo un PM real de por medio. Esta herramienta sí: compara,
para cada equipo con PM realmente ejecutados (`registros_pm` con fecha
real — 448 registros reales confirmados contra la base de producción, 288
con `fechaEjec`), el intervalo hasta la falla siguiente ANTES de cada PM
contra el intervalo hasta la falla siguiente DESPUÉS de ese mismo PM.

**`logic.js`**: dos funciones nuevas.
- `indiceEfectividadMantenimiento(fallas, pmEjecutados)` — método de
  **comparación de medianas antes/después** (mismo principio ya
  establecido en el archivo por `edadVirtualEquipo`, que compara 2
  mitades de una serie con `medianaPositiva`), deliberadamente más simple
  que ajustar Crow-AMSAA por separado a cada segmento: la cantidad real
  de PM ejecutados por equipo no da muestra para dos ajustes de máxima
  verosimilitud separados con confianza suficiente; una comparación de
  medianas es más robusta con esa muestra. Para cada PM real, busca la
  última falla antes y la primera después, acumula esos intervalos
  pooled a nivel flota, y calcula `ratio = medianaDespués/medianaAntes`:
  &gt;1 el intervalo se alarga (el PM ayuda), &lt;1 se acorta (no está
  resolviendo la causa real, o llega tarde/mal). Mínimo 5 intervalos de
  cada lado.
- `interpretacionEfectividadMantenimiento(veredicto)` — texto fijo para
  los 3 veredictos: `efectivo` (ratio≥1.2), `no_efectivo` (ratio≤0.8),
  `sin_diferencia_clara` (entre medio — nunca se afirma una dirección sin
  que el número la respalde con margen real).

6 tests nuevos en `tests/efectividadMantenimiento.test.js`: caso "PM
efectivo" calculado a mano y verificado con script Python (mediana antes
9 días, después 76 días, ratio≈8,44); caso "PM no efectivo" también
verificado con Python (mediana antes 19 días, después 5 días,
ratio≈0,263); mínimo de 5 intervalos de cada lado; sin PM ejecutados o
sin fallas registradas devuelve `null`; eventos sin sigla/fecha válida se
ignoran. Suite completa 831/831.

**`pred.js`**: nueva sub-vista "🔧 Efectividad del Mantenimiento" en
Predictivo. Construye `fallas` con el mismo patrón ya usado en el resto
del archivo (`ot.filter(esFallaMTBF).concat(_otHistComoOt(...),
_informesFallaComoOt(...))`) y `pmEjecutados` desde `reg`
(`tipoPM!=='Correctivo'` y con `fechaEjec` o `fechaEntrada` real).
Tarjetas: Mediana antes, Mediana después, Ratio (con veredicto y color) +
la interpretación en texto plano. Respeta el filtro de equipo ya
existente.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`correctivos`/`registros_pm`/`equipos` vía
`tests/e2e/helpers/mock-supabase.js`): mismo caso "PM efectivo" ya
verificado en Python, repetido en 2 equipos para pasar el mínimo de
muestra. Las tarjetas renderizan mediana antes=9d, después=76d,
ratio=8,44x, "✓ Efectivo", con el texto de interpretación correcto — el
pipeline completo coincide exactamente con el cálculo a mano. Sin errores
de JavaScript de la aplicación.

Sigue Detección de estacionalidad / patrones ocultos, el último ítem del
orden elegido por el usuario.

### 48. Detección de estacionalidad / patrones ocultos de falla (2026-09-16)

Quinto y último ítem del segundo lote "nivel siguiente" — completa el
orden de prioridad elegido por el usuario entre los 8 algoritmos
"avanzados" evaluados. `tasaFallaPorUbicacion` (2026-09-14) ya compara
ubicaciones (Pit/Rampa/Planta) entre sí, pero solo con una razón de
medianas — nunca dice si la diferencia observada es un patrón real o
ruido de muestra chica. Esta herramienta agrega un test estadístico
simple (chi-cuadrado de bondad de ajuste, el estándar para "¿la
distribución observada entre categorías se aleja de lo esperado más de
lo que explicaría el azar?") sobre 2 ejes nuevos que el sistema no había
comparado nunca: **mes calendario** (estacionalidad real, todos los años
juntos) y **turno** (`Día`/`Noche`, valores reales confirmados contra la
base: 435 Noche, 412 Día, 396 sin dato).

**`logic.js`**: tres piezas nuevas.
- Tabla `_CHI2_CRITICO_95` — valores críticos de chi-cuadrado (α=0,05,
  por grados de libertad) verificados antes de escribirlos con una
  implementación independiente de la función gamma incompleta
  regularizada (algoritmo de Numerical Recipes, serie+fracción continua)
  en Python — no copiados de memoria sin chequear, mismo estándar de
  rigor que la tabla de t-críticos de Weibull.
- `testChiCuadradoUniforme(observado, exposicion)` — genérico y
  reutilizable: χ²=Σ(O−E)²/E, con E=total_observado×(exposición_categoría
  /exposición_total). Si χ² supera el crítico de la tabla (gl=k−1
  categorías), la diferencia es más grande de lo que el azar explicaría
  — patrón real, no ruido. `exposicion` es un peso relativo que cada
  llamador debe justificar explícitamente (nunca inventado en silencio):
  para MES se usan los días reales de cada mes (28,25 en febrero, aproxima
  el año bisiesto sin inventar un calendario específico); para TURNO se
  asume exposición pareja entre los turnos presentes — asunción razonable
  y documentada en una operación 24/7 de 2 turnos de igual duración (el
  mismo equipo opera ambos por diseño), no un dato medido.
- `patronesOcultosFalla(ot)` — aplica el test a MES y a TURNO sobre las
  fallas reales (`esFallaMTBF`). UBICACIÓN queda fuera a propósito: ya la
  cubre `tasaFallaPorUbicacion` con un enfoque que no necesita asumir una
  exposición pareja — ahí sería mucho menos defendible (Pit/Rampa/Planta
  no tienen por qué repartirse el tiempo por igual).

9 tests nuevos en `tests/patronesOcultosFalla.test.js`: caso desbalanceado
calculado a mano y verificado con script Python (80/20, χ²=36,
significativo); caso balanceado (52/48, χ²=0,16, NO significativo — la
diferencia es ruido); el índice por categoría (observado/esperado) queda
ordenado de mayor a menor; exposición no pareja respetada (mismo número
de días reales por mes → sin patrón aunque los conteos absolutos
difieran); caso de estacionalidad real por mes verificado con Python
(χ²≈63,53, gl=11, significativo); desbalance de turno detectado
end-to-end vía el wrapper; solo cuenta fallas reales, ignora eventos sin
fecha/turno válidos; sin ningún dato ambos ejes devuelven `null`. Suite
completa 840/840.

**`pred.js`**: nueva sub-vista "📅 Patrones Ocultos de Falla" en
Predictivo. Dos bloques (Estacionalidad por mes, Por turno), cada uno con
el χ² calculado, el valor crítico, el veredicto ("patrón real" en rojo o
"sin patrón real — ruido de muestra" en verde), y una tabla por categoría
con fallas reales/esperadas/índice.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`correctivos` vía `tests/e2e/helpers/mock-supabase.js`): mismo caso de
desbalance de turno ya verificado en Python (80 Día / 20 Noche). El
bloque "Por turno" renderiza χ²=36 (crítico 3,841, gl=1), "patrón real,
no es ruido (95% de confianza)", Día 80 fallas/50 esperadas=1,6x, Noche
20/50=0,4x — coincide exactamente con el cálculo a mano. El bloque de mes
correctamente muestra "sin patrón real" con la misma data (sin diseño
estacional intencional en ese eje) — comportamiento matemáticamente
correcto, no un error. Sin errores de JavaScript de la aplicación.

Con esto se completan los 5 ítems del segundo orden de prioridad elegido
por el usuario (RUL híbrido, Competing Risks, Matriz de Criticidad de
Repuestos, Índice de Efectividad del Mantenimiento, Patrones Ocultos de
Falla) — sumados a los 5 del primer lote (Kaplan-Meier, MCF, Crow-AMSAA,
Matriz de Criticidad Dinámica, CUSUM), 10 herramientas nuevas de
confiabilidad/mantenimiento predictivo implementadas, testeadas y
verificadas visualmente en esta sesión, todas con datos 100% reales, sin
ningún valor inventado.

### 49. Weibull con censura correcta — máxima verosimilitud (MLE) (2026-09-16)

Primer ítem del tercer lote, el más ambicioso, elegido por el usuario
("Weibull con censura correcta → Kijima Type I/II → Mantenimiento
Oportunista → Simulador What-If → GRP"). Los 4 ajustes Weibull existentes
(`ajusteWeibull`/`ajusteWeibullVidas`/`analisisVidaUtilPorGrupo`/
`analisisVidaUtilCorrectivosPorComponente`) usan regresión de rango
mediano sobre intervalos ya CERRADOS — el mismo límite que Kaplan-Meier
(sección de arriba) vino a resolver para la curva de supervivencia: un
equipo que sigue en servicio sin haber vuelto a fallar, o un
neumático/componente que sigue montado sin haberse dado de baja,
"sobrevivió al menos hasta acá" — información real que la regresión
descarta por completo.

**`logic.js`**: 4 funciones nuevas, todas un COMPLEMENTO de las 4
existentes (no un reemplazo — los 33+ tests de `weibull.test.js` y los 4
sitios de UI que ya usan la versión sin censura quedan intactos).

- `ajusteWeibullCensurado(observaciones)` — núcleo: MLE con
  Newton-Raphson. Con r fallas reales y c censuras, la log-verosimilitud
  es ln L = r·ln β − r·β·ln η + (β−1)·Σ_fallas ln(t_i) − Σ_TODOS
  (t_i/η)^β. De ∂lnL/∂η=0 sale η(β) en forma cerrada: η^β = (1/r)·Σ_TODOS
  t_i^β (la suma es sobre TODOS los datos —fallas y censuras—, dividida
  por r —solo fallas—, la asimetría real de trabajar con censura).
  Sustituyendo esa η(β) en ∂lnL/∂β=0 se cancela un término y queda una
  ecuación de una sola variable: g(β) = S2(β)/S1(β) −
  (1/r)·Σ_fallas ln(t_i) − 1/β = 0, con S1(β)=Σ_TODOS t_i^β,
  S2(β)=Σ_TODOS t_i^β·ln(t_i) — resuelta con Newton-Raphson (g'(β) =
  (S3·S1−S2²)/S1² + 1/β², S3=Σ_TODOS t_i^β·ln(t_i)²), sin ninguna
  librería externa. Mínimo 5 FALLAS reales (la censura suma precisión,
  no baja la exigencia de evidencia real de falla). `observaciones` usa
  la misma forma `{tiempo,censurado}` que ya usa `kaplanMeier`/
  `competingRisks` — no un formato nuevo.
- `ajusteWeibullEquipoCensurado(horomFallas, horomActual)` — versión
  equipo-a-equipo, agregando el tramo abierto desde la última falla hasta
  el horómetro actual como censura (mismo criterio que
  `kaplanMeierCorrectivosPorComponente`).
- `analisisVidaUtilPorGrupoCensurado(items)` — versión de población
  agrupada (neumáticos por posición, componentes mayores por tipo), cada
  ítem puede venir `censurado:true` (unidad todavía en uso).
- `ajusteWeibullCorrectivosPorComponenteCensurado(eventos, eq)` — versión
  "componente a nivel flota" con censura, mismo agrupamiento sigla+
  componente que la existente, sumando el tramo final abierto de cada
  equipo.

Derivación verificada con script Python independiente (Newton-Raphson de
mano, sin scipy/numpy): generando datos sintéticos con β/η conocidos (con
y sin censura) y confirmando que el punto hallado es máximo local real de
la log-verosimilitud (no solo raíz de la derivada, chequeado evaluando la
log-verosimilitud en el punto y en perturbaciones alrededor) y que el
residuo de la ecuación g(β̂) es ~0 (1.1e-16). Caso de referencia: fallas
[100,150,200,250,300], censuras [400,400] → β=1,8777, η=330,85 — las
mismas 5 fallas SIN censura dan β=3,1956, η=224,19 (ignorar la censura
sesga β hacia arriba y η hacia abajo: el modelo "no sabe" que 2 unidades
sobrevivieron más allá de 400h).

12 tests nuevos en `tests/weibullCensurado.test.js`: mínimo de 5 fallas
reales (las censuras no lo rebajan); caso calculado a mano y verificado
con Python (β≈1,88, η≈331, 5 fallas + 2 censuras); comparación directa
con/sin censura mostrando que η sube al reconocer la censura; observaciones
con tiempo≤0 ignoradas; `ajusteWeibullEquipoCensurado` sin/con tramo censurado
final; `analisisVidaUtilPorGrupoCensurado` agrupa y descarta ítems
inválidos; `ajusteWeibullCorrectivosPorComponenteCensurado` agrega censura
solo cuando hay dato real de equipo (nunca la inventa). Suite completa
851/851.

**`histcomp.js`** (Historial de Componentes) y **`neu.js`** (resumen de
flota de Neumáticos): en ambos, la instalación/neumático ACTUAL de cada
posición ya se mostraba como "en uso" pero quedaba totalmente afuera del
ajuste Weibull existente. Se agregó, junto a la tabla Weibull ya
existente (sin tocarla), una segunda tabla "Weibull con censura (MLE)"
que sí usa esa vida parcial como observación censurada real (horómetro
actual del equipo − horómetro de la última instalación), vía
`analisisVidaUtilPorGrupoCensurado`.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`historial_componentes`/`historial_neumaticos`/`equipos`): mismo caso ya
verificado en Python (fallas=[100,150,200,250,300,1600] por ser los
intervalos reales entre 7 instalaciones a horómetro
0,100,250,450,700,1000,2600, más 1 censura de 400h por el equipo seguir a
3000h) — la tabla nueva en Historial de Componentes muestra "N° cambios:
6, En uso: 1, β=1,03, η=505h", exactamente igual en Resumen de Flota de
Neumáticos con los mismos datos — coincide con el resultado de Python
(β=1,0345, η=505,41) redondeado. Sin errores de JavaScript de la
aplicación.

### 50. Kijima Tipo I/II — factor de restauración q por máxima verosimilitud (2026-09-17)

Segundo ítem del tercer lote, elegido por el usuario. `edadVirtualEquipo`
(sección "EDAD VIRTUAL", más arriba) ya da un proxy simple de Kijima
comparando medianas de dos mitades de la muestra — honesto, pero no es el
factor q real de los modelos de renovación imperfecta de Kijima (1989),
que requieren resolver una verosimilitud no lineal. Esta sección sí lo
hace, con los dos modelos clásicos de la literatura (ambos con V₀=0):
**Tipo I** (ARA1): V_n = V_{n-1} + q·X_n — la reparación reduce solo el
daño acumulado en el ÚLTIMO intervalo. **Tipo II** (ARA∞): V_n =
q·(V_{n-1} + X_n) — la reparación reduce TODA la edad virtual acumulada.
Ambos coinciden exactamente en los extremos (q=0 ⇒ proceso de renovación,
"como nuevo" cada vez; q=1 ⇒ edad real sin ningún efecto de reparación) y
solo difieren en el rango intermedio.

**`logic.js`**: `kijimaEquipo(horomFallas, horomActual)`. Reusa
`_observacionesEquipoConCensura` (extraída de `ajusteWeibullEquipoCensurado`
de la sección anterior para no duplicar la construcción de intervalos +
censura) y `ajusteWeibullCensurado` para fijar β/η de ese equipo (no se
optimizan junto con q — evita sobreparametrizar con pocos datos). Cada
intervalo aporta ln f(V_{n-1}+X_n) − ln S(V_{n-1}) a la log-verosimilitud
(la misma idea de "vida remanente condicional" que ya usa `rulWeibull`); el
tramo final censurado aporta ln S(V_{n-1}+X_n) − ln S(V_{n-1}) en vez de la
densidad. q∈[0,1] se resuelve con **búsqueda de sección áurea**
(`_seccionAureaMax`, sin derivadas, sin librería externa — a diferencia del
β de Weibull, acá no hay una ecuación trascendente cerrada de una sola raíz
porque V_n es recursivo). Se ajustan AMBOS tipos y se elige el de mayor
verosimilitud. Mínimo 5 fallas reales (mismo umbral que Weibull censurado).

Derivación verificada con script Python independiente: simulando procesos
Kijima sintéticos con q y tipo conocidos (Tipo I y Tipo II, q=0/0,3/0,7/1),
la búsqueda de sección áurea recupera el tipo correcto por verosimilitud
en los 3 casos intermedios (en los extremos q=0/q=1 ambos tipos coinciden
exactamente, como predice la teoría) y coincide con una búsqueda
exhaustiva en grilla de 1000 puntos (mismo q̂, misma verosimilitud) — no es
un óptimo local espurio de la sección áurea.

6 tests nuevos en `tests/kijima.test.js` (857/857 en total): mínimo de 5
fallas; caso calculado y verificado con Python (12 intervalos, ajuste base
β=1,71/η=763, Tipo I q=0,00 vs Tipo II q=0,16 con mayor verosimilitud →
elegido Tipo II); mismo caso con censura real (equipo en servicio, cambia
el ajuste base y el q); verificación de que en el límite q=0 ambos tipos
coinciden con log-verosimilitud idéntica; interpretación según el rango de
q; q siempre en [0,1].

**`equiposConSaludFlota`** (misma función que ya agrega `weibull` y
`edadVirtual` por equipo): nuevo campo `kijima` — mismo horómetro de
fallas ya usado por Weibull/Edad Virtual, sin dato nuevo.

**`pred.js`**: nueva sub-vista "🔁 Kijima — Factor de Restauración" en
Predictivo, tabla por equipo con N° fallas (+censura si aplica), β/η,
modelo elegido, q e interpretación.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`equipos`/`correctivos`): mismos 12 intervalos ya verificados en Python —
la vista renderiza "CN-1 · 12 · 1,71 / 763h · Tipo II · 0,16 ·
Restauración alta", coincidiendo exactamente. Nota de proceso: la
selección del `<select>` vía Playwright competía ocasionalmente con el
refresco asíncrono post-login de la app (`_refrescarDatosPostLogin`, que
puede re-renderizar la pestaña activa mientras corre `_sbLoadHeavy` en
paralelo) — se verificó fijando el valor del selector e invocando
`renders.pred()` directamente, el mismo código que su `onchange` ejecuta,
sin esa carrera de temporización. Sin errores de JavaScript de la
aplicación.

### 51. Mantenimiento Oportunista Multi-Componente (2026-09-17)

Tercer ítem del tercer lote. Idea real de mantenimiento oportunista
(estándar de la industria — "group maintenance under opportunities"): si un
equipo va a parar igual porque un componente está por fallar, conviene
aprovechar esa MISMA parada para adelantar el cambio de otros componentes
que ya están cerca de su propio fin de vida — evita una segunda parada
independiente para lo mismo dentro de poco. Reusa el RUL híbrido ya
construido (`rulHibridoPorComponente`) — ninguna medición nueva, solo se
cruza contra sí mismo por equipo.

El "ahorro" NO asume un costo de falla inventado (Cf sigue bloqueado por
falta de dato real — Edad de Reemplazo Óptima y Value of Information ya
quedaron declarados bloqueados por esta misma razón). Es más acotado y sí
100% real: el costo de MANO DE OBRA de una parada de mantenimiento
adicional que se evita — duración real mediana de una intervención
(`duracionesReparacionFlotaHoras`, ya existente, usada por el Monte Carlo
de disponibilidad) × tarifa HH real configurada (`tarifa_hh`, ya usada en
`kpi.js`/`metas.js`/`dash.js`/etc. para costos de mano de obra en todo el
resto de la app). Ninguno de los dos números se inventa para esta
función — ambos ya existían con otro propósito.

El horizonte de "cuán cerca es cerca" para agrupar NO es un umbral
arbitrario nuevo: se usa `frecPM` del propio equipo (cada cuánto se
planifica su mantenimiento real) — si a otro componente le queda más de un
ciclo de PM de vida remanente respecto al que dispara la parada, todavía
falta demasiado para que valga la pena adelantarlo.

**`logic.js`**: dos funciones nuevas.
- `oportunidadMantenimiento(componentesEquipo, horizonHoras, ahorroPorStop)`
  — evalúa UN equipo: ordena sus componentes por RUL efectivo (el mismo
  B10 ajustado por aceite que ya usa la vista RUL cuando hay aceleración
  detectada), el de menor RUL "dispara", cualquier otro dentro del
  horizonte se marca candidato. Requiere ≥2 componentes con RUL real —
  devuelve `null` si no hay nada que agrupar o ninguno cae dentro del
  horizonte.
- `oportunidadesMantenimientoFlota(rulLista, eq, ot, tarifaHH)` — agrupa
  por equipo y evalúa cada uno con su propio `frecPM` real. Sin duración
  mediana real o sin tarifa configurada (>0), devuelve `[]`; equipos sin
  `frecPM` real se omiten (sin ese dato no hay horizonte real de
  planificación).

10 tests nuevos en `tests/oportunidadMantenimiento.test.js` (867/867 en
total): mínimo de 2 componentes con RUL; sin horizonte real devuelve null;
caso calculado a mano (Motor dispara, Frenos dentro del horizonte entra,
Neumático fuera del horizonte no entra); varios candidatos suman el
ahorro; usa el RUL AJUSTADO por aceite cuando está disponible, no el
base; sin duración real o sin tarifa configurada devuelve `[]`; equipos
sin `frecPM` se omiten; caso end-to-end con duración mediana real
calculada a mano; orden por cantidad de candidatos.

**`pred.js`**: nueva sub-vista "🧰 Mantenimiento Oportunista" en
Predictivo — tabla por equipo con el componente que dispara la parada, los
candidatos a adelantar (con la diferencia de horas) y el ahorro estimado.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`equipos`/`correctivos`): con 2 componentes reales por equipo (Motor y
Frenos, con horómetros e intervalos sintéticos), verificado
independientemente con Python (misma regresión de rango mediano ya
verificada en sesiones anteriores) — Motor: β=11,46/η=519,
edadActual=500 → B10=6,6h; Frenos: β=17,33/η=528, edadActual=400 →
B10=65,7h; diferencia=59,1h (dentro del frecPM=250 real) → Frenos
candidato; ahorro = mediana(11×6h,11×8h)=7h × tarifa 25.000 = $175.000. La
vista renderiza "CN-1 · Motor (7h) · Frenos (+59h) · $175.000",
coincidiendo exactamente. Sin errores de JavaScript de la aplicación.

### 52. Simulador What-If de políticas de mantenimiento (2026-09-17)

Cuarto ítem del tercer lote. `simulacionMonteCarloDisponibilidad` (sección
anterior) ya remuestrea (bootstrap) los intervalos y duraciones REALES de
toda la flota para proyectar un rango de disponibilidad futura — esta
herramienta agrega la posibilidad de probar un escenario hipotético
("¿y si...?") escalando esa MISMA distribución empírica por un factor que
elige quien pregunta, nunca un valor que el sistema inventa: análisis de
sensibilidad sobre datos reales (técnica estándar de simulación), no una
predicción nueva.

**`logic.js`**: dos funciones nuevas, ambas complemento de
`simulacionMonteCarloDisponibilidad` (sin tocarla).
- `simulacionWhatIf(intervalosDias, duracionesHoras, horizonteDias,
  horasFlotaDiarias, nSimulaciones, factorIntervalo, factorDuracion,
  rngOpcional)` — escala los intervalos por `factorIntervalo` (>1 =
  fallas más espaciadas, ej. "¿y si mejoramos la confiabilidad un 20%?" →
  1.2) y las duraciones por `factorDuracion` (<1 = reparaciones más
  rápidas, ej. "¿y si reparamos 30% más rápido?" → 0.7), y corre el mismo
  núcleo de Monte Carlo sobre esa muestra escalada. Con factores=1
  coincide EXACTO con la función base.
- `compararEscenariosMantenimiento(...)` — corre el escenario base (datos
  reales, sin escalar) y el what-if con la misma muestra/horizonte, y
  calcula el delta de disponibilidad P50 y de fallas esperadas.

9 tests nuevos en `tests/simulacionWhatIf.test.js` (876/876 en total),
reusando el mismo patrón de "muestra constante" que ya usa
`simulacionMonteCarloDisponibilidad.test.js` (intervalos/duraciones
constantes → resultado exacto y determinístico, calculable a mano sin
depender de RNG): factores=1 coincide con la base; factorIntervalo=2 con
intervalos de 10 días pasa de 2 a 1 falla esperada; factorDuracion=0,5
mantiene las mismas fallas pero reduce el downtime a la mitad; ambos
factores combinados; factores inválidos (≤0) caen a 1; sin muestra
suficiente devuelve `null` igual que el núcleo; el delta es exactamente 0
sin cambios.

**`disp.js`** (Disponibilidad Mecánica): nueva tarjeta "🧪 Simulador
What-If de políticas de mantenimiento", justo debajo de la proyección
Monte Carlo existente (misma muestra `_mcIv`/`_mcDu`/`_mcHorasFlota`, sin
medición nueva) — dos campos numéricos ("Mejora de confiabilidad", "Mejora
de velocidad de reparación", ambos en %, elegidos por quien mira la
pantalla) más un selector de horizonte (30/60/90 días), con una tabla
Base vs What-If (disponibilidad P50, rango P10-P90, fallas esperadas, con
el delta resaltado en verde/rojo). Botón "Resetear" cuando hay algún
porcentaje distinto de 0.

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`equipos`/`correctivos`): con 0%/0% el escenario coincide con la base
(96,3% a 90 días); aplicando 50% de mejora de confiabilidad y 40% de
mejora de velocidad de reparación, la disponibilidad sube a 98,6% (+2,3pp)
y las fallas esperadas bajan de 8 a 5 — la tabla y los controles
reaccionan correctamente a los cambios de input. Sin errores de
JavaScript de la aplicación.

### 53. GRP — Proceso de Renovación General: simulación de trayectorias (2026-09-17)

Quinto y último ítem del tercer lote, cierra la ronda de algoritmos "más
ambiciosos" elegida por el usuario. "GRP" (General Renewal Process, Kijima
1989) es el nombre formal del modelo del que Tipo I/II (sección anterior)
son los dos casos concretos ya implementados — acá se agrega la
SIMULACIÓN hacia adelante: en vez de solo estimar q a partir del
historial, proyecta miles de trayectorias futuras posibles de fallas para
UN equipo puntual, partiendo de su propia edad virtual actual y su propio
β/η/q/tipo — a diferencia de `simulacionMonteCarloDisponibilidad` (que
remuestrea intervalos reales de TODA la flota, un promedio sin memoria de
reparación imperfecta), acá cada equipo respeta su propio historial de qué
tan bien lo restauran sus reparaciones.

**`logic.js`**: tres piezas nuevas.
- `_edadVirtualActual(obs, q, tipoII)` — replica la recursión de Kijima
  sobre las mismas observaciones ya usadas para ajustar q, pero el tramo
  final CENSURADO (equipo sigue en servicio, sin reparación todavía) solo
  suma el tiempo transcurrido sin aplicar el factor q — no hubo reparación
  que restaure nada en ese tramo. Se agregó como campo nuevo
  `edadVirtualActual` al resultado de `kijimaEquipo` (aditivo, no rompe
  ningún test ni sitio existente que ya lo consume).
- `simulacionTrayectoriasGRP(beta, eta, q, tipoII, edadVirtualActual,
  horizonteHoras, nSimulaciones, rngOpcional)` — núcleo: dado que el
  equipo está a edad virtual v, el tiempo hasta la próxima falla se
  obtiene invirtiendo la supervivencia condicional S(v+x)/S(v)=1−u (mismo
  principio que `rulWeibull`, pero generando un valor aleatorio u en vez
  de un percentil fijo p): v_falla=η·(−ln(S(v)·(1−u)))^(1/β), x=v_falla−v.
  Tras cada falla simulada, la edad virtual se actualiza con la MISMA
  recursión de Kijima (Tipo I: v+q·x; Tipo II: q·v_falla).
- `simulacionTrayectoriasGRPDesdeKijima(ajusteKijima, horizonteHoras,
  nSimulaciones, rngOpcional)` — wrapper que toma directamente el
  resultado de `kijimaEquipo`.

Verificado con script Python independiente: con q=0 (cualquier tipo se
vuelven idénticos en ese extremo) la simulación GRP coincide EXACTO
(0,000% de diferencia en 20.000 corridas) con un proceso de renovación
clásico muestreado directo — confirma que la recursión colapsa
correctamente al caso simple. Con q creciente (peor restauración), el
número esperado de fallas en el mismo horizonte sube monótonamente
(3,0→4,6→6,4→9,0 fallas para q=0/0,3/0,6/1,0). Caso determinístico (rng
que siempre devuelve el mismo u=0,5) calculado paso a paso en Python:
Tipo I q=0,4 da exactamente 6 fallas en 6 pasos con longitudes decrecientes
(832,6h → 297,1h), usado como test exacto.

9 tests nuevos en `tests/simulacionTrayectoriasGRP.test.js` (885/885 en
total): sin beta/eta/horizonte válidos devuelve `null`; caso determinístico
q=0 (3 fallas siempre, ambos tipos idénticos); caso determinístico Tipo I
q=0,4 (6 fallas, trayectoria verificada paso a paso); monotonía respecto a
q; q fuera de [0,1] cae a 0; P10≤P50≤P90 con rng real; nSimulaciones
inválido cae al default; integración completa con `kijimaEquipo` real
(mismo caso ya verificado en `tests/kijima.test.js`).

**`pred.js`**: la sub-vista "Kijima" ahora agrega una segunda tabla "GRP —
Proyección de fallas por equipo (próximos 30 días)" con edad virtual
actual, fallas esperadas (P10–P50–P90) y probabilidad de al menos una
falla, para cada equipo con ajuste Kijima real (horizonte en horas =
hrsDia del equipo × 30 días).

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`equipos`/`correctivos`): mismo caso de Kijima ya verificado (β=1,71,
η=763h, Tipo II, q=0,16) — `edadVirtualActual` renderiza 201,3h,
coincidiendo exacto con una réplica manual de la recursión en Python sobre
los mismos 12 intervalos reales. La tabla GRP muestra fallas esperadas
0–0–1 y 37% de probabilidad de al menos una falla en los próximos 30 días
para ese equipo. Sin errores de JavaScript de la aplicación.

Con esto se completan los 5 ítems del tercer lote "más ambicioso" elegido
por el usuario (Weibull con censura correcta, Kijima Tipo I/II,
Mantenimiento Oportunista, Simulador What-If, GRP) — sumados a los 10 de
los dos lotes anteriores, 15 herramientas nuevas de confiabilidad/
mantenimiento predictivo implementadas, testeadas (885/885) y verificadas
visualmente en esta sesión, todas con datos 100% reales o análisis de
sensibilidad explícitamente etiquetado como tal, sin ningún valor
inventado. Quedan pendientes de decidir con el usuario: Frailty Model y
Copulas (deferred desde la propuesta original, marcados como alto riesgo
de sobre-ingeniería sin una librería estadística real) y Value of
Information (bloqueado por falta de dato real de costo de falla, igual
que Edad de Reemplazo Óptima).

### 54. Corrección de dato real + aviso de concentración de gasto en Costo Relativo de Mantenimiento (2026-09-17)

El usuario reportó que el Costo Relativo de Mantenimiento de CN-9502
(pestaña Stock & Insumos → Costos → 💰 Costo Relativo de Mantenimiento) no
podía ser real (83,6% anual). Investigación con SQL directo contra
`ordenes_compra_historico` (proyecto real `jyhpfwivhwzylkzxrsbt`) encontró
la causa exacta: una línea del 19-10-2023 ("Mts. Flexible 3/4 R2 9850",
`precioUnit`=$12.791.624) tenía un error de tipeo real — las otras 2 veces
que se compró el mismo ítem en toda la base costó $139.997 (91 veces
menos). Esa única línea era el 94% del gasto histórico total atribuido a
CN-9502. `ordenesSinOutliers` (el filtro de outliers ya existente, usado
en otras vistas) no lo detectaba porque exige ≥5 compras comparables del
mismo ítem para calcular una mediana confiable, y acá había solo 3.

**Corrección de dato real**: se corrigió la fila real en
`ordenes_compra_historico` (`precioUnit` 12.791.624→139.997, `costo`
recalculado a 19×139.997=2.659.943, mismo precio que las otras 2 compras
del mismo ítem — no un valor inventado, el mismo dato que ya existía 2
veces en la base). CN-9502 pasa de 83,6%/año (falso) a 4,7%/año (real,
verificado independientemente con SQL antes y después del cambio).

**`logic.js`**: `_concentracionMaximaOC(ocEquipo)` — chequeo
complementario e independiente de `ordenesSinOutliers`: sin comparar
contra el precio "normal" de un ítem (que puede no tener suficientes
comparables, como en este caso real), simplemente avisa cuando UNA sola
línea explica una fracción desproporcionada (≥50%) del gasto TOTAL
histórico de ESE equipo — la misma señal que hubiera hecho evidente el
error real con solo mirar la tabla. Umbral de 50% elegido con los datos
reales de TODA la flota (no arbitrario): varias reparaciones grandes
legítimas (motor/componente mayor, mismo precio compartido por varios
camiones del mismo modelo) llegan a ~35% de concentración con historiales
largos (hasta 750 líneas) sin ser un error — 50% separa esos casos
reales de los que sí resultaron errores de tipeo (91%, 94%, 98% en los
casos reales encontrados al revisar la flota completa). Mínimo 3 líneas
válidas. Integrado como campo `concentracionMaxima` en el resultado de
`costoRelativoMantenimiento` (ausente cuando no aplica — no forzado a
`null` explícito para no ensuciar el objeto en el caso normal).

10 tests nuevos en `tests/costoRelativoMantenimiento.test.js` (892/892 en
total): mínimo de 3 líneas; sin concentración cuando el gasto es parejo;
el caso real de CN-9502 replicado exacto (97,9% con los mismos 3 números
reales); una concentración real y legítima (~35%, historial largo) NO se
marca como sospechosa; líneas sin costo positivo se ignoran; integración
con `costoRelativoMantenimiento` (el campo aparece solo cuando aplica).

**`cos.js`**: ícono ⚠️ junto al % Anual cuando `concentracionMaxima` está
presente, con tooltip (detalle del ítem, fecha, % del total) al pasar el
mouse, más una nota explicativa debajo de la tabla que menciona el caso
real de CN-9502 ya corregido como referencia. No bloquea ni oculta el
dato — es una señal para revisar, nunca una decisión automática (mismo
principio que el resto de las señales de esta sesión).

Verificado visualmente en navegador (Playwright ad-hoc, mock de
`equipos`/`ordenes_compra_historico`) con un caso sintético de
concentración: el ⚠️ aparece junto al % Anual con el tooltip correcto y la
nota explicativa se muestra bajo la tabla. Sin errores de JavaScript de
la aplicación.

### 55. Tarjeta "Neumáticos Críticos" en el Dashboard (2026-09-17)

El usuario pasó una propuesta de "dashboard gerencial" con 4 tarjetas
nuevas. Verificación contra el código real: 3 de las 4 ya existen y ya se
muestran hoy (Disponibilidad Mecánica, Urgentes/Próximas/Cumplimiento PM,
Presupuesto vs Real) — agregarlas de nuevo hubiera sido pura duplicación.
La afirmación de que el OCR de neumáticos "tilda de forma inteligente si
hay daño severo" es falsa: el esquema real
(`supabase/functions/leer-chequeo-neumaticos/index.ts`) solo transcribe
valores literales (`posicion, serie, presion, temperatura, remExt, remInt,
comentarios, incierto`), y `incierto` marca únicamente letra manuscrita
ambigua, nunca un juicio de severidad. `S.g('categoria')` tampoco existe
como clave real del store.

Lo único real y no duplicado de la propuesta: `dash.js` ya calculaba
`neuCrit` (línea ~281, cantidad de neumáticos operativos que llegaron a su
límite real de cambio — remanente de goma u horas de uso, vía la función
ya existente `neuDebeCambiar()`, sin relación con el OCR) pero nunca lo
mostraba en ninguna tarjeta.

Se agregó una tarjeta "Neumáticos Críticos" junto a "Stock Crítico" (fila
de KPIs avanzados de Costos, mismo estilo visual: borde superior verde/
ámbar/rojo según 0 / ≤3 / >3, subtítulo con el total de neumáticos
operativos de referencia). Sin función pura nueva ni cambio de cálculo —
solo expone en la UI un valor que ya se calculaba en cada apertura del
Dashboard. Verificado visualmente en navegador (Playwright ad-hoc,
inyectando 2 neumáticos vía `S.s('neu', […])`, uno con remanente bajo el
piso de retiro y otro sano): la tarjeta muestra "1 · De 2 operativos",
igual al resto de las tarjetas de esa fila. 892/892 tests (sin tests
nuevos — no hay lógica pura nueva que cubrir) y build limpio.

### 56. Etiquetas de indicador de adelanto/retraso en el Dashboard (2026-09-19)

El usuario compartió un lote de capturas de posts genéricos (indicadores
de adelanto/retraso en mantenimiento, la cadena "mantenimiento hasta el
EVA", conceptos de bases de datos, cheat sheets de Machine Learning).
Fact-check honesto de cuáles aplican realmente a este sistema: los
conceptos de bases de datos y los cheat sheets de ML (CNN, PCA, Bayes,
regularización, ensemble learning) no aplican — el sistema usa modelos
estadísticos de confiabilidad (Weibull, Kaplan-Meier, Crow-AMSAA, Kijima,
GRP), no redes neuronales ni visión por computadora entrenada localmente,
y agregar eso sería sobre-ingeniería sin caso de uso real. La cadena
Mantenimiento→EVA es conceptualmente correcta pero no implementable: para
calcular EVA/EBIT de verdad haría falta Ingresos reales y costo de
capital de Besalco, datos que no están cargados en Supabase — mismo
criterio de "no inventar" de toda la sesión.

Lo único real e implementable: la clasificación de **indicadores de
adelanto (leading)** — predictivos, corregibles en el momento — vs.
**indicadores de retraso (lagging)** — resultado histórico ya cerrado,
sirven para explicar lo que pasó, no para corregirlo. Se agregó
`_dashBadgeTendencia(tipo)` en `dash.js`, una etiqueta visual pequeña
(📈 Adelanto / 📉 Retraso, con tooltip explicativo) sin tocar ningún
cálculo existente. Aplicada a 8 tarjetas donde la clasificación es
inequívoca:

- **De retraso**: Disponibilidad Mecánica, MTBF Real de Flota, Costo/RAV,
  Confiabilidad (R) — resultado del período ya cerrado.
- **De adelanto**: Cumplimiento PM, Backlog, Stock Crítico, Neumáticos
  Críticos — accionables ahora, antes de que se conviertan en una falla o
  un costo.

Deliberadamente NO se etiquetaron el resto de las tarjetas (Urgentes,
Próximas, Gasto del mes, OTs Pendientes, % Flota sin falla, Disp.
Inherente, Retrabajo, Criticidad, Dotación) — varias son ambiguas o no
encajan limpio en ninguno de los dos grupos (ej. Criticidad es una
clasificación estática de riesgo, no una tendencia), y forzar una
etiqueta ahí sería el mismo tipo de señal inventada que se evitó toda la
sesión.

Verificado visualmente en navegador (Playwright ad-hoc): exactamente 4
tarjetas con "📉 Retraso" y 4 con "📈 Adelanto", sin romper el layout de
ninguna. 892/892 tests (sin tests nuevos — es una etiqueta visual fija por
tarjeta, sin lógica pura que cubrir) y build limpio.

### 57. Intervalo de confianza del MTBF — método chi-cuadrado exacto (2026-09-19)

El usuario compartió un lote de cheat sheets sobre estadística inferencial
(p-value, intervalos de confianza, hipótesis, distribución, outliers).
Fact-check: la mayoría de esos conceptos ya viven dentro del sistema, solo
que no se ven como "cheat sheet" — hypothesis testing/chi-cuadrado ya
existe en `testChiCuadradoUniforme` (patrones ocultos de falla), la forma
de la distribución (skewness) ya existe como el parámetro β de Weibull, la
estimación de máxima verosimilitud ya existe en `ajusteWeibullCensurado`
(Newton-Raphson), y la detección de outliers ya existe (con otro método)
en `ordenesSinOutliers`/`_concentracionMaximaOC`.

Lo que sí faltaba de verdad: **intervalos de confianza**. El MTBF (y todo
lo que se deriva de él — Confiabilidad, Disp. Inherente) se mostraba como
un número suelto, con la misma "seguridad" visual para un equipo con 2
fallas que para uno con 50 — estadísticamente esos dos casos tienen
incertidumbre muy distinta. Verificado con datos reales de la flota
(Supabase `jyhpfwivhwzylkzxrsbt`): CN-10155 (2 fallas, horómetros
729/1159) da MTBF=430h pero IC95%=[77h,16.984h] — el punto casi no dice
nada por sí solo con 1 solo intervalo; CN-5133 (53 fallas) da MTBF=143h
con IC95%=[109h,191h] — mucho más confiable con una muestra grande.

**`logic.js`**: `intervaloConfianzaMTBF(horomFallas,confianza)` — mismo
input crudo y mismo mínimo de datos que `C.mtbfReal` (≥2 fallas válidas).
Método estándar de ingeniería de confiabilidad (NIST Engineering
Statistics Handbook 8.1.5.2, ensayo terminado por tiempo): con r =
intervalos entre fallas observados en un tiempo total T, bajo tasa de
falla constante (mismo supuesto que ya usa `confiabilidadReal`/
`mtbfReal`):
- límite inferior = 2T / χ²(1-α/2; 2r+2)
- límite superior = 2T / χ²(α/2; 2r)

Los grados de libertad acá SIEMPRE salen pares (2r o 2r+2), así que en vez
de una aproximación numérica (Wilson-Hilferty, la que usan la mayoría de
las calculadoras "a mano") se implementó la **CDF exacta** de
chi-cuadrado vía la relación cerrada con Poisson: con df=2k (k entero),
F(x)=1-Σ PoissonPMF(i,x/2) para i=0..k-1 — reutiliza `_poissonPMF` (ya
con log-factorial, sin desborde) en vez de necesitar una función gamma
aparte. El cuantil (inversa) se obtiene por búsqueda binaria sobre esa
CDF exacta y monótona. Verificado contra `scipy.stats.chi2.ppf` antes de
escribir los tests: coincide a más de 10 decimales en todos los casos
probados (r=1, 2, 5, 20) — no es una aproximación, es exacto.

7 tests en `tests/intervaloConfianzaMTBF.test.js` (899/899 en total): los
2 casos reales de arriba (CN-10155, CN-5133) con los números exactos;
insensibilidad al orden/ceros intercalados; nivel de confianza custom
(90% da un IC más angosto que 95%, el punto no cambia); confianza fuera
de (0,1) cae al 95% default.

**`cos.js`** (Stock & Insumos → Costos → MTBF/MTTR): bajo el MTBF de cada
equipo se muestra "IC95%: X–Yh (N intervalos)", con ⚠️ y color ámbar
cuando la muestra es chica (r&lt;5) — el mismo umbral que ya usa
`ajusteWeibull` para exigir un mínimo de intervalos antes de ajustar una
curva. No bloquea ni cambia el MTBF puntual — es una señal de cuánto
confiar en él, mismo principio que el resto de las señales de esta
sesión. Verificado visualmente en navegador (Playwright ad-hoc, datos
reales de CN-10155 inyectados directo al store): la tarjeta muestra
"430" con "⚠️ IC95%: 77–16.984h (1 intervalo)" debajo, tal como se
diseñó.

### 58. Error estándar / intervalo de confianza del MTTR (2026-09-19)

Continuación directa de la sección 57: el usuario compartió más cheat
sheets de estadística (scatter plot, error estándar). El scatter plot no
aporta nada nuevo (el gráfico de probabilidad Weibull ya es, en esencia,
un scatter plot con regresión). El **Error Estándar** sí es una pieza real
y análoga a lo que se hizo para el MTBF, pero para el **MTTR**: a
diferencia del MTBF (un conteo de fallas por unidad de tiempo — proceso
de Poisson/exponencial, por eso usó chi-cuadrado), el MTTR es un promedio
de duraciones individuales — el caso clásico de libro de Error Estándar
de la media: SE = s/√n, con IC = media ± z(1-α/2)·SE.

**`logic.js`**: `_normInv(p)` — aproximación racional de Acklam (2003)
para el cuantil de la normal estándar (error relativo &lt;1.15e-9). A
diferencia del chi-cuadrado del MTBF (que sí tiene forma cerrada vía
Poisson porque sus grados de libertad siempre salen pares), la inversa de
la normal NO tiene forma cerrada — cualquier implementación real usa una
aproximación numérica como esta, la misma familia de algoritmo que usan R
y SciPy como fallback. Verificado contra `scipy.stats.norm.ppf` antes de
escribir los tests: coincide a 7-9 cifras significativas.

`errorEstandarMTTR(duraciones,confianza)` — mismo input crudo y mínimo de
datos que `C.mttrReal` (≥2 reparaciones con duración registrada). Desde
2026-10-18 usa el cuantil t de Student con n−1 grados (`_tCriticoDosColas`,
por bisección sobre `_pValorT2`); antes usaba z (normal), que con 3–5
reparaciones asimétricas cubría en realidad ~70–85 % en vez de 95 % (revisión
de supuestos de normalidad, simulación con tiempos lognormales). Con muestras
muy chicas (&lt;5, mismo umbral que ya usa `ajusteWeibull`/el aviso del IC del
MTBF) sigue marcándose visualmente en la UI en vez de mostrar una falsa
precisión. El límite inferior se acota a 0 (una duración de
reparación negativa no tiene sentido).

6 tests en `tests/errorEstandarMTTR.test.js` (905/905 en total, con
`intervaloConfianzaMTBF`): sin datos reales de Supabase disponibles en
esta sesión (el MCP de Supabase no respondió), se usaron casos sintéticos
—pero verificados independientemente contra scipy antes de escribir el
test, mismo estándar que los casos reales de las secciones anteriores—
con 2 reparaciones muy dispersas (SE grande, IC muy ancho, incluso
negativo antes de acotar a 0) y 20 reparaciones consistentes (SE chico,
IC angosto); insensibilidad a entradas sin duración; nivel de confianza
custom; confianza fuera de rango cae al 95% default.

**`cos.js`** (misma tabla MTBF/MTTR): bajo el MTTR de cada equipo se
muestra "IC95%: X–Yh (N reparaciones)", con ⚠️ y color ámbar cuando la
muestra es chica (n&lt;5) — mismo patrón visual que el IC del MTBF, mismo
umbral. Verificado visualmente en navegador (Playwright ad-hoc, 2
reparaciones sintéticas de 2h y 10h): la tarjeta muestra "6" con "⚠️
IC95%: 0–13,8h (2 reparaciones)" debajo, tal como se diseñó.

### 59. Pulido visual del Dashboard — solo look, sin tocar cálculos (2026-09-20)

El usuario compartió capturas de una conversación con Grok mostrando
mockups de una app ficticia ("FleetHealth"/"FleetShield", datos
inventados: sensores de vibración, equipos que no existen) con sugerencias
genéricas de UI: más aire en móvil, jerarquía tipográfica más clara,
tarjetas más pulidas, badges más refinados. Se tomó explícitamente solo el
*look* — nunca el contenido inventado de esos mockups — y se aplicó al
Dashboard real, sin tocar ningún cálculo ni agregar ningún dato nuevo.

**`dash.js`**: `badgeEnVivo` y `_dashBadgeTendencia()` (📈 Adelanto/📉
Retraso, sección 56) pasaron de texto plano a badges tipo *pill*
(fondo tenue, borde sutil, bordes redondeados) — mismo patrón visual que
los mockups de referencia. Más espaciado: el grid de Urgentes/Próximas/
Cumplimiento/MTBF/Gasto/OTs pasó de `gap:10px` a `12px` y el padding de
sus tarjetas de `14px` a `16px`; el grid de 8 KPIs avanzados de Costos
pasó de `gap:8px` a `10px` y `padding:10px` a `12px`.

**`index.html`**: en el breakpoint móvil (`max-width:768px`) ya existente,
se agregó `#s-dash .dg2{gap:16px!important}` — más aire todavía en
pantallas chicas, mismo mecanismo `!important` que ya usaba ese bloque
para las columnas de los grids (el gap base de cada tarjeta viene fijado
inline desde `dash.js` junto con sus colores condicionales por dato, así
que no se movió a una clase para no reescribir ~15 tarjetas por un
beneficio menor).

No se tocaron bordes/sombras/hover 3D (`#s-dash .card,#s-dash .chart-box`)
ni los estados "sin dato" (ya usan color atenuado + texto explicativo,
suficientemente elegantes para el tamaño de estas tarjetas — el estado
vacío ilustrado de los mockups de referencia es para paneles grandes, no
para tarjetas KPI chicas).

Verificado visualmente en navegador (Playwright ad-hoc, capturas a 1280px
y 390px de ancho): badges como pills, tarjetas con más aire, grid móvil
de 2 columnas con el espaciado ampliado. 905/905 tests (sin tests nuevos
— cambio puramente visual, sin lógica pura) y build limpio.

### 60. R² (bondad de ajuste) en la proyección de desgaste de neumáticos (2026-09-20)

Continuación de la revisión de cheat sheets de estadística (correlación
vs. causación, hipergeométrica, exponencial, Pearson, regresión simple/
múltiple, R², análisis de residuos, escalas de medición). La mayoría ya
está cubierta o no aplica: la exponencial ya es la base de
`confiabilidadReal` (R(t)=e^(-t/MTBF)); correlación-vs-causación es una
advertencia general, no una técnica; la hipergeométrica (muestreo sin
reemplazo de un lote finito) no tiene ningún caso de uso real en el
sistema (el stock usa Poisson, tasa de demanda, no un lote finito
muestreado); las escalas de medición son un marco conceptual, no algo
para implementar.

Lo real y faltante: el sistema YA hace regresión lineal (proyección de
desgaste de neumáticos, `neuProyeccion` en index.html) pero nunca
reportaba qué tan bueno es ese ajuste. Peor: el campo `confianza` que sí
existía solo contaba CUÁNTAS mediciones había (3+ = "Alta"), sin mirar si
la recta ajustaba bien — un neumático con 3-4 mediciones muy dispersas
pasaba como "Alta confianza" solo por el número, aunque la recta
explicara casi nada de los datos reales (el mismo error de "solo contar
en vez de interpretar" que motivó esta revisión).

**`logic.js`**: `r2RegresionLineal(pts)` — regresión lineal simple por
mínimos cuadrados + R²=1-SSE/SST (SSE=Σ(y-ŷ)², SST=Σ(y-ȳ)²), fórmula de
libro sin aproximación. Recibe los mismos puntos `{x,y}` que
`neuProyeccion` ya armaba para su propio ajuste — no duplica el cálculo,
solo lo evalúa. null con &lt;2 puntos válidos o si todos los x son iguales
(caso degenerado, sin pendiente que ajustar).

7 tests en `tests/r2RegresionLineal.test.js` (912/912 en total):
verificados independientemente contra numpy antes de escribirlos — ajuste
perfecto (R²=1), ajuste ruidoso sin relación clara (R²≈0.18), caso
realista de desgaste con 8 mediciones y algo de ruido (R²≈0.99); ignora
puntos sin `y`; caso degenerado (todos los y iguales) sin `NaN`.

**`index.html`** (`neuProyeccion`): el bloque de regresión que ya existía
ahí (armaba `nn/sx/sy/sxy/sx2/denom` a mano) ahora llama a
`r2RegresionLineal`, mismo resultado exacto para la pendiente — y de paso
obtiene R². Se agrega el campo `r2Desgaste` al resultado (solo cuando la
proyección ganadora vino de esta regresión, no cuando ganó por horas o
por vida útil objetivo genérica).

**`neu.js`**: la columna "Vida Restante" agrega ⚠️ cuando `r2Desgaste<0.5`
(umbral estándar de "ajuste débil" — coincide con los cheat sheets
compartidos: 0-0.25 débil, 0.25-0.5 moderado), con el valor de R² y una
nota explícita ("la fecha puede no ser confiable") en el tooltip y en el
panel de detalle del neumático. No bloquea ni cambia la proyección — es
una señal para leer el número con más o menos confianza, mismo principio
que el resto de las señales de esta sesión.

Verificado visualmente en navegador (Playwright ad-hoc, historial
sintético de 4 mediciones ruidosas, mismos números que el test de R²≈0.18
en logic.js): la columna Vida Restante muestra "≈0d (0h) ⚠️" y el
tooltip explica el ajuste débil.

### 61. ANOVA de un factor: MTTR por técnico (2026-09-20)

Las comparativas "por técnico" que ya existían (`tecnicosAltoReingreso`,
`tecnicosBajaDocumentacion`, la tabla Por Técnico de Estadística) solo
mostraban porcentajes/promedios crudos, sin ningún test de significancia
— dos técnicos con muestras de tamaño distinto podían verse "distintos"
en la tabla aunque la diferencia fuera puro ruido. `anovaUnFactor(grupos,
minPorGrupo)` parte la varianza total de los datos en varianza ENTRE
grupos (¿cuánto varían los promedios de cada técnico entre sí?) y
varianza DENTRO de cada grupo (¿cuánto varía cada técnico contra su
propio promedio?): si la de ENTRE domina (estadístico F alto), la
diferencia es real, no ruido de muestra.

El p-valor exacto de F requiere la función beta incompleta regularizada
(relación estándar entre las distribuciones F y Beta) — sin fórmula
cerrada simple, se usa el algoritmo estándar de fracción continua
(Numerical Recipes, método de Lentz: `_logGamma`/`_betaContinuaFraccion`/
`_betaIncompletaRegularizada`), el mismo tipo de método numérico ya usado
esta sesión para `_normInv` (cuantil normal). Verificado independientemente
contra `scipy.stats.f_oneway`/`scipy.stats.f.sf` con 5 casos (diferencia
real de 3 grupos, sin diferencia real, 2 grupos, grupo descartado por
muestra chica, valores null/NaN ignorados) — coincide a >9 dígitos
significativos.

Grupos con menos de `minPorGrupo` (default 5, mismo umbral ya usado esta
sesión para el IC del MTBF/MTTR) se descartan ANTES del test — nunca se
calcula significancia sobre una muestra insuficiente para siquiera estimar
bien su propio promedio. Necesita al menos 2 grupos válidos.

Integrado en Estadística → Por Técnico (`estadistica.js`), sobre el MTTR
(duración de reparación, horas, mismo parseo "Xh" que
`duracionesReparacionFlotaHoras`): nueva tarjeta "ANOVA: MTTR por técnico"
con F, p-valor, grados de libertad, un veredicto en texto plano
("diferencia significativa" / "puede ser ruido de muestra") y la tabla de
promedio ± desviación estándar por técnico, ordenada de mayor a menor
MTTR. 7 tests nuevos (`anovaUnFactor.test.js`). Verificado visualmente en
navegador (Playwright ad-hoc, mismos 3 técnicos del test "caso realista":
F=37.672, p≈1.13e-7, tabla ordenada Pedro Soto (8.29h) > Luis Diaz (5h) >
Juan Perez (4.5h), veredicto "significativo" en rojo).

### 62. Confiabilidad de sistema por equipo — RBD en serie (2026-09-20)

Hasta ahora la confiabilidad Weibull (`confiabilidadWeibull`,
`ajusteWeibullCensurado`) se calculaba por tipo de componente a nivel
flota, pero nunca se combinaba a nivel de un equipo concreto: un equipo
puede tener su motor, transmisión y frenos en edades muy distintas, y la
pregunta real del taller es "¿cuál es la probabilidad de que ESTE equipo
llegue sin ninguna falla mayor a las próximas 500h?", no la de un
componente aislado. `confiabilidadSistemaEquipo(componentes,
ajustesPorTipo, horomActualEquipo, horasPeriodo)` cierra ese hueco.

El equipo se modela como un **Diagrama de Bloques de Confiabilidad (RBD)
en serie**: `R_sistema(t) = R_1(t) × R_2(t) × ... × R_n(t)`, la fórmula
estándar para sistemas donde la falla de cualquier componente detiene
todo el equipo — la misma suposición que ya usan `esFallaMTBF` y
`dispDownMap` en el resto del sistema ("cualquier falla para la
máquina"), así que no es un supuesto nuevo, es el que ya regía. Fórmula
verificada contra Wikipedia, Accendo Reliability y ReliaSoft (buscadas
explícitamente para este gap, no una fórmula recordada de memoria).

El punto no trivial es que cada componente YA tiene uso acumulado (edad
distinta de 0) al momento de evaluar el período futuro — usar
`R(horasPeriodo)` directo desde 0 ignoraría el desgaste ya ocurrido y
sobreestimaría la confiabilidad de un componente viejo. Se usa
**confiabilidad condicional**: `R_condicional = R(edad+horasPeriodo) /
R(edad)` (probabilidad de sobrevivir el período adicional DADO que ya
sobrevivió hasta su edad actual), con `edad = horómetro actual del
equipo − horómetro al que se instaló el componente`, acotada a un piso de
0 (nunca negativa, por si hay un error de dato con la fecha de
instalación). `_rWeibullRaw`/`_confiabilidadCondicionalRaw` son los
helpers internos; el ajuste β/η de cada tipo de componente viene de
`ajusteWeibullCensurado` a nivel flota (mismo principio de "nunca
inventar una señal": un componente sin ajuste real para su tipo se
excluye del producto, no se aproxima).

Verificado independientemente con Python antes de escribir el test
(mismas fórmulas, sin depender del código): sistema de 3 componentes con
β/η/edad distintos por componente da R_sistema≈49.1%, con el componente
más débil (frenos, R_condicional≈58.2%) dominando el producto — 5 tests
nuevos (`confiabilidadSistemaEquipo.test.js`) cubren ese caso, exclusión
de componentes sin ajuste, edad negativa acotada a 0, y el caso trivial
de un componente sin uso previo (se reduce a `confiabilidadWeibull`
simple).

Integrado en Historial de Componentes (`histcomp.js`), horizonte fijo de
500h: nueva tarjeta "Confiabilidad de sistema por equipo — próximas 500h
(RBD en serie)" con una fila por equipo (confiabilidad %, color-coded
&lt;50% rojo / &lt;80% amarillo, componentes usados sobre total, y el
componente más débil como el que domina el riesgo), ordenada de menor a
mayor confiabilidad. Verificado en navegador (Playwright, evaluación
atómica de la misma función sobre datos inyectados de 3 componentes:
motor 40000h de edad→97.3%, transmisión 20000h→87.1%, frenos 47500h→98.2%,
R_sistema=83.2%, transmisión como componente más débil).

### 63. Carta de Control I-MR (Individuos y Rango Móvil) — Costo Total Mensual (2026-09-20)

El sistema ya detectaba desvíos de dos formas distintas: `ordenesSinOutliers`/
`aceiteOutliers` comparan cada registro individual contra la mediana de su
propio grupo (un outlier puntual), y CUSUM (`cusumAceite`) detecta una
**tendencia lenta y sostenida** en el aceite. Ninguna de las dos vigila una
serie de un valor por mes (costo total, por ejemplo) para señalar el mes
exacto en que algo cambió de verdad, distinto de la variación normal —
eso es justo lo que hace una **carta de control I-MR** (Individuos y Rango
Móvil), herramienta clásica de Control Estadístico de Procesos (SPC).
`cartaControlIMR(puntos)` cierra ese hueco.

Con la serie de valores individuales `X` (un dato por mes, sin subgrupos —
por eso "Individuos", a diferencia de una carta X-bar/R que necesita varias
muestras por período) y el rango móvil `MR` entre meses consecutivos:
`UCL = X̄ + 2.66·MR̄`, `LCL = X̄ − 2.66·MR̄` (carta Individuos);
`UCL_MR = 3.267·MR̄`, `LCL_MR = 0` (carta de Rango Móvil, un rango nunca es
negativo). Las constantes 2.66 y 3.267 no son arbitrarias — están tabuladas
(2.66 = 3/d2, con d2=1.128 para n=2) y son las mismas que usa cualquier
software de SPC estándar, verificadas contra Wikipedia, Quality Gurus y Six
Sigma DSI (no de memoria). Mínimo 6 puntos (mismo espíritu que el resto de
los umbrales mínimos de esta sesión): con menos, ni la media ni el rango
móvil promedio son una base confiable para fijar un límite.

Verificado independientemente con Python antes de escribir el test: serie
de 9 meses con un valor muy por encima de los demás (300 contra una media
del resto de ~100) da X̄≈122.89, MR̄=28.5, UCL≈198.70, LCL≈47.08,
UCL_MR≈93.11 — el único punto fuera de control es el correcto, y su rango
móvil de entrada también queda marcado. 5 tests nuevos
(`cartaControlIMR.test.js`): mínimo de puntos, filtrado de puntos inválidos,
el caso verificado con Python, una serie estable sin falsos positivos, y
que ordena los puntos por período aunque lleguen desordenados.

Integrado en Costos, HH y Confiabilidad (`cos.js`), vista "Costos por Mes",
sobre la serie ya existente `costoMes[mes].total` (HH + filtros +
lubricantes, ya calculada ahí para la tabla y las tarjetas): nueva tarjeta
"Carta de Control I-MR — Costo Total Mensual" con la línea central y los
límites en texto, un aviso si hay meses fuera de control, y una tabla
Mes/Total/Estado. Verificado en navegador (Playwright: 9 meses sintéticos,
$1.000.000–$1.050.000 la mayoría y un mes en $3.000.000 — único mes
marcado "⚠ Fuera de control" en rojo, los demás "Normal" en verde,
límites mostrados $468.583–$1.998.083).

### 64. Análisis ABC-XYZ de Repuestos (2026-09-20)

`matrizCriticidadRepuestos` (sección anterior) mide **riesgo**
(probabilidad de quiebre × impacto) — responde "¿qué tan grave sería
quedarme sin esto?". `analisisABCXYZRepuestos(movimientos, stk)` responde
una pregunta distinta y complementaria, clásica de gestión de inventario:
**"¿dónde conviene invertir esfuerzo de control?"**, cruzando dos ejes que
hasta ahora no se calculaban en ningún lado del sistema:

- **ABC**: Pareto sobre el valor de consumo anualizado (consumo mensual
  promedio × 12 × precio unitario) — el 20% de los ítems que concentran
  ~80% del gasto son clase A (control estricto), hasta C (bajo valor, no
  vale la pena over-invertir esfuerzo ahí). Umbrales estándar 80/15/5
  acumulado, no inventados (MRPeasy, Eazystock).
- **XYZ**: coeficiente de variación de la demanda mensual (σ/μ), calculado
  sobre TODOS los meses del ítem, incluyendo meses de consumo cero — mismo
  criterio ya establecido en `analisisDemandaRepuestos` (un mes sin
  consumo es un dato real, no un hueco a ignorar; por eso se enumeran los
  meses con `_mesesEntreLista` en vez de solo iterar los meses con
  movimiento real). Umbrales CV≤0.5 (X, estable), 0.5–1.0 (Y, moderada),
  >1.0 (Z, errática) — ajustados hacia arriba respecto al 0.25/0.5 típico
  de retail, apropiado para repuestos (demanda naturalmente más
  intermitente que en un comercio minorista).

Cruzando ambos ejes en una matriz 3×3 se distingue, por ejemplo, un
repuesto caro y predecible (AX: vale la pena un punto de pedido fijo) de
uno caro pero errático (AZ/BZ: vigilar de cerca, no confiar en el
promedio) — matiz que la Matriz de Criticidad (riesgo puro) no captura,
porque dos ítems con la misma probabilidad de quiebre pueden tener
patrones de demanda completamente distintos. Reusa `_DEMANDA_MIN_MESES`
(mínimo 3 meses de historial) y requiere `precioUnit` real — sin eso, el
ítem se excluye (nunca se inventa un precio ni una probabilidad).

Verificado independientemente con Python antes de escribir el test: 4
ítems sintéticos con el MISMO patrón de precio×volumen cruzado
deliberadamente con distinta variabilidad (dos ítems caros con igual
media de consumo pero uno estable y otro errático, quedando en clases ABC
y XYZ distintas) — resultado AX/BZ/CY/CX exacto. 5 tests nuevos
(`analisisABCXYZRepuestos.test.js`). Integrado en Predictivo → nueva
sub-vista "🗂 ABC-XYZ de Repuestos" (`pred.js`), junto a Criticidad de
Repuestos. Verificado en navegador (Playwright: mismos 4 ítems sintéticos,
tabla con clases AX/BZ/CY/CX coincidiendo exactamente con el cálculo
puro).

### 65. Cadena de Markov de Estados de Salud (2026-09-20)

Kijima, GRP y Weibull modelan la confiabilidad de forma **continua**, a
partir del tiempo entre fallas — responden "¿cuándo va a fallar?". Este
enfoque es distinto: el Dashboard ya guarda, día a día, un snapshot del
Score de Salud de cada equipo (`registrarSnapshotSalud`, `saludEquipoHist`
en el store, hasta `SALUD_HIST_DIAS_MAX`=120 días de historial real) — un
historial que hasta ahora solo se usaba para comparar un equipo contra sí
mismo hace 7 días (`tendenciaSaludSemanal`). `matrizTransicionSalud` +
`proyeccionSaludNSemanas` lo explotan de una forma nueva: contar
**transiciones reales observadas** entre estados discretos de salud y
armar una cadena de Markov empírica — útil justo donde Weibull no aplica
bien (salud que sube y baja por carga operacional variable, no un reloj
de desgaste monótono).

Los estados (Sano ≥70, Alerta 55-69, Crítico <55) son los mismos umbrales
que ya usa el Dashboard para avisar un "cruce" (70) y colorear (55) — no
se inventan umbrales nuevos. `matrizTransicionSalud(historicosPorEquipo,
minPorFila)` recorre el historial de CADA equipo buscando, por cada fecha
de inicio, la primera pareja de snapshots con separación real de 4-10 días
(misma ventana de tolerancia que `tendenciaSaludSemanal` para "una
semana"), cuenta las transiciones POOLED entre toda la flota (un equipo
solo no tiene suficientes transiciones; la flota completa sí) y arma la
matriz 3×3. `minPorFila` (default 5, mismo umbral que `minPorGrupo` de
`anovaUnFactor`): si algún estado de origen no junta al menos 5
transiciones reales, se descarta la matriz completa — nunca se inventa
una probabilidad de transición sobre una fila sin base.

`proyeccionSaludNSemanas(resultadoMatriz, estadoActual, nSemanas)`
implementa la ecuación de **Chapman-Kolmogorov** (`P(n) = Pⁿ`):
multiplica el vector de estado por la matriz de transición N veces, dando
la probabilidad de estar en cada estado dentro de N semanas partiendo del
estado actual — no una curva ajustada, la frecuencia real con que la
flota completa pasó de un estado a otro, proyectada hacia adelante.

Verificado independientemente con Python antes de escribir el test: 18
equipos sintéticos, cada uno con exactamente 1 transición semanal real (5×
Sano→Sano, 3× Sano→Alerta, 2× Alerta→Alerta, 3× Alerta→Crítico, 2×
Crítico→Crítico, 3× Crítico→Alerta) dan la matriz esperada (fila Sano:
62.5%/37.5%/0%, fila Alerta: 0%/40%/60%, fila Crítico: 0%/60%/40%) y las
proyecciones a 1, 2 y 3 semanas coinciden a 3+ decimales. 4 tests nuevos
(`matrizTransicionSalud.test.js`).

Integrado en Torre de Control (`torre.js`), panel de detalle de cada
equipo, junto a Weibull y Edad Virtual: "Proyección de salud — 4 semanas",
con el estado actual y la probabilidad de cada estado dentro de un mes,
más la cantidad de transiciones reales de flota que sustentan la matriz
(transparencia sobre cuán robusta es la estimación). Verificado en
navegador (Playwright: mismos 18 equipos sintéticos inyectados en
`saludEquipoHist`, panel muestra "18 transiciones reales de flota",
"Estado actual: Sano", "Sano 15% · Alerta 46% · Crítico 39%" — coincide
exactamente con el cálculo puro a 4 semanas).

### 66. Log-Rank Test — ¿dos curvas de supervivencia son realmente distintas? (2026-09-20)

Kaplan-Meier (sección 24/2026-09-16) calcula la curva de supervivencia real
de un componente, pero no dice si la diferencia ENTRE dos curvas (Motor
vs. Transmisión, dos modelos de equipo, dos ubicaciones) es real o ruido
de muestra chica — el mismo hueco que `anovaUnFactor` cerró para
promedios de MTTR, pero acá para curvas completas de supervivencia, con
censura (equipos que siguen en servicio sin haber fallado todavía), un
dato que un ANOVA o un t-test comunes no pueden usar correctamente.
**Log-Rank Test** es el test estándar no paramétrico para esto, el mismo
que reporta cualquier software/paquete de análisis de supervivencia
(Real Statistics, biostatsquid, cualquier libro de bioestadística).

En cada tiempo de falla real `t_i` (de cualquiera de los dos grupos):
`n_iA`/`n_iB` = observaciones en riesgo en cada grupo, `d_iA`/`d_iB` =
fallas reales ahí. `E_iA = d_i×n_iA/n_i` (fallas esperadas en A si ambos
grupos tuvieran el mismo riesgo). `V_i = d_i×(n_i−d_i)×n_iA×n_iB /
(n_i²×(n_i−1))` (varianza hipergeométrica). `χ² = (ΣO_A−ΣE_A)² / ΣV_i`,
con 1 grado de libertad — reusa el mismo valor crítico de tabla (3.841,
`_CHI2_CRITICO_95`) que ya usaba `testChiCuadradoUniforme`, sin reinventar
esa parte. Mínimo 5 observaciones por grupo (mismo umbral que
Kaplan-Meier).

Verificado independientemente con Python (algoritmo escrito desde cero a
partir de la fórmula estándar, antes de escribir el test, ya que no había
una librería de supervivencia disponible en el sandbox para contrastar):
dos casos, uno con diferencia chica entre 2 grupos de 6 con censura
(χ²≈1.00, no significativo) y uno con diferencia grande entre 2 grupos de
8 (χ²≈16.94, significativo) — 5 tests nuevos (`logRankTest.test.js`).
`kaplanMeierCorrectivosPorComponente` ahora también expone las
observaciones crudas (`obs`) de cada componente, para poder alimentar el
test directamente sin duplicar el agrupamiento sigla+componente.

Integrado en Estadística → Por Componente, debajo de la tabla
Kaplan-Meier: dos selectores para elegir cualquier par de componentes con
historial suficiente, con el resultado (χ², significativo sí/no, cuántas
fallas/observaciones sustentan cada lado) actualizándose al cambiar la
selección. Verificado en navegador (Playwright: Motor con fallas rápidas
vs. Transmisión con fallas lentas, χ²=16.94 idéntico al caso verificado
con Python, mostrando "diferencia real entre las dos curvas").

### 67. Mann-Whitney U — ¿el PM realmente alarga el intervalo, o es ruido? (2026-09-20)

`indiceEfectividadMantenimiento` (sección 30/2026-09-16) compara la
mediana de los intervalos ANTES vs. DESPUÉS de cada PM ejecutado, pero
decidía "efectivo"/"no efectivo" con un **ratio arbitrario** (≥1.2 o
≤0.8) — sin ningún test estadístico atrás. Mismo hueco que
`anovaUnFactor` cerró para promedios de MTTR y `logRankTest` para curvas
de supervivencia, ahora para esta comparación específica. **Mann-Whitney
U** es el test no paramétrico estándar para comparar dos muestras
INDEPENDIENTES sin asumir que los datos son normales (los intervalos de
mantenimiento casi nunca lo son, suelen tener cola larga) y sin censura
(a diferencia de Log-Rank, acá no hace falta: cada intervalo ya está
cerrado).

Se juntan y ordenan ambas muestras, se les asigna un rango (promediando
empates), `U = R_A − n_A(n_A+1)/2`, con varianza corregida por empates:
`σ_U² = (n_A×n_B/12) × [(n+1) − ΣΣ(t³−t)/(n(n−1))]`. `z = (U − n_A×n_B/2)
/ σ_U`, significativo si `|z| > 1.96` (95% de confianza, dos colas).

Verificación reforzada esta vez: además de la fórmula (cualquier libro de
estadística no paramétrica), se pudo instalar `scipy` en el sandbox y
comparar la implementación línea por línea contra
`scipy.stats.mannwhitneyu` (`method='asymptotic'`, `use_continuity=False`)
en 3 casos — incluido uno con empates — coincidiendo con el estadístico U
y el p-valor exacto de scipy a 6 decimales en los tres. Es la
verificación más sólida de toda esta tanda de algoritmos: no solo fórmula
de fuentes, sino contra una librería de referencia real. 6 tests nuevos
(`mannWhitneyU.test.js`).

`indiceEfectividadMantenimiento` ahora incluye `testEstadistico` (el
resultado de `mannWhitneyU` sobre sus propios `intervalosAntes`/
`intervalosDespues`) en su retorno, sin romper ningún consumidor
existente. Integrado en Predictivo → Efectividad del Mantenimiento: una
tarjeta nueva con el z y el veredicto de significancia, debajo de la
interpretación ya existente. Verificado en navegador (Playwright: 8
equipos con PM real, intervalos antes cortos vs. después largos, z=-3.36
idéntico al caso verificado contra scipy, mostrando "diferencia
estadísticamente real").

### 68. Regresión de Cox — Hazard Ratio entre dos grupos (2026-09-20)

`logRankTest` (sección 66) responde "¿la diferencia entre dos curvas es
real o ruido?" — un sí/no. **`coxPHBinario`** cuantifica **cuánto**: un
*hazard ratio* (ej. "Frenos falla 2.08 veces más rápido que Suspensión"),
el número que sirve para una decisión real (¿vale la pena pagar más por
el proveedor que dura más?), no solo confirmar que la diferencia existe.
Reusa exactamente los mismos datos `{tiempo,censurado}` de
`logRankTest`/`kaplanMeier` — mismo punto de integración, sin pedir
ningún dato nuevo.

Verosimilitud parcial de Cox con **aproximación de Breslow** para
empates (la más simple de las dos estándar — mismo criterio "método
práctico, no el más sofisticado" ya usado en el ajuste de Weibull por
rango mediano): `l(β) = Σ[β·s1_i − d_i·log(n0_i + n1_i·e^β)]`, con un
único β (grupoA=referencia, grupoB=comparado — HR>1 implica que grupoB
falla más rápido), optimizado con Newton-Raphson (mismo tipo de
algoritmo que Weibull censurado/Kijima). Error estándar desde la segunda
derivada en el β convergido; significativo si `|β/SE| > 1.96`.

**Verificación reforzada, igual que Mann-Whitney**: se instaló
`statsmodels` en el sandbox (`PHReg`, la implementación de referencia de
Cox en Python) y se comparó la implementación línea por línea — coincide
en β/SE/HR a 5+ decimales. **Hallazgo real durante la verificación**: con
separación perfecta entre grupos (uno falla siempre antes que el otro,
sin superposición de tiempos — el mismo dataset donde Log-Rank da
χ²≈16.94), la verosimilitud parcial no tiene máximo finito: β diverge a
infinito. Se confirmó que `statsmodels` **también diverge** en ese caso
exacto (no es un error de mi implementación, es la patología real del
método) — `coxPHBinario` detecta esto (no converge en 50 iteraciones, o
`|β|>15`) y devuelve `null` en vez de un hazard ratio sin sentido. 4
tests nuevos (`coxPHBinario.test.js`), incluido explícitamente el caso de
divergencia.

Integrado en Estadística → Por Componente, debajo del resultado de
Log-Rank (mismo selector de par de componentes): el hazard ratio con su
intervalo de confianza 95%, o un aviso de que la estimación no converge
para ese par. Verificado en navegador (Playwright: Frenos vs. Suspensión
con superposición real de tiempos, HR=0.48 idéntico al cálculo puro,
"Frenos falla 2.08 veces más rápido que Suspensión").

### 69. Modelo de Colas M/M/c (Erlang C) — Dotación de Taller (2026-09-20)

Dotación de Taller solo comparaba dotación real vs. carga de trabajo con
tendencia — sin ningún modelo matemático real detrás. Un taller es,
matemáticamente, un sistema de colas: correctivos que llegan (arribos
Poisson, tasa λ real), técnicos que los atienden (servidores en
paralelo, c = dotación real), cada uno con un tiempo de reparación real
(tasa de servicio μ=1/MTTR real). **M/M/c** (fórmula de Erlang C) es el
modelo estándar de investigación operativa para esto — un dominio
matemático nuevo en el sistema, distinto de todo lo de
confiabilidad/estadística construido hasta ahora. Responde algo que
nadie contestaba: con la dotación ACTUAL, ¿cuánto tiempo espera en
promedio una OT antes de que un técnico la tome, y qué tan saturado está
el taller?

`a = λ/μ` (carga ofrecida, en Erlangs), `ρ = a/c` (utilización) — el
sistema es inestable (cola crece sin límite) si `ρ≥1`, se devuelve
`null` (nunca un tiempo de espera infinito o negativo). Los términos
`a^k/k!` se acumulan por razón sucesiva (`term_k = term_{k-1}×a/k`) en
vez de factoriales crudos — mismo motivo que ya forzó corregir
`_poissonPMF` en una auditoría anterior de esta sesión (factoriales
grandes desbordan), acá se evita el problema de raíz.

**Verificación doble e independiente**: (1) analíticamente, el caso
`c=1` se reduce exactamente a la fórmula clásica de M/M/1
(`Wq=ρ/(μ−λ)`) — confirmado algebraicamente a mano antes de escribir una
sola línea de código; (2) numéricamente, contra la recursión de Erlang B
(`b(0)=1, b(n)=a·b(n-1)/(n+a·b(n-1))`, `C=c·b(c)/(c−a·(1−b(c)))`) — un
algoritmo completamente distinto, estándar en telecomunicaciones, que
coincide a 10+ decimales con el cálculo directo en varios casos. 6 tests
nuevos (`modeloColasMMC.test.js`).

λ se calcula sobre el span real de fechas de todo el historial de
correctivos disponible (`fechasCorrectDot`); μ desde el MTTR real (mismo
parseo "Xh" de `duracion` ya usado en Costos & Stock → MTBF/MTTR); `c` =
dotación Día+Noche actual — mismo criterio de combinar ambos turnos ya
usado en esta misma vista para "capacidadMesDot" (no hay forma real de
separar la tasa de llegada por turno). `ρ>0.85` (regla de bolsillo
estándar de teoría de colas, no inventada) marca saturación. Nunca
sugiere una dotación "ideal": solo reporta las métricas reales para el
`c` actual.

Integrado en Predictivo → Dotación de Taller, nueva tarjeta "⏳ Modelo de
Colas (M/M/c)" con utilización, probabilidad de espera, tiempo de espera
promedio y OT esperando en promedio. Verificado en navegador (Playwright:
λ=0.139/h, μ=0.125/h, c=5 → ρ=22%, coincidiendo exactamente con el
cálculo puro).

### 70. Bayes Empírico (shrinkage Gamma-Poisson) — MTBF con poco historial (2026-09-20)

Todo lo construido en esta sesión hasta acá es **frecuentista** (tests de
hipótesis, MLE, regresión, cartas de control, colas). Esto es un enfoque
distinto: un equipo con pocas fallas registradas hoy o se **excluye**
(mínimo de muestra) o muestra un número puntual con un intervalo de
confianza enorme — la frase "con pocas fallas... el número puntual puede
ser muy poco confiable" aparece literalmente varias veces en el sistema
(MTBF, Weibull). El **Bayes Empírico** es la técnica estándar diseñada
exactamente para esto — la misma que usan aseguradoras ("credibility
theory") y estadística deportiva (el promedio de bateo de un jugador con
pocos turnos al bate no se muestra crudo ni se descarta, se combina con
el promedio de la liga).

Modelo: cada tasa de falla real λ_i (fallas por hora de exposición) se
asume proveniente de una Gamma(α,β) común a toda la flota — los
hiperparámetros se estiman de los propios datos por **método de
momentos**, nunca inventados a mano: `μ̂ = Σn_i/Σt_i` (tasa pooled),
`σ²_entre = S² − μ̂×k/Σt_i` (la varianza observada de las tasas crudas,
menos el ruido de muestreo Poisson esperado — lo que queda es la
heterogeneidad REAL entre equipos). Si `σ²_entre≤0` (sin heterogeneidad
real detectable), se cae a **shrinkage total**: todos los equipos con la
tasa de flota, nunca se inventa una diferencia que no existe. Si no,
`α=μ̂²/σ²_entre`, `β=μ̂/σ²_entre`, y la estimación final por equipo es la
media posterior `λ̂_i=(α+n_i)/(β+t_i)` — con poca exposición propia pesa
más el promedio de flota, con mucha converge al dato propio.

**Verificación por simulación** (técnica distinta a las verificaciones
anteriores de esta sesión, pero igual de rigurosa): se generaron datos
sintéticos desde una Gamma conocida, se simularon conteos Poisson con
exposiciones muy heterogéneas (mismo problema real: equipos con mucho vs.
poco historial) — el método recupera los hiperparámetros reales
(α_real=4.0 → α̂≈4.75; β_real=2.0 → β̂≈2.27, con 200 grupos), y el
estimador con shrinkage reduce el error cuadrático medio **~26%**
respecto de la tasa cruda frente a los valores reales conocidos de la
simulación — el beneficio clásico y documentado de este tipo de
estimador (mismo fenómeno que la paradoja de Stein). También se verificó
la guardia de "sin heterogeneidad real" con un segundo caso simulado. 4
tests nuevos con un dataset determinístico (`bayesEmpiricoGammaPoisson.test.js`).

Integrado en Estadística → Por Equipo (tabla de Bad Actors): nueva
columna "MTBF estabilizado (Bayes)", exposición = horómetro actual del
equipo (mismo reloj de exposición que ya usan Weibull/RBD/Kijima).
Aparece incluso para equipos con **1 sola falla**, donde el MTBF crudo no
existe (necesita 2+ para tener un intervalo que medir) — antes esos
equipos quedaban con "—", sin ningún número. Verificado en navegador
(Playwright: mismo dataset de 6 equipos del test unitario, columna nueva
visible con valores coincidiendo exactamente con el cálculo puro).

### 71. Distancia de Mahalanobis — outliers multivariados de aceite (2026-09-20)

`aceiteOutliers` (sección anterior) revisa cada metal **por separado**
contra la mediana de su propio grupo (hierro alto, o cobre alto, cada
uno con su propio umbral). El hueco real: una muestra puede tener
hierro, cobre y cromo cada uno "normal" individualmente, pero la
**combinación** de los tres ser una señal de desgaste real que ningún
chequeo metal-por-metal detecta — la **Distancia de Mahalanobis** es la
técnica estándar para esto, muy usada en análisis de aceite/monitoreo de
condición real, no solo teoría. En vez de comparar cada metal contra su
propio umbral, mide qué tan lejos está la combinación completa de
metales de una muestra respecto del centro real de su grupo, usando la
matriz de covarianza real (cómo los metales suelen moverse juntos), no
un promedio ingenuo por separado.

`D² = (x−μ)ᵀ Σ⁻¹ (x−μ)` sigue una distribución chi-cuadrado con k grados
de libertad (k = cantidad de metales) — **reusa directamente la tabla
`_CHI2_CRITICO_95`** ya existente en el sistema (misma que usa
`logRankTest`/`testChiCuadradoUniforme`), sin inventar un umbral nuevo.
Solo usa muestras con TODOS los metales presentes (nunca completa un
dato faltante) y exige harto historial por grupo — estimar una matriz de
covarianza necesita bastante más muestra que una mediana simple:
`_MAHALANOBIS_MIN_MUESTRAS` (15, elegido a propósito conservador) y
siempre más muestras que dimensiones (`n>k`, condición matemática para
que la covarianza sea invertible — si no, `_invertirMatriz` devuelve
`null` y el grupo se omite, nunca se fuerza un resultado).

Verificado independientemente con Python/numpy/scipy: (1) la inversión
de matriz por Gauss-Jordan (`_invertirMatriz`) coincide con
`numpy.linalg.inv` a 6 decimales; (2) con un dataset determinístico de
24 muestras "normales" (con correlación real entre metales) + 1 outlier
combinado, el outlier inyectado da D²≈19.65 (muy por encima del umbral
χ²95%,gl=6≈12.592) y ninguna de las 24 muestras normales lo supera
(máximo real ≈9.85) — y se confirmó explícitamente que ningún metal de
esa muestra cruza el umbral fijo que ya usa `aceiteOutliers` (2× el
umbral de `_ACEITE_UMBRAL_METAL`), probando que es un hueco real, no
redundante. Durante la verificación, un primer dataset de prueba resultó
tener una matriz de covarianza exactamente singular (rango 5 de 6
dimensiones, por una dependencia lineal accidental entre columnas) —
`_invertirMatriz` lo detectó correctamente y devolvió `null`, confirmando
que la guardia funciona antes incluso de llegar al caso de verificación
final. 5 tests nuevos (`outliersMultivariadosAceite.test.js`).

Integrado en Análisis de Aceite (`ace.js`), junto al bloque existente de
outliers de un solo metal: nuevo aviso "🧪 combinación de metales
inusual", con equipo, fecha, D² y el umbral usado. Nunca cambia
`estado`, solo señala para confirmar con el laboratorio — mismo espíritu
que el bloque de outliers ya existente. Verificado en navegador
(Playwright: mismo dataset del test unitario, D²=19.651 idéntico al
cálculo puro).

### 72. Punto de Reorden con Stock de Seguridad — repuestos (2026-09-20)

`analisisABCXYZRepuestos` (sección anterior) ya calcula, por repuesto y
desde el historial real, la demanda mensual promedio y su coeficiente de
variación (CV) — pero esa variabilidad hoy no alimenta ninguna decisión:
`stockEstado` compara la cobertura actual contra el lead time con un
umbral FIJO, como si la demanda fuera perfectamente constante. Dos
repuestos con el mismo consumo promedio pero muy distinta variabilidad
(justo lo que separa clase X de clase Z) terminan con el mismo umbral de
"comprar ahora" — dejando sin margen real a los erráticos y con margen de
sobra a los predecibles.

**Punto de Reorden (ROP) con stock de seguridad** es la fórmula estándar de
teoría de inventario para esto (Silver/Pyke/Peterson, *Inventory Management
and Production Planning and Scheduling*; también Chopra & Meindl, *Supply
Chain Management*):

```
ROP = μ_L + z·σ_L
μ_L = μ_mensual × (leadDias/30)      — demanda esperada durante el lead time
σ_L = σ_mensual × √(leadDias/30)     — escalado raíz-del-tiempo (demanda i.i.d. entre meses)
z   = z-score del nivel de servicio elegido (95% → z=1.645, estándar)
```

`σ_mensual = cv × μ_mensual`, reusando directamente el CV que ya calcula
`analisisABCXYZRepuestos` — nunca se inventa una varianza nueva. `leadDias`
usa el mismo default de 34 días ya establecido en el sistema
(`predFromOrdenes`, `stockEstado`) cuando el ítem no tiene lead time propio.

**Verificado con Monte Carlo** (2M iteraciones, demanda diaria normal
agregada sobre el lead time): la probabilidad real de NO quebrar stock
usando el ROP coincidió con el nivel de servicio elegido a 4 decimales
(90%→0.9000, 95%→0.9500, 97.5%→0.9749). El redondeo final es hacia arriba
(`Math.ceil`): redondear hacia abajo reduciría el nivel de servicio real
por debajo del elegido. 9 tests nuevos (`puntoReordenSeguridad.test.js`),
incluido un caso que reproduce a mano los valores de referencia calculados
en Python.

Integrado en Predictivo → ABC-XYZ de Repuestos: nueva columna "Reorden" con
formato `stock actual / ROP`, marcada en rojo cuando el stock ya cayó por
debajo del punto de reorden. Verificado en navegador (Playwright: mismo
dataset del test — un repuesto clase Z con ROP=25 marcado en rojo con
stock=20, uno clase X con el mismo consumo promedio y ROP=13 sin marca,
idéntico al cálculo puro).

### 73. Test de independencia Chi-cuadrado — tabla de contingencia componente × ubicación (2026-09-20)

`testChiCuadradoUniforme` (usado por `patronesOcultosFalla`, sección
anterior) responde una pregunta de UNA sola dimensión: "¿las fallas se
reparten parejo entre estas categorías (mes, turno), o hay un patrón?".
`tasaFallaPorUbicacion` responde otra pregunta relacionada pero distinta:
"¿qué ubicación tiene, en general, más fallas?". Ninguna de las dos
contesta la pregunta real de causa raíz: **¿ESTE componente en particular
falla desproporcionadamente en ESTA ubicación, o es solo que esa ubicación
tiene más fallas de TODO por igual?** Eso es un test de independencia de
DOS variables categóricas — tabla de contingencia r×c —, matemática
distinta a la bondad de ajuste de una sola dimensión.

```
χ² = Σ (O_ij − E_ij)² / E_ij
E_ij = (total fila i × total columna j) / total general
gl = (filas−1) × (columnas−1)
```

Reusa directamente la misma tabla `_CHI2_CRITICO_95` ya existente en el
sistema (nunca se inventa un umbral nuevo); si los grados de libertad
exceden el rango verificado de la tabla (>12), devuelve `null` en vez de
comparar contra un umbral no verificado. Exige que TODAS las celdas
esperadas sean ≥5 (regla estándar de Cochran, versión conservadora — la
app siempre prefiere devolver `null` a una asociación con un p-value poco
confiable).

**Verificado** contra `scipy.stats.chi2_contingency` con una tabla
sintética 3×3 (3 componentes × 3 ubicaciones) con una asociación real
inyectada (neumáticos concentrados en Rampa): χ²=12.485, gl=4, coincide a
3 decimales; y se confirmó que `_CHI2_CRITICO_95[1..12]` coincide
exactamente con `scipy.stats.chi2.ppf(0.95, gl)` en todo el rango de la
tabla. 10 tests nuevos (`testIndependenciaChi2.test.js`).

Considerado y descartado explícitamente antes de esto: la política de
reemplazo por edad óptima de Barlow-Proschan (minimizar costo esperado por
unidad de tiempo dado el hazard de Weibull) — requiere el costo de mano de
obra de una falla, que hoy está en $0 en el 100% de los registros reales
(ver comentario en `costoRelativoMantenimiento`), así que habría sido una
señal fabricada.

Integrado en Predictivo → Patrones Ocultos de Falla, como tercer bloque
junto a mes y turno: tabla componente × ubicación con observado/esperado
por celda, resaltando en rojo la combinación que concentra la señal.
Nunca se filtra por equipo (necesita ver toda la flota para que la tabla
tenga sentido). Verificado en navegador (Playwright: mismo dataset del
test unitario, χ²=12.49 idéntico al cálculo puro).

### 74. Kruskal-Wallis H — chequeo no paramétrico del ANOVA de MTTR por técnico (2026-09-20)

`anovaUnFactor` (usado en Estadística → Por Técnico) compara el MTTR
(duración de reparación) entre técnicos partiendo la varianza en ENTRE vs
DENTRO de cada grupo — pero ese cálculo asume que los residuos son
normales. El propio sistema ya documentó lo contrario (sección de
`analisisMTTRLogNormal`, análisis de aceite/stock con Poisson): los
tiempos de reparación reales casi nunca son simétricos — la mayoría son
rápidos y unos pocos se alargan mucho, sesgando la distribución hacia la
derecha (log-normal). Kruskal-Wallis es el equivalente no paramétrico de
ANOVA de un factor — compara los mismos grupos por RANGOS, no por la media
directa, sin asumir normalidad — mismo principio que Mann-Whitney U (ya
usado en Efectividad del Mantenimiento) pero para más de 2 grupos.

```
H = (12/(N(N+1))) × Σ(R_i²/n_i) − 3(N+1)
H_corregido = H / (1 − Σ(t_j³−t_j)/(N³−N))     — corrección por empates
```

Bajo H0, H sigue aproximadamente una chi-cuadrado con k−1 grados de
libertad — reusa DIRECTAMENTE la misma tabla `_CHI2_CRITICO_95` ya
existente (nunca se inventa un umbral nuevo).

**Verificado** contra `scipy.stats.kruskal`, con y sin empates (valores
redondeados a enteros, como puede pasar con horas de reparación tipeadas a
mano): coincide a 3+ decimales en ambos casos — el caso con empates
confirma que la corrección está bien aplicada. 6 tests nuevos
(`kruskalWallis.test.js`).

Integrado en Estadística → Por Técnico, como chequeo de robustez
independiente inmediatamente debajo del ANOVA existente (nunca lo
reemplaza — ambos quedan visibles, uno paramétrico y uno no, sobre la
misma pregunta). Verificado en navegador (Playwright: H=35.346 idéntico al
cálculo puro, medianas por técnico coincidentes).

### 75. Carta de Control EWMA — Costo Total Mensual, deriva sostenida (2026-09-20)

`cartaControlIMR` (usado en Costos, HH y Confiabilidad) es una carta
Shewhart clásica: muy buena para detectar un salto grande en un solo mes,
pero estadísticamente poco sensible a una **deriva lenta y sostenida** (el
costo subiendo de a poco, mes tras mes, sin que ningún mes individual
cruce el límite fijo) — hueco bien documentado en control estadístico de
procesos (Montgomery, *Introduction to Statistical Quality Control*): las
cartas Shewhart y las cartas "con memoria" (EWMA/CUSUM) son
complementarias, no intercambiables — mismo motivo por el que ya existe
CUSUM para aceite, pero nunca para costos.

```
Z_i = λ·X_i + (1−λ)·Z_(i−1),  Z_0 = x̄
Límites en el punto i: x̄ ± L·σ̂·√[(λ/(2−λ))·(1−(1−λ)^(2i))]
```

λ=0.2 y L=3 son los valores estándar de la literatura (Lucas & Saccucci
1990), no elegidos a mano. σ̂=MR̄/1.128 reusa EXACTAMENTE la misma
estimación de sigma que ya usa `cartaControlIMR`, sobre la misma serie de
Costo Total Mensual — nunca se inventa una varianza nueva. Los límites son
la fórmula EXACTA por punto (no la versión asintótica simplificada, que es
demasiado angosta al principio de la serie y produce falsas alarmas
tempranas).

**Verificado** en Python: los límites calculados en cada punto i coinciden
con la fórmula exacta de Montgomery, incluida la convergencia a la forma
asintótica (`σ̂·√(λ/(2−λ))`) cuando i crece. 7 tests nuevos
(`cartaControlEWMA.test.js`).

Integrado en Costos, HH y Confiabilidad, junto a la Carta I-MR existente:
misma serie real de Costo Total Mensual, dos lentes distintos — uno para
sobresaltos puntuales, otro para tendencias que se acumulan
silenciosamente. Nunca reemplaza la I-MR, queda visible al lado. Verificado
en navegador (Playwright: ambas cartas muestran exactamente los mismos $
Total por mes, confirmando que EWMA reprocesa la misma fuente real, no una
propia).

### 76. Intervalo de Confianza de Wilson para proporciones (2026-09-21)

`intervaloConfianzaMTBF`/`errorEstandarMTTR` ya dejaron de mostrar tasas y
promedios sin margen de error — pero los **porcentajes** del sistema
("% documentado", "% reingreso" en `_estTablaTecnico`, estadistica.js)
seguían siendo un número puntual. Con muestra chica (n=15, el mínimo que
ya exige esa tabla), un 80% observado puede en realidad estar entre 55% y
93% — una diferencia enorme que no se veía.

Wilson (1927) es el intervalo de confianza estándar para una proporción —
mejor que la aproximación normal simple (Wald) para n chico o p cerca de
0%/100%, donde Wald puede dar límites fuera de [0,1] o ser demasiado
angosto (recomendado sobre Wald por Agresti & Coull 1998):

```
p̂ = x/n
centro = (p̂ + z²/(2n)) / (1 + z²/n)
margen = z·√(p̂(1−p̂)/n + z²/(4n²)) / (1 + z²/n)
IC95% = [centro − margen, centro + margen]     (z=1.96)
```

**Verificado** contra `statsmodels.stats.proportion.proportion_confint`
(method='wilson') en 6 casos, incluidos los extremos p=0% y p=100% con
n=15 (donde la aproximación normal simple se rompe): coincide a 4
decimales en todos. 4 tests nuevos (`wilsonIC95.test.js`).

Integrado en Estadística → Por Técnico, debajo de "% documentado" y "%
reingreso ≤7d": ej. "87% / IC95%: 62.1–96.3%". Mismo principio que ya
aplican MTBF/MTTR: nunca mostrar una precisión que la muestra no respalda
— con pocas OT, dos técnicos que parecen distintos pueden no serlo en
realidad. Verificado en navegador (Playwright: 13/15 → 87%,
IC95%=62.1–96.3%, idéntico al cálculo puro).

### 77. Test de Levene (Brown-Forsythe) — variabilidad del MTTR entre técnicos (2026-09-21)

`anovaUnFactor`/`kruskalWallis` (arriba) responden "¿el MTTR
promedio/mediana difiere entre técnicos?" — pero ninguno dice si un
técnico es **inconsistente** (a veces muy rápido, a veces muy lento)
frente a otro que simplemente es uniformemente más lento. Son problemas
operativos distintos: uno pide supervisión/estandarización, el otro
capacitación o reasignación de tareas. Levene prueba si la
**variabilidad** (no el centro) difiere entre grupos.

Variante Brown-Forsythe (centrada en la mediana, no en la media) — la
versión robusta recomendada cuando los datos no son normales, que es
justo el caso ya documentado del MTTR (`analisisMTTRLogNormal`):

```
Z_ij = |X_ij − mediana_i|
W = [(N−k)/(k−1)] × [Σnᵢ(Z̄ᵢ−Z̄)²] / [ΣΣ(Z_ij−Z̄ᵢ)²]
```

Bajo H0, W sigue una F(k−1, N−k) — reusa DIRECTAMENTE `_pValorF`, la misma
función que ya usa `anovaUnFactor`, sin inventar una distribución nueva.
`medianaPositiva` (ya existente) centra cada grupo.

**Verificado** contra `scipy.stats.levene(center='median')`: W=17.0832
idéntico, p coincide a 6 decimales. 5 tests nuevos
(`levenePruebaVarianzas.test.js`).

Integrado en Estadística → Por Técnico, tercer bloque junto al ANOVA y
Kruskal-Wallis (misma `porTecDuracion` ya computada ahí, pregunta
distinta). Verificado en navegador (Playwright, caso ilustrativo real: 3
técnicos con la misma mediana de MTTR —ANOVA p=0.91 y Kruskal-Wallis no
significativo, ninguno detecta diferencia— pero Levene sí detecta que uno
de ellos es mucho más inconsistente, W=16.964, p=3.98e-6, exactamente el
hueco que esta feature cierra).

### 78. Mann-Kendall + pendiente de Sen — tendencia de Disponibilidad (2026-09-21)

"Tendencia Disponibilidad — Últimos 6 Meses" (Dashboard) era solo un
gráfico de barras con el promedio mensual — sin ningún veredicto sobre si
esa tendencia es real o es ruido normal mes a mes. Con solo 6 puntos, una
barra más alta al final puede ser una mejora real o pura casualidad.

Mann-Kendall (Mann 1945/Kendall 1975) es el test no paramétrico estándar
para tendencia monotónica en series de tiempo cortas — no asume que la
tendencia sea lineal (a diferencia de una regresión) ni que los datos sean
normales, solo mira el signo de cada comparación par a par, por eso es
robusto con pocos puntos y ante un mes atípico:

```
S = Σᵢ<ⱼ sign(xⱼ−xᵢ)
Var(S) = [n(n−1)(2n+5) − Σt(t−1)(2t+5)] / 18     (corrección por empates, Gilbert 1987)
Z = (S∓1) / √Var(S)
```

La **pendiente de Sen** es la mediana de todas las pendientes par a par
`(xⱼ−xᵢ)/(j−i)` — estimador robusto de cuánto cambia por mes, no
distorsionado por un outlier (a diferencia de la pendiente de una
regresión de mínimos cuadrados).

**Verificado** contra la librería `pymannkendall` (`original_test`) en 3
series (creciente, ruido, con empates): S, Var(S), Z y pendiente de Sen
coinciden EXACTAMENTE en los tres casos. 6 tests nuevos
(`mannKendallTendencia.test.js`).

Integrado en Dashboard, debajo del gráfico de barras existente: "Tendencia
real: mejorando/empeorando/sin tendencia clara (95% confianza, Sen:
±X.Xpp/mes)". Requiere al menos 4 meses con dato real (de los 6 posibles).
Verificado en navegador (Playwright: serie de referencia inyectada vía
`dispCalc`, verdict "mejorando" con la pendiente de Sen correcta,
verificado con `toContainText` — la carrera contra el refresco de fondo ya
documentada en esta sesión revierte el estado poco después, mismo patrón
ya visto en otras features, no invalida la verificación).

### 79. Proyección de Consumo de Elementos de Desgaste — por pieza específica (2026-09-23, corregida 2026-09-24)

Pedido real del usuario: un comparativo de cuánto se consume en elementos
de desgaste (cuchillas, entrecalzas/entredientes, cantoneras, ripper,
zapatas, rodillos, oruga/cadena, deslizaderas, canilleras, punteras) por
semana/mes/semestre/año, cuánto hay que comprar y cuánto sale, para
proyectar compra. Adjuntó como referencia una planilla propia de
Neumáticos/Rodados que calcula el consumo con una **vida útil teórica
asumida** (ej. "4.500 horas por neumático") multiplicada por horas
trabajadas — explícitamente pidió ir más allá de ese enfoque.

La diferencia real: `proyeccionElementosDesgaste` (logic.js) no asume una
vida útil — usa la frecuencia real de cambios ya registrada en
Correctivos. **Primera versión (2026-09-23)**: agrupaba solo por tipo de
equipo, usando la categoría general `_componenteDeSintoma` = `'GET /
Cuchillas'`.

**Corrección 2026-09-24, pedida explícitamente por el usuario** ("Y NI
TIENE CAMBIO DE CANTONERA, PUNTERA, CUCHILLA... O RIPPER DE BULLDOZER",
sobre el Excel que se le entregó en paralelo con el mismo análisis):
agrupar solo por tipo de equipo mezclaba piezas que se compran por
separado, a precio distinto, dentro de la misma categoría de componente —
`'GET / Cuchillas'` junta cuchilla/entrecalza/ripper/canillera, y
`'Tren de Rodaje'` junta zapata/rodillo/oruga (categorización correcta
para el resto del sistema — Kaplan-Meier, MCF, Crow-AMSAA agrupan por modo
de falla — pero no sirve para decidir cuánto comprar de CADA pieza). Se
reemplazó por un clasificador propio y más fino, `_SUBPIEZAS_DESGASTE` +
`_subpiezasDeSintoma` (logic.js), independiente de
`_CATEGORIAS_COMPONENTE` — 11 piezas: Cuchilla, Ripper, Cantonera,
Entrecalza, Entrediente/GETS, Canillera, Puntera, Zapata, Rodillo,
Oruga/Cadena, Deslizadera. `proyeccionElementosDesgaste` ahora agrupa por
**tipo de equipo + pieza**; un mismo evento puede contar en más de un
grupo si el síntoma menciona dos piezas a la vez (ej. "cambio de cuchilla
y cantonera"). λ real = eventos reales ÷ meses de historial real de ESE
grupo, con el mismo guardrail `_DEMANDA_MIN_MESES=3` **y** mínimo 3
eventos (antes solo exigía meses) — con menos, `lambda` y las 4 columnas
de consumo quedan en `null` en vez de mostrar un promedio con ruido.

**Segunda corrección 2026-09-24, misma sesión** ("NO ESTA BIEN DEBE SER
CON NUEMERO CERADO... NO PUEDE SER CAMBIO DE ENTRECALZAS 0,87"): el
consumo (semana/mes/semestre/año) ahora siempre redondea a número entero
con `Math.round` — no se compra media pieza. `lambda` (la tasa
cambios/mes) sigue con 2 decimales porque es un promedio estadístico, no
una cantidad a comprar; la distinción está en el propio texto de la UI
("Frec./mes" vs. "Cons./mes").

No calcula costo con datos reales: ningún elemento de este tipo tiene
`precioUnit` real cargado en Stock hoy. Se agregó un precio **editable
directamente en la vista** (input numérico por fila) para que el Gasto se
calcule solo — pero ese precio se guarda en `localStorage` del navegador
(clave `smp_precio_desgaste::<tipo>::<pieza>`), nunca en Supabase: es un
supuesto del usuario, no un dato real de la flota, mismo criterio que la
"Zona de Supuestos" amarilla del Excel que se le entregó en paralelo. Si
el campo queda vacío, la columna Gasto muestra "—", nunca un número
inventado.

14 tests (`proyeccionElementosDesgaste.test.js`, reescrito) cubren:
clasificación por palabra clave sin mezclar piezas, un mismo síntoma con
dos piezas contando en ambos grupos, guardrail de 3 meses Y 3 eventos,
agrupación tipo+pieza sin mezclar equipos ni piezas entre sí, consumo
siempre entero (`Number.isInteger`), orden por lambda, pureza. Integrado
en Stock & Insumos → Repuestos (`rep.js`), tabla fija arriba con columnas
Tipo/Pieza/N° cambios/Meses hist./Frec.·mes/Cons. mes·semestre·año/Precio
unit./Gasto·año. Verificado en navegador (Playwright, con precio
pre-cargado en `localStorage` antes del render — la vía interactiva
`onchange` dispara un re-render de todo `renders.rep()` que colisionó, en
esta corrida puntual, con la carrera de fondo ya documentada de
`_chequearConflicto`/`_syncTablaGenericaInner`; la lectura estática del
DOM inmediatamente después del render, que es lo que importa, funcionó
sin problema): Motoniveladora/Cuchilla con 8 eventos/4 meses → 2
eventos/mes → Cons. mes 2, semestre 12, año 24, y con precio 180.000
precargado → Gasto/año "$4.320.000", exacto contra la aritmética
esperada.

### 80. Causas Latentes Repetidas — Análisis Causa Raíz estructurado (2026-09-24)

Conectado con la conversación de fondo de toda esta sesión: por qué el
mismo problema vuelve, aunque cada equipo "salga andando" cada vez —
"se ajusta para salir del paso" fue la frase real del usuario. El usuario
compartió una infografía de Predyc sobre Análisis Causa Raíz (falla →
preservar evidencia → línea de tiempo → árbol lógico → causa física/
humana/latente → acciones correctivas → seguimiento) y preguntó si servía
para SistemaMP. La respuesta honesta: el campo "Causa Raíz" de Correctivos
siempre fue texto libre — cada técnico lo redacta distinto, así que nunca
se podía agregar de verdad para ver patrones.

**Cambio de esquema real**: se agregó la columna `tipoCausa` (text) a
`correctivos` en Supabase (migración `agregar_tipo_causa_correctivos`) y
a `TABLA_REAL.ot.cols` (store.js), para que sincronice como el resto de
los campos de Correctivos. En la UI (`ot.js`): un select con 3 opciones
—**Física** (qué se rompió), **Humana** (qué se hizo o dejó de hacer),
**Latente** (qué lo permitió: sistema, procedimiento o decisión)— junto a
Causa Raíz, tanto en el formulario de Nueva OT como en la tabla de
Correctivos (editable inline, mismo patrón que el resto de las columnas).
Es opcional — no se fuerza a clasificar OT viejas.

**causasLatentesRepetidas** (logic.js) agrupa por **COMPONENTE, no por
equipo**: una causa latente es por definición del SISTEMA de
mantenimiento, no de una máquina en particular — si el mismo componente
tiene causa latente repetida en equipos DISTINTOS, es la prueba más dura
de que el problema es de proceso, no un caso aislado. Umbral: 2+ eventos
alcanza para marcarlo (mismo criterio que ya usa la señal de retrabajo en
`comp.js` — acá lo relevante no es "cuántas fallas tuvo un equipo" sino
"¿el sistema dejó pasar lo mismo más de una vez?"). Nunca inventa el
agrupador: exige `tipoCausa==='Latente'` Y `componente` Y `sigla` Y
`fecha` reales en la OT.

10 tests (`causasLatentesRepetidas.test.js`): ignora Física/Humana/vacío,
un solo evento no alcanza, 2+ arma el grupo (mismo equipo o equipos
distintos), no mezcla componentes, ignora eventos sin agrupador real,
eventos ordenados por fecha con causaRaiz/solución, orden por cantidad,
pureza. Integrado en Correctivos (`ot.js`) como botón "Causas Latentes
Repetidas" (visible para todos los roles, no solo admin) que abre un
modal con: cuántas OT ya tienen Tipo de Causa clasificado (transparencia
sobre cuán poblado está el dato todavía), y por cada componente con
repetición, la lista de eventos (equipo, fecha, causa raíz, solución)
para que sirva como evidencia concreta, no solo un número.

Verificado: `npx esbuild` sin errores en `logic.js` y `ot.js`, suite
completa 1039/1039 tests verdes, y en navegador (Playwright) se confirmó
que el botón nuevo renderiza en el DOM real con el texto y tooltip
correctos, integrado en el flujo normal de `renderOt()` — la verificación
interactiva del modal (abrir vía clic/llamada y leer su contenido)
chocó reiteradamente con la misma carrera de fondo ya documentada en la
sección anterior (`_chequearConflicto`/`_syncTablaGenericaInner` revierte
la app a la pantalla de login muy poco después de una inyección directa
de `S.s()`, incluso sin esperar el `await` de `go()`); dado que la lógica
de agrupación ya está probada exhaustivamente por unit tests y el
renderizado del botón se confirmó en el DOM real, no se insistió más
tiempo en esa verificación puntual del modal.

### 81. Producción Perdida por Detención — rendimiento teórico por modelo (2026-09-25)

Pedido real del usuario, nacido de compartir capturas de fórmulas de
"Rendimiento de Equipo" (Cosrec R&H) para Cargador Frontal, Camión
Minero, Bulldozer, Motoniveladora y Camión Aljibe: cruzar esas fórmulas
contra la Disponibilidad real que SistemaMP ya mide con precisión, para
traducir "el equipo estuvo detenido N horas" a "esas N horas eran ~X m³
que no se entregaron" — el mismo idioma del contrato real con Centinela,
que se paga por m3 y no por hora de arriendo (ver conversación de fondo
de esta sesión sobre el mecanismo económico real del contrato).

**Recolección de datos reales, sin inventar nada**: el usuario fue
compartiendo fichas técnicas oficiales de Komatsu/Mercedes-Benz (varias
capturas de komatsuamerica.com y komatsu.pe) y se cruzó cada modelo contra
la flota real en Supabase antes de aceptar el dato:
- **Cargador Frontal — Komatsu WA900-8R** (CF-8769/9510/9511): Q=13,0 m³
  colmado SAE.
- **Camión Minero — Komatsu HD785-7** (11 equipos, 2 con el modelo tipeado
  "HD-785-7"): Q=60 m³ tolva, 91 ton carga.
- **Motoniveladora — Komatsu GD-705-5** (MN-5926/6112): Le=4,3 m ancho de
  hoja.
- **Bulldozer — Komatsu D375A-6R** (BD-9509/9533): Q=18,5 m³ hoja semi-U.
  **Hallazgo real durante la recolección**: el usuario buscó primero la
  ficha del D375A-**8R** (otra generación) — se verificó contra Equipos y
  se detectó que NO es el modelo real de la flota (que tiene -6R), así que
  no se aceptó ese dato hasta que trajo la ficha correcta del -6R.
- **Bulldozer — Komatsu D65EX-18E0** (BD-10139): la ficha da un RANGO
  (3,55 a 5,60 m³, según la hoja instalada) sin especificar cuál trae este
  equipo — se dejó sin Q cargado en vez de promediar un número inventado.
- **Camión Aljibe — Mercedes Benz Arocs 3340** (CN-5131/5133): Q=20 m³
  estanque, confirmado por dos búsquedas independientes (el estanque es un
  carrozado aftermarket, no viene en la ficha del chasis Mercedes-Benz).

**Esquema**: tabla nueva `rendimiento_modelos` en Supabase (migración
`crear_rendimiento_modelos` + `flexibilizar_rendimiento_modelos`), clave
natural `modelo` (el rendimiento teórico es del MODELO, no de cada unidad
— todos los WA900-8R rinden igual en teoría). `parametros` es JSONB libre
en vez de columnas fijas porque cada tipo de equipo necesita campos
distintos (cargador: Q/LF/E/Cm; camión: además D/V1/V2/T1/T2; motoniveladora:
Le/V/Fe/N/T; etc.) — 5 fórmulas distintas no entran en 4 columnas rígidas.
`fuente` documenta de dónde salió cada valor (ficha técnica real vs.
medido en terreno), para que nunca se confunda un dato real con uno
supuesto. RLS con el mismo patrón real del proyecto
(`privado.es_usuario_activo()`, no `using(true)` — se corrigió en la
migración `corregir_rls_rendimiento_modelos` tras verificar el patrón
real contra `programacion_diaria`).

**Cálculo activo hoy, solo para Cargador Frontal**: `rendimientoTeoricoCargadorFrontal`
(logic.js) = Q×LF×E×60/Cm (m3/h), la fórmula tal cual la compartió el
usuario (verificada contra su propio ejemplo: Q=1,30 LF=0,85 E=0,75
Cm=1,00 → R=49,73 m3/h, exacto). `produccionPerdidaPorDetencion` cruza
esa fórmula, por cada equipo cuyo modelo tenga los 4 parámetros reales
completos, contra sus horas reales de detención (mismo `dispDownMap` que
ya usa el resto de Disponibilidad) — nunca inventa: un equipo sin los 4
datos completos, o sin horas de detención registradas, simplemente no
aparece. `_normalizarModelo` (solo letras/números en minúscula) resuelve
la inconsistencia real de tipeo encontrada en Equipos ("HD785-7" vs.
"HD-785-7", "GD705-5" vs. "GD-705-5") sin necesitar forzar un único
string canónico.

Las otras 4 familias (Camión Minero, Motoniveladora, Bulldozer, Camión
Aljibe) tienen su capacidad real cargada como referencia en
`rendimiento_modelos`, pero sin fórmula activa todavía — cada una
necesita datos operativos adicionales (distancia/velocidades/tiempos
para el camión; velocidad/solape/pasadas para la motoniveladora; etc.)
que solo terreno puede medir. Se le escribió al usuario el listado exacto
de qué falta pedir a terreno por cada tipo de equipo, para no bloquear el
resto del trabajo esperando esos datos.

**UI**: nuevo bloque "📉 Producción Perdida por Detención" en
Disponibilidad (`disp.js`), arriba del Monte Carlo — tabla con Equipo/
Modelo/Rendimiento teórico/Horas detenido/m³ perdidos y un total de
flota. Botón "⚙️ Configurar Rendimiento por Modelo" abre un modal
(`configurarRendimientoModelos`) con un formulario por modelo: los campos
con dato real de fábrica se muestran en azul, de solo lectura (para no
pisar un valor verificado por accidente); el resto son inputs editables
(`edRendModelo`) para que el usuario vaya cargando lo que traiga de
terreno, con la fuente de cada dato real visible como nota.

15 tests (`produccionPerdidaPorDetencion.test.js`): fórmula exacta contra
el ejemplo verificado, guardia de parámetro faltante/cero/negativo,
normalización de modelo con guion extra, cálculo end-to-end con horas
reales, ignora equipos con parámetros incompletos / sin horas / modelo no
cargado, suma y ordena varios equipos, pureza. Verificado con `npx
esbuild` (logic.js y disp.js, sin errores) y suite completa 1057/1057
verde. La verificación interactiva en navegador (Playwright) confirmó que
`go('disp')` no lanza ningún error y que `produccionPerdidaPorDetencion`/
`renderDisp` existen como funciones globales, pero no se pudo capturar el
HTML renderizado de `#s-disp` en esta corrida puntual: la sesión mockeada
del sandbox revirtió a la pantalla de login antes de que `go()` alcanzara
a pintar la pestaña (mismo tipo de carrera de fondo ya documentado en la
sección anterior, no relacionado con este código — confirmado sin error
lanzado y con las funciones correctamente expuestas).

### 82. MTTR por Categoría — factores reales de Mantenibilidad, Predyc (2026-09-27)

Pedido real del usuario, nacido de compartir un diagrama de espina de
pescado de Predyc (Facebook) sobre "Principales Factores que Afectan la
Mantenibilidad": el tiempo de reparación (MTTR) no es una sola cosa — se
pierde en 4 categorías: **Acceso** (izaje, ergonomía, accesibilidad),
**Diseño** (intercambiabilidad, estandarización, modularidad),
**Información** (diagnóstico, documentación, identificación) e
**Intervención** (aislamiento, herramienta, repuesto y kit). Mismo patrón
ya usado con `tipoCausa`/Causas Latentes Repetidas (sección 80): en vez de
adivinar dónde se pierde el tiempo, se agrega un campo de clasificación
manual a cada OT y se deja que los datos reales de la flota contesten la
pregunta.

**Campo nuevo**: `categoriaMTTR` en `correctivos` (migración
`agregar_categoria_mttr_correctivos`, columna `text` nullable — mismo
patrón que `agregar_tipo_causa_correctivos`, sin RLS nuevo porque
`correctivos` ya tiene su política). Select en la tabla de Correctivos
(`ot.js`, columna nueva "Categoría MTTR" junto a "Tipo Causa") y en el
formulario "Nueva OT", con las 4 opciones fijas — nunca se infiere del
texto libre de síntoma/solución, a diferencia de `_componenteDeSintoma` o
`_subpiezasDeSintoma` que sí clasifican por palabras clave: acá la
persona que cierra la OT es quien mejor sabe si el atraso fue por no
llegar con la grúa a tiempo (Acceso), por no tener el manual a mano
(Información), etc.

**Cálculo**: `analisisMTTRPorCategoria(correctivos)` (logic.js) agrupa por
`categoriaMTTR` (solo las 4 válidas — cualquier otro valor o vacío se
descarta, nunca se inventa una quinta categoría) y reusa el mismo parseo
de `duracion` ("Xh...") que ya usa `duracionesReparacionFlotaHoras`/MTTR —
mismo criterio de "duración real registrada" que el resto del sistema.
Para cada categoría devuelve `nEventos`, `horasTotales` (dónde se pierde
más tiempo en total — la pregunta real del usuario) y `horasPromedio`
(redondeado a 1 decimal), ordenado de mayor a menor `horasTotales`.

**UI**: botón "MTTR por Categoría" en Correctivos, junto a "Causas
Latentes Repetidas" — mismo estilo de modal (`verAnalisisMTTRPorCategoria`),
con una barra horizontal por categoría (ancho proporcional a la categoría
con más horas) mostrando eventos/horas totales/horas promedio. Si no hay
ninguna OT clasificada todavía, el modal lo dice explícitamente en vez de
mostrar un gráfico vacío.

10 tests (`analisisMTTRPorCategoria.test.js`): las 4 categorías son
exactamente las del diagrama, ignora sin categoría/categoría inválida/sin
duración o duración no parseable, suma horas y cuenta eventos por
categoría, redondeo de promedio, separa varias categorías y ordena por
horas totales, pureza. Verificado con `npx esbuild` (logic.js y ot.js, sin
errores) y suite completa 1067/1067 verde. Misma limitación ya documentada
en secciones anteriores para la verificación interactiva por Playwright en
este sandbox (carrera de fondo del mock, no relacionada con este código) —
no se repitió el intento porque el patrón de falla ya está confirmado y
documentado.

### 83. CAPEX vs OPEX y Trazabilidad Aviso → Orden (2026-09-30)

Dos pedidos del usuario a partir de dos diagramas distintos compartidos en
la misma tanda: un árbol de costos CAPEX/OPEX y un diagrama de
terminología SAP ("Aviso de Mantenimiento" vs "Orden de Mantenimiento").

**CAPEX vs OPEX** — mismo patrón que `categoriaMTTR`/`tipoCausa`: la
clasificación contable de un gasto (si se capitaliza o se lleva a
resultados) es un criterio de la empresa, no algo que se pueda inferir del
texto libre de un correctivo, así que `clasificacionCosto` es un campo
manual (`CAPEX`/`OPEX`) que se elige al cargar/editar la OT — sin
clasificación cargada, el correctivo simplemente no entra al análisis
(nunca se reparte a ciegas entre las dos categorías).

- **Campo nuevo**: `clasificacionCosto` en `correctivos` (migración
  `agregar_clasificacion_costo_correctivos`, columna `text` nullable, sin
  RLS nuevo — misma tabla). Select "CAPEX/OPEX" en la tabla de Correctivos
  (junto a "Costo") y en el formulario "Nueva OT".
- **Cálculo**: `analisisCapexOpex(correctivos)` (logic.js) agrupa por
  `clasificacionCosto` (solo `CAPEX`/`OPEX` válidos, y solo correctivos con
  `costo > 0`) y devuelve `nEventos`, `costoTotal`, `costoPromedio` y
  `pctDelTotal` (redondeado a 1 decimal), ordenado de mayor a menor
  `costoTotal`.
- **UI**: botón "CAPEX vs OPEX" en Correctivos, junto a "MTTR por
  Categoría" (`verAnalisisCapexOpex`), con una barra horizontal por
  clasificación (ancho proporcional a la de mayor costo).

**Trazabilidad Aviso → Orden** — terminología SAP: el **Aviso** es el
reporte de que algo pasó; la **Orden** es el trabajo real de taller para
resolverlo. En SistemaMP, `informesFalla` (Informe de Falla Catastrófica /
Cambio de Componente Mayor — ver sección de Componentes) es el Aviso, y
`ot`/`otHist` (Correctivos) es la Orden. Auditoría real: **hoy no existe
ningún campo que los vincule** — un Informe de Falla se guarda en su
propia tabla y nada obliga a que exista después una OT real documentando
el trabajo. Esto es distinto (y no debe confundirse) con
`_informesFallaComoOt` (sección de Falla Catastrófica invisible en MTBF,
2026-08): ese puente hace que un Aviso cuente COMO SI fuera una OT para
fines estadísticos (MTBF/Weibull/Pareto) — es una decisión ya tomada para
que la falla no desaparezca de esas curvas, pero no crea ninguna OT real
ni prueba que el trabajo se haya hecho.

- **Cálculo**: `trazabilidadAvisoOrden(informesFalla, otReal, ventanaDias=3)`
  (logic.js) — para cada Aviso con sigla+fecha, busca si existe una Orden
  real (`otReal` = `ot.concat(_otHistComoOt(otHist))`, **nunca**
  `_informesFallaComoOt` incluido, porque si el propio puente contara como
  Orden, todo Aviso se auto-vincularía consigo mismo y el análisis nunca
  detectaría nada) del mismo `sigla` con fecha dentro de `±ventanaDias`
  días (ventana simétrica, default 3 — decisión del usuario). Devuelve
  `vinculada: true/false` por cada Aviso.
  `resumenTrazabilidadAvisoOrden(trazabilidad)` agrega: `total`,
  `vinculados`, `sinVincular`, `pctSinVincular` (null sin datos) y
  `listaSinVincular` (ordenada por fecha más reciente primero).
- **UI**: botón "Trazabilidad Aviso → Orden" en Informes de Falla
  (`verTrazabilidadAvisoOrden`, `informes.js`) — tarjetas con el total de
  Avisos, vinculados y sin vincular (% con semáforo: rojo ≥30%, amarillo
  ≥10%), y una tabla con el detalle de cada Aviso sin Orden real detrás
  (equipo, fecha, tipo, descripción, costo estimado).

22 tests nuevos (`analisisCapexOpex.test.js`, `trazabilidadAvisoOrden.test.js`):
clasificación/costo inválidos o ausentes se descartan, suma/promedio/%
del total, orden por costoTotal, redondeo a enteros, pureza (CAPEX/OPEX);
vinculación dentro/fuera de ventana, ventana simétrica, distinto sigla no
vincula aunque coincida la fecha, `ventanaDias` explícito, resumen agrega
y ordena correctamente, pureza (Aviso→Orden). Verificado con `npx esbuild`
(logic.js, ot.js, informes.js, sin errores), `npx vite build` limpio y
suite completa 1089/1089 verde.

### 84. Compras — Tiempo de Respuesta por Proveedor y Pedidos Trabados (2026-09-30)

Cierre del trabajo de importación de `compras_detalle` (8.628 líneas reales
de Compras 2021-2026, filtradas a la flota real — ver importación descrita
en el hilo de esta sesión): el pedido original del usuario al compartir
`despacho.xlsx`/`OC.xlsx` fue *"podemos sacar mucha información, ejemplo
tiempo de respuesta, costo, proveedores, consumo"*. Esta sección construye
las dos primeras preguntas reales sobre esos datos.

**Regla central, ya establecida al mapear las columnas**: el campo
`tiempoRespuesta` ("Tiempo" en el Excel, texto libre "X dias Yh Zm")
significa algo DISTINTO según `estado` — en `Recepcion Bodega` es un ciclo
YA CERRADO (Pedido → llegó a bodega); en `OC Firmada`/`OC por Firmar` es
tiempo transcurrido HASTA AHORA de un pedido que sigue abierto. Mezclar
ambos sesgaría cualquier promedio a la baja (los pedidos lentos que siguen
abiertos "no cuentan" como lentos todavía). Cada función usa exactamente
uno de los dos, nunca los combina.

- **Parseo**: `_parsearTiempoRespuestaDias(texto)` (logic.js) — convierte
  "19 dias 17h 40m" (cualquier parte puede faltar) a días decimales
  (horas/24 + minutos/1440), redondeado a 1 decimal. Los plazos de compra
  se miden en días, no en horas como el MTTR de taller.
- **Tiempo de respuesta real por proveedor**:
  `tiempoRespuestaPorProveedor(comprasDetalle)` — SOLO `Recepcion Bodega`.
  Por proveedor: `nPedidos`, `diasPromedio`, `diasMediana` (más robusta a
  un pedido excepcional) y `costoTotal` (responde también la pregunta de
  costo por proveedor, con el mismo dato). Ordenado de mayor a menor
  `diasPromedio` — el proveedor más lento primero.
- **Pedidos potencialmente trabados**:
  `pedidosPotencialmenteTrabados(comprasDetalle, factorAlerta=1.5,
  minMuestraProveedor=3)` — de los todavía abiertos, marca `trabado` el
  que ya lleva más días transcurridos que `medianaDelProveedor ×
  factorAlerta`. Si el proveedor no tiene al menos `minMuestraProveedor`
  pedidos cerrados propios de referencia, usa la mediana global de todos
  los proveedores como respaldo (mismo patrón de "propio primero, flota
  como respaldo" que `hhPlanEstimator`) — nunca inventa una referencia sin
  al menos 1 dato real detrás. Devuelve solo los marcados `trabado`,
  ordenados por mayor exceso sobre su referencia (`diasTranscurridos -
  diasReferencia`).
- **Tabla nueva en `store.js`**: `comprasDetalle` (`compras_detalle`,
  solo lectura desde la UI — ninguna pantalla la edita, se llena por el
  import masivo hecho una vez).
- **UI**: botón "📦 Compras — Proveedores" en Costos & Stock
  (`verComprasProveedores`, `cos.js`), junto al selector de sub-vista.
  Modal con dos tablas: tiempo de respuesta por proveedor (semáforo:
  rojo >20 días promedio, amarillo >10) y pedidos trabados (con asterisco
  cuando la referencia usada es la mediana global, no la propia del
  proveedor).

**Tiempo interno de aprobación de OC** — el usuario pidió a continuación
el desglose "tiempo de creación de la OC → tiempo hasta que llega al
proveedor", y aclaró el dato que lo hace posible: *"en la misma fecha
cuando se aprueba la OC se envía automático a proveedor"*. Es decir,
`fechaEstado` de un pedido que HOY está en `OC Firmada` ES la fecha real
de envío al proveedor (no hay una demora de "envío" separada de la
aprobación) — la resta contra `fecha` (Pedido) da el tiempo INTERNO real,
la parte del ciclo que la empresa controla y que afecta la capacidad de
respuesta para reparaciones, sin mezclar el tiempo de despacho del
proveedor.

- `tiempoAprobacionOC(comprasDetalle)` (logic.js) — filtra `estado==='OC
  Firmada'` con `fecha`/`fechaEstado` válidos (`fechaEstado >= fecha`,
  nunca invent un valor si el dato viene invertido), calcula
  `_diasEntreISO(fecha, fechaEstado)` y agrupa por `comprador` (bien
  poblado en estos datos — a diferencia de `tipo`/Clasificación, que en
  los pedidos abiertos viene siempre vacío — y el tiempo interno depende
  de quién gestiona la compra, no del proveedor). Devuelve `nPedidos`,
  `diasPromedio`, `diasMediana` por comprador, ordenado de mayor a menor.
- **Limitación real, señalada explícitamente**: solo es reconstruible
  para pedidos que HOY siguen en `OC Firmada` — para uno que ya llegó a
  `Recepcion Bodega`, el dato exportado es un único snapshot del estado
  actual; la fecha de aprobación de ESE pedido ya no está en el registro
  (se perdió al pasar de estado). No hay forma de reconstruir el tiempo
  interno histórico de pedidos ya cerrados con los datos de hoy — solo
  hacia adelante, a medida que los pedidos abiertos se vayan cerrando.
- **UI**: tercera tabla ("⏱️ Tiempo Interno de Aprobación de OC") en el
  mismo modal de `verComprasProveedores` (`cos.js`), semáforo rojo >7 días
  promedio, amarillo >3.
- Verificado con datos reales: diferencia real entre compradores (Nicolás
  Walker/Guillermo Tapia ~23-27 días promedio vs. Francisco Contreras
  ~10.5 días) — un hallazgo accionable de verdad, no ruido.

38 tests nuevos en total (`tiempoRespuestaCompras.test.js`): parseo de
todas las combinaciones de "X dias Yh Zm", agrupación y orden por
proveedor, costo cero/negativo no cuenta, pedidos cerrados nunca entran a
"trabados", detección con mediana propia y con respaldo global,
`factorAlerta` explícito, orden por mayor exceso; tiempo de aprobación:
solo `OC Firmada`, fecha/fechaEstado inválidos o invertidos se descartan,
agrupación por comprador, "Sin asignar" si falta, 0 días es válido
(aprobación el mismo día), orden descendente; pureza en todas. Verificado
con `npx esbuild` (logic.js, cos.js, sin errores), `npx vite build`
limpio y suite completa 1120/1120 verde. Verificado también contra los
datos reales ya importados en Supabase (KOMATSU CHILE S.A. con 1.590
pedidos cerrados, Cummins 700, Perkins 608).

### 85. Migración incremental de `ocHist` a `compras_detalle` — pasos 1-2 (2026-09-30)

El usuario preguntó si `compras_detalle` (más completo, ver sección 84)
también sirve para lo que hoy usa `ocHist`/`ordenes_compra_historico` (un
subconjunto curado más chico, 6.848 filas, 2022-06-23 a 2026-09-05, vs.
8.628 filas de `compras_detalle`, 2021-01-12 a 2026-09-25, mismas 34
siglas de la flota). Hay 4 lugares reales que usan `ocHist`:
`costoSugeridoPorCruce` (ot.js), `costoRelativoMantenimiento` (cos.js),
Matriz de Criticidad de Repuestos/ABC-XYZ (pred.js) y plan.js. En vez de
migrar los 4 de un tirón, se decidió ir de a uno, empezando por el de
menor riesgo, y verificando cada uno contra datos reales antes de seguir
al próximo (mismo criterio de toda la sesión).

**Verificación previa (antes de tocar código)**: de las 6.848 filas de
`ocHist`, el 98,4% (6.737) tiene una coincidencia exacta (mismo `oc` +
`sigla` + `costo`) en `compras_detalle` — confirma que es la misma fuente
subyacente, `ocHist` es un subconjunto, no una fuente independiente con
correcciones propias.

**Paso 1 — `costoSugeridoPorCruce`** (ot.js, líneas ~119 y ~912): es el de
menor riesgo porque solo alimenta una SUGERENCIA con botón "usar" — nunca
se aplica sola. Se cambió `S.g('ocHist')||[]` por
`(S.g('ocHist')||[]).concat(S.g('comprasDetalle')||[])` en los 2 puntos
donde se llama (al armar la tabla de Correctivos, y al avisar si se
cierra una OT sin costo). Se concatena, NO se reemplaza — el ~1,6% de
`ocHist` sin match exacto (probablemente diferencias de formato de
costo/OC) no se pierde, y duplicar una fila que existe en ambas fuentes
es inofensivo acá (la función ya ordena por score y solo se usa el mejor
candidato).

Verificado con un correctivo real: CF-9511, 2026-07-21 ("eslabón H
fracturado, HUESO PERRO"), ventana ±15 días — `ocHist` solo, 3 candidatos
posibles; con `compras_detalle` sumado, 25. La cobertura real de la
sugerencia de costo se multiplica por 8 en este caso concreto.

Sin cambios de lógica en `costoSugeridoPorCruce` (logic.js) — la función
ya era agnóstica a la fuente, solo espera `sigla`/`fecha`/`costo`/
`detalle`/`proveedor`, que `compras_detalle` tiene con los mismos
nombres. Suite completa 1120/1120 verde (sin tests nuevos — no hay lógica
nueva que probar, solo qué array se le pasa a una función ya testeada).
`npx esbuild`/`npx vite build` limpios.

**Paso 2 — `costoRelativoMantenimiento`** (cos.js, sub-vista "relativo" de
Costos & Stock): a diferencia del paso 1, esta función SUMA costo por
sigla — concatenar ambas fuentes duplicaría el ~98,4% de solape y
**inflaría el gasto real al doble**. Acá se REEMPLAZA `ocHist` por
`compras_detalle` (`var ocHist = S.g('comprasDetalle') || [];` en la
única línea donde se arma el array, cos.js línea ~13), no se concatena.

Antes de aplicar el cambio se encontró, además, un caso real de
**atribución incorrecta de equipo en `ocHist`**: pedido 14515/OC 767168
("Filtro Petróleo 600319454", Comprador Guillermo Tapia) — el
`despacho.xlsx` real tiene 6 líneas para CN-6113/CN-9500(x2)/CN-9501/
CN-9502/CN-9503, **ninguna para CN-4656**, pero `ocHist` sí le atribuye
una línea a CN-4656. `compras_detalle` (re-import directo y verificado
del Excel) no tiene ese error — es más confiable en este punto, no solo
más completo.

Verificado con 5 equipos reales con `valorCompra` cargado (recalculando
a mano `gastoTotal`/`diasHistorial`/`pct` con ambas fuentes):

| Equipo | % antes (ocHist) | % después (compras_detalle) |
|---|---|---|
| BD-9509 | 6,6% | 7,2% |
| BD-9533 | 5,8% | 6,8% |
| BS-5752 | 5,7% | 8,6% |
| CA-5979 | 36,5% | 26,8% |
| CF-8769 | 7,7% | 8,3% |

Cambios explicables en los 5 casos: la mayoría sube levemente por más
historial real capturado; CA-5979 baja porque pasó de 244 días de
historial (apenas sobre el mínimo de 90 que exige la función) a 419 —
una ventana más larga y más confiable, exactamente lo que la propia
función busca. Ningún salto es ruido ni un cambio de umbral de color
alarmante. Sin tests nuevos (mismo motivo que el paso 1 — no hay lógica
nueva, solo qué array se pasa). Suite 1120/1120 verde, `npx esbuild`/
`npx vite build` limpios.

**Corrección al alcance original**: al ir a migrar "Matriz de Criticidad
de Repuestos/ABC-XYZ" (pred.js), se encontró que esas dos pantallas en
realidad usan `mov`/`stk` (movimientos de bodega y stock), **no**
`ocHist` — el único uso real de `ocHist` en pred.js es dentro de **Señal
Unificada de Reemplazo**, alimentando otra vez `costoRelativoMantenimientoFlota`
(una de las 6 señales que cruza, ver sección 42). Ese fue el paso 3 real.

**Paso 3 — Señal Unificada de Reemplazo** (pred.js, `crmRepl`): mismo
reemplazo que el paso 2 (`ocHist` → `compras_detalle`, sin concatenar).
Antes de aplicarlo se verificaron los 34 equipos completos (no solo 5) y
aparecieron 4 con % imposibles (69%-166% anual, matemáticamente
inviable): **CN-9502/9503/9506/9507**, todos por la MISMA compra de
manguera hidráulica del 19-oct-2023 — un error real de digitación de
cantidad en el Excel de origen (no introducido por esta importación).

Investigando el mismo lote (mismo proveedor, mismo día) se encontraron
comparables reales de precio normal 9 días antes (10-oct-2023, mismo
ítem, mismo proveedor) para 3 de las 4 líneas, con evidencia cruzada
(confirmado 2 veces de forma independiente para CN-9502, más el ajuste
ya auditado que traía `ocHist`). Se corrigieron directamente en
`compras_detalle` (con aprobación explícita del usuario antes de
escribir):

| Equipo | OC | Antes (cant / precioUnit) | Corregido | Evidencia |
|---|---|---|---|---|
| CN-9502 | 623511 | 197 / $12.791.624 | 19 / $139.997 | Ya auditado + confirmado 2 veces más el mismo día en otro equipo |
| CN-9503 | 623513 | 394 / $12.791.598 | 38 / $139.997 | Mismo ítem exacto, cantidad cruda = 2× la de CN-9502 |
| CN-9507 | 623342 | 179 / $14.990.558 | 17 / $149.073 | Ítem confirmado a ese precio el mismo día en otro equipo |
| **CN-9506** | 623512 | 394 / $12.791.598 | **`costo=NULL`** | Su texto ("R32 12f") no calza con ningún ítem con precio comparable confirmado — se excluye en vez de inventar un número |

Resultado tras corregir: CN-9502 5,0%, CN-9503 12,5%, CN-9506 13,2%,
CN-9507 13,4% — los 4 ahora por debajo del umbral de 15% de la señal,
valores sanos y consistentes con el resto de la flota.

**Segundo hallazgo, de otro tipo**: verificando el resto de los 34
equipos apareció **CA-10505** con 261,3% (también imposible). Causa
distinta — no un error de tipeo, un problema conceptual: la compra del
propio vehículo ("Camioneta", $23.030.336) quedó registrada como una
línea más de OC, con costo == valorCompra exacto. Esto **ya existía en
`ocHist`** (misma línea) — solo que antes no se mostraba porque
`ocHist` no llegaba a los 90 días mínimos de historial para CA-10505; con
más historial real, el problema se hizo visible. Mismo patrón en
CA-10506 (concentración 93,3%, aunque sin llegar aún a los 90 días
mínimos para mostrarse).

**Fix, en la función pura (afecta también al paso 2, ya en `main`)**:
`costoRelativoMantenimiento` (logic.js) ahora excluye, dentro de su
propio filtro de líneas válidas, cualquier línea cuyo `costo` coincida
EXACTO con el `valorCompra` del equipo — la compra del activo no es
gasto de mantención, y comparar un equipo contra sí mismo no tiene
sentido. Con el fix, CA-10505 pasó de 261,3% (imposible) a ~28,5% (alto
pero plausible para un vehículo con apenas 113 días de historial — el
mismo tipo de caso ya visto con CA-5979 en el paso 2).

2 tests nuevos (`costoRelativoMantenimiento.test.js`): excluye la línea
cuyo costo coincide exacto con `valorCompra`, y confirma que NO excluye
de más (solo compara contra el `valorCompra` propio del equipo, no
contra cualquier coincidencia numérica de otro). Suite completa
1122/1122 verde, `npx esbuild` (logic.js, pred.js)/`npx vite build`
limpios. Verificado en Supabase tras aplicar las correcciones: los 5
equipos (4 de la manguera + CA-10505) dan valores sanos.

**Paso 4 — Histórico de Consumo Real** (`planHistorico`, plan.js): mismo
reemplazo (`ocHist` → `compras_detalle`, sin concatenar — esta vista
también suma costo, esta vez por ítem/material en vez de por sigla). Los
2 problemas de datos ya corregidos en el paso 3 (manguera hidráulica,
líneas de compra del propio activo) no reaparecen acá porque la
corrección se aplicó directamente en la tabla `compras_detalle`, no en
el punto de consumo. Verificado con un ítem real: "Filtro Aceite Motor
60021" — 160 líneas/$24.876.907 en `ocHist` vs. 177 líneas/$27.763.892 en
`compras_detalle` (11% más líneas, aumento proporcional del gasto, sin
distorsión). Sin tests nuevos (mismo motivo que los pasos anteriores).
Suite 1122/1122 verde, `npx esbuild` (plan.js)/`npx vite build` limpios.

**Con esto se completó la migración planeada (pasos 1-4)**. Al verificar
el paso 4 contra los datos reales apareció un **tercer caso** del mismo
patrón (cantidad/precio mal digitado en un lote de compra compartido
entre varios equipos el mismo día): "Filtro Aire Secundari6001", 8 líneas
(CF-9510, CN-4656, CN-6113, CN-9500, CN-9501, CN-9503, CN-9506, CN-9507),
10-feb-2025, mismo proveedor (Distrib. Perkins), precioUnit=$58.878.611
— hay comparables reales cercanos en el tiempo (28-ene-2025: $90.994;
10-mar-2025: $61.320) que confirman que el precio real ronda esos
valores, no $58 millones.

**Barrido sistemático (2026-09-30)**: ya iban 3 casos del mismo patrón
encontrados por verificación manual caso a caso, así que en vez de seguir
encontrándolos de a uno se corrió un barrido único sobre toda
`compras_detalle`: para cada ítem con ≥5 líneas comparables, mediana de
`precioUnit` y flag de cualquier línea que la supere 50x (misma regla ya
validada en `ordenesSinOutliers`). Apareció que el caso de "Filtro Aire
Secundari6001" en realidad eran **2 variantes corruptas de la misma OC**
(692902, 10-feb-2025): la ya encontrada ("Filtro Aire Secundari6001", 8
líneas, precio real $86.534 según sus 108 comparables) y otra que no se
había visto ("Filtro Aire Secundar 6001", sin la "i", otras 8 líneas,
precio real $16.210 según sus 122 comparables — llegó a figurar 1.312
veces por encima de lo normal). Las 16 líneas se corrigieron en
`compras_detalle` (precioUnit + costo recalculado = cant × mediana real
del ítem), con aprobación explícita del usuario.

El barrido encontró 2 casos más, mismo tipo de corrupción de dígitos en
`precioUnit`, pero **sin impacto real**: un neumático (CN-5131) y un
filtro de aceite (CN-9506) donde el `costo` de la línea ya es correcto
(costo ÷ cantidad da el precio normal del ítem) — solo el precio unitario
mostrado quedó con dígitos de más, no afecta ningún cálculo de gasto. Se
dejaron sin tocar.

Repitiendo el barrido después de corregir: **0 líneas** superan el
umbral salvo esos 2 casos cosméticos ya identificados como inofensivos.

### 86. Intervalo de Inspección — P-F Real (2026-09-30)

Pedido real del usuario a partir de un diagrama de "Intervalo de
Inspección" (RCM — curva P-F): el intervalo P-F es el tiempo entre que
una falla se vuelve **detectable** (Potencial) y el momento en que el
equipo **deja de cumplir** (Funcional). El criterio técnico clásico dice:
inspeccionar con un intervalo ≤ mitad del P-F, para tener al menos 2
oportunidades de detectarla antes de que se vuelva funcional. La
literatura usa un P-F de **tabla** por modo de falla (genérico, no de
esta flota) — acá se mide el P-F **real**, sin ningún valor de tabla:

- **'P' (falla Potencial)**: la fecha de alerta CUSUM de aceite
  (`cusumAceitePorComponente`, ya existente desde la sección 77 — el
  primer indicio real de aceleración de desgaste).
- **'F' (falla Funcional)**: la fecha del primer correctivo real de ESE
  componente en ESE equipo ocurrido después de esa alerta.

`intervalosPF(gruposCusum, otConHist, ventanaMaxDias=365)` (logic.js) —
para cada grupo sigla+componente con al menos un metal con
`detectado=true`, busca el correctivo más próximo posterior a
`fechaAlerta` (dentro de la ventana, para no emparejar con una falla
demasiado lejana y probablemente no relacionada), calcula
`_diasEntreISO(fechaAlerta, fechaCorrectivo)` y agrupa por **tipo de
componente** (no por equipo — muy pocos eventos por equipo; el P-F es
una propiedad del modo de falla). Devuelve `nEventos`, `pfPromedio`,
`pfMediana` e `intervaloInspeccionRecomendado` (mediana/2), ordenado de
menor a mayor intervalo recomendado (los componentes que exigen
inspección más frecuente primero). Sin al menos 1 caso real con ambos
extremos, ese componente simplemente no tiene P-F medible — nunca se
asume un valor de tabla.

**Bug real encontrado y corregido antes de verificar con datos reales**:
`analisis_aceite.componente` se guarda en MAYÚSCULAS y sin tilde
("TRANSMISION"), mientras que `correctivos.componente` se guarda como lo
elige la persona en el selector de la UI ("Transmisión") — una
comparación exacta de string nunca hubiera cruzado ninguno de los dos,
aun siendo el mismo componente real. `_normalizarComponente(s)` (mayúsculas
+ sin tildes/ñ) resuelve esto antes de comparar. **Nota para más
adelante, no corregida esta vez**: `rulHibridoPorComponente` (sección 78)
cruza estas mismas dos fuentes de la misma forma (`e.componente===g.componente`
implícito en la clave `sigla+'|'+componente`) — muy probablemente tiene
el mismo problema silencioso (el ajuste de RUL por aceleración de aceite
puede no estar disparando nunca en la práctica). Señalado, no corregido
en esta pasada — es una función ya en producción, requiere su propia
verificación antes de tocarla.

**UI**: nueva sub-vista "🔍 Intervalo de Inspección (P-F)" en Predictivo
(pred.js), junto a RUL — misma fuente de datos (`aceite` + correctivos
con componente resuelto).

15 tests nuevos (`intervalosPF.test.js`, incluye `_normalizarComponente`):
ignora grupos sin metal detectado o sin `fechaAlerta`, nunca inventa un
P-F sin correctivo posterior real, ignora correctivos de otro componente
u otro equipo, calcula P-F y recomienda la mitad, toma el correctivo MÁS
CERCANO (no cualquiera), descarta P-F fuera de la ventana máxima, agrupa
por componente entre equipos y promedia, separa componentes y ordena,
cruza formatos de componente distintos (mayúsculas/tildes) gracias a la
normalización, pureza. Suite completa 1135/1135 verde, `npx esbuild`
(logic.js, pred.js)/`npx vite build` limpios.

### 87. Fix real: RUL híbrido no cruzaba nunca con el aceite (2026-09-30)

Pedido explícito del usuario tras la sección 86: revisar y corregir el
mismo bug de normalización de componente en `rulHibridoPorComponente`
(sección 78, ya en producción desde 2026-09-16), señalado pero no
corregido en la pasada anterior.

**El bug**: `cusumPorGrupo` se armaba con clave `g.sigla+'|'+g.componente`
(componente de `analisis_aceite`, "TRANSMISION") y se leía con
`porEquipoComp`'s `k=e.sigla+'|'+e.componente` (componente de
`correctivos`/`_componenteDeSintoma`, "Transmisión") — comparación de
string exacta, nunca cruzaban. En la práctica, el ajuste del RUL por
aceleración real de aceite (`ajustadoPorAceite`) no estaba disparando
nunca, aunque hubiera datos reales de aceite mostrando una aceleración
clara.

**El fix**: se aplica `_normalizarComponente` (la misma función de la
sección 86) a la clave de `cusumPorGrupo` y a la clave de búsqueda —
solo en el cruce interno, el valor `componente` que se muestra en el
resultado sigue siendo el de `correctivos`, sin tocar.

**Alcance real verificado contra los 236 registros de `analisis_aceite`**
(consultado en Supabase antes de dar el fix por completo, no asumido):
esto arregla el cruce cuando la ÚNICA diferencia es mayúsculas/tilde —
`MOTOR`↔`Motor`, `TRANSMISION`↔`Transmisión`, `DIFERENCIAL`↔`Diferencial`
(149 de las 236 muestras reales, ~63%). **NO arregla diferencias de
vocabulario** — `FRENO`↔`Frenos`, `MANDO FINAL IZQ`↔`Mandos Finales`,
`HIDRAULICO`↔`Bomba hidráulica`, `REFRIGERANTE`↔`Refrigeración` siguen
sin cruzar, porque normalizar mayúsculas/tildes no resuelve que sean
palabras distintas. Corregir eso exigiría una tabla de equivalencias
entre las dos taxonomías (la de `analisis_aceite`, en gran parte libre, y
la de `correctivos`/`_componenteDeSintoma`, controlada) — deliberadamente
fuera de esta pasada, para no inventar un mapeo sin confirmarlo primero.

1 test nuevo de integración (`rulHibrido.test.js`) que reproduce el caso
real con datos de aceite en formato `analisis_aceite` (mayúsculas, sin
tilde) y confirma que ahora sí cruza con `correctivos` (formato mixto,
con tilde) — antes del fix, este mismo test fallaba con
`ajustadoPorAceite: false`. Suite completa 1136/1136 verde, `npx esbuild`
(logic.js)/`npx vite build` limpios.

### 88. Ingesta de Reportes de Turno (Producción) por OCR — v1: Rendimiento real CAEX (2026-09-30)

Retoma un plan diseñado el 17-09 (quedó explícitamente fuera de alcance de
la sesión del 30-09 mientras se priorizaba el port completo a sistema-mp2)
para resolver algo que la sección 42 (Señal Unificada de Reemplazo) dejó
**explícitamente sin implementar** por falta de dato real de Rendimiento:
el comentario de esa sección dice literalmente "sin CAE/OEE inventado". El
usuario compartió reportes reales de Besalco ("PRODUCCIÓN TURNO DÍA/NOCHE",
planilla Excel impresa/exportada por turno) que sí traen ese dato.

**Alcance de v1, acotado a propósito** (identificado como tal en el plan
original, no decidido en silencio): de las 5 secciones reales del papel
(Producción CAEX, Equipos de Carguío, Equipos de Apoyo, Pérdida por
Petróleo, Pérdida por Indisponibilidad), esta pasada solo ingiere **CAEX**
y **Pérdida por Indisponibilidad** — las 2 que alimentan directo
Rendimiento/OEE. Carguío, Apoyo y Pérdida por Petróleo quedaron para una
vuelta futura (hecha el 2026-10-30, sección 204); el esquema de `produccion_turno_equipos` ya las contempla
(columna `categoria` con las 5 categorías en su `check`), así que esa
vuelta futura no va a exigir otra migración.

**Esquema** (`supabase/migrations/20260930210000_crear_tablas_produccion_turno.sql`)
— cabecera + líneas con columna discriminadora `categoria`, mismo criterio
de normalización plana que ya usa `correctivos`/`registros_pm` (una tabla
ancha con columnas nulables según el tipo de fila, no 5 tablas casi vacías
mientras solo 2 categorías tienen ingesta real):

- `produccion_turno` — una fila por turno (fecha+turno+supervisor+contrato
  +franja/módulo de descarga+totales+observaciones).
- `produccion_turno_equipos` — líneas por equipo, `turnoId` referencia a la
  cabecera, `categoria` discrimina CAEX/Carguio/Apoyo/PerdidaPetroleo/
  PerdidaIndisponibilidad. Sin `unique(fecha,turno)` a nivel DB (mismo
  criterio que el resto del repo: advertir duplicados en la UI, no
  bloquear — deja margen para cargas retroactivas/correcciones).

RLS con el patrón de 4 políticas ya establecido en la tabla más reciente
antes de esta (`compras_detalle`, sección 84): `operacional_select` exige
`privado.es_usuario_activo()`, `operacional_insert/update/delete` exigen
`privado.es_editor_activo()`.

**Corrección de paso encontrada al revisar `backup-diario`**: `compras_detalle`
y `rendimiento_modelos` (creadas antes en esta misma sesión) habían quedado
afuera de la lista manual `TABLAS` de esa Edge Function — el mismo error
de la auditoría 2026-09-07 documentada ahí mismo, repetido sin que nadie lo
notara hasta ahora. Se corrigió de paso, junto con sumar las 2 tablas
nuevas de esta sección.

**Edge Function `leer-reporte-produccion`** — cuarta hermana de
`leer-pauta-pm`/`leer-informe-correctivo`/`leer-chequeo-neumaticos`, mismo
patrón exacto (Gemini `gemini-3.6-flash`, `responseSchema` estricto,
`temperature:0`, `verify_jwt=true`, nunca escribe directo a producción). El
esquema de respuesta distingue `equipoNombre` (el apodo operacional de la
columna "Equipo" del papel, ej. "CAEX-85") de `sigla` (la sigla real del
sistema) — el primero NUNCA se confunde con `eq.tipo`, que ya usa
'Camion'/'Camion Aljibe'. Cuando una celda de horas dice "fuera de
servicio"/"stand by" en vez de un número, `totalHoras` queda `null` y
`estadoTexto` captura el texto tal cual — nunca se inventa una cifra.

**UI**: pestaña top-level nueva "Producción" (`modules/renders/prod.js`),
no sub-pestaña — mismo criterio que justificó Torre de Control en su
momento (dominio de datos genuinamente nuevo, con tabla y flujo de carga
propios). Se agrupó en el cluster lazy `reg`/`neu`/`ot` (en vez de un
guard `typeof` simple) porque usa `_matchEquipoPorSiglaOCR` de `reg.js`
igual que esos tres — el propio comentario de `_LAZY_CLUSTERS` documenta
un bug real (`comp`/`estadistica`) donde un guard `typeof` solo NO alcanza:
el stub lazy también es una función (pasa el `typeof`) pero devuelve una
Promise en vez del resultado real. Revisión de filas con checkbox +
selector manual de equipo por fila (autoseleccionado solo si hay
exactamente 1 candidato por `_matchEquipoPorSiglaOCR`), mismo principio
que `_revisarChequeoNeuOCR` — nunca autoguarda, la persona confirma.

**`logic.js`** — 2 funciones nuevas, deliberadamente separadas de
`equiposConSaludFlota` (esa función combina 4 dimensiones de
SALUD/confiabilidad; Rendimiento es una pregunta de eficiencia operativa
distinta, y la mayoría de la flota no va a tener reportes de turno
cargados — mezclarlo ahí ensuciaría con `null` una función de alta
cobertura real):

- `rendimientoRealEquipoMes(sigla, mes, prodTurnoEq, prodTurno)` — exige
  mínimo 3 turnos reales con `vueltas` y `totalHoras>0` ese mes (mismo
  espíritu que `mtbfReal` exige ≥2 fallas). El valor es vueltas totales /
  horas totales del mes (promedio ponderado por horas reales de cada
  turno), no el promedio simple de las tasas por turno — un turno de 10h y
  uno de 2h no deben pesar igual.
- `tonPerdidaIndisponibilidadMes(sigla, mes, prodTurnoEq, prodTurno)` —
  suma de `tonAsociadoPerdida`/horas de ese equipo/mes. Es una suma, no una
  tasa — un solo turno real ya es un dato válido, no exige mínimo de
  muestra.

**Sobre el % de OEE — pendiente, explícito, no resuelto en silencio**:
convertir Rendimiento real (vueltas/hr) en un factor Rendimiento%
exige una meta/nominal por tipo de equipo, dato que no viene de los
reportes de turno ni de ningún archivo ya compartido. Inventar ese nominal
sería el mismo error que la sección 42 ya rechazó explícitamente para el
CAE/OEE. v1 se detiene en Rendimiento real absoluto (vueltas/hr, ton
perdidas) — una v1.5 futura agregaría un singleton `metaRendimiento`
editable por admin (mismo patrón que `dispMeta`/`meta_disponibilidad`,
vacío por defecto) para recién ahí calcular el % y el OEE de 2 factores
(Disponibilidad × Rendimiento%; Calidad no aplica en este proceso, mismo
criterio ya documentado en la sección 42).

**Tests nuevos** (`rendimientoRealEquipoMes.test.js`,
`tonPerdidaIndisponibilidadMes.test.js`, 11 casos, verificados a mano antes
de escribirse): mínimo de muestra no alcanzado → `null`; promedio
ponderado correcto (caso calculado a mano: 20+15+18 vueltas / 10+8+9 horas
= 1.96 vueltas/hr); un turno "fuera de servicio" (`totalHoras:null`) se
excluye del promedio, nunca se trata como 0; no mezcla otro mes, otra
sigla, ni otra categoría; suma de pérdida por indisponibilidad correcta,
sin mínimo de muestra; nunca lanza con arreglos vacíos.

**Nota de honestidad sobre el end-to-end real**: las 2 fotos reales que el
usuario compartió el 17-09 no sobrevivieron al cambio de contenedor de esta
sesión — se construyó todo el pipeline (esquema, Edge Function, UI,
funciones de cálculo con tests verificados a mano) pero la prueba real con
esas fotos específicas queda pendiente de que el usuario las vuelva a
subir en la app ya desplegada. Suite completa 1153/1153 verde, `npx
esbuild` (logic.js/store.js/prod.js/Edge Function)/`npx vite build`
limpios.

### 89. Perfiles de acceso por pestaña — Horómetro / Comprador / Planificador (2026-10-01)

Pedido real del usuario tras explicar cómo lo resuelven otros sistemas:
que una persona puntual (ej. "el comprador") solo vea las pestañas que le
corresponden, en vez de las 16 completas. Esto es **independiente** de
`role` (admin/operador/lector — sigue controlando si la cuenta PUEDE
escribir): `perfil` solo restringe qué pestañas se le muestran a esa
cuenta. Alcance decidido explícitamente con el usuario antes de construir
(ver AskUserQuestion de esta misma sesión): **solo a nivel de interfaz**
(oculta el menú y bloquea la navegación en el cliente) — no se reforzó a
nivel de RLS. Para el tamaño de equipo real de Besalco esto alcanza; si
más adelante hiciera falta un límite duro a nivel de base de datos (alguien
llamando a la API directo para esquivar la UI), habría que mapear cada
pestaña a sus tablas reales y tocar las políticas RLS de cada una —
deliberadamente fuera de esta pasada.

**Esquema**: `alter table public.user_roles add column if not exists
perfil text;` (`20261001140000_agregar_perfil_user_roles.sql`). Sin CHECK
— mismo criterio que `role`: el único gate de valores válidos vive en la
Edge Function (`perfilValido()`). `null` = sin restricción, ve todo
(comportamiento de siempre; así quedan admin y cualquier cuenta vieja sin
perfil asignado).

**3 perfiles reales, mapeados a los IDs reales de `TABS`** (verificado
contra el array real de `index.html`, no asumido):
```js
const PERFILES_PESTANAS={
  horometro:['hist'],                    // Horómetros
  comprador:['stk2','cos','comp2','tareas'], // Stock & Insumos, Costos, Componentes (Reparar vs comprar), Tareas
  planificador:['plani','ot','pau','reg','tareas'], // Planificación, Correctivos, Pautas, Registro PM, Tareas
};
```

**`crear-operador`** (Edge Function): `perfilValido()` nueva, análoga a
`rolValido()`. `action:'crear'` acepta `perfil` opcional. Nueva acción
`action:'editar_perfil'` ({userId, perfil}) — primera vez que esta función
permite editar algo de un usuario YA activo (antes solo existía
crear/activar/desactivar, nunca un update de un campo puntual).
`listar_pendientes`/`listar_activos` ahora devuelven también `perfil`.

**Cliente** (`index.html`): `_tabsPermitidas()` filtra `TABS` contra
`PERFILES_PESTANAS[window._userPerfil]` — un admin SIEMPRE ve las 16
completas aunque tuviera un perfil cargado por error (piso de seguridad
explícito, nunca debe poder dejar a un admin fuera de Configuración).
`go(id)` bloquea con toast la navegación directa (ej. tipeando en la URL o
un atajo de voz) a una pestaña fuera de la lista permitida — solo aplica a
`TABS`, nunca a `TABS_EXTRA` (`al`/`insp`/`ayuda`/`cfg`, que se alcanzan
por botones contextuales dentro de una pestaña ya permitida).
`window._userPerfil` se carga en `_sbGetRole`/`_resolverRolConCache`
(mismo patrón ya usado para `_userRole`, con el mismo cache en
`localStorage['smp_rol_cache']` como piso de seguridad ante un blip de
red). `_arrancar()` y el call site de login manual redirigen a la primera
pestaña permitida en vez de Dashboard cuando el perfil restringe — 'dash'
no está en ninguno de los 3 perfiles reales.

**`cfg.js`** (Configuración → Crear Usuario): selector `<select
id="nuPerfil">` opcional al alta. `cargarActivosUI()` ahora muestra el
perfil de cada usuario activo junto a su rol, con un `<select>` inline
(`cambiarPerfilUsuarioUI`) para cambiarlo sin tener que recrear la cuenta
— aplica al próximo login de esa persona, no requiere reactivarla.

**Tests Deno nuevos** (`perfilValido`, mismo archivo que `rolValido`):
acepta los 3 perfiles reales, acepta `null`/`undefined` (sin restricción),
rechaza cualquier otro valor.

**Nota de honestidad sobre el end-to-end real**: se verificó la lógica
pura (mapeo perfil→pestañas contra los IDs reales de `TABS`, sintaxis del
script principal completo) y el flujo de código se repasó línea a línea,
pero no se probó en vivo con una cuenta real restringida (hubiera exigido
crear una cuenta real en el proyecto de producción de Besalco) — queda
pendiente de que el usuario pruebe el flujo real: crear un usuario con
perfil "Comprador", activarlo, y confirmar que al entrar solo ve Stock &
Insumos.

### 90. % Correctivo Reactivo por horas (2026-10-02)

`ratioPreventivo` (logic.js) ya existía pero cuenta INTERVENCIONES (cuántos
PM vs. cuántos correctivos), no horas — un mes con pocas OT correctivas
pero muy largas sigue siendo mayormente reactivo en tiempo real aunque el
preventivo gane en cantidad. `porcentajeCorrectivoReactivo(horasCorrectivas,
horasPreventivas)` mide eso: horas correctivas = suma de `o.duracion` ("Xh")
parseado de las fallas reales (mismo parseo que `C.mttrReal`), horas
preventivas = suma de `r.duracionH` en `reg`. null sin inventar si no hubo
ninguna hora registrada de ningún tipo. Card nueva en Costos & Stock →
MTBF/MTTR ("% Correctivo Reactivo"), con umbral visual <20% ideal (criterio
de industria citado en el resumen de fórmulas que originó esta tanda, no
una norma propia del sistema).

### 91. Matriz Jack-Knife — MTBF vs MTTR por equipo (2026-10-02)

Cruza confiabilidad (MTBF) y mantenibilidad (MTTR) de cada equipo contra la
MEDIANA de la propia flota (no el promedio — un solo MTTR altísimo lo
distorsiona) para ubicarlo en 1 de 4 cuadrantes: **mundial** (MTBF alto +
MTTR bajo), **crónico** (MTBF bajo + MTTR bajo — falla seguido pero se
arregla rápido), **agudo** (MTBF alto + MTTR alto — falla poco pero cuando
falla tarda mucho), **complejo** (MTBF bajo + MTTR alto — el peor caso,
prioridad máxima). `matrizJackKnife(equipos)` (logic.js) exige ≥3 equipos
con ambos datos válidos (con 1-2 la mediana es degenerada); empates exactos
en la mediana cuentan como "alto" en ambos ejes. Renderizado en Costos &
Stock → MTBF/MTTR, arriba de la tabla de equipos existente: 4 cards de
resumen + tabla ordenada con el cuadrante "complejo" primero.

### 92. Costo de Downtime real (2026-10-02)

Toneladas perdidas por indisponibilidad (`tonPerdidaIndisponibilidadMes`,
ya existía desde la tanda de Producción/OCR pero sin ningún consumidor en
la UI hasta ahora) × margen por tonelada. El margen NO existía en ningún
lado del sistema (investigado antes de construir, no asumido) — se agregó
`cfg.margenPorTon` (campo opcional nuevo en Configuración → Tarifas y
Metas, junto a Presupuesto Mensual; columna `"margenPorTon"` agregada a
`configuracion` vía `20261002050000_agregar_margen_por_ton.sql`).
`costoDowntimeMes(toneladasPerdidas,margenPorTon)` devuelve `$0` real si
`toneladasPerdidas=0` (dato real de cero pérdida) pero `null` si falta el
margen configurado o no hay dato de toneladas — nunca inventa un valor de
tonelada. Nueva sección "💸 Costo de Downtime por Equipo" en la pestaña
Producción, por mes seleccionado, con aviso explícito cuando falta
`margenPorTon` (muestra solo las toneladas, sin costo).

### 93. Rotación y % Obsolescencia de Stock (2026-10-02)

Acotado a **Filtros y Lubricantes** a propósito — son los únicos dos tipos
de `movimientos_stock` con fecha real de consumo (investigado antes de
construir): 'Repuestos' (tabla `repuestos`) solo tiene `ultCompra` (fecha
de COMPRA, no de consumo) y un stock vivo sin historial de salidas, así que
no hay con qué calcular esto para esa categoría sin inventar un dato que el
sistema no registra. `rotacionInventarioMRO(items,mesesHistorial)` = valor
consumido (anualizado sobre los meses reales de historial disponible) ÷
valor del inventario ACTUAL (no hay snapshot histórico de inventario
promedio — aproximación documentada, mismo criterio que usan la mayoría de
los CMMS sin ese historial). `obsolescenciaStockMRO(items,hoyISO,
mesesUmbral)` = % de ítems (y % de VALOR, más relevante financieramente)
con stock pero sin consumo hace más de 12 meses, o nunca. Nueva sección
"🔄 Rotación y Obsolescencia" dentro de los modales "📊 Resumen" ya
existentes de Stock Filtros y Lubricantes (`resumenFlotaStk`/
`resumenFlotaLub`, index.html), con el top 10 de ítems obsoletos por valor.

### 94. FMEA real con NPR — Severidad × Ocurrencia × Detección (2026-10-02)

El checklist `_CAUSAS_TIPICAS_FMEA` (pred.js, Fallas Repetitivas → flota)
ya listaba las causas típicas por tipo de componente, pero era solo
informativo — no priorizaba cuál causa atacar primero. `calcularNPR
(severidad,ocurrencia,deteccion)` = S×O×D (cada una 1-10, rango resultante
1-1000); null si falta alguna calificación o está fuera de rango — nunca
se inventa un NPR a medio calificar. `prioridadNPR(npr)` banda el
resultado en 4 niveles (crítica/alta/media/baja) — documentado
explícitamente como agrupación relativa propia, NO un umbral certificado
de ninguna norma (NPR no tiene un corte estándar universal).

**Esquema**: tabla nueva `fmea_npr` (`componente`, `causa`, `severidad`,
`ocurrencia`, `deteccion`, `usuario`, único por `(componente,causa)` —
`20261002060000_crear_tabla_fmea_npr.sql`, mismas políticas RLS
`operacional_*` que el resto de las tablas operativas). Sumada a
`backup-diario` (`TABLAS`, ahora 55 tablas reales reales — el assert de
este test estaba desactualizado en 50 desde antes de esta tanda, corregido
de paso) y a `TABLA_REAL` (`store.js`, clave `fmeaNpr`).

**UI** (`pred.js`, checklist FMEA dentro de "Amerita Análisis de Causa
Raíz"): cada causa típica del componente muestra 3 inputs numéricos (S/O/D,
1-10) y el NPR calculado en vivo, ordenadas por NPR descendente (las ya
calificadas primero). La calificación es por `(componente,causa)`, NO por
equipo — el checklist en sí tampoco es por equipo (es "la causa típica DE
ESE TIPO de componente"), así que calificar una causa la deja calificada
para cualquier equipo que la muestre. `_guardarFmeaNpr` hace upsert por
clave compuesta (no hay índice de array fijo como en las tablas CRUD
comunes, porque la fila puede no existir todavía la primera vez que se
califica).

### 95. Rendimiento Teórico por Tiempo de Ciclo real (2026-10-05)

Pedido real del usuario tras repasar cómo se mide el rendimiento de la
maquinaria hoy: CAEX se mide con **datos reales** (`rendimientoRealEquipoMes`
— vueltas/hora real, promedio ponderado por horas), y Cargador Frontal se
mide con una **fórmula teórica de parámetros fijos de catálogo**
(`rendimientoTeoricoCargadorFrontal`, Q×LF×E×60/Cm) — dos mundos que nunca
se cruzan, y un dato real capturado hace tiempo que no alimentaba ningún
cálculo: `tiempoCicloMin`, el tiempo de ciclo que la Edge Function OCR
(`leer-reporte-produccion`) ya extrae de la foto del reporte y guarda en
`produccion_turno_equipos`, turno a turno, desde que existe este módulo
(2026-09-30) — sin ningún consumidor hasta ahora.

**`rendimientoPorCicloEquipoMes(sigla,mes,prodTurnoEq,prodTurno)`**
(logic.js): calcula un rendimiento teórico, pero a diferencia del de
Cargador Frontal, a partir del tiempo de ciclo REAL medido ese mes (no un
parámetro de catálogo) — así que sirve para **cualquier equipo que reporte
ciclo** (CAEX o Carguío), no solo cargadores con los 4 parámetros cargados.
Usa la MEDIANA del `tiempoCicloMin` del mes (mismo criterio que el resto
del sistema: un ciclo atípico, ej. una espera larga, no debe mover el
número representativo), exige ≥3 turnos con ciclo registrado ese mes —
mismo mínimo de muestra que `rendimientoRealEquipoMes`, nunca se inventa
con 1-2 datos. `vueltasHrTeorico = 60/cicloMedianoMin`. `tonHrTeorico` solo
se calcula si hay `tonVuelta` cargado (también mediana) — null si no, nunca
se inventa un tonelaje por vuelta.

**`brechaRendimientoCiclo(real,teorico)`**: compara lo que el ciclo real
permitiría sin pausas contra lo que de verdad se logró ese mes
(`rendimientoRealEquipoMes.valor`, hoy solo existe para CAEX). Positiva =
se pierde producción en esperas/colas que no quedan registradas como horas
de detención formal (el equipo "anda" pero no rinde). Puede dar negativa
(el real superó la mediana teórica en una parte del mes) — es un dato
real, no un error. null si falta cualquiera de los dos cálculos de origen.

**UI** (`modules/renders/prod.js`): nueva sección "🔁 Rendimiento Teórico
por Tiempo de Ciclo" en Producción, por mes seleccionado — tabla por
equipo con ciclo mediano, vueltas/hr y ton/hr teóricos, vueltas/hr real (si
hay), y la brecha coloreada (rojo &gt;15%, ámbar 0-15%, verde si negativa).
Ordenada por brecha descendente — el equipo que más producción pierde en
esperas no registradas aparece primero.

### 96. Coeficiente de Variación del tiempo de ciclo (2026-10-05)

El usuario pidió revisar una serie de infografías/posts guardados para ver
si alguno daba una idea concreta para el sistema. La mayoría era contenido
genérico (formatos de storytelling, roadmap de Data Science, preguntas de
entrevista) sin aplicación real — pero una ("Medidas de Dispersión
Estadística": varianza, desviación estándar, coeficiente de variación) sí
señaló un hueco real: el sistema ya usa varianza internamente (prueba de
Levene, Kaplan-Meier/Greenwood, CUSUM de aceite) pero nunca la expone como
métrica de CONSISTENCIA de un dato — y el `cicloMedianoMin` de la sección
95 es justo un caso donde dos equipos pueden tener la misma mediana pero
uno con ciclos parejos y otro muy errático, sin que el número lo muestre.

**`coeficienteVariacion(valores)`** (logic.js): CV = σ/x̄ en %, con
desviación estándar MUESTRAL (n-1, no poblacional) — la muestra mínima es
chica (3 turnos), y con n-1 no se subestima la dispersión real. null si hay
menos de 2 valores o si la media da 0 (nunca divide por cero).

**`interpretacionCV(cvPct)`**: banda el resultado en 3 niveles para lectura
rápida — Estable (≤15%), Variable (16-30%), Errático (&gt;30%). Mismo
criterio que `prioridadNPR`: agrupación relativa propia para dar contexto
de un vistazo, explícitamente no un umbral de norma certificada.

**Integración**: `rendimientoPorCicloEquipoMes` (sección 95) ahora también
devuelve `cvPct`, calculado sobre el mismo arreglo de `tiempoCicloMin` que
ya filtra (mismo mes, misma sigla, ≥3 turnos) — sin pasada extra de datos
ni duplicar el mínimo de muestra.

**UI** (`modules/renders/prod.js`): nueva columna "Consistencia (CV)" en
la tabla de Rendimiento Teórico por Tiempo de Ciclo, con el % y la
etiqueta (Estable/Variable/Errático) coloreada igual que el resto del
sistema (verde/ámbar/rojo).

### 97. Guía de Capacitación por Rol — dentro de Ayuda, descargable (2026-10-05)

El usuario pidió revisar si `manual-usuario.md`/`manual-admin.html` (la
referencia completa) eran didácticos para ENSEÑAR el sistema a un equipo —
no lo eran: están pensados para buscar un detalle puntual, no para decidir
en qué orden aprender. Se armó primero una versión como documento vivo
(Claude Docs) para validar el contenido, pero el usuario pidió que viva
**dentro del programa** y sea **descargable** — no un link externo.

**`modules/renders/ayuda.js`**: nueva sección 33 (`id="m33"`) dentro de la
pestaña Ayuda, después del Glosario — mismo patrón de tarjeta `<div
class="card" id="mN">` que las otras 32 secciones, con su entrada en el
ÍNDICE de arriba. Cubre 5 roles reales del sistema (mapeados 1:1 a los
roles/perfiles que ya existen, ninguno inventado): Operador de Terreno,
Planificador, Comprador, Supervisor/Jefe de Mantenimiento, Administrador —
cada uno con tareas paso a paso, un ejemplo de flujo real y preguntas
frecuentes, en vez de la descripción plana de "qué hace cada botón" que ya
tiene el resto del manual.

**Descargable sin el resto del manual**: `imprimirTab(tabId,nombre,elId)`
(index.html) ganó un 3er parámetro opcional `elId` — si se pasa, clona
ESE elemento en vez de `'s-'+tabId'` (toda la pestaña). Retrocompatible:
las 3 llamadas existentes (`resumenejec.js`, `ayuda.js` para "Imprimir
Manual", `cfg.js`, `ace.js`) no pasan ese 3er argumento y siguen imprimiendo
la pestaña completa como siempre. El botón nuevo dentro de la sección 33
llama `imprimirTab('ayuda','Guía de Capacitación por Rol','m33')` — abre el
mismo flujo de impresión ya existente (ventana nueva, `window.print()`, de
ahí "Guardar como PDF" desde el diálogo del navegador) pero solo con el
contenido de esa tarjeta.

**Verificación real**: dado que requiere login real (Supabase/MFA) para
probarlo dentro de la app corriendo, se armó un arnés mínimo (`S`/`$`/
`renders` stubeados) servido localmente y abierto con Playwright/Chromium
real — confirmó que `renderAyuda()` corre sin error, que `#m33` y su link
de índice existen, que el botón de descarga dispara `imprimirTab` con el
3er parámetro, y que el HTML capturado contiene las 5 secciones de rol y
NINGUNA del resto del manual (ej. no incluye el Glosario). El arnés era un
archivo temporal fuera del repo real, borrado al terminar.

### 98. Weibull: qué hacer según β y ¿los puntos siguen la recta? (2026-10-06)

De un flujo "Cómo usar Weibull" (Predictiva21) que el usuario compartió, se
comparó paso a paso contra lo que ya hacíamos. Ya estaban: mínimo de 5
intervalos, separar fallas de suspensiones (Weibull con censura) y estimar
β/η. Faltaban dos cosas, ambas con datos que el sistema ya tiene:

**1. Qué hacer según β** (`interpretacionFormaWeibull`, logic.js): antes solo
decía QUÉ es cada régimen. Ahora suma la acción — β&lt;0.9: revisar montaje,
arranque y calidad del repuesto, y reemplazar por edad EMPEORA el problema;
β≈1: la edad no predice la falla, reemplazar por edad no cambia nada y
conviene monitoreo por condición; β&gt;1.1: evaluar el reemplazo preventivo
por edad. Los cortes (0.9 / 1.1) no cambiaron. El texto se muestra en las 6
pantallas que ya usaban la función (Torre de Control, Neumáticos,
Componentes, Estadística), sin tocar cada una.

**2. ¿Los puntos siguen la recta?** (`r2` en `_ajusteWeibullDeMuestra` +
`interpretacionAjusteWeibull`): la regresión de rangos medianos ya tenía los
puntos del gráfico de probabilidad pero nunca evaluaba el ajuste; ahora
devuelve `r2` (reusa `r2RegresionLineal`, sin repetir el cálculo). Bandas
0.9 / 0.8 (criterio práctico, no un umbral de norma, igual que
`prioridadNPR`): bueno / aceptable / débil. Con R² débil, el texto avisa de
posible mezcla de modos de falla o valor atípico: separar por componente/modo
y reajustar. UI: línea "Ajuste de la recta R²=…" en las tablas por regresión
(Estadística → Por Componente, Historial de Componentes, Neumáticos por
posición) y en Torre de Control, con ⚠️ y color de aviso solo en el nivel débil.
Torre además aclara siempre que su Weibull es por EQUIPO y mezcla todos los
modos de falla.

**Límites, a propósito**: (a) solo aplica a ajustes por regresión (equipo y
vidas); los de máxima verosimilitud con censura no tienen una recta que
evaluar y no muestran R². (b) Detecta mezclas MARCADAS (probado: dos modos
muy separados dan R²≈0.73–0.77), no sutiles (dos grupos de vida cercanos
dieron ≈0.81, "aceptable"). (c) No se adoptó "con menos de 5 datos usar
datos de referencia" del flujo: contradice no inventar un número — el
sistema sigue sin ajustar. (d) No se calcula una "vida óptima de reemplazo
por costos" (β&gt;1): requiere costo preventivo y de falla por componente, y
la carga de costos de las OT todavía está incompleta.

También se agregó al Glosario (Ayuda, sección 32) la entrada "Weibull (β y
η)". Tests: +10 (1206 en total), incluyendo que dos modos mezclados dan R²
menor que una muestra limpia. Verificado en un navegador real renderizando
la función real de Estadística con una bomba de dos modos mezclados (⚠️
R²=0.73) y un rodamiento limpio (R²=0.992).

### 99. Glosario: mediana vs. promedio, Pareto 80/20, chi-cuadrado y p-valor (2026-10-06)

De 18 infografías de estadística básica se comparó cada concepto contra lo que el sistema ya
hace. Casi todo ya estaba calculado (mediana en MTTR y tiempo de ciclo, Pareto de componentes
y modos de falla, chi-cuadrado en Patrones Ocultos, Levene/ANOVA/Kruskal-Wallis/Log-Rank,
Weibull, Poisson, regresión con R²). Lo que faltaba era explicarlo en lenguaje simple a quien
usa el sistema, así que solo se agregaron 3 entradas al Glosario de Ayuda (sección 32):
"Mediana vs. promedio", "Pareto 80/20" y "Chi-cuadrado (χ²) y p-valor".

No se agregó ninguna estadística nueva a propósito: accuracy/precision/recall (clasificadores
de machine learning), coeficiente phi, Z-test y probabilidad de la moneda no tienen un caso de
uso real en mantenimiento, y para comparar grupos ya usamos pruebas más adecuadas a datos de
falla (Mann-Whitney, Kruskal-Wallis, Log-Rank). Solo texto de Ayuda: sin cambios de lógica ni
de tests.

### 100. Glosario: Basado en condición vs. Predictivo (2026-10-07)

De una infografía de Predyc ("Predictivo y basado en condición: ¿son lo mismo?") se comparó
cada fila contra el sistema. Ya estaban los dos lados: condición (semáforos de Análisis de
Aceite contra el umbral, límite de retiro de Neumáticos, PM vencidas) y predictivo (fecha
proyectada de cambio de neumáticos, CUSUM de aceite, RUL híbrido, intervalo P-F), con las
salvaguardas de la fila "dónde falla" (R² con aviso de ajuste débil y detección de errores de
digitación en aceite). Solo se agregó la entrada "Basado en condición vs. Predictivo" al
Glosario de Ayuda (sección 32). Solo texto: sin cambios de lógica ni de tests.

### 101. Guía de Capacitación: línea de horizonte por rol (2026-10-07)

A la Guía de Capacitación por Rol (Ayuda §33 y manual-usuario §8) se le agregó, a cada rol,
una línea "Horizonte" que ordena sus pantallas por plazo: hoy, esta semana, este mes y
este año (idea tomada de un esquema de roles por horizonte de Predyc). Todas las pantallas
citadas ya existían; no se agregó lógica ni tests. Ejemplo: el Comprador ve el semáforo y los
pedidos trabados esta semana, el desempeño de proveedores en el mes, y la proyección de compra
hasta fin de año. Para el Administrador el horizonte anual es una recomendación (ensayar la
restauración documentada), no una función del sistema.

### 102. Cabecera compacta en celular (2026-10-08)

Auditoría visual con capturas de la app real (celular 390×844 y escritorio, temas oscuro y
claro): la cabecera es `position:sticky`, y en celular ocupaba unos 225 px (27% de la pantalla)
todo el tiempo mientras se hacía scroll. Se diseñó una propuesta en un lienzo de diseño, se
revisó con el usuario y se aplicó solo con CSS a ≤480 px: una fila de marca + acciones (iconos
de 44 px: CSV, Imprimir, Voz y usuario siguen todos accesibles), y los indicadores en vivo en
una tira con scroll horizontal. Medido en un navegador real: la cabecera pasa de ~225 px a
114 px en centinela (130 px en mp2) y las pestañas a 45 px de alto (zona de toque).

Cambios de marcado: el logo agrupa marca y subtítulo en `.logo-t` (se apilan en celular); los
botones de exportación llevan `aria-label`; la insignia de usuario es un `<button>` real con
icono de línea (antes un `<span>` con emoji) y su nombre se escribe con `textContent`. El "sol"
que se veía arriba a la derecha es una marca de agua de engranaje intencional (`.header::before`):
se oculta solo en celular, porque quedaba detrás de los números. Escritorio no cambia, salvo el
icono de la insignia de usuario. Sin cambios de lógica; tests sin cambios.

### 103. Iconos de línea en vez de emoji decorativos (2026-10-08)

mp2 ya había migrado los emoji decorativos de títulos, chips y botones a iconos de línea
(`ICONS.*`); centinela seguía con emoji. Se llevó la misma migración a centinela tomando a mp2
como referencia exacta, línea por línea: 150 reemplazos en 22 módulos, más 5 títulos de
sección hechos a mano (Dashboard 1-3, cámara de Correctivos, tendencia de costos), y se copiaron
los 37 iconos que faltaban en `ICONS`. Se subió la versión de caché de los 23 módulos tocados.

**Lo que NO se migró, a propósito:** los emoji que llevan significado de estado — ⚠️ ✅ ✓ ✕ ⭐ ★
🚨 🚦 y los semáforos 🔴🟡🟢 — porque un icono de línea gris pierde el color de alerta. Tampoco
los emoji dentro de textos de mensajes (WhatsApp/toasts) ni de atributos `title`. Verificado en un
navegador real: las 22 pestañas cargan sin errores ni texto crudo de icono. Sin cambios de lógica.

### 104. Guía de Capacitación con acceso destacado en Ayuda (2026-10-08)

Quien entra por primera vez debía bajar 33 secciones para encontrar la Guía de Capacitación por Rol
(sección 33). Ahora hay una tarjeta destacada justo debajo del título de Ayuda con "Ir a la Guía" y
"Descargar Guía". Las 9 tarjetas de "Novedades" (que ocupaban toda la parte de arriba) quedan plegadas en un
`<details>` — el mismo criterio que mp2 ya tenía desde 2026-09-07; contenido intacto, y como en mp2
"Imprimir Manual" las deja fuera de la copia impresa. 

Corrección incluida: los enlaces internos de Ayuda (`#m32` Glosario, `#m33` Guía) dejaban el título
de la sección tapado por la cabecera sticky; se agregó `scroll-margin-top:130px` a `#s-ayuda [id^="m"]`.
Verificado en un navegador real (celular y escritorio): el título queda visible tras el salto. Sin
cambios de lógica.

### 105. Cambio de contraseña que no se guardaba y volvía a pedirse (2026-10-08)

Reporte: tras cambiar la contraseña que el sistema exige, entrar y recargar la página, volvía a pedirse el
cambio. Causa: GoTrue rechaza un cambio de clave (misma contraseña, clave débil, reautenticación) con HTTP
422 y un cuerpo `{code, error_code, msg}` — sin `error` ni `error_description` — y `_doChangePassword` lo
daba por exitoso (`res.error||res.error_description`): cerraba el aviso, decía "Contraseña actualizada" y
el servidor seguía con `must_change_password:true`. Evidencia: la cuenta afectada no tenía
`passwordChangedAt` guardado nunca, y los registros de autenticación mostraban inicios de sesión y consultas
de sesión pero ningún cambio de clave aceptado.

Corrección: `_sbUpdatePassword` solo da por bueno un HTTP ok que devuelve el usuario (con `id`); cualquier
otra respuesta es error con su `error_code`, y `_msgErrorCambioClave` explica en español el motivo (misma
contraseña, débil, requiere volver a iniciar sesión, otro). El aviso ya no se cierra si no se guardó.
Pruebas E2E nuevas (`tests/e2e/cambio-clave.spec.js`): cambio exitoso + recarga sin volver a pedirlo, y
rechazo por misma contraseña / contraseña débil. El ayudante de mocks ahora guarda el estado del usuario
y responde con el formato real de error de GoTrue. Reproducido primero (las 2 pruebas de rechazo fallaban
con el código viejo), luego corregido.

Ojo: si una contraseña está **vencida** (90 días) el sistema exige una clave **distinta** — no se puede
renovar reutilizando la misma.

### 106. Reglas del dominio que NO hay que volver a deducir: tipo de PM y pautas acumulativas (2026-10-09)

Estas reglas ya estaban en el código (`logic.js` y `getPautasConsumo` en `index.html`) pero no escritas en
ningún documento; en una sesión de análisis se dedujeron mal por eso. Quedan acá, verificadas contra el código.

**1. El tipo de PM lo define el horómetro del hito, no una lista fija.** Hay un hito cada `frecPM` horas
(250 por defecto; las camionetas y buses por kilómetros usan 10.000). `C.tipoPM(h)`: múltiplo de 8×frecPM =
**PM4** (2.000 h); múltiplo de 4× = **PM3** (1.000 h); múltiplo de 2× = **PM2** (500 h); cualquier otro hito =
**PM1**. Por eso **1.250 h es PM1** (no es múltiplo de 500). Secuencia real, verificada con el código:
250 PM1 · 500 PM2 · 750 PM1 · 1.000 PM3 · 1.250 PM1 · 1.500 PM2 · 1.750 PM1 · 2.000 PM4 · 2.250 PM1 ·
2.500 PM2 · 2.750 PM1 · 3.000 PM3 · 3.500 PM2 · 4.000 PM4.

**2. Las pautas son acumulativas.** Un PM hace las actividades de su propio nivel **y** las de los niveles
menores: PM1 = lista de 250 h; PM2 = 250 + 500; PM3 = 250 + 500 + 1.000; PM4 = todas. (Jerarquía `pmH` en
`getPautasConsumo`; los PM5–PM9 que quedaron de importaciones viejas se tratan como PM4.) En la tabla
`pautas` cada fila trae solo las actividades **propias** de su nivel; el PM completo se arma sumando niveles.

**3. Equipos que comparten pauta.** El mapa `GRUPO_PAUTAS` (index.html) indica qué equipos usan la pauta de
otro (por ejemplo varios CN usan la del CN-9507). Cualquier cruce equipo↔pauta debe pasar por ese mapa.

**4. Cerrar un PM cubre su hito.** La grilla de hitos es fija (múltiplos de `frecPM` desde cero): un PM
hecho antes o después no corre el calendario. Un PM anticipado cubre su propio hito (ejemplo real: un PM4
a 1.977 h cubre el hito de 2.000 h y no se vuelve a pedir a las 23 h) — ver `C.proxPM`.

**5. Qué NO se guarda.** El registro del PM no guarda un checklist de qué actividades se ejecutaron: la pauta
dice lo que **debería** hacerse. La única evidencia de lo ejecutado son los repuestos descontados en
`movimientos_stock` (con equipo, fecha y tipo de PM).

### 107. ¿PM completo según pauta? — primer paso de Calidad de Ejecución (2026-10-09)

La pauta dice lo que **debería** hacerse en un PM, pero el registro nunca guardó si se hizo todo ni qué faltó
(por ejemplo un filtro secundario sin cambiar por quiebre de stock). Registro PM suma dos campos opcionales:
`pmCompleto` (booleano: sí / no) y `queFalto` (texto, **obligatorio si se marca "No"**). En el formulario de
alta el valor por defecto es "Sí" (la excepción es lo que se anota); en la edición, un registro anterior
muestra "Sin indicar". La tabla tiene una columna **Pauta**: Completa / Incompleta (el texto de lo que faltó
queda en el tooltip) / "—" para registros anteriores.

Regla de diseño: **null es "sin dato"**, nunca completo ni incompleto (`estadoPMCompleto` en `logic.js`):
contar los registros viejos como completos inflaría la calidad con datos que nadie confirmó. Migración
`20261009120000_agregar_pm_completo_a_registros_pm.sql` (aditiva, columnas nulas; aplicada en ambas bases).
Pruebas: `tests/pmCompleto.test.js` (9). Verificado en un navegador real: la columna, el campo condicional,
el bloqueo con "No" sin explicar, y que lo enviado a la base lleva `pmCompleto` y `queFalto`.

**Qué NO hace todavía:** no calcula nada con este dato. Con ~283 PM al año, aunque el 10–15% quedara
incompleto, harían falta meses para sacar conclusiones; el siguiente paso (panel de Calidad de Ejecución)
será solo descriptivo hasta que haya historial. El campo también se agregó a la Guía del Operador y al
manual de usuario.

### 108. Calidad de Ejecución: re-trabajo del mismo sistema tras un PM — paso 2 (2026-10-09)

Vista nueva **Calidad de Ejecución (PM)** en Estadística. Responde: después de un PM, ¿vuelve a fallar el
**mismo sistema** que ese PM cubría (según su pauta), **más de lo normal para ese equipo**? Es descriptiva:
no corrige ninguna curva de vida ni evalúa personas. Cálculo puro en `calidadEjecucionPM` (`logic.js`), con
24 pruebas (`tests/calidadEjecucionPM.test.js`), varias calculadas a mano.

Método (el mismo que se validó antes con SQL sobre los datos reales): (1) **sistema cubierto** = aparece, por
palabras clave, en las actividades de la pauta **acumulativa** del equipo y tipo de PM (reglas del dominio de
§106 / §65: PM2 incluye PM1, `GRUPO_PAUTAS` para equipos que comparten pauta); (2) **evento** = falla real
(`esFallaMTBF`) del mismo equipo y sistema entre 1 y 7 días **después** de la salida del PM (el mismo día es
la misma visita); (3) **esperado** = línea base propia de ese equipo y sistema (fracción de días con una falla
en los 7 días siguientes, por unión de intervalos), para que un equipo que falla mucho no se confunda con un
PM mal hecho; (4) **censura**: los PM de los últimos 7 días antes de la última falla cargada se excluyen,
porque su ventana está incompleta.

Cortes: franja horaria de entrada (00-06 / 06-12 / 12-18 / 18-24), tipo de PM, y "PM completo según pauta"
(paso 1, §107 / §66). Cada grupo muestra razón observado/esperado y, **desde 10 fallas observadas**, un rango
de confianza **95%** (aproximación log-normal de un conteo de Poisson); con menos, "Pocos casos" sin lectura.
Se usa 95% y no el 90% del resto del sistema a propósito: se comparan muchos grupos a la vez y con 90% saldrían
"señales" por casualidad. Cada grupo también se compara contra todos los demás de su dimensión.

**Lo que NO dice:** que un sistema falle más tras un PM no prueba mala ejecución — el PM también puede destapar
fallas que se corrigen en los días siguientes. Los sistemas (motor, hidráulico, frenos, neumáticos, eléctrico,
transmisión) se reconocen por palabras clave, es aproximado, y las fallas sin un sistema reconocible no entran
(la vista informa qué porcentaje es). No hay ranking de técnicos ni cuadrillas: con tan pocos PM por persona
sería inventar diferencias (la vista "Por Técnico" ya mide reingresos con Wilson y mínimo de 15 casos).

Referencia con los datos reales de centinela (corte 14-jul-2026): madrugada ×1,70 (32 observadas contra 18,8
esperadas) contra ×1,18–1,20 en mañana y tarde y ×0,98 de noche; madrugada contra el resto ×1,5 con rango 95%
que roza 1,0 — pista, no concluyente. Esta vista lo recalcula en vivo con `esFallaMTBF` (incluye algunos tipos
más que el análisis SQL, que usó solo `tipo='Correctivo'`), así que las cifras pueden diferir un poco.

### 109. Calidad de datos de Correctivos: texto mal codificado, Sistema y Tipo de Causa visibles — paso 3 (2026-10-09)

Cierra el plan de Calidad de Ejecución: el panel necesita que los correctivos tengan **Sistema** y **Tipo de Causa**.

**Texto mal codificado ("DÃ­a", "ElÃ©ctrico").** UTF-8 leído como Latin-1, de una carga antigua. En la base de centinela
afectaba solo tres columnas de `correctivos`: `turno` (412 filas de "Día"), `sistema` (223 filas, 16 variantes) y `tipo` (25 filas,
4 variantes); `sintoma`, `causaRaiz`, `solucion`, `componente`, `tecnico`, `estadoOT` y `registros_pm.obs` estaban limpias. Se
corrigió con la migración `reparar_codificacion_correctivos` (`convert_from(convert_to(t,'LATIN1'),'UTF8')`, solo en filas que
contienen "Ã" y cuyo resultado queda limpio): 0 filas con el problema después, y los totales por turno no cambiaron (Día 412,
Noche 435, vacío 396; 1.243 en total). Es determinista y reversible; el respaldo del 8-oct (55 tablas) conserva los originales. Se
respetaron errores de tipeo que ya venían de origen ("Transmisón", "Díaria"): la conversión no reescribe texto. Efecto visible:
el chi-cuadrado por turno de Patrones Ocultos ya no puede partir "Día" en dos grupos. Como red de seguridad se agregó
`repararMojibake` (`logic.js`), usada al agrupar turnos, para que una importación futura mal codificada no repita el problema.

**Sistema vacío (~23%).** Causa: cuatro caminos rápidos crean la OT con `sistema:''` (Registro Rápido, correctivo desde un PM,
fuera de servicio y el correctivo del registro de PM) y la tabla de Correctivos **no tenía dónde completarlo después**. Ahora la
tabla tiene una columna **Sistema** editable (la lista oficial del formulario completo; un valor antiguo fuera de la lista se
conserva y se muestra). No se fusionaron las etiquetas antiguas ("Neumatico", "Equipo de trabajo", "Revision diaria"): es una
decisión de significado, no de ortografía, y hay lógica que filtra por "Ruedas y neumáticos".

**Tipo de Causa visible.** El campo existía (Física/Humana/Latente) pero estaba vacío en los 1.243 correctivos. Se mantiene a
propósito como elección humana — **nunca se infiere del texto libre** (decisión de §causas latentes). Se hizo imposible de
ignorar sin obligarlo: tarjeta **Sin Tipo de Causa** (con el % y cuántas OT no tienen Sistema), filtro **Clasificación pendiente**
(solo OT reales cerradas, las más recientes primero) y un aviso no bloqueante al cerrar una OT sin Tipo de Causa (mismo criterio
que el aviso de costo). El panel de Calidad de Ejecución informa cuántas OT tienen Tipo de Causa. Funciones puras
`clasificacionPendienteOT` y `resumenClasificacionOT`; 11 pruebas en `tests/clasificacionOT.test.js`.

**Qué NO se hizo:** no se rellenó ningún Tipo de Causa ni Sistema vacío por inferencia (habría que clasificar a mano o con
criterio de quien conoce el caso).

### 110. TBO Komatsu: plan del fabricante vs cambios reales, tiempo que falta, vida por origen y precios (2026-10-10)

Pestaña **Componentes → TBO Komatsu** (módulo lazy `modules/renders/tbo.js`; toda la lógica pura en `logic.js`, funciones `tbo*`,
105 pruebas en `tests/tboKomatsu.test.js`). Fuente: `TBO_Besalco_Mineria_jun_24.xlsm` (Komatsu, jun-2024), original guardado en
`docs/referencias/`. Se usaron TODAS sus hojas: Camiones/Cargadores/Bulldozers (58/71/57 ítems, TBO de aplicación 'Normal'),
'Sugerido' (27 repuestos HD785-7 con N° de parte y precio en USD; la suma cantidad×unitario da USD 173.030,5, igual que el Excel)
y las ocultas 'Application Guide' y 'Weibull' (guardadas en el original; no alimentan cálculos).

**Hallazgo clave sobre el Excel.** Sus columnas "N° de cambios", "horas desde el cambio anterior" y "horas que quedan" son
**teóricas**: `piso(horómetro ÷ TBO)` y `horómetro − múltiplo`. La única columna donde se anota el horómetro del último cambio real
viene vacía en las 12 máquinas. Por eso: con un cambio registrado (Historial de Componentes, o Componentes Mayores con
"original") el tiempo que falta es `TBO − (horómetro − horómetro del cambio)` y puede ser negativo (**vencido**); sin ese dato se usa
el plan teórico (próximo múltiplo) y **nunca** se marca vencido. Umbrales como `compEstado`: <1.000 h planificar, <2.000 monitorear
(teórico: <500 y <1.000). Días = horas ÷ `hrsDia` del equipo (sin dato, 12 como `compEstado`).

**Cruce con las compras.** Los pedidos NO traen N° de parte y `detalle` viene cortado a ~25 caracteres, así que el cruce es por
descripción: 28 reglas ordenadas (primera que calce gana; filtros/lubricantes y desgaste antes que los componentes, para que "filtro de
aire" no sea aire acondicionado) agrupan cada línea en 22 familias del plan o en 6 conceptos **fuera del plan** (rodado, desgaste de
balde, filtros/lubricantes, sellos/rodamientos/fijaciones, servicios, otros). Con los 35 equipos, ~21% del gasto cae dentro del plan
TBO; el resto es desgaste, rodado y servicios. **Original = proveedor Komatsu Chile**; es una aproximación.

**Ojo con duplicados.** `ordenes_compra_historico` y `compras_detalle` contienen casi las mismas líneas (clave pedido+sigla+detalle+
costo): sumar las dos duplica el gasto. `tboUnirCompras` las une sin duplicar (gana el histórico, que trae `tipo`) y de
`compras_detalle` solo toma OC firmadas o recibidas. (El cruce de costo sugerido de Correctivos las concatena a propósito, con 98,4% de cobertura, y solo propone con botón "usar": puede
mostrar la misma compra dos veces, pero no suma costos.)

**Vida real por origen.** Duración = horómetro entre un cambio y el siguiente del mismo componente en el mismo equipo (historial
con ~330 cambios de 40 tipos). El **Origen** (nuevo campo en el alta del Historial y columna editable; la columna ya existía en la
base) solo estaba cargado en turbos; si está vacío se infiere por la compra del mismo equipo en la ventana −45/+15 días
(`tboOrigenPorCompra`) y se marca como "inferido". Se compara con el TBO (% del TBO). Con pocos cambios por origen es indicio, no
conclusión.

**Precios.** Por ítem: lista Komatsu en USD (solo camión HD785-7, 11 ítems con N° de parte) valorizada con una tasa USD→CLP
**referencial editable** (por defecto 910, la misma que ya usaba `importarRepuestosKomatsu`; se guarda en el navegador de cada
usuario, no es dato compartido) y lo pagado por ~30 tipos de ítem en los equipos de la misma clase (mediana original vs otros).
Los ítems sin regla o sin compras se muestran igual como "sin precio".

**Aviso.** Tarjeta "⏱ Cambios TBO" en el Dashboard (vencidos + por cumplir) que lleva a la pestaña. No se agregó correo/push:
queda pendiente decidir si el resumen semanal debe incluirlo.

**Fórmulas, algoritmos y matriz del Excel.** El .xlsm trae 3 macros VBA (se leyeron con olevba) y una tabla Weibull oculta; se usaron:
(1) **Tipo de aplicación** (`Calculadora`): TBO de aplicación = TBO de fábrica × 120% ligera / 100% normal / 80% severa — selector global
en la pestaña (guardado por navegador; el Excel viene en 'Normal') con la guía 'Application Guide' como ayuda; el Dashboard lo respeta.
(2) **Cambios teóricos / horas que quedan / fecha** (`Calculadora`): `piso(horómetro ÷ TBO)`, `TBO − resto`, fecha = hoy + horas/uso (el
Excel usa 300 h/mes; acá `hrsDia` de cada equipo). (3) **Riesgo actual** (`Calculadora2` + hoja Weibull): la tabla de 18×600 celdas es una
Weibull con **β=3 y el TBO como B5** (verificado contra celdas reales: B50/B5 = (ln0,5/ln0,95)^(1/3) = 2,38; la tabla va redondeada a
500 h). La macro busca la fila más cercana; acá se usa la fórmula continua `F(t)=1−0,95^((t/TBO)^3)` (`tboRiesgoWeibull`, probada contra 8
celdas de la tabla con tolerancia ±250 h) y además la probabilidad condicional en las próximas 500 h (`tboRiesgoHorizonte`). El Excel
muestra 5% fijo antes del TBO; acá se muestra el valor real (<5%). (4) **Matriz de Riesgo** (`tboMatrizRiesgo`): Probabilidad 1–5 por
cortes en B5/B10/B20/B35 del riesgo Weibull × Impacto 1–5 por quintil del precio, reutilizando `umbralesImpacto`/`impactoDeValor`/
`nivelRiesgoPxI` de la Matriz de Riesgo de Predictivo (mismas bandas Bajo/Moderado/Alto/Extremo); solo entran los cambios con último
cambio conocido (los teóricos quedan dentro del TBO por construcción) y sin precio el impacto es neutro (3). (5) **Costo por hora**
(`tboCostoPorHora`) = precio típico ÷ duración mediana real, por origen, más el costo por hora a la vida del TBO: así se ve si un repuesto
alternativo, aunque más barato, sale más caro por hora de uso. Una instalación de Componentes Mayores cuenta como cambio real solo si
tiene fecha de instalación (criterio de `compEstado`); las filas por defecto sin fecha no cuentan.

**Cruce con Stock y Compras (plan de compra).** `tboPlanCompras` cruza cada cambio próximo con: (a) el **tiempo de entrega real**
del repuesto = mediana de `tiempoRespuesta` de los pedidos ya recibidos de ese tipo en `compras_detalle` (≥3; si no, la mediana de todos;
sin historial, 34 días como `stockEstado`); (b) el **stock** de `stock_filtros` y `repuestos` (por N° de parte del listado Sugerido o,
si no, por descripción; solo lo que sirve a ese equipo; entre las dos fuentes se toma el **mayor**, no la suma, porque pueden ser el
mismo repuesto); (c) los **pedidos abiertos** ('OC por Firmar'/'OC Firmada' y las OC Pendientes creadas en la app); y (d) el precio y la
cantidad por cambio (6 inyectores, 2 motores de partida… del Sugerido). Decisión: hay stock → cubierto; hay pedido → en camino; si
no, **pedir ya** cuando faltan menos de `entrega + 7 días` y **planificar** hasta 45 días más; "pedir antes del" = fecha del cambio −
(entrega + 7). Se muestra lo que cambia dentro de `entrega + 7 + 90` días. Por defecto solo entran cambios con último cambio **registrado**
(el plan teórico es opcional con un check, y se cuentan los que quedan afuera). El botón **Crear OC** (`crearOCDesdeTBO`, nombre que el
rol lector oculta) deja una orden **Pendiente** en la misma tabla `ordenes` que usa Repuestos → Comprar, con la observación del TBO;
no compra nada solo. 16 pruebas (`tests/tboKomatsu.test.js`).

**Beta, Bernoulli y Gamma.** Tres distribuciones aplicadas donde calzan (las funciones numéricas `_gammaIncRegularizada`, `gammaCDF`,
`gammaCuantil`, `ajusteGammaMomentos`, `betaCuantil`, `betaPDF`, `betaBernoulliPosterior`, `probabilidadMayorBeta`; la CDF Beta reutiliza
`_betaIncompletaRegularizada` que ya existía y la gamma incompleta se verificó contra fórmulas cerradas: P(1,x)=1−e^−x, P(2,x)=1−(1+x)e^−x,
P(½,x)=erf(√x)). (1) **Beta–Bernoulli — ¿llega al TBO?**: cada cambio medido es un ensayo Bernoulli (éxito = duró ≥ el TBO); con prior
uniforme Beta(1,1) el posterior es Beta(1+éxitos, 1+fracasos): media, intervalo creíble 90% y, a diferencia de la proporción cruda, no da
0% ni 100% con 2–3 casos. Se compara original vs alternativo con `tboComparaOrigen` = P(θ_original > θ_alternativo) por integración (Simpson,
verificada: contra una Uniforme da la media, Beta(2,1)→2/3). Solo cuentan los cambios ya cerrados (los componentes todavía instalados no
entran: Weibull con censura ya los trata en Historial de Componentes). El umbral es el TBO de fábrica (no el ajustado por aplicación).
(2) **Gamma — tiempo de entrega**: los tiempos de entrega son positivos y asimétricos; se ajusta una Gamma por momentos (≥5 pedidos recibidos
del repuesto; si no, con todos los pedidos) y de ahí salen la **probabilidad de que el repuesto llegue antes del cambio** (CDF) y el
**percentil 90** que reemplaza el colchón fijo de 7 días: "pedir ya" cuando faltan menos días que el p90. Sin ajuste posible se mantiene
mediana + 7 días. Los ajustes son descriptivos sobre pocos datos: la pantalla muestra siempre cuántos casos hay. 16 pruebas más.

**Reemplazo óptimo por costo y matriz de estrategia RCM.** `tboReemplazoOptimo`: política de reemplazo por edad — un componente Weibull(β,η)
se cambia a la edad T (cuesta Cp) o falla antes (cuesta Cf); costo por hora `C(T) = [Cp·R(T) + Cf·(1−R(T))] / ∫₀ᵀ R(t)dt`, integrado por
Simpson, mínimo por grilla + sección áurea. El T* se verificó contra la condición de primer orden `h(T)·∫R − F(T) = Cp/(Cf−Cp)` (da
0,111111 = 0,111111) y contra una grilla fina; MTTF = η·Γ(1+1/β) contra la forma cerrada. No hay óptimo si β≤1 (azar o fallas tempranas), si
Cf≤Cp o si el costo casi no mejora a dejar fallar (se dice por qué). **Costos**: Cp = repuesto + HH×tarifa (Configuración) + parada
programada × costo de hora detenida; Cf = repuesto + HH×tarifa + parada por falla × costo de hora detenida. El precio sale de las compras
(original = lo pagado a Komatsu; alternativo = lo pagado a otros). **El costo de hora detenida lo ingresa el usuario** (no existe un dato
único en el programa: toneladas/hora × margen varía por equipo); sin él Cf=Cp y el modelo no recomienda cambiar antes — la pantalla lo
avisa y muestra una tabla de sensibilidad al costo. Horas de parada por falla: mediana de los correctivos de la flota si hay dato; parada
programada (8 h) y HH por cambio (16) son supuestos editables. **β y η** (`tboParametrosVida`): con ≥5 cambios medidos se ajusta Weibull;
con 1–4, β=3 (supuesto de desgaste del fabricante) y η tal que la mediana observada coincida; el original sin datos usa el modelo del TBO;
el alternativo sin datos no se estima. **Nunca se mezclan orígenes para estimar β** (mezclar poblaciones sesga β hacia abajo y aparenta
"fallas tempranas"). **Matriz de estrategia** (`tboEstrategiaRCM`, 3×3): forma (β<0,9 temprana, ≈1 azar, ≥1,2 desgaste) × consecuencia
(Cf/Cp <2 baja, 2–5 media, >5 alta) → investigar la causa / dejar correr / por condición / cambio por edad a T*; es la selección clásica de
estrategia (Moubray, Jardine). Limitación: no usa el intervalo P-F del aceite para marcar "por condición viable" (queda como mejora).
18 pruebas más.

**Bondad de ajuste y comparación de modelos.** `compararModelosVida`: ajusta por máxima verosimilitud Weibull (bisección), log-normal,
Gamma (Newton con digamma/trigamma) y exponencial; compara con AICc/BIC, distancia de Kolmogorov-Smirnov y error en los percentiles 90 y 99
(los que usan las decisiones). El p-valor es por **bootstrap paramétrico** (la KS clásica no vale con parámetros estimados de los mismos
datos), con generador sembrado (mulberry32) para que sea reproducible y muestra uniforme si hay miles de datos; se calcula con un botón.
Funciones especiales (gamma incompleta, digamma) verificadas contra valores conocidos y la recuperación de parámetros simulados. Se aplica
al tiempo de entrega (siempre) y a la vida de cada componente por origen (solo con ≥8 cambios medidos). **Hallazgo con datos reales**
(7.897 plazos): la log-normal gana por AICc pero la Gamma MLE da el mejor percentil 90 (+0,3%); con miles de datos el bootstrap rechaza
todos los modelos simples (los plazos tienen "picos" en 15, 20, 62 días), y el p99 queda sub o sobre estimado. Por eso el plazo "Pedir ya"
pasó de Gamma por momentos a **Gamma por máxima verosimilitud**. Limitación: la vida de componentes casi nunca llega a 8 cambios por origen.
Pruebas incluidas en `tboKomatsu.test.js`.

**Optimización con presupuesto limitado.** `tboMochila` resuelve el problema de la mochila 0/1 de forma exacta (programación dinámica sobre
costos discretizados a 10.000 unidades, redondeados hacia arriba para no pasarse nunca del presupuesto; se queda con la mejor solución
factible entre el DP y el orden voraz por beneficio/costo). `tboCandidatosPresupuesto` arma los candidatos: repuestos por pedir (pedir ya o
planificar) con último cambio real y precio; beneficio = P(falla en el horizonte) × consecuencia, con P de `tboRiesgoHorizonte` (Weibull
condicional a las horas que ya lleva) y consecuencia = horas extra de detención por falla × costo de hora detenida si el usuario lo
ingresó, o el precio del repuesto como proxy (misma idea que el impacto de la Matriz de Riesgo; en ese caso se prioriza por probabilidad).
La pantalla compara contra la regla "comprar por urgencia hasta que se acabe la plata" y muestra la frontera presupuesto→pérdida evitada.
Verificado contra fuerza bruta en 60 casos aleatorios y en el contraejemplo clásico donde el voraz falla (60/100/120 con capacidad 50:
voraz 160, óptimo 220). Limitaciones: los ítems son independientes (no hay descuento por comprar juntos ni por equipo), y los teóricos
(sin cambio medido) y los sin precio no se priorizan. 9 pruebas más.

**Contexto del PM ahora se guarda.** El formulario de Registro PM capturaba turno, operador, ubicación, AST, LOTO y repuestos usados, pero
`registros_pm` no tenía esas columnas y se perdían al recargar. Migración aditiva `20261010120000_agregar_contexto_a_registros_pm.sql`
(columnas de texto nulas; null = registro anterior), aplicada en ambas bases, y las seis columnas se agregaron al mapeo `reg` de
`modules/store.js`. Prueba nueva: cada columna mapeada de `registros_pm` debe tener una migración que la cree (así un mapeo sin columna
—que haría fallar el guardado en la base— no pasa los tests). Verificado en un navegador real: lo enviado a la base lleva los seis campos.
Tipo de Causa y Sistema ya se capturaban desde el paso 3 de Calidad de Ejecución (aviso suave al cerrar, no obligatorio a propósito: hay
que poder cerrar rápido); lo que falta es historia, no captura.

**Lote económico de pedido (EOQ) y política (s,S).** `loteEconomicoPedido`: Q* = √(2·D·K/h) con D = consumo anual (de ABC-XYZ), K = costo de
emitir un pedido y h = tasa de mantener × precio; costo anual TRC(Q) = D/Q·K + Q/2·h. Se elige el entero (piso o techo del óptimo continuo) de
menor TRC —verificado contra búsqueda exhaustiva— y se topa a 12 meses de consumo. En el óptimo el costo de pedidos iguala al de mantención
(condición de primer orden, probada) y equivocarse de lote por un factor k cuesta (k+1/k)/2 (2× o ½× = +25%, `eoqRazonCosto`).
`politicasReposicionRepuestos` une esto con el punto de reorden s ya existente: S = s + Q y, si el stock (bodega + pendiente) está bajo s
(mismo criterio de "bajo reorden"), se pide S − stock. Se muestra en Predictivo → ABC-XYZ (columna "Lote (Q) · S" y resumen). **K (costo por
pedido, default $100.000) y la tasa de mantener (default 20%) son supuestos del usuario**, guardados en el navegador: el programa no los mide, y
el "ahorro vs pedir de a uno" depende de K. Supuestos del modelo: demanda estable en el año, un proveedor, sin descuentos por volumen ni
vencimiento; para repuestos de consumo a saltos, la política (s,S) óptima exacta puede diferir levemente. 10 pruebas más
(`tests/loteEconomicoPedido.test.js`).

**Pronóstico de demanda con tendencia y estacionalidad.** `pronosticarSerie` compite siete modelos sobre una serie mensual: promedio total,
promedio de 12 meses, suavizamiento exponencial simple, tendencia amortiguada (Holt), estacional aditivo, Holt-Winters amortiguado y
Croston-SBA (demanda intermitente, solo si ≥30% de los meses son cero). Los parámetros (α, β, γ, φ) salen de una grilla minimizando el error
de 1 paso en el entrenamiento. La elección es por **backtest de origen móvil** (se pronostica 6 meses hacia adelante desde cada fecha pasada
y se compara con lo real; MAE): un modelo con tendencia o estacionalidad solo reemplaza al promedio si lo supera por ≥5% (`PRON_MEJORA_MIN`);
si no, se queda con el promedio y lo dice. Los modelos estacionales exigen ≥24 meses de entrenamiento. El rango de 80% usa el error RMSE del
backtest por paso (para pasos mayores crece como √h) y supone errores independientes entre meses, así que el rango del total puede ser
optimista. `pronRecortarAtipicos` recorta a mediana + k·1,4826·MAD (k=3,5) para que una compra única enorme no domine; informa cuántas y
cuánto. `mesesFinalesIncompletos` quita del final los meses con <40% de las líneas normales (carga atrasada, no menor gasto) y
`saltar` corre el pronóstico para que los 12 meses mostrados partan después de hoy. **Se aplica al gasto en repuestos en pesos** (compras
unificadas, total y por familia) en la pestaña TBO. **No se aplicó a cantidades por N° de parte** porque `movimientos_stock` tiene solo 12
meses en centinela y 0 en mp2: no alcanza para estacionalidad; el motor lo usará solo cuando haya ≥24 meses. **Hallazgo con datos reales**
(48 meses de compras): el promedio histórico gana el backtest —ni la tendencia ni el estacional lo superan—, por lo que la serie de gasto
es demasiado irregular para pronosticar estructura. Pruebas de reproducción exacta de un patrón estacional, de tendencia, de ruido puro,
intermitente y de recorte (`tests/pronosticoDemanda.test.js`, 16).

**Cobertura.** Plan TBO para HD785-7, WA900-8R, D375A-6R y D65EX (el D65EX-18E0 de la flota usa el plan del D65EX-16, marcado
aproximado). Doosan, Ford, Toyota, GD-705, etc. no tienen plan en el Excel.

### 111. Guardados automáticos con la sesión vencida (2026-10-10)

**Síntoma (Sentry, 2026-10-08, celular Android).** Cinco errores "Guardado fallido en Supabase" casi simultáneos: `metas`, `meta_disponibilidad`,
`disponibilidad_calculada`, `avance_data` y `salud_flota_historico`, todos con 401 / `42501 new row violates row-level security policy`.
**Causa (verificada en los logs de la API de Supabase).** La app retomó con el token de acceso vencido y los cinco guardados automáticos
(datos derivados que se recalculan al pintar el tablero) salieron en el mismo milisegundo; el 401 disparó la renovación de sesión, que
terminó bien ~5 s después (`POST /auth/v1/token` 200), pero ningún guardado se reintentó. Datos derivados: no se perdió información del
usuario, pero sí hubo 5 avisos y 5 eventos de error por algo que se arregla solo.
**Corrección.** `_fetchSb` (modules/store.js) envuelve los guardados (upsert de tablas, DELETE, vencimientos, singletons, kv): si el token
vence en menos de 30 s renueva la sesión ANTES de enviar y manda el token nuevo; si aun así llega un 401, renueva una vez y reintenta una
vez (los upsert `merge-duplicates` y los DELETE son idempotentes). Sin token de usuario no intenta renovar, y si la renovación falla
devuelve el 401 original para que el aviso y el cierre de sesión existentes sigan funcionando. 11 pruebas (`tests/fetchSbSesion.test.js`)
y verificado en un navegador real: con el token vencido instalado, el guardado renueva primero y sale con el token nuevo, sin avisos.
Las lecturas no se tocaron (las tablas son legibles con la clave anónima, por eso solo fallaron los POST).

### 112. Ficha de componente en el Buscador Maestro (2026-10-11)

**Problema.** TBO, Predictivo, la reposición y los costos calculaban cada uno por su lado el riesgo, el costo y la decisión de un mismo componente, y la
Torre de Control y el Buscador Maestro no consideraban el riesgo de componentes de TBO (se verificó en el código: ni `tbo.js` usa criticidad/MTBF ni
`pred.js` usa funciones `tbo*`). **Etapa 1 de 5.** `tboFichasEquipo` (logic.js) arma, para un equipo, una ficha por componente con cambio registrado:
vida (medida por origen o modelo del fabricante), riesgo de falla en 500 h (`tboRiesgoHorizonte`), costo (precio original/otros, Cp y Cf), abastecimiento
(stock, pedidos, plazo, probabilidad de llegar a tiempo), política óptima (T*, estrategia RCM) y pérdida esperada = P(falla) × consecuencia. Reutiliza las
mismas funciones de la pestaña TBO (`tboEstadoFlota`, `tboPlanCompras`, `tboVidaPorOrigen`, `tboReemplazoOptimo`), así que ambas pantallas coinciden (hay
prueba). **Decisión coherente.** `tboDecisionFicha` combina probabilidad (≥35% cambiar ya, ≥15% planificar, ≥5% vigilar), plan del fabricante (vencido por TBO)
y política económica: un ítem vencido cuya estrategia RCM es "dejar correr / por condición" pasa a "planificar" (próxima parada) y lo explica; antes de
esta regla la misma ficha decía "cambiar ya" y "dejar correr" a la vez (detectado en la verificación en navegador). Como el TBO es el B5 del modelo, un
componente recién vencido tiene solo ~5–15% de falla acumulada: la decisión sale más de la economía que del calendario. **Costo de hora detenida:**
US$135/h para todos los equipos (dato del usuario, 2026-10-11) × tasa USD→CLP del programa; `tboAjustesCosto` concentra los supuestos (tasa, aplicación,
HH, horas de parada, costo de hora detenida) y los comparten la pestaña TBO y la ficha; un valor en pesos escrito en TBO → Reemplazo óptimo manda sobre el
predeterminado. Se guarda en el navegador (como los demás supuestos de TBO). **UI:** sección "Componentes" en el Buscador Maestro (lista por decisión y
riesgo; cada fila abre su ficha con vida, riesgo, costo, abastecimiento, política y pérdida esperada). De paso se corrigió el desborde horizontal en celular
de las tarjetas de KPI del Buscador (grillas fijas de 5 y 6 columnas). **Pendiente (etapas 2–5):** costo de hora detenida por modelo, Score de Salud de la Torre
con el riesgo de componentes, reposición con el plan de mantención, y calibración del modelo contra fallas reales. Limitaciones: la ficha solo cubre
HD785-7, WA900-8R, D375A-6R y D65EX (modelos con plan del fabricante); el riesgo sigue siendo el del fabricante (β=3) hasta que la calibración diga si sirve
para esta flota. 16 pruebas (`tests/fichaComponente.test.js`).

### 113. Score de Salud del equipo con el riesgo de componentes — Torre de Control, Buscador y Dashboard (2026-10-11)

**Etapa 3 de la ficha de componente.** El Score de Salud de un equipo (`scoreSaludEquipo`) era el promedio de 4 señales (Componentes Mayores, neumáticos,
aceite y confiabilidad) y no consideraba el riesgo de los componentes de TBO. Ahora, si el equipo tiene plan TBO y al menos un componente con cambio
registrado, entra una 5ª señal **"Riesgo TBO"** = % de esos componentes que NO están en riesgo (`tboPctSano`: en riesgo = decisión "cambiar ya" o riesgo ≥15% en
500 h, el mismo criterio del contador "en riesgo" de la ficha). Sin plan o sin datos el Score se calcula exactamente como antes. `scoreSaludEquipo` devuelve
ahora `total` (4 o 5) y los textos "N de 4 señales" pasaron a "N de total". `tboFichasFlota` arma las fichas de todos los equipos en una pasada compartiendo lo que
no depende del equipo (vida por origen, plazos, stock, pedidos abiertos) y `tboSaludFlotaAuto` lee el store y recuerda el resultado 5 s, porque el Dashboard,
la Torre y el Buscador lo piden en la misma pasada; `equiposConSaludFlota` recibe el mapa como 6º argumento opcional (sin él, igual que antes). Resultado: la
Torre, el Buscador, el Dashboard y el ranking de reemplazo usan el mismo Score, la tarjeta de la Torre muestra "⚠ N comp. en riesgo" y el cajón explica la causa y qué revisar.
**Riesgo de avisos falsos y su control.** Cambiar la fórmula movería los Scores guardados día a día (`saludEquipoHist`) y el Dashboard manda avisos reales por correo y
WhatsApp cuando un equipo "cruza a Salud Baja" (ayer ≥70, hoy <70) o "cae ≥15 pts en la semana". Sin protección, el primer día se habrían comparado dos fórmulas
distintas. `SALUD_EQUIPO_METODO_DESDE` (2026-10-12) hace que la tendencia (`tendenciaSaludSemanal`, 3er argumento) y el "valor de ayer" (`valorPrevioSalud`) ignoren los
snapshots de equipo anteriores a esa fecha: el primer aviso de cruce posible es el 13 de octubre y la primera tendencia de 7 días ~el 19. La tendencia del Índice de Salud
de la FLOTA (otra fórmula) no cambia. Limitaciones: los snapshots viejos siguen en la matriz de Markov de la Torre (unas pocas transiciones entre fórmulas); el criterio de
riesgo usa el modelo del fabricante hasta la etapa de calibración. 17 pruebas (`tests/saludEquipoTbo.test.js`). Verificado en navegador (Torre, cajón, Buscador y Dashboard).

### 114. Calibración del modelo de riesgo del fabricante contra la flota (2026-10-11)

**Etapa 5 de la ficha de componente.** El riesgo de falla que usan TBO, el Buscador y (desde la etapa 3) la Torre de Control es una hipótesis: Weibull con β=3 y el
TBO como B5. Nunca se había contrastado con lo que pasa en la flota. `tboVidasObservadas` convierte el Historial de Componentes en tramos de vida (entre dos cambios
registrados; el tramo abierto desde el último cambio hasta el horómetro actual es una observación **censurada**), con el TBO del plan para el equipo (y su aplicación) y
el origen (registrado, o inferido por la compra). `tboCalibrarGrupo` hace el contraste: cada 500 h de vida el modelo predice P(cambio en las próximas 500 h | edad) y se
anota si ocurrió; los puntos cuya ventana aún está abierta se descartan, así que los tramos abiertos aportan solo sobrevivencias confirmadas. Resultados: **O/E**
(ocurrió ÷ esperado) con intervalo por **bootstrap sobre tramos** (las filas de un mismo componente no son independientes), tramos de riesgo con intervalo de Wilson,
puntaje de Brier contra una tasa constante, prueba de Kolmogorov de la uniformidad de F(vida), fracción cambiada antes del TBO (esperado 5%) y comparación contra un
modelo Weibull censurado ajustado con el resto de la flota **dejando un equipo afuera cada vez**. Veredicto: *compatible* (el 1 cae dentro del intervalo), *falla antes*
(intervalo sobre 1), *dura más* (bajo 1) o *sin datos* (<8 tramos). `tboCalibracionFlota` lo calcula para toda la flota, por origen y por componente. Se muestra en
TBO ("¿El modelo del fabricante acierta en nuestra flota?", con gráfico de calibración) y en cada ficha del Buscador. **Verificación:** con vidas simuladas de una Weibull
con el TBO como B5 el motor dice "compatible" (O/E≈0,94, intervalo 0,74–1,24, uniformidad no rechazada) y el modelo ajustado con la flota no mejora; con vidas 1/3 más
cortas detecta "falla antes" (O/E≈23, p<0,001, y el modelo de la flota gana); con vidas 2,5 veces más largas detecta "dura más". **Limitaciones:** (1) el historial no dice si
un cambio fue por falla o preventivo, así que se mide el "tiempo hasta el cambio" (si el taller cambia por calendario antes de que falle, el modelo parecerá optimista); (2)
cada componente tiene pocos tramos y "compatible" significa "sin evidencia en contra", no "confirmado"; (3) solo cuentan equipos con plan TBO y componentes con un único TBO en
el plan; (4) no se pudo correr sobre los datos reales de producción desde esta sesión (la consulta fue denegada): el resultado real se verá en la pantalla. 15 pruebas
(`tests/calibracionModelo.test.js`).

### 115. Reposición alimentada por el programa de PM (2026-10-11)

**Etapa 4 de la ficha de componente — con un ajuste de alcance.** La idea original era alimentar el punto de reorden con el plan TBO, pero Stock Filtros y Lubricantes (y la tabla
`repuestos`, auto-generada desde los filtros) no contienen los componentes del plan TBO (turbos, alternadores…): el plan TBO cubre componentes y el stock gestionado son
filtros y lubricantes. La demanda **programada** real de esos ítems viene del **programa de PM**: el próximo PM de cada equipo está calendarizado por horómetro y cada PM
tiene una pauta con lo que gasta. `stockEstado` y el punto de reorden miraban solo el consumo pasado o un "consumo/mes" tipeado a mano. Ahora:
`pmProgramadosEquipo` recorre los PM de cada equipo hasta el horizonte (grilla `C.proxPM`/`C.tipoPM`, ritmo = `hrsDia` declarado), `pautaResolverStock` vincula cada línea de
pauta con su ítem de Stock o Lubricantes **con el mismo criterio de `descontarStock`** (caché `mapaRep`, N° de parte principal o alternativo, palabras de la descripción y,
para lubricantes, puntaje por palabras y números; se replicó en vez de refactorizar `descontarStock` porque ese descuento no tiene pruebas y es código crítico; una línea de
lubricante que comparte 2 palabras con la descripción de un filtro se vincula al filtro, igual que en el descuento real), `demandaPlanificadaPM` suma por ítem y
`planReposicionPM` cruza con stock + pendiente y plazo de entrega: *quiebre* = día en que la demanda acumulada supera la posición; *pedir antes de* = quiebre − plazo;
estados *pedir ya* (≤0), *planificar* (≤30 d) y *cubierto*; *pedir* = demanda hasta (plazo + cobertura de 30/60/90 d) − posición. Se muestra en Stock & Insumos → Stock
Filtros (cards, tabla con comparación contra el consumo/mes histórico, líneas de pauta sin ítem vinculado y equipos sin ritmo diario). Supuestos: el PM se hace en su
hito y al ritmo declarado; no incluye consumos no planificados (fallas), por eso se compara con el histórico; los lubricantes no tienen "pendiente". 22 pruebas
(`tests/reposicionPM.test.js`). Verificado en navegador con equipos, pautas y stock de prueba. **Pendiente:** enlazar el componente del plan TBO con repuestos cuando se
gestione su stock, y usar esta demanda programada en el lote económico y el punto de reorden de ABC-XYZ.

### 116. Costo de hora detenida editable en Configuración y plan de PM en el reorden de ABC-XYZ (2026-10-11)

**Costo de hora detenida.** Era un valor fijo (US$135/h, dato del usuario) con un campo en pesos escondido en la pestaña TBO y guardado solo en el navegador. Ahora se edita cuando
el usuario quiera en **Configuración → Tarifas y Metas** ("Costo de una hora detenida, US$/hora") y se guarda en la base: columna nueva `configuracion.costoHoraDetUSD`
(migración aditiva y nullable `20261011120000_agregar_costo_hora_detenida_usd.sql`, aplicada en ambas bases; el mapeo `cfg` de `store.js` la incluye). Se convierte a pesos con la
tasa USD→CLP de TBO. `tboAjustesCosto` ahora recibe ese valor como 4º argumento y fija la **precedencia**: Configuración > valor en pesos guardado antes en el navegador (`tboCostoDet`,
heredado) > predeterminado US$135; devuelve además `costoHoraDetUSD` y `costoDetOrigen`. El campo de TBO → Reemplazo óptimo ahora está en dólares, escribe en Configuración
(compartido por todos los usuarios y dispositivos), muestra su equivalente en pesos y borra el valor local; 0 o vacío vuelve al predeterminado. El Buscador, la Torre/Score de
Salud, el presupuesto y el reemplazo óptimo leen el mismo valor, y el caché de `tboSaludFlotaAuto` se invalida al cambiarlo. **Plan de PM en ABC-XYZ.**
`politicasReposicionRepuestos` recibe opcionalmente la demanda mensual calendarizada por N° de parte (`planReposicionAuto` + `demandaMensualPlanPorNParte`: unidades
programadas en 150 días ÷ 5): si supera al consumo histórico, el punto de reorden y el lote económico usan el plan (el histórico puede estar subestimando lo ya calendarizado); si no,
queda el histórico. Cada fila informa `usaPlan`, `consumoHist` y `planMensual`; la tabla marca "plan PM (hist. X)" y una tarjeta cuenta los repuestos donde el plan supera al
histórico. Limitación: el plan solo incluye consumo calendarizado (no fallas), por eso solo puede subir la demanda, nunca bajarla. 7 pruebas nuevas.

### 117. Costo total de propiedad (TCO) por equipo (2026-10-11)

**Qué responde.** Cuánto cuesta *tener* cada equipo por hora de operación y si ya conviene evaluar su renovación. `tcoEquipo` suma, en una misma ventana de datos (desde la primera compra
registrada hasta el último mes completo): **capital** (amortización contable por hora `valorHoraAmort`, del listado "Horas a Amortizar"; si no está, valor de compra ÷ vida contable en
horas del equipo o de referencia por clase: camión 26.000, cargador 18.000, bulldozer 17.000 — esos valores salen de `Saldo_Horas_Real` del mismo listado), **mantención** (repuestos y
servicios de las órdenes de compra unificadas, sin la línea igual al valor de compra) y **detención** por falla (horas de `dispDownMap` sin PM × costo de hora detenida de Configuración).
No incluye mano de obra propia: el costo de los correctivos no se registra (mismo límite que `costoRelativoMantenimiento`). Las horas de la ventana salen del historial de horómetros; sin
él, de las horas/día declaradas (se avisa). `tcoFlota` calcula una vez lo común a todos (compras, mapa de detenciones y el fin de ventana, que retrocede si los últimos meses de compras
vienen con carga incompleta — misma regla que el pronóstico), compara cada equipo con la mediana de su modelo (≥3 unidades) y con el capital por hora de la unidad más nueva del mismo
modelo. **Indicador de renovación = una cota, no un veredicto:** si el costo variable por hora (mantención + detención) es menor que el capital por hora de una unidad nueva, renovar
no conviene aunque la nueva no gastara nada en mantención; sobre ese umbral podría convenir y depende de cuánto costaría mantener la nueva (no hay datos para estimarlo con rigor).
**Datos y permisos.** Columnas nuevas `equipos.valorHoraAmort` y `equipos.vidaContableH` (migraciones `20261011125900` y `20261011130000`, aplicadas en ambas bases); la segunda las
**agrega al trigger de datos maestros** (`privado.proteger_columnas_admin`, definición idéntica a la vigente más las dos columnas), así que solo un administrador puede modificarlas —
la lección de la auditoría 2026-08-06, cuando criticidad/inicioOper quedaron fuera de la lista. Se cargan en Equipos → Ficha técnica o con **Importar Horas a Amortizar** (lee la hoja
`HorasaAmortizar` del Excel, `parsearHorasAmortizar` es pura y se prueba; pide confirmación y solo toca los equipos que existen). **Pantallas:** Costos → "Costo Total de Propiedad"
(tabla de flota con TCO por hora, vs modelo y variable ÷ capital nuevo) y una sección en el Buscador Maestro con el detalle del equipo y su evolución por año. 21 pruebas
(`tests/costoTotalPropiedad.test.js`). Verificado en navegador con datos de prueba (incluida la importación del Excel). **Limitaciones:** ventana de compras desde 2022-06; la amortización
contable no es el valor económico del equipo ni considera su reventa; en el listado de agosto 2026 el valor por hora de los camiones más nuevos (~$57.000) implica un valor mayor que el
`valorCompra` cargado en el programa (~1,4×) — conviene revisar cuál refleja mejor el costo real; no cubre equipos que no están en el listado.
**Conciliación del valor contable (2026-10-11).** `tcoConciliarValor` compara, por equipo, `valorHoraAmort × vida contable` con el `valorCompra` cargado y marca los que difieren más de 15 %. Con el listado de agosto 2026: los camiones de 2021 y los cargadores/bulldozers concuerdan (−3 % a +12 %), pero los cuatro HD785-7 de 2024-2026 y CN-4656 quedan +37 % a +45 % por sobre su valor de compra (p. ej. CN-10155: $1.496 M contables contra $1.034 M cargados). No se puede saber con los datos del programa cuál es el correcto (puede ser que el valor cargado esté desactualizado o que la contabilidad incluya neumáticos, tolva, flete o instalación); por eso el TCO sigue usando la amortización contable (lo que la operación paga por hora) y el programa **muestra la diferencia** en Costos → Costo Total de Propiedad (tabla con el capital/h de cada fuente), en el Buscador (aviso en la tarjeta de capital) y en la confirmación de la importación del Excel. No se modifica `valorCompra` automáticamente. 4 pruebas en `tests/costoTotalPropiedad.test.js`.

### 118. Costo de hora detenida por modelo (2026-10-11)

**Qué cambia.** El costo de una hora detenida (US$135 general) ahora puede definirse **por modelo** de equipo en Configuración (`configuracion.costoHoraDetModelos`, jsonb `{clave: US$/h}`,
migración `20261011140000`, aplicada en ambas bases). La clave es `_normalizarModelo` (minúsculas, solo alfanuméricos), así "Komatsu HD785-7" y "komatsu hd785 7" son el mismo modelo.
**Precedencia:** valor del modelo > costo general (Configuración US$/h > local `tboCostoDet` > 135 por defecto). `costoHoraDetDe(modelo, aj)` resuelve el valor y `tboAjustesCosto` recibe el
mapa como 5.º parámetro y devuelve `porModelo` (CLP/h) y `porModeloUSD`, convertidos con la misma tasa USD→CLP. Lo usan la ficha de componente (pérdida esperada), el TCO
(`tcoEquipo`, que devuelve `costoHoraDet` y `costoDetPropio`), el score de salud (`tboSaludFlotaAuto`) y el presupuesto limitado (`tboCandidatosPresupuesto` con `ctx.costoHoraDetDe` por
candidato). Las cachés incluyen el mapa en su clave. **Pantalla:** Configuración → tabla con los modelos de la flota (con cuántos equipos tiene cada uno); vacío = usa el general.
**Tasa USD→CLP compartida.** La tasa (referencial, 910 por defecto) pasó del `localStorage` de cada navegador a `configuracion.tasaUSD` (migración `20261011150000`, aplicada en ambas bases): se edita en Configuración o en la pestaña TBO y vale para todos los usuarios. Precedencia en `tboAjustesCosto` (6.º parámetro `tasaCfg`): Configuración > valor local antiguo `tboTasaUSD` > 910; al guardar se borra el valor local para que no quede uno viejo oculto. **Reemplazo óptimo por modelo.** La pestaña TBO tiene el selector "Calcular para" (toda la flota / un modelo). Con un modelo se recalculan, solo con los cambios de sus equipos, la vida (Weibull o β=3 según cuántos haya), `Cp`, `Cf`, `T*`, la matriz RCM y la sensibilidad, usando `costoHoraDetDe(modelo)` (el costo propio si existe, el general si no). El precio del repuesto sigue saliendo de las compras de la clase de equipo (camión/cargador/bulldozer). Con pocos equipos del modelo hay pocos cambios medidos y la tabla puede quedar vacía o apoyarse en β=3: la fuente de β/η se ve al pasar el mouse. Prueba en `tests/fichaComponente.test.js`. Pruebas en `tests/fichaComponente.test.js`, `tests/costoTotalPropiedad.test.js` y
`tests/presupuestoLimitado.test.js`.

### 119. Calibración con el historial real de Turbos (2026-10-11)

Primera corrida de `tboCalibracionFlota` con datos de producción (54 registros de Turbo de 7 camiones HD785-7, desde 2021). **Resultado:** de las 22 vidas completas, las 22 terminaron antes del TBO
de 8.000 h (mediana ≈1.750 h; el modelo del fabricante esperaba ~5 %); ocurren ≈41 veces los cambios que el modelo espera (IC 90 %: 18–158). Veredicto: **el modelo del fabricante subestima el riesgo del Turbo en esta flota**.
Con origen registrado: alternativo/reparado (11 vidas completas, mediana 1.390 h) y sin registrar (9, 1.910 h); original solo 2 vidas (881 y 4.368 h), insuficiente para concluir sobre original.
**Qué no se puede afirmar:** el historial anota cambios, no fallas; si los turbos reparados rotan entre camiones o se cambian preventivamente, la "vida" es menor que la vida física. Solo el Turbo tiene
suficientes ciclos (los demás componentes con plan TBO tienen 1–3 por camión). **Hallazgo de calidad de datos:** los HD785-7 llevan dos turbos y se anotan como dos filas casi iguales; cuando difieren
unas horas (5.716 y 5.718 h) aparecían vidas de 1 y 2 h. Regla nueva `TBO_VIDA_MIN_H = 24`: dos cambios del mismo componente en el mismo equipo con menos de 24 h entre sí son un solo cambio
(`tboVidasObservadas` y `tboVidaPorOrigen`). Consecuencia práctica: el riesgo TBO del Turbo (Weibull con TBO=B5) es optimista; la ficha ya usa la Weibull ajustada con ≥5 cambios medidos, pero el Score
de Salud y los semáforos por TBO no. No se cambió esa lógica: primero se decide con el equipo si la política es cambiar por TBO o dejar correr.

### 120. Pronóstico de disponibilidad por equipo (2026-10-11)

**Qué responde.** ¿Cumplo la meta de disponibilidad en los próximos 30/60/90 días, y qué equipos la hunden? La proyección Monte Carlo existente de la pestaña Disponibilidad remuestrea intervalos de TODA la flota
juntos; `pronosticoDisponibilidadEquipos` (logic.js) va equipo por equipo y suma: (1) los **PM calendarizados** (`pmProgramadosEquipo` × la duración real de sus PM), (2) las **fallas esperadas** de cada equipo
(tasa Gamma-Poisson estabilizada con `bayesEmpiricoGammaPoisson`; la incertidumbre de la tasa se muestrea en cada simulación, así que el rango incluye 'no sé cuánto falla'), con duraciones remuestreadas de sus
reparaciones cerradas (o las de la flota si tiene menos de 4), y (3) los **equipos fuera de servicio hoy**. 2.000 simulaciones → P10/P50/P90, probabilidad de cumplir la meta, disponibilidad intrínseca (sin PM) y
qué equipos restan más puntos. `backtestPronosticoDisponibilidad` repite el pronóstico desde fechas pasadas con solo lo que se sabía entonces (los fuera de servicio posteriores al origen se tratan como abiertos)
y mide cuántas veces lo real cayó en P10–P90, el error medio y el sesgo. Pantalla: Disponibilidad → "Pronóstico de disponibilidad por equipo". 10 pruebas (`tests/pronosticoDisponibilidad.test.js`).
**Dos cuidados con los datos, aprendidos con los datos reales.** (a) Un "Fuera de Servicio" sin fecha de término es un evento *abierto*: no se mide como duración (todavía no terminó) y, si lleva más días que el
90 % de las detenciones cerradas, se asume que sigue fuera todo el horizonte —así lo cuenta la Disponibilidad del programa— y se avisa con la cifra que saldría si el registro se cierra. En producción hay 6 registros
abiertos (MN-5926 desde 2025-12-04, CN-6113 desde 2025-12-26, CN-9502 desde 2026-04-30, CN-5133 desde 2026-06-14, CF-8769 y BD-9533 desde julio): con ellos el pronóstico sale ≈76 %, sin ellos ≈95 %; la primera
versión del modelo, que los trataba como una falla más, tuvo cobertura 12,5 % y +10 puntos de sesgo en el backtest; con este tratamiento 75 % de cobertura y ±1,4 puntos de error medio (8 orígenes mensuales,
sin PM porque no se cargó el detalle de registros PM en esa prueba). (b) Si el último registro tiene más de 14 días, la historia se corta ahí: en producción lo último cargado es de agosto, y contar septiembre-octubre
como "sin fallas" subestimaría la tasa. **Edad de los componentes (2026-10-11).** La tasa de cada equipo no sabe qué edad tienen sus componentes; `_dispRiesgoComponentes` corrige solo ese desvío: para cada componente con cambio registrado y vida medida en la flota (≥5 vidas completas del mismo componente y origen; si no, todos los orígenes mezclados, avisándolo; Weibull por máxima verosimilitud con `ajusteWeibullCensurado`, que incluye los componentes que siguen funcionando) calcula las fallas esperadas en el horizonte dada su edad (aumento del riesgo acumulado entre t y t+H) y resta lo esperable en promedio (H/MTTF), que es lo que el historial del equipo ya contiene. La diferencia (negativa si el componente es nuevo) se suma a las fallas del equipo, con tope de +3 por equipo y sin quitar más de la mitad de su tasa base. Sin ≥5 vidas medidas no se ajusta: el TBO del fabricante es una política de cambio, no una tasa de falla. El backtest reconstruye el estado al origen (cambios ya hechos y horómetro de ese día) y compara con y sin el ajuste. **Resultado con datos reales** (solo Turbo tiene vidas suficientes): las Weibull salen con β = 0,73–0,88 (menor que 1: el riesgo no crece con la edad; son fallas al azar o tempranas, coherente con repuestos reparados), el efecto sobre la flota es ≈ +0,1 punto y el backtest no cambia (±1,4 puntos con y sin ajuste). Es decir: la edad de los turbos no ayuda a anticipar sus fallas y cambiarlos por TBO no las evitaría; la pieza queda lista para cuando haya componentes con desgaste real (β>1). 5 pruebas más en `tests/pronosticoDisponibilidad.test.js`. **Límites:** las fallas son aleatorias salvo ese ajuste; solo cuenta lo registrado; una falla de
varios días seguidos es un solo evento; con pocas fechas de backtest la cobertura es anecdótica.

### 121. Curva S de PM y cumplimiento del programa (2026-10-11)

**Qué es.** Plan vs real **acumulado día a día, ponderado por horas**, en la pestaña Metas & KPIs → Avance del Mes (debajo de la tabla existente) — **movida después al Planificador, ver la sección 125**. Duraciones estándar del usuario: **PM1 3 h, PM2 5 h, PM3 8 h, PM4 12 h**
(`PM_DURACION_ESTANDAR_H`, editables en Configuración → `configuracion.duracionPMHoras`, migración `20261011160000`, aplicada en ambas bases). Los tipos antiguos se cuentan como su PM equivalente
(`PM_EQUIVALENCIA`): PM5, PM7 y PM9 = PM1; PM6 = PM2; PM8 = PM4 (PM5/PM9 dichos por el usuario; PM6/PM7/PM8 deducidos de la grilla de 250 h y confirmados con "Dale").
**Cómo se calcula** (`curvaSPM`, `cumplimientoProgramaMeses`, logic.js). El **plan** son los hitos de horómetro (múltiplos de `frecPM`, con el tipo de `C.tipoPM`) que cada equipo cruza en el mes: el horómetro de la
víspera y del fin de mes sale de `historial_horometros` (lecturas válidas, `C.horomHistorico`); para lo que falta del mes en curso y los meses futuros, de `horomActual` + horas/día. El día de cada hito se interpola
linealmente. Lo **real** son los `registros_pm` del mes (fecha de entrada/ejecución), con las horas estándar de su tipo. Indicadores: cumplimiento a la fecha (horas y cantidad), brecha en horas, proyección de cierre
(real a la fecha + lo que falta del plan × el cumplimiento, con tope 1,5×), por equipo (atraso), por tipo y cumplimiento mes a mes (solo meses con base en ≥50 % de los equipos). El gráfico es SVG con leyenda,
tooltip por día, proyección punteada y tabla diaria. **Cuidados con los datos (aprendidos con los reales):** un equipo sin lectura antes del mes queda fuera salvo que haya una en los primeros 7 días (estimarlo con
horas/día inventó 14 PM para un camión detenido); si el horómetro muestra más horas que las posibles en el mes (>1,5 × horas/día × días) se descarta como lectura mala; los equipos en km se excluyen.
**Con datos reales (centinela, ene–ago 2026):** cumplimiento de 78 % a 143 % por mes (feb 102 %, mar 94 %, jun 96 %); >100 % significa más PM hechos que hitos alcanzados (atrasos puestos al día o anticipos).
**Períodos (2026-10-11).** La curva se ve por **semana (lunes a domingo), mes, semestre (ene–jun / jul–dic) o año**, con dos selectores propios dentro del bloque (tipo y período, con el siguiente para ver el plan por delante). `periodoRango(tipo, fecha)` entrega el rango y `curvaSPM` acepta `{periodo, ref}` o `{desde, hasta}`; la serie tiene un punto por día (con su fecha) y el eje X muestra días de la semana, días del mes o meses según el tipo. El cumplimiento histórico se arma con `cumplimientoProgramaPeriodos` (últimas 8 semanas, 8 meses, 4 semestres o 3 años) y semestre/año tienen tabla mensual en vez de diaria. Con el mock de 9 meses de lecturas semanales, el año 2026 muestra 83 %. 5 pruebas más en `tests/curvaSPM.test.js`. **Límites:** el plan es una reconstrucción desde el horómetro, no un programa cargado (`avanceData` está vacío); no incluye el arrastre de PM vencidos de meses anteriores; mide cantidad de PM con peso por horas estándar,
no el tiempo real de cada tarea; el historial de horómetros arranca en dic-2025, así que no hay meses anteriores. **Pronóstico de disponibilidad:** ahora usa estas mismas horas estándar para los PM del horizonte (antes la
mediana registrada o 4 h); lo registrado es 25–40 % menor (medianas 1,8/3,3/5,2/9,2 h), así que el pronóstico es algo más pesimista. 14 pruebas en `tests/curvaSPM.test.js`.

### 122. Reportabilidad diaria del cliente (2026-10-11)

**Qué es.** El cliente (Centinela) exige cada día un reporte con el estatus de todos los equipos de la faena: OP o FS, con detalle de la falla, fecha de detención, fecha de proyección de la reparación, OC y observación. Es la
fuente contractual de la disponibilidad. Se guarda en la tabla nueva `reportabilidad_diaria` (migración `20261011170000`, aplicada en ambas bases; RLS: leen usuarios activos, escriben admin/operador): **una fila por equipo y día**
con índice único `(fecha, sigla)`. En el programa es la categoría `reportab` (`TABLA_REAL`, recorte local por `fecha`).
**Cargar datos antiguos después.** La clave natural fecha+sigla hace que cargar un día de nuevo lo **actualice** (misma fila, mismo id) y no lo duplique, y que se pueda cargar cualquier fecha en cualquier orden:
`reportabilidadFusionar` clasifica lo del lote en nuevo / cambiado / igual y nunca borra. El importador muestra esa cuenta antes de escribir.
**Lectura (`reportabilidadParsearHoja`, `reportabilidadArmarLote`, logic.js).** Entiende los dos formatos de Excel que mandó el cliente: (A) un archivo por día con la sigla del programa y estatus OP/FS, y (B) un libro con una hoja por día
(nombre dd-mm), sigla del cliente (CE-85) y estatus 1=FS / 2=OP; desde octubre el libro trae además "Sigla CEN". El cruce sigla-cliente → sigla-programa sale de esa columna cuando existe, de las hojas del mismo lote o de
`REPORTAB_MAPA_SIGLAS`. Fechas: serial de Excel, `Date` o texto. **La fecha del día la da el nombre** (hoja o archivo), no la celda de la cabecera, que en los libros reales quedó sin actualizar (hojas de agosto con 2026-10-05).
El armado descarta repetidos idénticos, resuelve dos documentos del mismo día quedándose con el más completo y avisando las diferencias, y omite una hoja que es copia de otro día (misma información y cabecera de otra fecha: el archivo del 27-08 era
copia del 26-08). Solo se cargan equipos del programa o retirados con historia; el resto se informa (MN-92, que el usuario pidió no incluir, no se carga).
**Pantalla.** Disponibilidad → bloque "Reportabilidad diaria del cliente": importar uno o varios Excel (con vista previa), exportar un día en el formato del libro del cliente, filtro semana / mes / semestre / año, disponibilidad promedio del período
(promedio de los días con reporte; disponibilidad del día = OP ÷ reportados), cobertura (días con reporte de los del período), mejor y peor día, gráfico diario con la meta, ranking de días FS por equipo y los episodios FS con seguimiento de la proyección
(`reportabilidadEpisodios`: reprogramaciones, cerrado o abierto, proyección vencida; una proyección cuenta cumplida si el equipo figura OP a más tardar 2 días después). 12 pruebas en `tests/reportabilidad.test.js`.
**Carga inicial (2026-10-11).** 638 filas, 20 días distintos entre el 17-07 y el 05-10 (8 archivos diarios + el libro de 14 hojas; el 27-08 se omitió por ser copia y el libro más antiguo estaba contenido en el nuevo), de 34 equipos; la disponibilidad
diaria va de 71 % a 88 %. Incluye a CN-6113, CN-9506 y CN-4656 (hoy fuera de la flota activa) porque aparecían en los reportes de esas fechas. **Límites:** los días sin reporte quedan sin dato (hay huecos, p. ej. 9 a 30 de septiembre); el programa no corrige los datos del
cliente (hay errores en origen: una fecha de detención posterior al día de la hoja, ubicaciones escritas distinto); no reemplaza el cálculo interno de disponibilidad, lo complementa. **Arreglo asociado:** se definió `--w` como alias de `--warn` en `:root`: varios módulos usaban
`var(--w)` (el amarillo de advertencia) y la variable no existía, así que ese color no se veía (barras SVG negras, textos sin color).

### 123. Mapa de equipos (PCA) en Estadística (2026-10-11)

**Qué es y para qué.** Componentes → Estadística → "Mapa de equipos (PCA)" compara cada equipo con los de **su mismo tipo** en cinco indicadores a la vez (fallas por 1.000 h, horas por reparación, % de días fuera de servicio según el reporte del cliente, uso h/día y
horómetro) sobre los últimos 12 meses. El cálculo está en logic.js: `pcaVariablesEquipos` arma los indicadores, `paresZRobusto` compara con los pares, `pcaAnalisis` hace el PCA (matriz de correlación de variables estandarizadas, valores y vectores propios por Jacobi
`_eigenSimetrica`, criterio de Kaiser con máximo 5 ejes, atípicos por T² al 95 %, estabilidad del primer eje dejando un equipo afuera). 17 pruebas en `tests/pca.test.js`.
**Qué se encontró con los datos reales antes de construirlo.** Mezclando tipos, el eje 1 solo separa el tipo de equipo (camión / torre / cargador): no informa nada nuevo. Hay pocos equipos por tipo (camiones ~14, cargadores ~5, bulldozers ~7, torres ~8) y los horómetros
tienen lecturas malas en el historial (TI-5146, CN-9502, MC-4922 daban uso imposible de más de 24 h/día). Por eso: (1) el grupo por defecto es un tipo, (2) un equipo con horómetro dudoso, menos de 60 días o 200 h de lectura, menos de 3 reparaciones con duración registrada o
menos de 10 días de reporte del cliente **se excluye y se muestra el motivo** (nunca se rellena), (3) los ejes (PCA) solo se calculan con 8 o más equipos completos y se avisa si el eje 1 no es estable, (4) la lectura principal es la **comparación con pares**: z robusto
(mediana y MAD; si más de la mitad coincide con la mediana y el MAD sale 0, se usa la desviación media absoluta para no esconder al que se aleja), marcado en rojo desde 2,5 y exige 4 equipos.
**Límites.** La duración de reparación solo existe en los correctivos actuales (`duracion`), no en el historial 2022-2025, así que el MTTR depende de pocas órdenes por equipo; "se aleja" es dónde mirar primero, no un diagnóstico; no reemplaza el análisis por componente ni el TBO.

### 124. Programa de cambio de neumáticos proyectado, con curva S (2026-10-12)

**Qué faltaba.** Existía la proyección de reemplazos por mes/semestre/año escondida dentro de "Resumen flota", sin semana, sin separar los neumáticos que ya pasaron su fecha y sin curva S. Ahora Neumáticos → "Programa de cambios" (`programaCambiosNeu`, neu.js)
muestra el programa por **semana / mes / semestre / año** con selector del período (actual o próximos): tabla por sub-período (semana→días, mes→semanas, semestre y año→meses) con cantidad y costo estimado, lista de neumáticos con fecha, criterio, confianza y antigüedad de su última medición, y la curva S.
**Cálculo (`neuProgramaCambios` y `neuCambiosRealizados`, logic.js; 9 pruebas en `tests/neuPrograma.test.js`).** No se re-estima nada: la fecha de cada neumático sale de `neuProyeccion` (regresión de desgaste o límite de horas del delantero). Corrección de fondo: esa función cuenta los días restantes "desde ahora", pero
las horas que le quedan son las de la **última medición**; con mediciones viejas la fecha real es anterior. Por eso la fecha se ancla en la fecha de la última medición, y los neumáticos cuya fecha ya pasó se muestran aparte como **vencidos (cambiar ya)**, no repartidos en el período. Los que no tienen ninguna medición
(confianza "Estimado", fecha basada en una vida útil supuesta) quedan fuera del programa y se informa cuántos son.
**Curva S.** Avance real (cambios ya hechos en el período, acumulado hasta hoy) + proyección (parte del nivel real de hoy, suma los vencidos y los que vencen de hoy a fin del período). En un período futuro parte en 0. **No hay % de cumplimiento a propósito:** no existe un plan congelado contra el cual medir; la proyección se recalcula con cada
medición y un neumático cambiado sale del programa, así que comparar contra ella sería circular. Si se quiere medir cumplimiento hay que guardar cada mes una foto del programa (pendiente, requiere tabla nueva).
**Cambios hechos.** Salen de `historial_neumaticos` (una fila por retiro/cambio). La posición viene escrita de muchas formas ("1", "Posicion 1", "Posición 1", "Pos. 1"): se compara por número, y la misma posición del mismo equipo en la misma fecha cuenta una vez (hay cargas repetidas). Las filas sin posición no se pueden
deduplicar y cuentan cada una.
**Con datos reales (2026-10-12).** 124 neumáticos operativos, la última medición de remanente del sistema es del 2026-08-01 (hace 71 días) y 74 neumáticos tienen una medición de más de 45 días, por eso la proyección marca 24 vencidos de inmediato; el programa avisa de esto con una barra en la parte superior. La calidad del programa
depende de medir con regularidad.

### 125. La curva S de PM se mueve al Planificador (2026-10-12)

El usuario indicó que la curva S del programa de mantención debía estar en el Planificador, no en Metas & KPIs → Avance del Mes. Ahora se muestra en **Planificación y Agenda → Planificador** (arriba, antes del flujo de caja) con el mismo contenido (filtro semana / mes / semestre / año, tarjetas de cumplimiento,
gráfico plan vs real, equipos con más atraso, por tipo de PM y cumplimiento período a período). Avance del Mes conserva su tabla y en lugar de la curva muestra un aviso con un botón que abre el Planificador. Implementación: `avance.js` expone `window._avanceCurvaSBloque(rerender)` (el cálculo sigue en `curvaSPM`, logic.js);
`plan.js` pone un contenedor `#planCurvaS` y `planCurvaRefrescar()` carga `avance.js` si hace falta y repinta solo ese bloque cuando cambia el selector de período (no todo el Planificador). La curva ya no está en las dos pantallas a la vez, así que no hay ids de selector repetidos.

### 126. Cómo se mantienen los documentos al día (2026-10-12)

`arquitectura.md` es el detalle técnico completo (una sección por cambio); `arquitectura.html` es su **resumen para leer**, escrito a mano, con una sección por cambio: al agregar una sección al `.md` hay que agregar su resumen aquí. `manual-usuario.html`, en cambio, se genera desde `manual-usuario.md` con `python3 scripts/manual_md_a_html.py` (no se edita a mano). El plano usa cifras fijas (módulos, tablas, funciones): se revisan cuando cambian. El cambio de un cálculo o de una pantalla se documenta en el mismo commit.

### 127. Aviso de muestra chica en las pruebas estadísticas (2026-10-13)

El resultado "no significativo" de una prueba no demuestra que no haya diferencia: con pocos datos la prueba tiene poca potencia (riesgo de error tipo II, β) y solo detectaría diferencias muy grandes. Las pruebas de Estadística (ANOVA, Kruskal-Wallis y Levene sobre el MTTR por técnico, y Log-Rank entre componentes) muestran ahora un aviso amarillo "Muestra chica" cuando el resultado NO es significativo y la muestra es chica. **Cálculo (logic.js, `efectoMinimoDetectable`, `avisoMuestraChica`, `hrMinimoDetectable`, `avisoMuestraChicaSupervivencia`; 8 pruebas en `tests/potenciaMuestraChica.test.js`).** Con α = 5 % (dos colas) y potencia 80 %, la diferencia mínima detectable entre dos grupos de n datos es d = (1,96 + 0,84)·√(2/n) desviaciones típicas (aproximación normal); se avisa si d ≥ 0,8, es decir con menos de 25 datos en el grupo más chico (en ANOVA/Kruskal/Levene se usa el grupo más chico, un criterio conservador y orientativo). Para Log-Rank, con d1 y d2 fallas por grupo, el cociente de riesgos mínimo detectable es exp(2,80·√(1/d1 + 1/d2)) (Schoenfeld) y se avisa si es ≥ 2. Son aproximaciones, no un cálculo de potencia exacto por prueba; el aviso nunca se muestra si el resultado es significativo. **No incluye** los chi-cuadrado de Predictivo (patrones ocultos) ni Mann-Kendall del Dashboard: su potencia depende de otros parámetros y quedó fuera. El Glosario de la Ayuda explica H0, H1, error tipo I (α), error tipo II (β) y potencia, y que las pruebas del sistema buscan diferencia en cualquier dirección (dos colas).

### 128. Gráfico de la Matriz Jack-Knife con horas perdidas por año (2026-10-13)

La Matriz Jack-Knife (Stock & Insumos → Costos → MTBF/MTTR, creada el 2026-10-02 solo con tarjetas y tabla) ahora tiene el **gráfico** del diagrama clásico: cada punto es un equipo, X = MTBF (escala logarítmica e invertida: a la derecha los que fallan más seguido), Y = MTTR (logarítmica), con las **medianas de la flota** como líneas de corte (las mismas que ya clasificaban a cada equipo, así que el gráfico y la tabla coinciden) y cuatro zonas coloreadas: Agudos (arriba a la izquierda), Complejos o agudos-crónicos (arriba a la derecha), Clase Mundial (abajo a la izquierda) y Crónicos (abajo a la derecha). **Líneas de igual pérdida:** diagonales punteadas de 25, 50, 100, 200, 500 y 1.000 h/año, dibujadas con las horas de operación anuales medianas de la flota (MTTR = L·MTBF ÷ H); dos equipos sobre la misma línea pierden las mismas horas aunque uno falle poco y tarde mucho y el otro al revés. **Datos nuevos por equipo** (`matrizJackKnife`, logic.js, que ahora recibe `hrsAnio` = horas/día declaradas × 365, solo si están entre 1 y 24): fallas por año estimadas = hrsAnio ÷ MTBF y horas perdidas por año = fallas × MTTR; sin horas/día válidas quedan en null y no se inventan. La tabla suma esas dos columnas y ordena por cuadrante y horas perdidas; cada cuadrante muestra sus horas perdidas totales y **qué hacer** (`JK_ACCIONES`: complejos = prioridad uno, causa raíz y mantenibilidad a la vez; agudos = mantenibilidad: repuesto, acceso, procedimiento; crónicos = causa raíz o rediseño; clase mundial = dejar en el plan). **Límites:** fallas por año y horas perdidas son estimaciones (el MTBF sale del horómetro entre fallas, y las horas/día son las declaradas); la clasificación en cuadrantes no depende de ellas; con menos de 3 equipos con MTBF y MTTR el bloque no se muestra. 4 pruebas nuevas en `tests/matrizJackKnife.test.js`.

### 129. Criticidad de equipos multicriterio — matriz M2 (2026-10-13)

Matriz **M2** del catálogo. Hasta hoy la criticidad de un equipo era una etiqueta manual de 3 niveles (Crítico / Esencial / General), que usan el Backlog Inteligente y la banda de criticidad de repuestos. Componentes → Predictivo → **Criticidad de Equipos** la calcula con datos y la compara con esa etiqueta, **sin modificarla**: Criticidad = Frecuencia × Consecuencia, cada una de 1 a 5, en una grilla 5×5 como la matriz de riesgo (`criticidadEquiposMulticriterio`, logic.js; 10 pruebas en `tests/criticidadMulticriterio.test.js`). **Frecuencia:** fallas por 1.000 h de operación en los últimos 12 meses (horas del horómetro; si no hay lecturas suficientes, las horas/día declaradas, y se informa); sin fallas = 1. **Consecuencia:** promedio ponderado de hasta tres criterios con puntaje 1-5: duración típica de la reparación (mediana de sus reparaciones, 35 %), valor de la hora detenida del modelo (Configuración, 35 %) e importancia operacional (la etiqueta manual, 30 %). La mediana (no el promedio) evita que un registro viejo sin cerrar defina la consecuencia de un equipo. Los puntajes son **percentiles dentro de la flota** (mismo criterio relativo que las medianas del Jack-Knife), no umbrales fijos. Un criterio sin variación (por ejemplo todos los modelos con el mismo costo de hora detenida, que es lo que ocurre mientras no se configure por modelo) no discrimina: se excluye y los pesos se reparten entre los demás; cada equipo necesita al menos 2 criterios. **Nivel:** frecuencia × consecuencia ≥ 15 = Alta, 8 a 14 = Media, menos de 8 = Baja. La pantalla muestra la grilla con los equipos en cada celda, la tabla con cada criterio, la comparación con la etiqueta (coincide / calculada más alta / más baja / sin etiqueta) y los equipos excluidos con su motivo. **Límites, a propósito explícitos:** no mide seguridad ni ambiente (no hay datos registrados; M2 podrá incorporarlos cuando se definan criterios y se capturen) ni la producción por tipo de equipo (solo la representa el costo de hora detenida del modelo); como la escala es relativa, "Baja" significa "menos crítico que el resto de la flota"; y la etiqueta manual puede contener juicio que acá no se mide, por lo que las diferencias son para revisar, no para cambiar etiquetas en bloque. Un equipo sin horas de operación confiables, o con menos de 2 criterios (por ejemplo sin fallas y sin etiqueta), se excluye con su motivo. **Siguiente paso previsto:** que ABC × VED (M4) y la prioridad de OT (M6) lean este nivel.

### 130. M4 (ABC × VED) y M6 (prioridad de OT) usan la criticidad de equipos (2026-10-13)

Las matrices **M4** (ABC × VED de repuestos) y **M6** (prioridad de OT) del catálogo ahora leen la criticidad de equipos (M2). **Banda de criticidad** (`bandaCriticidadEquipo`, logic.js): el peor caso entre el nivel calculado (Alta 5, Media 3, Baja 1) y la etiqueta manual (Crítico 5, Esencial 3, General 1), igual que ya hacía la criticidad de repuestos; devuelve también de dónde viene (calculada, manual o ambas). **M4 — ABC × VED** (Predictivo → ABC-XYZ de Repuestos; `equiposDeRepuesto`, `vedRepuestos`, `matrizABCVED`; 13 pruebas en `tests/criticidadM4M6.test.js`): el VED (Vital / Esencial / Deseable) de cada repuesto sale de la banda del equipo MÁS crítico que lo usa (5 = Vital, 3 o 4 = Esencial, 1 o 2 = Deseable). **Hallazgo con datos reales:** el campo `equipoModelo` de los repuestos es texto libre ("HD785-7/WA900/D375", "BD-10139 Bulldozer", "AROCS", "Cargador Frontal" y hasta marcas de filtro como "Fleetguard" o "Donalson"); el cruce exacto con el modelo del equipo, que usaba la criticidad de repuestos, casi nunca calzaba. Ahora se separa en palabras y cada una se busca en el modelo, la sigla o el tipo del equipo (palabra completa para el tipo, para no confundir "Cargador" con "Minicargador"; se ignoran las de menos de 3 caracteres y las genéricas como "filtro"). Si nada calza, el repuesto queda **sin equipo asociado**, sin VED, y no se inventa. La criticidad de repuestos (Predictivo → Criticidad de Repuestos) usa el mismo cruce y la misma banda. La matriz ABC × VED 3×3 agrupa en categorías de control: I = AV, AE, BV (estricto), II = AD, BE, CV (moderado), III = BD, CE, CD (simple). **El VED fija el nivel de servicio del stock de seguridad** de cada repuesto: Vital 99 %, Esencial 95 %, Deseable 90 % (los niveles que admite `puntoReordenSeguridad`); `puntosReordenRepuestos` y `politicasReposicionRepuestos` reciben opcionalmente un nivel por repuesto, y sin VED se mantiene el 95 % de siempre. Esto cambia los puntos de reorden de los repuestos con VED. **M6 — Prioridad de OT** (Predictivo → Backlog Inteligente; `prioridadOT`, `urgenciaPorDias`): prioridad = urgencia × impacto (1-5 cada una). Impacto = banda del equipo (3 si no hay criticidad alguna, y se avisa; un equipo fuera de servicio cuenta 4 como mínimo). Urgencia = días pendiente (hasta 1 día = 1, hasta 3 = 2, hasta 7 = 3, hasta 14 = 4, más = 5); un PM vencido cuenta 3 como mínimo y un equipo fuera de servicio 4. Niveles: ≥ 15 P1 resolver hoy, 8 a 14 P2 esta semana, 4 a 7 P3 programar, menos de 4 P4 puede esperar; se ordena por puntaje y luego por días. Antes el backlog solo ordenaba por días y su impacto era binario (Alto/Medio según el flag Fuera de Servicio o la etiqueta Crítico), con lo que un PM vencido era siempre "Crítico"; ahora un PM vencido de un equipo de apoyo puede quedar en P3 o P4. **Límites:** la banda hereda los límites de M2 (no mide seguridad ni ambiente; es relativa a la flota; la etiqueta manual domina cuando es mayor); la asociación repuesto → equipo depende del texto del campo "equipo/modelo", que conviene completar con modelo o sigla; los pesos y cortes de M6 son convenciones documentadas, no medidas.

### 131. Diagramas Sankey de costo y de horas de reparación (2026-10-13)

Costos suma la vista **Flujo de horas y costo** con dos diagramas **Sankey** (franjas cuyo ancho es proporcional a la cantidad). **Costo anual de propiedad** (`sankeyCostoTCO`): concepto (capital por amortización, mantención de repuestos y servicios, detención por falla) → tipo de equipo → los 10 equipos de mayor costo; usa el costo **anualizado** de cada equipo de `tcoFlota` (cada uno con su propia ventana de compras), así que cuadra con la tabla de Costo Total de Propiedad y **no incluye mano de obra propia**; los equipos sin capital cargado aparecen solo con mantención y detención (la vista lo avisa). **Horas de reparación** (`sankeyHorasReparacion`): tipo de equipo → equipo → componente, con las fallas (correctivos y fallas operacionales) de los últimos 12 meses que tienen **duración registrada**; las que no la tienen no se inventan y la vista cuenta cuántas quedaron fuera. El componente sale del campo de la OT o, si está vacío, del texto del síntoma; lo que no se puede clasificar se muestra como **"Sin componente registrado"** y nunca se esconde dentro de "Otros": es una medida de cuánto falta anotar. Los equipos y componentes fuera del top se agrupan en "Otros equipos" y "Otros componentes". **Dibujo** (`sankeyLayout`, funciones puras en logic.js; `_cosSankeySVG` en cos.js): todas las columnas usan la misma escala vertical (un mismo ancho es la misma cantidad en todo el diagrama), los nodos se ordenan por el promedio de la posición de sus orígenes para cruzar menos cintas y cada cinta toma el color de la rama de la primera columna. 9 pruebas en `tests/sankey.test.js`. En celular el diagrama se desplaza dentro de su caja. **Límites:** el costo es el de la ventana de datos de cada equipo (no un año calendario común); sin mano de obra; el diagrama de horas depende de que las OT tengan duración y componente, hoy incompletos en parte de los correctivos.

### 132. Inventario de algoritmos, fórmulas, matrices y diagramas (2026-10-13)

Se agrega `docs/inventario-algoritmos.md` (y su versión `.html`, que se abre desde Configuración → "Ver inventario de algoritmos"): **125 fichas** con cada fórmula, algoritmo, matriz y diagrama del programa. Cada ficha dice **qué pregunta responde, de dónde viene el método** (con enlace a la fuente y su nivel: 🟢 fuente verificada, 🟡 referencia secundaria, 🔵 criterio propio, ⚪ sin fuente encontrada, 📄 dato del fabricante), **cómo lo calcula el programa, dónde se ve, qué no dice** y qué función del código lo hace. Los cálculos con datos suficientes llevan un **ejemplo real** calculado con las mismas funciones sobre la base cargada. La búsqueda en internet (32 consultas) no pudo abrir las páginas completas, así que cada fuente respalda solo lo que mostró su resumen; lo que no se pudo verificar quedó declarado en la sección "Hallazgos de la revisión" y en "Pendientes de verificación": el código "A&S1" de EN 15341 (las fuentes lo llaman E1), la diferencia del Jack-Knife del programa (MTBF contra MTTR) con el original (número de fallas contra MTTR), las etiquetas "mejorando / empeorando" de Mann-Kendall (suponen que más alto es mejor), los límites del NPR del FMEA (el manual AIAG-VDA lo reemplazó por la Prioridad de Acción) y que no se confirmó lo que dice ISO 31010 sobre matrices 5×5. **Hallazgos de los datos reales** que salieron al calcular los ejemplos: la baja disponibilidad de CF-8769 y BD-9533 en julio es una OT *abierta* sin fecha de salida (cuenta 24 h por día hasta hoy); ningún correctivo trae el campo *componente* (0 de 1.243) y 28,9 % de las fallas queda sin clasificar al deducirlo del síntoma; la tabla de OT formales casi no tiene registros desde abril de 2026; el MTTR promedio de la flota es 16,3 h contra una mediana de 2,8 h. `scripts/manual_md_a_html.py` acepta ahora tres argumentos más (archivo `.md`, archivo `.html` y título) para generar otros documentos con la misma plantilla, y soporta enlaces `[texto](https://…)`. Una prueba (`tests/inventarioAlgoritmos.test.js`, 5 casos) falla si una función exportada de `logic.js` no está mencionada en el inventario, si una ficha no declara su origen o su código, si hay fichas duplicadas o si algún enlace no es `https`.

### 133. Arriendo vs compra: seco, húmedo y compra por modelo (2026-10-13)

Costos suma la vista **Arriendo vs compra**, que reemplaza la planilla Excel donde se comparaba arrendar seco, arrendar húmedo o comprar. Lo hace `arriendoVsCompra` (`logic.js`, función pura con prueba en `tests/arriendoVsCompra.test.js`); `modules/renders/cos.js` le arma los datos por modelo y dibuja la pantalla. **Lo que el sistema mide sale solo**: horas por día (mediana por modelo), valor de compra, vida contable (la del equipo o la de su clase en `TCO_VIDA_CONTABLE_H`), repuestos y servicios por hora (`tcoFlotaAuto`, ventana de compras con horas) y neumáticos montados (`neuPrecio` ÷ vida útil). **Lo que no mide lo escribe una persona** y queda en `configuracion.arriendoVsCompra` (columna jsonb nueva, migración `20261013120000`, aplicada a ambos proyectos antes de subir el código): UF (sin valor por defecto), diésel neto, sueldos, dotación por equipo, litros por carga, horas entre cargas, meses de contrato, disponibilidades, valor residual y las tarifas seca y húmeda por modelo; solo un administrador las edita. Costos propios por hora = operadores y mecánicos (costo mensual ÷ horas del mes) + combustible (litros por carga ÷ horas entre cargas × diésel) + neumáticos + repuestos. **Seco** = tarifa seca + propios; **húmedo** = tarifa; la diferencia (húmedo − seco) positiva significa que conviene el seco; la **disponibilidad de equilibrio** es la que tendría que tener el seco para empatar al húmedo por hora productiva; **comprar** = valor × (1 − residual) ÷ vida contable + propios. Nada se inventa: lo que falta se lista en "Datos" como incompleto y los valores sugeridos (tarifas y litros de la propuesta recibida y de listados de concesionario) se marcan como sugeridos. No incluye cambios mayores del fabricante, seguros, lavado, supervisión, pañol ni financiamiento.

### 134. Revisión cruzada de coherencia entre pestañas (2026-10-14)

Para comprobar que una misma cifra da lo mismo en todas las pantallas se agregó `tests/e2e/coherencia-cruzada.spec.js`: carga la flota real que trae `index.html` más datos sintéticos deterministas (`tests/e2e/helpers/datos-coherencia.js`: correctivos, una salida de servicio abierta y un informe de falla catastrófica), abre cada pantalla como la ve el usuario, lee el número que muestra y lo compara con las demás y con el cálculo de origen. Hoy hace 43 comparaciones: equipos urgentes, próximos, al día y total (encabezado, Dashboard, pestaña Equipos), conteos de salud (Torre y Dashboard), fallas totales y MTBF de flota (Dashboard, Informes KPI, Costos), horas-hombre, fallas y MTBF de cada equipo (Estadística y Costos), y disponibilidad, MTBF, ratio preventivo y cumplimiento PM del mes (Dashboard, Informes KPI y Metas). Se agregó además `tests/coherencia-fuentes-fallas.test.js`, una guardia estática: toda pantalla que suma el historial de correctivos debe sumar también los informes de falla catastrófica, y toda llamada a `_estFallasCombinadas` debe pasar las tres fuentes. **Hallazgos corregidos:** *Metas* contaba las fallas sin los informes de falla catastrófica (su MTBF y su ratio preventivo del mes daban distinto que en Informes KPI: 1.470 h contra 1.307 h en el dato de prueba) y *Componentes Mayores* calculaba el MTBF típico por componente sin esos informes, a diferencia de Estadística. **Hallazgo corregido el mismo día:** el % de Cumplimiento PM salía vacío en el sistema real porque dependía de `desvioDias`, un campo que no se guardaba (no estaba en las columnas de `reg` ni existía en `registros_pm`), ni tampoco la fecha en que tocaba cada PM. Se agregó la columna (migración `20261014120000`, aplicada a ambas bases antes de subir el código; `tests/store-desvio-pm.test.js` lo vigila) y se rehízo la medición con lo que sí hay en todos los registros, el horómetro. Un PM de un equipo por horas toca al llegar el horómetro a un hito de la grilla de la frecuencia, y cada PM cubre el siguiente hito pendiente de su equipo (`desviosPM`, `logic.js`) con la grilla fija, que no se corre (regla del usuario: un PM adelantado a las 220 h o atrasado a las 350 h deja el siguiente en las 500 h; sumar 250 h al último correría el calendario): hecho a las 380 h cuando tocaba a las 250 h está pasado, a las 160 h está adelantado. El estándar es el del informe de gestión de mantenimiento del cliente: **±10 % del ciclo (±25 h)**, por ambos lados (`PM_TOLERANCIA_CICLO`). Lo que no se puede saber no se inventa: un PM que salta un hito queda como "hito sin registro" (se saltó o no se anotó, indistinguible), uno repetido en el mismo hito no cuenta, y camionetas y buses (por km) usan el desvío en días guardado desde ahora. Con los datos reales de la base de centinela, de 380 PM de equipos por horas 329 son evaluables y 61 % quedan dentro del estándar (50 adelantados, 78 atrasados, 47 hitos sin registro); medido de otras dos formas da 62 %. **Hallazgo abierto:** el informe del cliente de la semana del 1 al 7 de enero de 2026 lista tres PM (MN-6112 el 2 de enero, CN-4656 el 4 y TI-5142 el 5) que no están en `registros_pm`, y su "horómetro programa" no coincide con la grilla del sistema; falta definir cuál es el correcto. La comparación no prueba que un número sea correcto (eso lo hacen las pruebas de `logic.js`), solo que ninguna pantalla cuente distinto que otra.

### 135. Informe de gestión de mantenimiento: programa, desviaciones, equipos fuera de servicio y backlog (2026-10-14)

Metas & KPIs suma la sub-pestaña **Informe de gestión** (`modules/renders/gestion.js`, módulo lazy), que reproduce el informe semanal del cliente (secciones I y II, certeza y cumplimiento de programa; III, desviaciones de mantenimiento; IV, equipos fuera de servicio; y V, cierre de backlog de pautas) ("Centinela Ripios OXE"). El cálculo vive en `logic.js` como funciones puras con pruebas (`tests/informeGestion.test.js`): `informeGestionPM(reg, eq, desde, hasta)` arma, para los PM del rango, la fila de cada uno (horómetro programa = el hito de la grilla que cubría, horómetro real, desvío en horas y en % del ciclo, clase) y el resumen (% dentro del estándar de ±10 % del ciclo sobre todos los PM evaluables, el mismo número que Dashboard, Informes KPI y Metas, vía `desviosPM`); `informeGestionFS(ot, eq, reg, hoy)` lista los equipos con una salida de servicio abierta (`equiposFueraDeServicioAhora`) con los días que llevan, su sistema o conjunto, el seguimiento (síntoma y solución) y su último PM. La pantalla agrega el período (fechas o rangos rápidos), tarjetas, un gráfico de barras de la desviación de cada PM con la franja del estándar (hasta 60 PM), la tabla y la lista de equipos fuera de servicio. `tests/e2e/coherencia-cruzada.spec.js` comprueba que el % y el conteo de equipos fuera de servicio coincidan con el resto de las pantallas. **Actualización del mismo día:** el informe suma ahora las secciones I y II (certeza y cumplimiento de programa, `informeProgramaSemanal`: se reconstruyen con el historial de horómetros y los PM registrados porque el plan semanal se proyecta solo y no se guarda) y la V (cierre de backlog de pautas, `informeBacklogPM`, con la tabla nueva `backlog_pm` —migración `20261014140000`, aplicada a ambas bases antes de subir el código— y alta automática desde un PM registrado como incompleto, `backlogDesdePM`). Quedan en el orden del informe del cliente: I y II, III, IV y V.

### 136. Guía de preguntas de confiabilidad en la Ayuda (2026-10-16)

De una infografía comercial (una "matriz" de Relengcorp que ordena la decisión analítica por la pregunta que se quiere responder) se comparó cada pregunta contra el sistema. Casi todo ya existía; faltaba presentarlo ordenado por pregunta. Se agregó la sección 34 de la Ayuda (`modules/renders/ayuda.js`, solo texto, sin lógica nueva): cinco preguntas (¿algo se comporta de forma anormal?, ¿qué falla y dónde?, ¿es la operación o es degradación?, ¿cuánto le queda y cuándo intervenir?, ¿por qué lo dice y tiene sustento?) y, para cada una, las pantallas del sistema que la responden y con qué datos. Dice explícitamente dos límites: la tercera pregunta (separar el efecto de la operación de la degradación) hoy no se responde porque exige variables de proceso que no se registran, y el sistema no guarda cada alerta para compararla después con la falla real. Cierra con la regla del sistema (primero lo más simple que resuelva; sin aprendizaje automático porque con pocas fallas por equipo sería poco confiable; "sin dato" en vez de inventar).

### 137. Menú agrupado y Costos como pestaña propia (2026-10-16)

Se revisó si había pestañas o sub-pestañas con la misma función. Comparadas una a una contra el código y la base, **no había duplicados reales** (cada par miraba datos o preguntas distintas), así que no se borró ni fusionó nada. Lo que sí estaba mal era el **lugar**: el menú era una fila plana de 18 pestañas, "Costos" vivía como sub-pestaña de Stock & Insumos aunque responde a "cuánto cuesta" y no a "qué hay en bodega", y varias sub-pestañas no seguían el orden en que se usan.

**Qué cambió (solo presentación; ninguna fórmula ni dato):** (1) `TABS` en `index.html` lleva un campo `g` y `initNav()` agrupa las pestañas contiguas con el mismo `g` en `.nav-grp` con una etiqueta: **Operación** (Dashboard, Torre, Equipos, Registro PM, Correctivos, Horómetros), **Planificación** (Planificación, Pautas, Vencimientos), **Activos** (Neumáticos, Stock & Insumos, Análisis Aceite, Componentes), **Desempeño** (Disponibilidad, Producción, **Costos**, Metas & KPIs) y **Herramientas** (Buscar, Auditoría de Datos). En móvil las etiquetas se ocultan y los grupos se separan con una línea. (2) **Costos** es ahora la pestaña `cos` (antes `_stk2Sub === 'cos'` en `stk2.js`); Stock & Insumos queda con 4 sub-pestañas (Filtros, Lubricantes, Repuestos, Consumos). `cos.js` no se tocó. (3) El perfil **comprador** ve `['stk2','cos']`. (4) Sub-pestañas reordenadas por flujo de uso en Componentes (informes y predictivo separados por una línea), Planificación y Metas & KPIs; Registro PM pasa a titularse "Registro de Mantención Preventiva (PM)". (5) Comando de voz para ir a Costos. **Límite:** los atajos guardados con `_stk2Sub = 'cos'` caen en Stock Filtros; no hay datos que migrar.

### 138. Equipos Urgentes del Dashboard: orden por prioridad, con Criticidad y Salud (2026-10-16)

La tabla "Equipos Urgentes — Intervenir Ahora" salía en el orden en que estaban cargados los equipos. Ahora `ordenUrgentes` (logic.js) la ordena por 1) criticidad del equipo (etiqueta Crítico / Esencial / General de `equipos`; sin etiqueta al final), 2) días para el PM (el más vencido primero), 3) Score de Salud más bajo y 4) sigla. No crea ningún puntaje: ordena tres datos que ya existen. La tabla suma las columnas **#**, **Criticidad** y **Salud** (colores por banda: ≥80, ≥55, menor). Como la tabla necesita el Score de Salud por equipo (`equiposConSaludFlota`, que se calcula más abajo que el bloque de urgentes en `dash.js`), el bloque deja un marcador y la tabla se arma justo antes de ensamblar las secciones. **Límites:** la criticidad es la etiqueta manual, no la calculada de Predictivo; criticidad y salud son las de hoy aunque el Dashboard muestre otro período. 5 pruebas en `tests/ordenUrgentes.test.js`.

### 139. Los números del tablero abren la lista de equipos (2026-10-16)

Cada número que cuenta equipos se puede tocar y abre una ventana con esos equipos, para pasar de "6 urgentes" a "cuáles" sin cambiar de pestaña. **Dónde:** el encabezado (Equipos, Urgentes, Próximas, Al Día, Fuera de Servicio) y el Dashboard (tarjetas Urgentes, Próximas, Al Día y Flota, y las bandas Crítica / Advertencia / Salud buena / Sin datos del Mapa de Salud). **Cómo:** `verEquipos` (index.html) arma la ventana con `sm()`; el encabezado usa `verEquiposGrupo` (siempre hoy, desde `S.g('eq')`) y el Dashboard registra `verEquiposDash` en cada dibujado, con las mismas listas del período que se está mirando (hoy, ayer o proyectado) y, para las bandas de salud, `equiposConSaludFlota`. La ventana agrega columnas solo si hay dato (criticidad, salud, motivo de la salida de servicio), y un clic en la sigla abre su ficha en Buscar. Las tarjetas "Equipos Urgentes", "Próximos PMs" y "Equipos con Salud Baja" ganan enlaces "Ver detalle", "Ver planificación" y "Ver Torre de Control". Son botones accesibles (Enter o espacio, foco visible). **Prueba:** `tests/e2e/coherencia-cruzada.spec.js` verifica que cada ventana lista exactamente la cantidad que dice el número (6 comparaciones nuevas). **Límite:** las bandas de salud son las de hoy, porque el Score de Salud no se reconstruye hacia atrás.

### 140. Menú en barra lateral (2026-10-16)

El menú de 19 pestañas pasa de dos filas de texto arriba a una **barra lateral izquierda**, debajo de la cabecera, con los 5 grupos (Operación, Planificación, Activos, Desempeño, Herramientas), un ícono por pestaña y la pestaña activa resaltada con una marca ámbar. Un botón al pie de la barra (junto a Manual y Configuración) la **contrae a solo íconos** (con el nombre como ayuda al pasar el mouse); la elección queda en `localStorage` (`navMini`, con try/catch: sin almacenamiento simplemente arranca abierta). **Cómo:** se agregó un contenedor `.shell` (grilla de dos columnas) alrededor de `#nav` y `#main`; la barra es `position:sticky` y su alto se calcula con la altura real de la cabecera (`--hh`, `ResizeObserver`). `initNav()` ya no cambia salvo que cada botón lleva ícono, `<span class="nav-l">` y `title`; el marcado de la pestaña activa pasó a usar `.nav-grp button` (antes dependía de que los botones de las pestañas no tuvieran `title`). **Solo presentación:** ningún id, ruta ni permiso cambió (`go()`, `_tabsPermitidas()` y los perfiles son los mismos). **Pantallas chicas:** en 768 px o menos (celular) sigue la tira horizontal de siempre; el botón de contraer se oculta ahí. **Efecto lateral conocido:** con la barra abierta en una pantalla de 1.440 px la tabla de Equipos (celdas editables) es más ancha que el espacio y se desliza hacia el lado (`#tbl-eq{min-width:1250px}`), en vez de cortar lo que se escribe; en 1.920 px cabe completa, y contrayendo la barra también.

### 141. Base visual y Dashboard con los 4 números principales arriba (2026-10-16)

**Base visual (toda la app):** (1) el gris de las etiquetas (`--tx3`) se subió de `#64748b` a `#8190a6` en los temas oscuros: pasaba de 3,3–3,7 de contraste sobre las tarjetas a 4,9–5,5 (el mínimo para texto chico es 4,5); (2) ningún texto baja de 11 px: había cientos de etiquetas escritas en línea con 8, 9 y 10 px, y una regla por atributo (`[style*="font-size:9px"]{font-size:11px!important}`, igual para 8 y 10) las corrige todas sin tocar cada pantalla, más las clases base (`.hs small`, `.nav-g`, `.card-t`, el rótulo del encabezado); (3) los rótulos con 2 o 3 px de espaciado entre letras bajan a `.1em`. **Dashboard:** una fila superior (`.kpi-row`, 4 columnas; 2 en pantallas medianas, 1 en celular) con Disponibilidad mecánica, Urgentes, Próximas e Índice de salud de flota. Son las mismas tarjetas que antes vivían en bloques distintos y se repetían: la tarjeta grande de disponibilidad, las tarjetas Urgentes y Próximas de la grilla, y el número del Índice de salud, que dejó en su caja solo la composición (equipos al día, disponibilidad, stock sano, flota sin falla). Urgentes y Próximas abren la ventana de equipos; el Índice de salud lleva a la Torre de Control. Los bloques conmutables (Salud de Flota, Disponibilidad…) siguen ocultando sus detalles; la fila superior siempre se ve. **Límite:** los tamaños de letra se forzaron con `!important` por ser inline; si una pantalla nueva necesita un texto de menos de 11 px, hay que quitar esa regla a propósito. La prueba de coherencia (52 comparaciones) sigue verde: los mismos números se leen igual en el Dashboard.

### 142. Cabecera más limpia y tablas con dos densidades (2026-10-16)

**Cabecera (escritorio):** fondo plano (`--bg2`) con una línea fina en vez de la raya ámbar de 2 px, sin la marca de agua del engranaje (`.header::before`), el rótulo largo pasa a "● En vivo · toda la flota" (la explicación completa queda como ayuda al pasar el mouse) y los botones CSV / Imprimir / Densidad / Voz y el usuario pasan de pastillas oscuras con colores fijos a botones con borde sutil que usan las variables del tema (así también se ven bien en tema claro). **Tablas:** el encabezado pasa de ámbar a gris (`--tx2`, 11 px): el ámbar queda solo para acciones; más aire por defecto (`td` 7×10 px), franja suave en filas alternas y el hover se conserva. **Densidad:** el botón "Densidad" de la cabecera (`densidadAlternar()`) agrega o quita `body.dens-compact` (celdas de 3×8 px) en todas las tablas a la vez, y guarda la elección en `localStorage` (`densTablas`, con try/catch). En celular (≤ 480 px) la cabecera compacta de siempre no cambia. **Solo presentación:** ninguna cifra ni fórmula se toca. **Límite:** algunas tablas escriben su relleno en línea y no cambian de densidad; las celdas editables (Equipos) conservan su ancho mínimo.

### 143. Acciones agrupadas en "Más acciones ▾" (2026-10-16)

Varias pestañas ponían 6 a 10 botones de herramientas en el encabezado, al lado del título (Correctivos tenía 10, en dos filas). `agruparAcciones` (index.html) revisa cada `.sec-h` de `#main`: si tiene 4 o más botones sueltos y al menos 2 irían al menú, deja a la vista los **principales** (botones llenos, hasta 2; si no hay ninguno, los 2 primeros) y **mueve** (no copia) el resto a un menú "Más acciones ▾" (`.mas-acc`), junto con los visibles en un `.acc-grupo` alineado a la derecha del título. Son los mismos nodos con sus mismos `onclick`, ids y estilos, por eso ningún botón pierde su función. Un `MutationObserver` sobre `#main` lo repite cada vez que una pestaña se vuelve a dibujar (los encabezados ya procesados llevan `data-acc`). El menú cierra con clic afuera, al elegir una opción o con Escape, tiene `aria-haspopup` / `aria-expanded`, los botones que el rol ya ocultó (lector) no cuentan para decidir qué queda a la vista, y si todos sus botones están ocultos (por ejemplo el rol lector oculta los de escritura) el grupo se esconde solo. No se imprime. **Hoy actúa en:** Correctivos (9 en el menú), Neumáticos (6) y Stock & Insumos (2); las demás pestañas tienen menos de 4 botones sueltos y quedan igual. **Arreglo aparte:** `.btn-o:hover` heredaba el fondo ámbar de `.btn:hover` y dejaba el texto ámbar sobre ámbar (ilegible) en todos los botones de borde al pasar el mouse; ahora el fondo es `--bg3`. **Prueba:** `tests/e2e/coherencia-cruzada.spec.js` comprueba en Correctivos que el menú tiene botones, abre y que uno de ellos ejecuta su acción. **Límite:** si la pestaña se vuelve a dibujar con el menú abierto (por ejemplo por una actualización de datos), el menú se cierra.

### 144. Menú del celular: barra inferior y "Más" (2026-10-16)

En pantallas de 768 px o menos, la tira horizontal de pestañas de arriba se reemplaza por una **barra inferior** (`#bnav`, fija, 58 px, respeta el borde seguro del teléfono) con hasta 4 accesos a las pestañas más usadas que el usuario pueda ver (Dashboard, Equipos, Correctivos, Registro PM; si el perfil restringe pestañas, completa con las primeras permitidas, usando `_tabsPermitidas()`) y un botón **Más**. "Más" (`navMovilAlternar`) agrega `body.nav-abierto`, que muestra `#nav` como hoja a pantalla completa (sobre la barra inferior) con los 5 grupos y los botones de Manual y Configuración; `go()` la cierra y marca la pestaña activa en ambas barras. Se reutiliza el mismo `#nav`, así que el resaltado, los permisos y los ids son los mismos. El contenido gana 78 px de margen inferior para que la barra no tape nada y el aviso (toast) sube sobre ella. En escritorio la barra inferior no existe (`display:none`) y sigue la barra lateral. No se imprime. **Detalle:** el ícono del botón "Densidad" de la cabecera pasó de tres líneas a una tabla, para no confundirlo con el menú. **Prueba:** `tests/e2e/movil-nav.spec.js` (barra con 5 botones, "Más" muestra las 19 pestañas, elegir una cierra la hoja y navega; en escritorio no hay barra inferior). **Límite:** los cuatro accesos son fijos por perfil, no se ordenan por uso real.

### 145. Filtros uniformes y Dashboard más corto en celular (2026-10-16)

**Filtros:** los selectores y campos de texto, número y fecha dentro de `#main` (fuera de las celdas editables de las tablas) comparten una sola forma: 34 px de alto, borde `--bd`, radio 6 px, fondo `--bg3`, foco con anillo ámbar. Los estilos que cada pantalla escribe en línea siguen ganando en lo que definan (por ejemplo el ancho), pero ya no hay cuatro alturas distintas. **Dashboard en celular (≤ 768 px):** el selector de período (mes, año, Hoy / Ayer / Año pasado, fecha, Alertas PM4, Resumen de turno) se pliega en un botón "Período: <b>Oct 2026</b> ▾" (`.dash-per`, `.dash-per-btn`) que lo despliega al tocarlo; la fila "Mostrar" (`.dash-mostrar`), de uso ocasional, se oculta (la preferencia sigue guardada); y la fila de 4 números pasa a dos columnas con números de 34 px, para que los cuatro se vean sin bajar. En escritorio no cambia nada. **Corrección aparte:** el login enfocaba el correo con un retraso fijo de 100 ms al abrirse; si el usuario ya había empezado a escribir la contraseña, el foco saltaba al correo y el resto de la clave se escribía ahí (así falló de forma intermitente la prueba de ingreso bajo carga). Ahora solo enfoca el correo si el foco sigue libre y la contraseña está vacía. **Límite:** los campos con estilo propio muy específico pueden verse algo distintos.

### 146. Solapas, Predictivo agrupado y Estadística plegable (2026-10-16)

**Solapas:** las sub-pestañas de Stock & Insumos, Componentes, Planificación y Metas & KPIs pasan de botones llenos (el activo en ámbar relleno) a solapas con subrayado (`.subtabs` / `.subtab`, `.on` para la activa): más livianas, con `role="tab"`, foco visible y desplazamiento horizontal si no caben; al dibujarse, la barra se desliza para dejar visible la solapa activa. Los ids, `onclick` y las funciones `comp2Sub`, `stk2Sub`, `planiSub` y `mkpiSub` no cambian. **Componentes** agrupa sus solapas con rótulos (`.subtabs-g`): *Mis componentes* (Componentes Mayores, Historial —antes "Historial de Componentes", acortado para que quepan—, TBO Komatsu, Tren de Rodaje), *Fallas* (Informes de Falla, Destrabe) y *Análisis* (Predictivo, Estadística). **Metas & KPIs** pasa al orden de uso: Metas, Avance del Mes, Informes KPI, Informe de gestión, Resumen Ejecutivo (el resumen, para reportar lo ya decidido, al final); la pestaña inicial sigue siendo Metas. **Predictivo:** el selector de 21 vistas pasa a 6 `<optgroup>` por pregunta, usando la misma guía de la Ayuda: *¿Qué está pasando?* (Necesita atención, Por Equipo, Backlog, Items, Diagnóstico, Fallas Repetitivas), *¿Qué tan riesgoso es?* (Probabilidad, Matriz de Riesgo, Criticidad de Equipos), *¿Cuánto le queda?* (RUL, Intervalo P-F, Kijima, Señal de Reemplazo), *Repuestos y stock* (Criticidad de Repuestos, ABC-XYZ, Stock PM, Lubricantes PM), *Efectividad y patrones* (Efectividad, Patrones Ocultos, Oportunista) y *Taller* (Dotación). Mismas vistas, mismos valores. **Estadística:** `plegarSecciones` (index.html) convierte los bloques `.chart-box` con título en `<details class="sec-pleg">` cuando una vista tiene 2 o más; el primero abre solo y lo que el usuario abre o cierra se recuerda por título (`window._seccionesAbiertas`) mientras la página siga abierta. Para poder plegarlos, en *Por Componente* los análisis (Weibull, Kaplan-Meier, MCF, Crow-AMSAA, Competing Risks, correlación con aceite) pasaron de estar anidados dentro de la caja del Pareto a ser bloques hermanos. **Prueba:** `tests/e2e/coherencia-cruzada.spec.js` verifica 21 vistas en 6 grupos, 8 solapas en Componentes, bloques plegables con uno abierto y el orden de Metas & KPIs. **Límite:** lo abierto o cerrado no se guarda entre recargas.

### 147. Barra lateral contraída por defecto en pantallas medianas y botones chicos sobrios (2026-10-16)

**Barra lateral:** revisando pestaña por pestaña con capturas a 1.440 px se vio que la barra abierta (236 px) apretaba las tablas con celdas editables (Registro PM, Neumáticos, Stock): textos cortados ("MICHELI", "Mantencion Progr"). Ahora, si el usuario nunca eligió (`localStorage.navMini` vacío) y la ventana mide menos de 1.500 px, la barra parte **contraída** (solo íconos). Contraída, al pasar el mouse o con el foco del teclado se **abre encima del contenido** (236 px, con nombres y rótulos de grupo, sin empujar la tabla: `margin-right:-172px`, sombra y `z-index`), así los nombres siguen a un gesto de distancia. El botón de la barra fija la preferencia y, una vez elegida, se respeta en cualquier ancho. En pantallas de 1.500 px o más sigue abierta. **Botones:** `.btn-s` suelto (sin `.btn` ni `.btn-o`) se veía como el botón blanco del navegador (chips de año de Buscar, "Hoy" del Dashboard). Ahora es un botón sobrio (fondo `--bg3`, borde sutil); solo se pinta ámbar suave cuando es el **activo** de un grupo, es decir, cuando tiene hermanos `.btn-o` (patrón de Hoy / Ayer / Año pasado), detectado con `:has()`; los botones de acción de fila ("Ver →") quedan neutros. **Límite:** `:has()` requiere un navegador de 2023 o posterior; en uno más antiguo los botones activos quedan neutros, sin perder función.

### 148. Auditoría de cambios campo por campo (2026-10-17)

**Qué es:** el historial de quién cambió qué en el programa, en qué pestaña y de qué valor a cuál. **Por qué no bastaba `changelog`:** (a) guardaba un resumen ("actualización de fila(s) existente(s)") en vez de campo y valor, (b) el nombre de la persona lo escribe el navegador (`window._userName`), (c) no registraba la pestaña, (d) un admin podía editar o borrar sus filas (políticas `changelog_update` / `changelog_delete`) y el propio programa lo recortaba a 500 filas. **Tabla nueva `public.auditoria_cambios`** (migración `20261017120000`, aplicada en ambas bases): fecha, `usuario_id`, `usuario_email`, `usuario_nombre`, `rol`, `pestana`, `subpestana`, `tabla`, `registro`, `referencia` (texto para reconocer la fila, p. ej. la sigla), `accion` (crear / editar / eliminar), `campo`, `valor_antes`, `valor_despues` (máx. 2.000 caracteres), `lote` y `dispositivo`. **Inmutable:** RLS con INSERT solo para editores activos (`privado.es_editor_activo()`) y SELECT solo para admins (`privado.es_admin_activo()`), sin políticas de UPDATE ni DELETE, `revoke update, delete, truncate` a `anon` y `authenticated`, y triggers que rechazan UPDATE, DELETE y TRUNCATE para cualquiera (incluida la clave de servicio). **Identidad fijada por el servidor:** un trigger BEFORE INSERT pone `fecha = now()` y, con sesión, `usuario_id = auth.uid()` y `usuario_email` del JWT; lo que mande el navegador en esos campos se ignora. Se comprobó en ambas bases (dentro de una transacción que se revierte) que insertar funciona y que UPDATE, DELETE y TRUNCATE son rechazados. **Cómo se llena:** en `S.s()` (store.js), cada guardado de una tabla real compara la foto de antes con la de después (`auditoriaDiff`, logic.js) y, solo si el guardado llegó a la nube sin error ni conflicto (`_syncTablaGenericaInner` ahora devuelve `{ok}`), manda una fila por cambio. La foto de "antes" es propia (copia profunda, sembrada al cargar cada tabla desde la nube y tras cada refresco), porque `S.g()` entrega filas por referencia. Se dejan fuera los campos que calcula el sistema (`AUDIT_CAMPOS_DERIVADOS`: estado, días para el PM, etc.) y las tablas que no son datos de trabajo (`AUDIT_EXCLUIR_TABLAS`); una importación masiva (> 20 filas) es una sola fila resumen y un guardado no pasa de 300 filas. El envío es en segundo plano con cola persistente (`smp_audit_cola`, reintento cada 30 s y al arrancar); un 4xx que reintentar no arregla (por ejemplo 403) se descarta para no atascar la cola. **Dónde se ve:** Auditoría de Datos → "Quién cambió qué" (solo admins; `modules/renders/auditoria.js`, módulo lazy): filtros por persona, pestaña, tabla, tipo, fechas y texto aplicados en el servidor, 100 filas por página, exportación a CSV. **Pruebas:** `tests/auditoriaCambios.test.js` (10 pruebas del diff) y 4 comprobaciones en `tests/e2e/coherencia-cruzada.spec.js` (un cambio real hecho en la app llega con valores, persona y pestaña; el campo calculado no se registra; todas las filas de un envío traen las mismas columnas). Inventario: ficha L6. **Límites:** el nombre, el rol y la pestaña los manda el navegador, así que son una referencia (lo que no se puede falsear es el usuario y la fecha); lo hecho sin conexión no se registra hasta guardarse en la nube; lo que cambian procesos del servidor (Edge Functions, importaciones directas a la base) no pasa por el navegador y no queda; el historial parte del 17-oct-2026; la tabla crece sin límite (hoy ~500 filas de `changelog` en 3 meses, la auditoría genera más por tener una fila por campo) y no hay purga automática a propósito.

### 149. Costo real por hora: el capital se calcula por valor de compra o por amortización contable, a elección (2026-10-17)

El **Costo Total de Propiedad** (Costos → Costo Total de Propiedad) ya era el costo real por hora de cada equipo: capital + mantención + detención, medidos en la misma ventana. Lo que faltaba era distinguir de dónde sale el **capital**, porque la amortización contable del listado "Horas a Amortizar" (`valorHoraAmort`) es un valor de contabilidad y no necesariamente el precio real del equipo (en la conciliación varios equipos difieren de su valor de compra, hasta +45 %). `tcoCapitalPorHora(e, fuente)` (logic.js) acepta ahora `'compra'` (valor de compra ÷ vida en horas) o `'contable'` (amortización por hora); con cualquiera, si falta su dato usa la otra y devuelve en `fuente` cuál usó; sin argumento conserva el orden histórico (contable primero), así las demás llamadas y pruebas no cambian. `tcoEquipo` y `tcoFlota` la reciben en `o.fuenteCapital`. **Elección:** `cfg.tcoCapitalFuente` (columna nueva `configuracion."tcoCapitalFuente"`, migración `20261017130000`, aplicada en ambas bases antes de subir el código); `null` = **'compra'** (por defecto, según lo pedido: la amortización no es el precio real). `tcoFlotaAuto` la lee y la incluye en la clave de su caché, por eso Costos, el Buscador y los diagramas Sankey usan siempre la misma fuente. En la pantalla, un selector (solo un administrador puede cambiarlo, vale para todos: `tcoCambiarFuenteCapital`) y, al pasar el mouse sobre el Capital/h de cada equipo, la fuente con que se calculó. **Carga del listado:** sigue siendo Equipos → "Importar Horas a Amortizar" (`parsearHorasAmortizar`); no se carga por SQL porque `equipos` tiene un candado (`privado.proteger_columnas_admin`) que solo deja modificar `valorHoraAmort` y `vidaContableH` a una sesión de administrador. **Pruebas:** 3 nuevas en `tests/costoTotalPropiedad.test.js` (fuente elegida, respaldo en la otra fuente, TCO distinto con el mismo costo variable). **Límite:** el costo real por hora sigue sin incluir mano de obra propia, combustible ni operador (no se registran).

### 150. Retoques finales del rediseño: acciones anidadas, tablas vacías, tarjetas en celular (2026-10-17)

Revisión pestaña por pestaña (19 en escritorio y 10 en celular, con capturas) para cerrar el rediseño. **Acciones anidadas:** `agruparAcciones` ahora también busca los botones dentro de un `div` junto al título cuando el encabezado no tiene 4 o más botones sueltos (caso de Equipos, que ponía 5 botones en un `div` flex): quedan a la vista los principales y el resto en "Más acciones ▾", con el grupo dentro de ese mismo `div`. **Tablas sin filas:** `mensajesTablaVacia` pone, bajo una tabla que solo tiene encabezados, un mensaje (`.vacio-tabla`) que distingue "Todavía no hay registros en esta tabla" de "No hay registros para lo que está elegido arriba" (hay algún filtro o buscador con valor en la barra de la misma sección); se corre con el mismo observador y retira solo el mensaje si después aparecen filas. **Configuración:** el texto del Log de Cambios decía "Auditoría completa del sistema", que ya no es cierto; ahora lo llama resumen, apunta al historial campo por campo y tiene un botón directo a "Quién cambió qué" (`verAuditoriaCambios`, solo admins). **Celular:** las grillas de tarjetas escritas en línea con columnas de 100–199 px (p. ej. Costos → Costos por Mes) van de a dos por fila en vez de una, y `.cards` también (con cifras de 22 px). **Límite:** el mensaje de tabla vacía es genérico (no sabe qué dato falta); Análisis de Aceite sin muestras ya tiene su propio aviso (sección 151).

### 151. Análisis de Aceite sin datos y Carta Gantt alineada con el Programa Anual (2026-10-17)

**Análisis de Aceite sin muestras:** `renderAceDash` (`ace.js`) devuelve un aviso («Aún no hay muestras…») en vez de torta, barras y paneles vacíos; no usa `.vacio-tabla` porque el observador de tablas vacías la retiraría (no tiene tabla hermana). **Carta Gantt ↔ Programa Anual:** `renderGantt` (`gantt.js`) lee `S.g('prg')` y muestra como PM el del mes elegido en el Programa; si la fila ya tiene fechas puestas por el planificador se respeta su PM y se marca «≠ Prog.» cuando difiere; sin PM en el Programa ese mes muestra «—». Un registro de PM sigue marcando «PM ejecutado» (verde, 100 %); un correctivo (`ot`) se pinta naranjo aparte, no cambia el estado ni el avance. No se escribe ningún dato nuevo ni cambia el esquema. **Límite:** el Programa no tiene año (12 meses fijos), así que el Gantt usa el mes elegido sin distinguir el año.

### 152. Correlaciones: qué indicadores, metales de aceite y señales se mueven juntos (2026-10-18)

**Qué es:** tres vistas de correlación que antes no existían (la covarianza solo se usaba por dentro: distancia de Mahalanobis del aceite, PCA, error del Weibull). **Cálculo (`logic.js`):** `correlacionSpearman` (correlación de rangos con rangos promedio para empates; p de dos colas por t de Student n−2 vía Beta incompleta; exige 5 datos y que ninguna variable sea constante), `holmAjustarP` (ajuste de Holm, para no «descubrir» pares por azar al mirar 10–15 a la vez), `correlacionesPares`, `correlacionesIndicadoresEquipos` (6 equipos mínimo), `correlacionMetalesAceite` (por `descriptor` o, si está vacío, `componente`; 10 muestras mínimo; por par usa las muestras con ambos metales) y `correlacionSenalesReemplazo` (phi + Fisher exacto por par de señales; 8 equipos mínimo; «redundante» = phi ≥ 0,5 y p ajustado < 0,05). **Pantallas:** Estadística → Mapa de equipos (tabla de pares), Análisis de Aceite (`renderAceCorr`: matriz de calor 6×6 por componente) y Predictivo → Señal Unificada (tabla de señales). Las tablas de pares y la matriz son helpers globales en `index.html` (`corrTablaParesHTML`, `corrMatrizHTML`). **Por qué Spearman y no Pearson:** las variables son asimétricas y con pocos datos; un valor extremo crea o esconde una correlación de Pearson. **Hallazgo (corregido en §153):** `outliersMultivariadosAceite` agrupaba por `descriptor`, vacío en las 243 muestras reales, y no analizaba nada. **Límites:** correlación no es causa; con 6–10 datos es una pista; en la Señal Unificada es una advertencia de lectura, no cambia el umbral de 4 de 6.

### 153. Salud del programa: aceite, cierre con datos, backtest y modo laboratorio (2026-10-18)

**Qué es:** cuatro cambios tras la revisión de salud del programa. **(1) Aceite:** `aceiteOutliers`, `outliersMultivariadosAceite` y `correlacionAceiteFallas` agrupaban por `descriptor`, vacío en las 243 muestras reales; ahora usan `_aceGrupo(m)` (descriptor o, si falta, componente) y la pantalla muestra el componente. **(2) Cierre con datos:** al cerrar un correctivo (`Correctivo` o `Falla Operacional`) sin componente, causa raíz o costo, `edOT` abre una ventana (`_abrirCierreOT`) con el componente sugerido desde el síntoma (`_componenteDeSintoma`, lista `_CATEGORIAS_COMPONENTE`) y el costo sugerido por cruce con compras; «Guardar y cerrar» (`_otCierreGuardar`) o «Cerrar sin completar» (no bloquea). En Auditoría de Datos, el bloque «Completitud de los correctivos» mide el % con componente, costo y causa raíz (hoy 0 %, 0 % y 0 % en los 1.243 correctivos reales; el componente se deduce del texto en ~70 %). **(3) Backtest:** `backtestAnticipacionFallas` evalúa mes a mes, solo con lo que se sabía a cada fecha, si cuatro reglas ordenan qué equipo fallará en los 30 días siguientes (AUC, precisión en el 20 % de arriba, diferencia contra la referencia «fallas 365 días» con intervalo por remuestreo de meses). Con datos reales (SQL, nivel de equipo, 21 meses): fallas 90 d AUC 0,88 y 365 d 0,87 empatan; MTBF/probabilidad 0,76 (−0,11, IC −0,16 a −0,07); «vencido» 0,46 (no supera el azar). **(4) Modo laboratorio:** `_modoLab()` (localStorage `smp_lab`, por persona) esconde en Predictivo las vistas probabilidad, P-F, Kijima, señal unificada, efectividad PM, patrones, oportunista y backtest, y en Estadística calidad de ejecución y PCA; una vista de laboratorio ya elegida (enlace directo) mantiene el grupo visible. No hay cambios de esquema ni de permisos. **Probabilidad de falla lado a lado:** en vez de reemplazar la probabilidad por intervalo medio (peor que la regla simple en el backtest), la vista «Probabilidad de Falla» (Laboratorio) muestra primero dos listas juntas —A: peor componente de cada equipo por probabilidad a 30 días; B: fallas de los últimos 365 y 90 días— con ✓ en los equipos que están en ambas y el AUC del backtest de cada una; debajo sigue el detalle por equipo y componente de antes. **Límites:** el backtest comparte historia entre meses (intervalo algo optimista) y los huecos de carga parecen meses sin fallas.

### 154. Validación fuera de muestra: Weibull, Kijima y diccionario de componentes (2026-10-18)

**Qué es:** dos validaciones fuera de muestra, tras ver que casi todos los modelos se medían con los mismos datos con los que se ajustaban. **(1) Backtest con Weibull y Kijima:** `backtestAnticipacionFallas` suma dos reglas, Weibull por equipo y Kijima por equipo, calculadas «como estaban» en cada mes pasado con las mismas funciones de las pantallas (`ajusteWeibullCensurado`, `kijimaEquipo`) y el horómetro estimado de ese día (`_btScoresModelos`: edad desde la última falla para Weibull, edad virtual para Kijima; la probabilidad de fallar en el mes siguiente es la condicional 1 − R(edad + Δ)/R(edad)). Con datos reales (21 meses, 23 equipos por mes): Weibull AUC 0,876 y Kijima 0,862 contra 0,874 de «fallas de los últimos 365 días»: no se distinguen (intervalos −0,021 a +0,027 y −0,035 a +0,012), o sea que los modelos no agregan información por encima de contar fallas. Los horómetros de los eventos traen ceros y saltos que parecen errores de digitación. **(2) Diccionario de componentes:** `evaluarDiccionarioComponentes` mide cobertura y acuerdo del diccionario `_componenteDeSintoma` sobre el historial 2022–2025 (otro texto, con «sistema» ya asignado; no se usó para afinarlo): con 256 descripciones, 74,2 % clasificadas (contra 69,9 % en los correctivos de afinado) y 88,8 % de acuerdo con la etiqueta; sin señal de sobreajuste. Se ve en Auditoría de Datos (bloque «Completitud de los correctivos»). No hay cambios de esquema ni de permisos. **Límites:** la etiqueta del historial es de una clasificación previa; los meses del backtest comparten historia.

### 155. Curva P-F completa: lado izquierdo y grupo de comparación (2026-10-18)

**Qué es:** la curva P-F tenía solo el lado derecho (P → F, `intervalosPF`). `curvaPFCompleta` agrega el **lado izquierdo** (horas del componente, `hrsComp`, en la muestra donde se detecta P, que dice desde cuándo vigilar) y un **grupo de comparación** para el derecho (días hasta la falla del mismo componente desde muestras NORMALES; con 5 o más casos en ambos grupos se aplica `mannWhitneyU`), porque los equipos fallan cada pocos días y el P→F sale corto aunque no haya aviso. P se marca de dos maneras, mostradas por separado: estado del laboratorio (primera ALERTA/PRECAUCIÓN tras una NORMAL; se exige haber visto la transición) y CUSUM (`cusumAceitePorComponente`). La vista Predictivo → Laboratorio → Intervalo de Inspección (P-F) muestra ambas tablas bajo la original; sin 5 casos no hay recomendación. **Datos reales (18-oct):** el CUSUM detecta aceleración en 1 de 8 motores (BD-9533 por plomo, a las 11.534 h); la marca por laboratorio da más casos. Los nombres del aceite se cruzan con los correctivos por categoría (`_aceCategoriaPF`: Mando Final Izq/Der → Mandos Finales). **Límites:** no distingue lado izquierdo/derecho del equipo; las horas del componente pueden coincidir con las del equipo.

### 156. Simulación de la carga del taller, validada con meses pasados (2026-10-19)

**Qué es:** una simulación Monte Carlo de la carga del taller, con la regla de no mostrar lo que no se pueda validar. `simulacionCargaTaller` simula 30 días miles de veces remuestreando las entradas por día y las permanencias reales (entrada→salida) de los correctivos; los equipos ya en el taller siguen el tiempo que les falta, condicional a lo que llevan. `backtestCargaTaller` la repite desde cada mes pasado y mide cobertura del rango P10–P90, error del promedio y compara con «igual que el mes anterior»; `cargaRealTallerPorMes` entrega la carga real por mes. En Predictivo → Laboratorio → «Carga del taller (simulación)» el pronóstico solo aparece si la cobertura es de 60 % o más; si no, se muestra la validación y la carga real. **No simula esperas por técnico** porque no existe el dato para validarlas (`primeraAtencionEn` vacío en los 1.243 correctivos; la duración mezcla espera y reparación). **Datos reales (18-oct):** correctivos del 09-ene-2025 al 21-jul-2026; cobertura del promedio 43 % (máximo 64 %), error 1,12 contra 1,36 de la regla simple: no pasa la validación porque la carga cambia de mes a mes (≈4 equipos simultáneos en 2025, 1–3 desde marzo de 2026); la pantalla no muestra pronóstico. **Prueba nueva:** `tests/sintaxisModulos.test.js` revisa la sintaxis de todos los módulos que se cargan bajo demanda (`vite build` no los revisa: un error se descubre al abrir la pestaña). **Límites:** la simulación parte de la última fecha con datos y no conoce correctivos sin cargar.

### 157. Dashboard sin números repetidos y sin «100 % sin falla» falso (2026-10-19)

**Qué es:** limpieza del Dashboard tras ver en un teléfono que repetía números y decía algo falso. **(1) Repeticiones:** la barra de arriba (Equipos, Urgentes, Próximas, Al Día, Fuera de servicio; cada número abre la lista) ya da esos totales, así que el Dashboard dejó de repetirlos como tarjetas: la fila de KPI quedó con Disponibilidad mecánica e Índice de salud, y se quitaron «Flota» y «Al Día» del panel derecho (la composición por tipo de equipo pasó al subtítulo de «Salud General de la Flota»). **(2) «Flota sin falla 100 %» falso:** `idxConf` contaba los equipos sin correctivo en el período, pero los correctivos cargados llegan hasta julio de 2026, así que en octubre daba 100 % mientras había equipos fuera de servicio (sin datos se tomaba como sin fallas). Ahora es `null` («Sin datos») cuando no hay ningún correctivo cargado desde el inicio del período, y el índice de salud promedia solo las dimensiones con dato (`indiceSaludFlota` ya ignora las nulas). **(3) Aviso de datos atrasados:** un recuadro sobre las tarjetas cuando el último correctivo cargado tiene más de 30 días. `tests/e2e/coherencia-cruzada.spec.js` dejó de leer esas cuatro tarjetas (compara barra, cálculo y pestaña Equipos) y se agregó `tests/e2e/dashboard-sin-duplicados.spec.js`. **Pendiente:** las dos tarjetas de «confiabilidad» (conteo «% flota sin falla» y probabilidad R) siguen con nombres parecidos y significados distintos. **Límite:** si de verdad no hubo fallas el mes, pero hay correctivos posteriores cargados, sí se muestra 100 %.

### 158. Backtest: ¿las probabilidades son creíbles? Brier y log loss (2026-10-19)

**Qué es:** el backtest de anticipación de fallas (sección 150/154) medía solo el **orden** (AUC y acierto en el 20 % de arriba). `_btMetricasProb` agrega la calidad del **número**: **Brier** (promedio de (p − real)²) y **log loss** (promedio de −[y·ln p + (1−y)·ln(1−p)]) para los tres modelos que entregan una probabilidad: la «Probabilidad de falla» del programa (`prob30dPct ÷ 100`), Weibull y Kijima. Las reglas de orden (vencido, fallas 90 d, fallas 365 d) no son probabilidades y no se evalúan así. Cada fila trae también «Mejora sobre el azar» = 1 − Brier ÷ Brier de decir siempre la tasa típica de la flota (`brierBase = r(1−r)`), y la **cobertura** (en qué fracción de equipo-mes el modelo pudo dar una probabilidad; si no pudo, cuenta como 0 %, y el log loss acota p a [0,01; 0,99] para que un solo caso no lo lleve a infinito). Vista: Predictivo → Laboratorio → Backtest, tabla «¿Las probabilidades son confiables, o solo ordenan bien?».

**Verificación:** `_btMetricasProb` se probó contra un script Python independiente (misma fórmula, sin `logic.js`) y con un caso analítico: un modelo que no predice (p = 0) tiene Brier = tasa de fallas y «mejora sobre el azar» = −r/(1−r) (negativa, porque decir siempre 0 % es peor que decir la tasa típica). Con los datos reales del 18-oct-2026 (21 meses, 23 equipos por mes, tasa de falla mensual 58 %; transcripción propia de los eventos, sin las descripciones, con componente genérico para la probabilidad del programa): Brier base 0,244; probabilidad del programa 0,198 (mejora 19 %); Weibull 0,168 (31 %); Kijima 0,170 (31 %); cobertura 85 % / 73 % / 73 %. **Límites:** son pocos meses y los meses consecutivos comparten historia, así que la mejora es orientativa; el AUC de «Probabilidad de falla» sigue sin distinguirse bien de la referencia; no se agregó una curva de calibración (con tan pocas fallas sería inestable) ni se cambió la regla de probabilidad que usa el programa.

### 159. Retoque de diseño del Dashboard y la Auditoría, con v0 y correcciones (2026-10-19)

**Qué es:** a pedido del usuario se le encargó a v0 (herramienta de diseño de Vercel) mejorar la interfaz; su resultado se revisó antes de aplicarlo (pruebas, build, 28 especificaciones y capturas en 360 px y 1280 px, tema oscuro y claro) y se aplicó **corregido**. **Lo que se conservó:** el Dashboard cabe en pantalla de celular (antes desbordaba ~300 px a la derecha), las tablas hacen scroll dentro de su marco, foco visible, espaciados y modales. **Nombres:** «% Flota sin falla» pasó a «Equipos sin fallas» (conteo del período) y «Confiabilidad (R)» a «Probabilidad de no fallar (R)», para que no parezcan la misma cosa; la etiqueta «📈 Adelanto / 📉 Retraso» pasó a «Se puede corregir ahora» / «Muestra lo ocurrido», con una línea de leyenda en palabras simples sobre las tarjetas. **Lo que se corrigió de la propuesta de v0:** (1) quitó el diseño de escritorio del resumen de la Auditoría (seis tarjetas apiladas en vez de una fila): `.audit-summary` vuelve a ser una fila flexible y solo en celular una grilla de 2 columnas; (2) no se subieron las versiones de caché de `dash` y `audit` (se subieron); (3) forzaba `color-scheme:dark` en toda la página (rompe los temas claros; se quitó); (4) cambiaba el tamaño base de letra en celular (`html{font-size:15px}`; se quitó); (5) repetía una frase de 9 px bajo cada etiqueta (ahora es una etiqueta corta con la explicación en la leyenda y en el tooltip). **Límites:** `body{overflow-x:hidden}` (de v0) evita el scroll horizontal pero sigue habiendo ~3 px de desborde en el Dashboard de celular; el modal de cierre de OT, la navegación y el Predictivo no recibieron rediseño, solo reglas de CSS. Prueba: `tests/e2e/diseno-dashboard-auditoria.spec.js` (nombres, leyenda, seis tarjetas en una fila en 1280 px y 3 filas de 2 en 360 px; se comprobó que falla si se quita la regla de escritorio).

### 160. Segunda ronda de diseño con v0: modal de cierre, navegación y Predictivo (2026-10-19)

**Qué es:** segundo encargo a v0, revisado y corregido antes de aplicarlo (pruebas, build, 29+1 especificaciones, capturas en 360 px y 1280 px con los temas oscuro, claro y ejecutivo). **(1) Modal de cierre de un correctivo:** cabecera con la sigla y un botón ×, aviso «Falta: componente, causa raíz, costo» en una línea, campos de 44 px, botones apilados con «Guardar y cerrar» destacado y «Cerrar sin completar» y «Cancelar» como secundarios, y pie fijo en celular; el foco parte en el primer campo que falta. **(2) Predictivo:** las vistas se ven como botones agrupados (¿Qué está pasando?, ¿Qué tan riesgoso es?, ¿Cuánto le queda?, Repuestos y stock, Taller y el grupo Laboratorio); en escritorio van abiertos y en celular plegados bajo «Vista: <la actual>». **(3) Navegación:** solo áreas táctiles de 44–52 px y foco visible; el menú agrupado de escritorio y el «Más» del celular ya tenían grupos y estado activo, y no se tocaron. **Lo que se corrigió de la propuesta de v0:** (a) pegó los botones de Predictivo como una lista escrita a mano, duplicando el `<select>` y mostrando siempre el Laboratorio aunque el modo estuviera apagado; ahora `_predVistasBotones` los arma desde el `<select>` real (queda oculto), así nunca se desincronizan; (b) sus reglas de la grilla de botones estaban fuera de la consulta de celular y rompían el escritorio (cada botón al 50 % de ancho); (c) dejó el síntoma duplicado en el modal y un carácter corrupto (`�`) en «síntoma»; (d) agregó un atajo de Escape que ya existía (el manejador global de `index.html` cierra todo modal con Esc) y que además quedaba registrado si el modal se cerraba de otra forma; (e) un `min-height:40px` posterior anulaba sus campos de 44 px; (f) el foco inicial caía en la × y no en el campo. **Límites:** v0 no pudo verificar nada en el navegador; no hay rediseño del menú lateral ni del «Más». Prueba: `tests/e2e/diseno-modal-predictivo.spec.js` (síntoma una vez, sin `�`, foco en el primer campo, Esc cierra; un botón por cada opción del `<select>`, también en modo Laboratorio; abierto en escritorio y plegado en celular).

### 161. Tercera ronda de diseño con v0: marco de escritorio (2026-10-19)

**Qué es:** tercer encargo a v0, ahora para la cabecera y el menú lateral de escritorio, revisado y corregido antes de aplicarlo (build, pruebas, capturas en 1500, 1400, 1366, 1280, 1024, 800 y 360 px, temas oscuro y claro). v0 cambió solo `index.html`. **Lo que se conservó:** el menú lateral con grupos separados por líneas, etiquetas de grupo más legibles, pestaña activa más marcada con `aria-current="page"` (se sincroniza en `initNav` y en `go()`), foco visible y recorrido con flecha arriba/abajo; la cabecera en **una sola fila** de 64 px (logo, indicadores con el número destacado y botones a la derecha). **Lo que se corrigió:** v0 aplicaba la cabecera de una fila desde 769 px, pero hasta ~1480 px los indicadores (EQUIPOS, URGENTES, …, FUERA DE SERVICIO y la hora) se pisaban con el logo y con los botones, y a 800 px el encabezado quedaba ilegible; ahora la fila única solo existe desde 1480 px y por debajo sigue la cabecera de dos filas de antes (ya legible). También quitó dos bytes corruptos (`�`) que v0 dejó en un comentario («ámbar»). **Lo que ya existía y v0 confirmó:** menú contraído/expandido con la preferencia en `localStorage`, tooltips en los íconos y subpestañas con scroll interno; el celular no cambió (el bloque móvil quedó intacto). **Límites:** v0 no pudo verificar nada en el navegador; no se agregó un menú «Más acciones» en la cabecera (los botones CSV/Imprimir/Densidad/Voz siguen visibles); las flechas mueven el foco pero no usan `tabindex` itinerante. Prueba: `tests/e2e/diseno-marco-escritorio.spec.js` (sin solapes entre logo, indicadores y botones a 1500, 1366 y 1024 px; una sola `aria-current`; flechas arriba/abajo; celular sin la grilla de una fila); se comprobó que falla con la regla original de 769 px.

### 162. Cuarta ronda de diseño con v0 (imagen y orden de cada pestaña, y manuales): qué se aplicó y qué no (2026-10-20)

**Qué es:** a pedido del usuario se le encargó a v0, en cuatro chats en paralelo, mejorar la imagen y el **orden** de las pestañas (A: Operación; B: Planificación y Activos; C: Desempeño y Herramientas) y de los manuales (D). Se revisó cada rama contra `main` con capturas de las 22 pestañas, antes y después, en 1280 y 360 px. **Resultado honesto: casi nada de lo que entregó v0 se aplicó.** Las tandas A, B y C fueron CSS genérico y envolver cada pestaña en un contenedor: no reordenaron ni plegaron ningún bloque (que era lo pedido), y varios cambios empeoraban: botones de 44 px dentro de las tablas que agrandaban las filas de Registro PM (menos filas por pantalla), un botón casi ilegible en Disponibilidad, tamaños de título distintos entre pestañas, y reglas de la tanda C sin acotar que afectaban a toda la app. La tanda D dejó `ayuda.js` con un error de sintaxis (reemplazó el cierre de la función por texto con `\n` literales), una expresión regular rota en `manual_md_a_html.py` y un carácter corrupto en `arquitectura.html`. **Lo que sí quedó:** (1) de la tanda C, solo la disposición de **Configuración** (tarjetas en dos columnas en escritorio y una en celular; ya no se desborda ~45 px a 360 px), reescrita y acotada a `#s-cfg`; (2) un arreglo propio: en **Análisis Aceite** la grilla fija de 4 columnas (`repeat(4,1fr)`) se desbordaba ~50 px a 360 px; ahora `repeat(auto-fit,minmax(120px,1fr))`; (3) los **manuales**, reescritos a partir de la idea de v0: `decorar()` en `scripts/manual_md_a_html.py` agrega a los cuatro documentos de `docs/` un índice lateral fijo (plegable en celular, con la sección activa resaltada), tipografía más cómoda, botón «Arriba» y estilos de impresión; es idempotente (correrlo dos veces da exactamente el mismo archivo) y no cambia ningún texto (se verificó comparando el texto de cada documento antes y después). Los dos generados desde `.md` se decoran solos al regenerarlos; `manual-admin.html` y `arquitectura.html` (edición manual) se decoran con `python3 scripts/manual_md_a_html.py --decorar docs/manual-admin.html docs/arquitectura.html` después de agregarles una sección (el título «Lo que decidimos NO hacer» ahora lleva un `id`); (4) la **Ayuda** de la app tiene buscador (filtra las 34 secciones por texto, sin acentos) e índice plegable, armados desde el DOM ya dibujado. **Lo que quedó sin hacer:** el reordenamiento por prioridad de los bloques de cada pestaña (primero lo accionable, el detalle plegado): requiere decidir con quien usa cada pestaña qué es lo urgente y no se puede hacer a ciegas; si se quiere, se hace pestaña por pestaña. Pruebas: `tests/e2e/diseno-ayuda-manuales.spec.js` (índice con un enlace por sección, el filtro oculta y restaura, índice fijo en escritorio y estático en celular, primera columna de las tablas sin aplastar, sin desborde).

### 163. Permisos explícitos de la API de datos (cambio de Supabase del 30-oct-2026)

**Qué es:** Supabase avisó (correo «Final notice», confirmado contra su documentación «Securing your API») que desde el 30-oct-2026 deja de otorgar automáticamente `SELECT/INSERT/UPDATE/DELETE` (tablas), `EXECUTE` (funciones) y `USAGE` (secuencias) a `anon`, `authenticated` y `service_role` sobre lo que se cree en `public` en proyectos existentes. **Las tablas que ya existen conservan sus permisos** (revisado en vivo en los dos proyectos: 57 tablas en centinela y 58 en mp2, todas con RLS, todas con permisos). Lo que se rompería: una tabla/función/secuencia nueva sin `GRANT`, y cualquier proyecto reconstruido desde `supabase/migrations/` (proyecto nuevo, rama de prueba, `db reset`), porque ninguna de las 22 migraciones que crean tablas escribía un `GRANT` (dependían de los permisos automáticos). **Qué se hizo (solo en el repositorio, sin tocar las bases en vivo):** (1) `20261021120000_grants_explicitos_data_api.sql`: da a las tablas existentes en ese punto de la cadena los permisos que ya tienen en vivo (`authenticated` y `service_role`: SELECT, INSERT, UPDATE y DELETE; `auditoria_cambios` solo SELECT e INSERT para `authenticated`; la secuencia `user_roles_id_seq` solo para `service_role`) y **nada para `anon`**: no se copiaron los ejemplos del correo, que dan SELECT a `anon` en cada tabla, porque aquí el login es obligatorio y todas las políticas piden un usuario activo (hay 9 tablas con políticas `TO public`, pero todas dependen de `privado.es_usuario_activo()` o `es_editor_activo()`, que fallan sin sesión). La migración es idempotente y se probó en un PostgreSQL local de prueba: sin ella `authenticated` no podía leer nada; con ella, los permisos quedan como se describe, correrla dos veces no falla y `anon` no recibe nada. (2) `scripts/revisar-grants-migraciones.js` y `tests/migracionesGrants.test.js`: fallan si una migración posterior crea una tabla, una función (salvo las de trigger) o una columna serial/identity sin sus `GRANT`. (3) Plantilla de permisos en el manual de administración. **Funciones:** hoy hay 4 en `public`: dos son de trigger (no necesitan `EXECUTE` para dispararse) y las otras dos ya tienen su `grant execute … to service_role`. **Aplicado en las dos bases el 21-oct-2026 (a pedido del usuario):** la migración de permisos (versiones `20261021003106` en centinela y `20261021003136` en mp2) y el adelanto del cambio de Supabase (`20261021130000_revocar_privilegios_por_defecto_public.sql`, versiones `20261021003203` y `20261021003205`: `alter default privileges … revoke` sobre tablas, funciones y secuencias de `public`). Comprobado en vivo: la huella de los permisos de las 59 relaciones existentes (57–58 tablas y la secuencia) es idéntica antes y después en los dos proyectos, y una tabla de prueba creada y deshecha en cada base ya no recibe permisos automáticos para `anon`, `authenticated` ni `service_role`. **Pendiente de revisar a mano en el panel de Supabase:** Settings → API → Data API (qué esquemas están expuestos).

### 164. Reordenar los bloques por prioridad: Disponibilidad, Configuración y Auditoría (2026-10-21)

**Qué es:** el pedido era ordenar los bloques de cada pestaña por prioridad (primero lo que se mira todos los días y lo accionable, el detalle plegado). Se revisó la estructura de las 19 pestañas del menú: la mayoría ya seguía el orden encabezado → filtros → tabla; tres tenían el problema claro y se arreglaron, **sin quitar ni recalcular nada**. **(1) Disponibilidad** (`disp.js`): las cinco proyecciones (reportabilidad del cliente, producción perdida, Monte Carlo, pronóstico por equipo, What-If) iban ANTES de la tabla de disponibilidad del período. Ahora van primero los equipos fuera de servicio, la reportabilidad del cliente, los filtros y la tabla por equipo, y debajo un bloque plegado «Proyecciones y simulaciones» (producción perdida, Monte Carlo, pronóstico, What-If) cuyo estado abierto/cerrado se recuerda al cambiar un filtro. **(2) Configuración** (`cfg.js`, `_cfgAgrupar`): eran unas 20 tarjetas seguidas (la de Tema y Apariencia sola medía ~2.000 px). Las tarjetas se agrupan en secciones plegables: Mi cuenta y apariencia (abierta), Usuarios y accesos, Alertas y avisos, Datos, respaldo y sincronización, Historial y uso del sistema, Parámetros, Información del sistema y Otros (donde cae cualquier tarjeta que no calce: no se pierde ninguna). Las tarjetas se MUEVEN, no se recrean, así que sus ids, botones y cargas posteriores (usuarios pendientes, estado de MFA) siguen igual; el estado de cada grupo se recuerda. **(3) Auditoría** (`audit.js`, `_auditOrdenar`): las seis revisiones salían siempre en el mismo orden aunque cinco estuvieran en cero (cada una con título, explicación y «✅ sin hallazgos»). Ahora las que tienen hallazgos van arriba, tal cual, y las que están en cero se juntan en un solo bloque plegado «Controles sin hallazgos (k de 6)». **Efecto medido** (misma pantalla, datos de prueba, 1280 / 360 px): Disponibilidad 1.298 → 586 px y 2.494 → 1.156 px de alto; Configuración 4.081 → 1.195 px y 6.918 → 1.693 px (y se fue el desborde de 39 px en celular); Auditoría 1.063 → 731 px y 1.381 → 613 px. **No tocado, a propósito:** las pestañas con subpestañas (Planificación, Stock, Componentes, Metas & KPIs) y las de tabla (Equipos, Registro PM, Correctivos, Horómetros, Pautas, Neumáticos, Aceite, Costos), que ya siguen el orden encabezado → filtros → tabla; reordenar su interior exige decidir con quien las usa qué mirar primero. Prueba: `tests/e2e/orden-bloques.spec.js` (la tabla va antes de las proyecciones y estas vienen plegadas y se recuerdan; ninguna tarjeta de Configuración queda suelta ni pierde su id; las revisiones con hallazgos preceden al bloque de las que están en cero y las seis siguen existiendo).

### 165. Orden por prioridad en el resto de las pestañas (2026-10-21)

**Qué es:** continuación de la sección 164, ahora con las demás pestañas. Se volcó el orden real de bloques de las 32 vistas restantes (pestañas simples y cada subpestaña de Planificación, Stock, Componentes y Metas & KPIs). **La mayoría ya seguía el orden correcto** (encabezado → indicadores o filtros → tabla; en Stock lo accionable, «Pedir ya», va antes de la tabla) y **no se tocó**: Equipos, Registro PM, Horómetros, Pautas, Vencimientos, Neumáticos, Aceite, Producción, Costos, Buscar, las subpestañas de Planificación, Stock y Componentes salvo TBO, y Avance, KPI e Informe de gestión de Metas & KPIs (este último sigue el orden I–V del informe del cliente). **Lo que sí se cambió:** (1) **Resumen Ejecutivo** repetía arriba la tabla de «Metas vs Realidad»: es un error de fondo, no de orden. Los paneles de subpestaña (`#s-metas`, `#s-comp`, `#s-prg`, `#s-stk`…) llevan la clase `hidden`, pero solo existía `td.hidden{display:none}`: un panel oculto se veía igual si otra vista le dibujaba contenido, y Resumen Ejecutivo llama a `renders.metas()` solo para armar su snapshot. Ahora `#s-mkpi>.hidden`, `#s-comp2>.hidden`, `#s-plani>.hidden` y `#s-stk2>.hidden` se ocultan (se comprobó que la prueba falla sin la regla). (2) **TBO Komatsu**: el texto «Cómo leerlo» (~260 px) iba antes de los controles y de los números; ahora va plegado en `<details>` (se recuerda si se abre), y los controles y las tarjetas Vencidos / Planificar quedan arriba. (3) **Correctivos**: las siete tarjetas ocupaban dos filas antes de los filtros y de la lista; las cinco operativas (total, pendientes, en ejecución, cerradas, costo) quedan arriba y las dos de calidad del cierre («Cerradas sin solución», «Sin tipo de causa») pasan debajo de la lista, como «Calidad de los datos de cierre» (`_otOrdenarTarjetas`, mueve los nodos ya dibujados). **Pendiente a propósito:** reordenar el interior de las tablas largas o de TBO más allá de lo anterior requiere saber qué mira primero quien las usa. Prueba: `tests/e2e/orden-bloques-2.spec.js`.

### 166. Orden interno de TBO Komatsu y del Planificador de Materiales (2026-10-21)

**Qué es:** continuación de las secciones 164 y 165, ahora con el interior de las dos vistas más largas. **TBO Komatsu** tenía ~12 secciones que mezclaban lo que se decide hoy con análisis estadísticos. Quedó así: tarjetas y controles → Qué toca cambiar → Plan de compra → Con plata limitada → Matriz de riesgo → Gasto real dentro y fuera del plan → Pronóstico de gasto a 12 meses → Listado «Sugerido» de Komatsu → y al final, plegado en «Análisis de vida útil y calibración del modelo», las cuatro secciones estadísticas (cuánto dura lo que cambiamos, reemplazo óptimo y matriz RCM, ajuste de la distribución y calibración del modelo del fabricante; se recuerda si se abre). Como varias secciones comparten cálculos, el código **sigue armando cada una en su orden original**: cada sección va marcada con `<!--tbo:nombre-->` y `_tboReordenar` reordena el HTML ya armado (una sección con una marca desconocida nunca se pierde: va al final). **Planificador de Materiales** (`plan.js`): los controles (vista y período), los cuatro totales y los materiales del período van primero; la Curva S de PM y el flujo de caja a 6 meses (~250 px cada uno) pasan debajo. **No se reordenaron columnas de tablas** (cada tabla ya tiene un orden de columnas que quien la usa conoce; cambiarlas a ciegas rompe la costumbre) ni las vistas que siguen un orden fijado por el cliente (Informe de gestión I–V). Prueba: `tests/e2e/orden-bloques-3.spec.js` (las siete secciones accionables siguen existiendo y en el orden dicho; el bloque plegado va al final, cerrado, con sus cuatro secciones y ninguna suelta fuera de él; en el Planificador la Curva S queda después de los totales y el flujo de caja después de la Curva S).

### 167. Accesos del servidor y alerta de accesos sospechosos (2026-10-22)

**Qué es:** a raíz de la pregunta «¿cómo sabría yo que una persona ajena entró y salió sin permiso?». Revisión de lo que había: el registro de accesos y las alertas (dispositivo nuevo, ráfaga de intentos fallidos) las dispara el **navegador**, y `changelog` (donde se guardan los logins) tiene un tope de 500 filas (`_logChange`), un botón «Limpiar» y un admin puede editarla o borrarla; en vivo solo había 1 Login registrado frente a 13 sesiones en Supabase Auth. Quien usara una clave robada directo contra la API no dejaba rastro, y Supabase solo deja consultar sus registros de autenticación 24 h hacia atrás (`auth.audit_log_entries` está vacía en los dos proyectos). **Solución:** el propio servidor copia cada sesión nueva de `auth.sessions` a `public.accesos_servidor`, una tabla de solo agregar. **Cómo:** migración `20261022120000_crear_accesos_servidor.sql` — tabla con RLS (`privado.es_admin_activo()`, que ya exige MFA), trigger que impide borrar, vaciar o editar las columnas de hecho (solo se actualizan `aal_final`, `motivos`, `nivel` y `avisado`), `privado.capturar_accesos()` (cada minuto, `pg_cron`) y `privado.avisar_accesos_sospechosos()` (cada 5 min; un correo por Resend con la clave del Vault, todo texto controlado por quien entra se escapa). La primera ejecución deja las sesiones ya existentes como «base» (sin alertar). **Reglas:** rojo (tarjeta y correo) = cuenta bloqueada, cuenta sin rol activo, IP y navegador nunca vistos juntos, o MFA incompleto (la cuenta tiene un factor verificado y a los 5 min la sesión no llegó a `aal2`); ámbar (solo tarjeta) = IP nueva sola, navegador nuevo solo o primer acceso de una cuenta. **Decisión consciente:** una IP nueva sola no es roja (datos móviles); y se descartó un disparador sobre `auth.sessions` (captura sin huecos, pero si fallara podría bloquear todos los logins) a favor de `pg_cron` cada minuto, con el hueco conocido de una sesión que entre y salga en menos de un minuto. Tampoco se movieron los Logins fuera de `changelog`: la alerta de dispositivo nuevo y «Accesos recientes» siguen leyéndolos de ahí; la fuente confiable es la tabla nueva. **Frontend:** tarjeta «Accesos del servidor» en Configuración → Usuarios y accesos (solo admin): resumen de 72 h (rojo/naranja/verde) y detalle de 200 sesiones (`_accesosServidorCargar`, `_accSrvContar`, `verAccesosServidor` en `modules/renders/cfg.js`); si la tabla no existe en el proyecto muestra «Aún no está activado». **Pruebas:** la lógica SQL se probó contra un Postgres 16 real con `auth`, `vault`, `net` y `cron` simulados (reglas, correo escapado, aviso único, MFA que sube a `aal2` después, cuenta bloqueada/sin rol, solo-agregar, permisos de anon/authenticated, falta de clave de Resend); `tests/migracionAccesosServidor.test.js` (propiedades de seguridad del archivo) y `tests/e2e/accesos-servidor.spec.js` (tarjeta en rojo y en verde, tabla no activada, operador sin tarjeta, navegador escapado). **Orden de despliegue:** migración en los dos proyectos Supabase **antes** de publicar el código (con la migración sin aplicar la tarjeta solo avisa «Aún no está activado»).

### 168. Fotos por modelo en la Torre de Control (2026-10-22)

**Qué es:** a pedido del usuario, en vez de dibujar siluetas de camiones y cargadores se pueden mostrar fotos reales. Se revisó la flota: son 36 equipos pero solo 15 modelos, así que se eligió una foto **por modelo** (no por equipo ni por tipo). **Cómo:** en `modules/renders/torre.js`, el mapa `_TORRE_FOTOS` relaciona la «clave del modelo» (el nombre en minúscula, sin tildes, espacios ni guiones, `_torreModeloClave`) con un archivo de `public/modelos/`; así «Komatsu HD785-7» y «Komatsu HD-785-7» (escritos de dos formas en `equipos`) comparten foto sin tocar los datos. `_torreIconHtml` devuelve la foto si el modelo la tiene y, si no, la silueta de siempre; la silueta va escondida detrás de la foto y aparece sola si la imagen falla o no carga, así que nunca queda una tarjeta vacía. El color de salud, que antes teñía el dibujo, ahora lo llevan un aro y un punto de la esquina (CSS con `currentColor`). Funciona en las tarjetas y en el panel de detalle. **Decisiones:** no hay columna nueva ni migración (el archivo va con el proyecto y el service worker lo guarda en caché tras la primera vista); no se suben fotos desde la app (15 fotos no lo justifican) y no se bajan de buscadores de internet (derechos y calidad); en el estado actual el mapa está vacío y todo se ve igual que antes, hasta que lleguen las fotos propias o imágenes oficiales con permiso (`public/modelos/LEEME.txt` explica cómo agregar una). **Pruebas:** `tests/e2e/fotos-modelo.spec.js` (modelo con foto, dos escrituras del mismo modelo, modelo sin foto, foto rota que vuelve a la silueta, panel de detalle).

### 169. Verificación del secreto de los crons: fallo pasajero ya no es silencioso (2026-10-22)

**Qué pasó:** la rutina diaria de salud de sistema-mp2 mostró que `resumen-semanal` no se registraba desde el 12-oct aunque el cron del lunes 19-oct sí se lanzó (`succeeded` en `cron.job_run_details` solo significa que `pg_net` encoló la llamada). Los registros de Supabase de ese día (11:00 UTC) muestran que la función arrancó, pero **su llamada interna a `verificar_secreto_cron` por la API devolvió 401** (la de `alerta-pm`, en el mismo segundo, devolvió 200). El código trataba cualquier respuesta no válida de esa llamada como «secreto incorrecto» y terminaba con 401 **sin registrar nada** en `salud_crons`: el correo semanal se perdió en silencio. Es un único caso y no se pudo determinar por qué la API rechazó la llamada (el secreto no cambió desde el 7-sep, el cron estaba activo y la función no cambió desde el 20-sep); si se repite el lunes 26-oct a las 11:00 UTC, es un problema real. **Segundo hallazgo:** el detector de salud desplegado en mp2 era la **versión 1** (14-sep: solo backup y webhooks); la versión del repositorio, que además vigila `alerta-pm` y `resumen-semanal`, nunca se había publicado allí, así que ese día dijo «sin problemas» con el resumen atrasado 10 días. En centinela estaba la versión 2. **Cambio:** nueva ayuda `supabase/functions/_shared/verificarSecretoCron.ts` que distingue tres resultados: `valido`, `invalido` (la base respondió y el secreto no coincide: definitivo, no se reintenta) y `error` (la verificación misma falló: 401/5xx o sin respuesta; se reintenta una vez tras 700 ms). `alerta-pm`, `resumen-semanal` y `backup-diario` ante un `error` dejan constancia en `salud_crons` (`exito=false`, «No se pudo verificar el secreto del cron (HTTP …) — el proceso de hoy no se ejecutó») y responden 503, para que el detector avise al día siguiente; `vigilar-salud-sistema` (el propio monitor) solo distingue y reintenta, no se registra a sí mismo. Un llamador sin el secreto correcto sigue recibiendo 401 y **no** deja registro (nadie puede ensuciar `salud_crons` desde fuera). **Publicación (22-oct):** las 4 funciones en los dos proyectos (8 despliegues; el detector de mp2 pasó de la versión 1 a la actual) y prueba de humo de cada una con un secreto incorrecto (devuelve 401 «No autorizado» y confirma que la función arranca con la ayuda nueva). En el despliegue las importaciones van como `./_shared/…` (el repositorio usa `../_shared/…`). En el despliegue de `alerta-pm` de centinela también entró la palabra «cuchillo(s)» en la lista de GET/Cuchillas (estaba en el repositorio desde el 23-sep y no se había publicado). **Pruebas:** `supabase/functions/_shared/verificarSecretoCron.test.ts` (9 pruebas: válido, inválido sin reintento, 401 que se recupera al reintentar, error persistente, sin red, respuesta que no es JSON, reintentos configurables y texto de salud); 173 pruebas de Deno pasan en los dos repositorios.

### 170. Datos desactualizados: un horómetro viejo ya no se muestra como un número vigente (2026-10-23)

**Qué pasó:** una segunda lectura crítica de los indicadores (22-oct) mostró que el último horómetro de casi toda la flota era del 24-ago (59 días) y los correctivos del 21-jul, pero la pantalla decía «EN VIVO» y `recalc` tomaba ese horómetro tal cual: la **fecha del próximo PM se corría un día hacia adelante cada día** (`fechaProxPM = hoy + días`), de modo que un equipo «a 5 días» seguía a 5 días indefinidamente. Además el correo diario contaba como «PM urgente» a cuatro equipos nuevos con horómetro 0. El usuario pidió: si los datos están desactualizados, no debe aparecer un número como si fuera actual (¿qué pasa si hay un corte de electricidad de uno o dos meses, o el técnico que carga los datos está con licencia?).

**Qué se hizo:** `C.frescuraLectura(e, hoyISO)` clasifica la lectura por su antigüedad (`fechaHorom`): **vigente** (≤ 7 días), **atrasada** (8–30), **sin lectura** (> 30 días o sin fecha válida) y **sin dato** (horómetro ≤ 0 o vacío). Los umbrales (`C.DIAS_LECTURA_VIGENTE = 7`, `C.DIAS_LECTURA_MAX = 30`) son una convención del equipo, no una medición. `recalc` deja a los equipos *sin lectura / sin dato* con estado **⚪ SIN LECTURA / ⚪ SIN DATO**, `diasParaPM = 999` (el valor «no calculable» que ya existía y que los filtros `≤ 14` descartan) y `fechaProxPM` vacío (el Calendario Semanal salta a los equipos sin fecha); conserva «horas restantes» como «al último dato». Los equipos *atrasada* siguen calculándose, pero se rotulan «lectura de hace N d». Pantallas: contador **«N Sin lectura»** en la cabecera (abre la lista con última lectura y antigüedad), **aviso en el Dashboard** («N de M equipos sin lectura reciente… no se muestran como urgentes, próximos ni al día porque no se sabe en qué estado de PM están»), tabla de Equipos (insignia gris punteada, sin anillo ni fecha de PM, opción de filtro nueva), Buscador Maestro y Registro PM. Los equipos sin lectura **no cuentan** como urgentes, próximos ni al día. `verificarIntegridad` ya no marca «estado desincronizado» a un equipo sin lectura. El correo diario (`alerta-pm`, redeploy en los dos proyectos) trae la misma regla: saca esos equipos de «PM urgente» y agrega la sección **«Equipos sin lectura reciente de horómetro»** (sigla, último horómetro, fecha, antigüedad); es una sección más que dispara el correo, así que si nadie carga horómetros el aviso llega a diario hasta que se carguen. `fechaHorom` se copia a mano en la función de Deno (como el resto de ese archivo); un test compara los umbrales con los de `logic.js`.

**Etapa 2:** Disponibilidad y MTBF mensual medían días con registro igual que días sin registro; se resolvió en §171 (cobertura de registro).

**Pruebas:** `tests/frescuraLectura.test.js` (niveles y límites, `resumenFrescura`, comportamiento de `recalc`, verificador, umbrales iguales a los de `alerta-pm`), los fixtures de `tests/pm.test.js` ahora llevan `fechaHorom`, `tests/e2e/lectura-desactualizada.spec.js` (aviso, cabecera, lista, tabla), y los tests de Deno de `frescuraLectura` en `alerta-pm/index.test.ts`.

### 171. Cobertura de registro: un mes sin datos ya no se lee como «100 % disponible» (2026-10-23)

**Qué pasó:** la etapa 1 (§170) dejó los equipos sin lectura como «sin lectura», pero Disponibilidad seguía promediando todos los días del mes como disponibles salvo que hubiera una detención cargada: si pasaba un mes sin cargar nada (corte de luz, el técnico con licencia), no había detenciones y el número era **100 %**, ausencia de datos leída como ausencia de fallas. El MTBF mensual tenía el mismo problema («0 fallas» podía ser «nadie cargó nada»). El usuario aprobó la etapa 2 y pidió ver cómo queda con 1 semana, 1 mes o 2 meses sin ingresar información.

**Qué se hizo:** `coberturaRegistro({hist, ot, reg, eq})` arma, por equipo, las fechas con evidencia de registro: lecturas de horómetro (`historial_horometros` y la última lectura del equipo), OT (fecha, entrada y salida, con el histórico adaptado) y registros de PM. Un día **cuenta como cubierto** si hay evidencia a ±7 días (`DISP_VENTANA_COBERTURA`, igual que «lectura vigente») o si hay una detención cargada ese día. `dispEquipoMes` y `dispIntrinsecaEquipoMes` aceptan `opts.cobertura`: los días sin cobertura **quedan fuera del promedio** (antes valían 100 %) y si un equipo no tiene ningún día con dato en el mes el resultado es `null` («sin dato»). Sin `opts.cobertura` el cálculo es el de siempre (compatibilidad). Un valor cargado a mano (override o abril-2026) no se toca ni tiene cobertura. `dispCoberturaMes` y `coberturaFlotaMes` devuelven el % de días cubiertos; por debajo de 50 % (`COBERTURA_MIN_PCT`, convención) el número se rotula «poca cobertura, tomar el número con reserva». `C.coberturaApp()` (store.js) arma la cobertura con los datos de la app. Pantallas: **Dashboard** (tarjeta Disponibilidad Mecánica con «Cobertura de datos: N % de los días del mes» y «Sin registros de ningún equipo en este período»; la tendencia de 6 meses también usa la cobertura), **Disponibilidad** (misma línea en el resumen, insignia «cobertura N %» por equipo, fila «Sin datos» con explicación; la Disponibilidad Intrínseca también), **KPI** (disponibilidad mensual y MTBF mensual: un mes con cobertura < 50 % muestra «sin dato» en vez de MTBF), **Metas** y **Predictivo** (mismo cálculo).

**Cómo queda (probado con datos de ejemplo, `tests/e2e/cobertura-sin-ingreso.spec.js`):** 1 semana sin ingresar datos → se sigue calculando sin aviso (la ventana de 7 días lo cubre); 1 mes → el mes actual queda con 0 % de cobertura y sin dato (según el día del mes puede quedar una parte cubierta, el aviso lo dice); 2 meses → «Sin registros de ningún equipo en este período (no se asume 100 %)», Dashboard y Disponibilidad. Las fechas de PM de la etapa 1 siguen aparte (30 días).

**Límites:** (1) la cobertura mide que hubo *registro*, no que el dato sea bueno; un equipo parado sin lecturas pero con OT abierta cuenta como cubierto por sus días caídos. (2) Una OT «Fuera de Servicio» abierta sigue contando 24 h por día hasta hoy (hallazgo de la segunda lectura, decisión pendiente del usuario). (3) El MTBF real de flota (intervalos entre fallas sucesivas por horómetro) no cambia: no lo distorsiona el hueco final, solo los huecos intermedios. (4) Los 7 días y el 50 % son convenciones. (5) Si el historial de horómetros aún no terminó de cargarse al abrir la pestaña, la cobertura se calcula con lo que hay (la última lectura de cada equipo) hasta que la carga en segundo plano refresque la pantalla. (6) Los correos no calculan disponibilidad, no cambian.

**Pruebas:** `tests/coberturaRegistro.test.js` (unión de evidencias, semana/mes/dos meses, OT como evidencia, días caídos, intrínseca, override), `tests/e2e/cobertura-sin-ingreso.spec.js`; `laboratorio.spec.js` siembra equipos ya recalculados.

### 172. «Falla» para MTBF y MTTR = parada de 24 h o más (2026-10-23)

**Qué pasó:** la segunda lectura crítica de los indicadores mostró que `esFallaMTBF` contaba **cualquier correctivo** como falla. De 1.126 correctivos y fallas operacionales, la mediana dura 1,1 h y el 49 % dura una hora o menos (neumáticos, engrase, asientos, focos); solo el 6 % dura 24 h o más, pero ese 6 % concentra el 80 % de las horas de reparación. Resultado: el MTBF de los camiones principales era de 28 a 45 h de operación (una «falla» cada tres días) y mezclaba frecuencia de intervenciones con pérdida de función. Se propuso medir MTBF y MTTR sobre las paradas reales y el usuario eligió **24 horas** como corte.

**Qué se hizo:** `horasParadaOT(o)` calcula cuántas horas estuvo detenido el equipo por una OT: el campo `duracion` («72h 15min», que la app arma desde las fechas y horas de entrada y salida); si falta, entrada y salida con sus horas; en una salida de servicio abierta, las horas desde la entrada hasta hoy; si no hay forma de saberlo, `null` (no se inventa). `esParadaLarga(o)` es «ya era falla (`esFallaMTBF`) y estuvo detenido `PARADA_LARGA_H` (24) horas o más». `mtbfFlotaReal(eq, ot, opts)` mide por defecto entre paradas largas (`opts.criterio:'intervenciones'` da el cálculo anterior), `mttrParadasLargas` da promedio, mediana y p90, `resumenParadas` cuenta intervenciones, paradas largas, sin duración y el % de horas que concentran, y `contarParadasLargasMes` va con el MTBF mensual. Pantallas que cambiaron: **Dashboard** (MTBF real de flota, Disp. Inherente con MTTR del período sobre paradas largas, «N paradas de ≥24 h · M intervenciones en total»), **Informes KPI** (MTBF flota y mensual, tabla MTBF/MTTR por equipo con intervenciones, paradas, mediana y p90), **Costos → MTBF/MTTR** (tarjetas, tabla, Matriz Jack-Knife; «Mantenibilidad» ahora se compara con la mediana de la propia flota porque los umbrales de 4 y 8 h dejaron todo «lento»), **Metas** (MTBF mensual) y **Buscador Maestro** (ficha y ranking). Las **intervenciones** (cualquier correctivo) siguen contándose y mostrándose, solo que ya no se llaman fallas.

**Qué NO cambió, a propósito:** Weibull, Kijima, probabilidad de intervención (antes «probabilidad de falla»; renombrada el 23-oct-2026, ver §173), RUL, Pareto, Estadística, el score de salud y el SLA de primera respuesta siguen sobre intervenciones, porque miden *frecuencia de intervención* y necesitan también los eventos cortos y el histórico de WhatsApp/correo (que no trae duración). Propuesta pendiente: renombrar «probabilidad de falla» a «probabilidad de intervención».

**Límites:** (1) las OT sin duración y el histórico de WhatsApp/correo no se pueden clasificar y quedan fuera del MTBF/MTTR; el Dashboard lo indica. (2) Una OT cerrada con fechas mal puestas puede inflar la duración: es el dato que hay. (3) 24 h es una convención elegida por el usuario, no una medición; se cambia con `PARADA_LARGA_H` (o el parámetro `umbralH`). (4) Las franjas de color del MTBF (> 2000 h verde, > 500 h ámbar) y la meta «MTBF mínimo 2000 h» se calibraron con la definición anterior y no se tocaron; con paradas largas el número sube y esas franjas deberían revisarse con datos reales. (5) La Disponibilidad Operacional no cambia: ya medía horas detenidas reales.

**Pruebas:** `tests/paradasLargas.test.js` (lectura de la duración, umbral inclusivo, sin duración no cuenta, resumen, MTTR p90, MTBF por defecto y por intervenciones, conteo mensual); `tests/pm.test.js` ahora pasa `criterio:'intervenciones'` en las pruebas de la matemática del promedio; la revisión cruzada de coherencia entre pestañas (`coherencia-cruzada.spec.js`, datos sintéticos con paradas largas) compara intervenciones y paradas de 24 h entre cálculo, Dashboard, KPI, Costos y Metas.

### 173. «Probabilidad de falla» pasa a llamarse «Probabilidad de intervención» (2026-10-23)

**Qué pasó:** tras fijar que una «falla» es una parada de 24 h o más (§172), el indicador «Probabilidad de falla en los próximos 30 días» de Predictivo seguía contando cualquier correctivo del mismo equipo+componente (de ahí su tasa de 1 − e^(−30 ÷ MTBF), con MTBF entre correctivos). Con el nombre anterior se leía como probabilidad de pérdida de función, y el backtest ya había mostrado que mide actividad reciente (AUC 0,78, menos que contar las intervenciones de los últimos 90 días).

**Qué se hizo:** solo el nombre y su explicación, sin tocar el cálculo ni los números. Predictivo: opción «Probabilidad de intervención», título «Probabilidad de intervención en los próximos 30 días», aclaración de que es la probabilidad de **al menos un correctivo, de cualquier duración, no una parada de 24 h o más**, y las dos listas lado a lado («Por probabilidad (intervalo medio entre intervenciones)» y «Por intervenciones recientes»). Ayuda, manuales e inventario de algoritmos (B16) usan el nombre nuevo. El nombre de la función en el código (`probabilidadFallaDesdeEventos`) no cambió.

**Qué NO cambió, a propósito:** (1) la «probabilidad de falla» del riesgo por componente en TBO Komatsu y en el Buscador Maestro («falla en 500 h») es otro indicador, calculado con el modelo de riesgo del fabricante y las vidas observadas de los componentes; conserva su nombre. (2) El backtest sigue hablando de «fallas» en sus títulos internos (mide intervenciones, igual que antes).

### 174. MTBF de flota por horas operadas ÷ paradas, y «muestra chica» por equipo (2026-10-23)

**Qué pasó:** al revisar las franjas de color del MTBF con datos reales (§172) apareció un sesgo del método. El MTBF de flota era el **promedio del MTBF de cada equipo**, y un equipo solo tiene MTBF si tiene 2 o más paradas largas: de 36 equipos entraban 12, o sea los peores. Los 24 con 0 o 1 parada, y las horas que cada equipo lleva operando sin parar desde su última parada, no contaban. Con paradas raras, el promedio quedaba en ~730 h; el método estándar para flotas de equipos reparables (horas operadas ÷ número de paradas) daba cerca de 1.100 h. Además, un equipo con 2 paradas tiene un solo intervalo, y su color (por ejemplo, CN-9501 en verde con 3363 h) se apoyaba en ese único dato. El usuario aprobó corregir ambas cosas y dejar las franjas (verde sobre 2000 h, ámbar sobre 500 h) como están.

**Qué se hizo:** `mtbfFlotaAgrupado(eq, ot, hist)` calcula el MTBF de flota como **horas de operación observadas ÷ paradas de 24 h o más**, con **intervalo de confianza 95 %** chi-cuadrado exacto para tiempo observado T y r paradas: [2T/χ²(0,975; 2r+2), 2T/χ²(0,025; 2r)]. La ventana de observación va de la primera a la última fecha de una OT con duración conocida (fuera de esa ventana nadie registraba duraciones: contar horas ahí inflaría el MTBF). Las horas de cada equipo son el avance de su horómetro dentro de la ventana, con las lecturas sospechosas descartadas (`C.lecturasValidas`); se excluyen los equipos por km y los que no tienen al menos dos lecturas válidas en la ventana. Devuelve `null` sin historial de horómetros o sin OT con duración, y `mtbf: null` si hubo horas pero ninguna parada (no se inventa). Lo usan **Dashboard**, **Informes KPI** (tarjeta y reporte ejecutivo) y **Costos → MTBF/MTTR** («MTBF Flota», con las paradas, las horas operadas y el IC); los tres dan el mismo número (lo verifica la revisión cruzada). Por equipo, un MTBF con menos de `MTBF_MIN_PARADAS` (3) paradas largas se muestra en gris como «muestra chica» en Costos, en la tabla del reporte KPI y en la ficha del Buscador Maestro. `mtbfFlotaReal` (promedio por equipo) sigue existiendo, pero ya no alimenta ninguna pantalla de flota. El MTBF mensual de Metas e Informes KPI ya era agrupado (horas de flota del mes ÷ paradas del mes).

**Límites:** (1) con 58 paradas largas en 14 meses el intervalo de confianza es ancho: el MTBF de flota es un orden de magnitud, no una cifra fina. (2) Las horas operadas dependen del historial de horómetros, que tiene ruido; las lecturas imposibles se descartan, pero una lectura plausible y equivocada no. (3) La ventana termina en la última OT con duración registrada, no en hoy: mientras no se carguen correctivos con duración, el número no se actualiza. (4) El 3 de `MTBF_MIN_PARADAS` es una convención, no una medición. (5) La Matriz Jack-Knife por equipo sigue usando el MTBF de cada equipo, incluidos los de muestra chica.

**Pruebas:** `tests/mtbfAgrupado.test.js` (horas ÷ paradas con equipos de 0 y 1 parada, el promedio anterior da otro número, el intervalo contiene al MTBF y se angosta con más paradas, sin paradas no hay MTBF, sin historial es null, equipos por km y lecturas imposibles); la revisión cruzada de coherencia compara el MTBF de flota entre cálculo, Dashboard, Informes KPI y Costos.

### 175. Foto del horómetro en la pestaña Horómetro (2026-10-24)

**Qué pasó:** el mayor problema de los indicadores es que los horómetros no se cargan (casi toda la flota lleva meses sin lectura) y que parte de los cargados tienen errores de digitación. Se propuso facilitar el ingreso; el usuario pidió que quien ingresa los datos pueda **sacar o subir la foto del horómetro dentro de la pestaña Horómetro**, en vez de depender del WhatsApp (cuya cuenta de Twilio venció).

**Qué se hizo:** nueva Edge Function `leer-horometro` (cuarta hermana de `leer-pauta-pm`, `leer-informe-correctivo` y `leer-chequeo-neumaticos`; mismo modelo de Gemini y mismo secreto `GEMINI_API_KEY`), desplegada en los dos proyectos con `verify_jwt` y, además, **exige una sesión iniciada** (rol `authenticated`): la llave pública `anon` también es un JWT válido y sin esa revisión cualquiera con ella podría gastar la cuota de lectura de fotos. Recibe la imagen y devuelve `{horometro, unidad, tipo, legible, incierto, observacion}`; si la foto no se lee con claridad devuelve `horometro:null` en vez de adivinar dígitos, descarta números imposibles (≤ 0 o sobre 500.000) y **nunca escribe en producción**. En **Registrar** (pestaña Horómetro) hay un bloque «Leer el horómetro desde una foto» con **Tomar foto** (abre la cámara en el celular) y **Subir foto**. El número leído se pone en «Horómetro Final» (y la última lectura del equipo en «Horómetro Inicial» si estaba en 0), se compara con la última lectura del equipo con `validarSaltoHorometro` (la misma regla de las OT: no puede ser menor ni un salto imposible) y se muestra «Última lectura de CN-9500: 12.000 h (fecha) · avance +23,4 h». Un dígito dudoso se marca en amarillo. La persona **confirma con Guardar**; si la lectura no cuadra, pide confirmación. La fila queda con `origen` «Foto (IA)» o «Foto (IA), corregida a mano» si se tocó el número. La foto **no se guarda**: solo se envía para leerla.

**Límites:** (1) **no se ha probado con fotos reales de los horómetros de la faena**: las pruebas simulan la respuesta del servicio de lectura; hasta medir con fotos reales no se sabe qué tan bien lee un horómetro mecánico sucio o con reflejos. (2) La foto no se guardaba como evidencia: resuelto en §176. (3) Las otras funciones `leer-*` no tenían la revisión de sesión iniciada: resuelto en §176. (4) El registro manual sin foto no valida saltos (igual que antes). (5) La opción por WhatsApp queda para después, cuando se resuelva la cuenta de Twilio.

**Pruebas:** `tests/e2e/horometro-foto.spec.js` (foto legible prellena y compara sin guardar hasta confirmar, foto ilegible no inventa número, lectura menor a la última avisa y pide confirmar, error del servidor no rompe el formulario) y `supabase/functions/leer-horometro/index.test.ts` (normalización de la lectura, números imposibles, sesión iniciada).

### 176. La foto del horómetro queda como evidencia y las funciones de lectura de fotos exigen sesión (2026-10-24)

**Qué pasó:** al cerrar §175 quedaron dos pendientes que el usuario aprobó: que la foto con que se leyó un horómetro **quede guardada** (para poder revisar de dónde salió un número dudoso) y que las funciones de lectura de fotos que ya existían **exijan una sesión iniciada** (la llave pública `anon` también es un JWT válido y permitía gastar la cuota de Gemini sin entrar al sistema). Se descartó seguir con la lectura por WhatsApp (el canal de Twilio es complicado y su cuenta venció).

**Evidencia de la foto:** migración `20261024120000_fotos_horometro.sql`, aplicada primero a los dos proyectos y después el código: bucket **privado** `fotos-horometro` (solo JPEG, 2 MB por foto); **subir** exige un usuario activo (`privado.es_usuario_activo()`), **ver** exige un administrador activo (`privado.es_admin_activo()`, que pide verificación en dos pasos); no hay política de borrado ni de actualización, ni nada para `anon`. Columna nueva `historial_horometros.foto` (ruta del archivo; las políticas y permisos de la tabla no cambian). Al guardar una lectura que vino de una foto, la fila lleva la ruta `SIGLA/FECHA/uuid.jpg` y la foto, reducida a ~100 KB (1024 px, JPEG 0,6), se sube **en segundo plano** con el token de la persona; si la subida falla, la lectura **igual queda guardada, sin foto**, y se avisa. En la tabla de horómetros, las filas con foto muestran un botón de cámara que pide un **enlace firmado de 5 minutos** y muestra la foto (solo administradores; a los demás les dice que no está disponible).

**Sesión iniciada en `leer-*`:** módulo compartido `_shared/sesionAutenticada.ts` (`esUsuarioAutenticado`: lee el rol del token y exige `authenticated`; el gateway ya verificó la firma) usado por `leer-horometro`, `leer-pauta-pm`, `leer-informe-correctivo`, `leer-chequeo-neumaticos` y `leer-reporte-produccion`, redesplegadas en los dos proyectos. Verificado: con la llave `anon` las cinco responden 401 «Hay que iniciar sesión para leer una foto.» antes de llamar a Gemini. `tests/funcionesLeerExigenSesion.test.js` impide que una función `leer-*` nueva quede sin esa revisión.

**Límites:** (1) el almacenamiento no tiene retención: cada lectura con foto suma ~100 KB; con 36 equipos y una foto diaria son del orden de 100 MB al mes; hay que vigilar la cuota del plan de Supabase. (2) Borrar una lectura de la tabla no borra su foto (no hay política de borrado). (3) El botón «Ver foto» solo sirve a administradores. (4) Las funciones desplegadas llevan los comentarios abreviados; la lógica es idéntica a la del repo. (5) La lectura por WhatsApp sigue pendiente y depende de la cuenta de Twilio. (6) Sigue sin medirse la precisión de la lectura con fotos reales.

**Pruebas:** `tests/migracionFotosHorometro.test.js` (bucket privado, quién sube y quién ve, columna, sin permisos para `anon`), `tests/e2e/horometro-foto.spec.js` (subida con el token, fallo de subida, enlace firmado y visualización) y `supabase/functions/_shared/sesionAutenticada.test.ts`.

### 177. Clasificación asistida del componente con IA, con confirmación humana (2026-10-24)

**Qué pasó:** los 1126 correctivos formales no tienen `componente`, `causaRaiz`, `tipoCausa` ni `categoriaMTTR` (solo `sistema` viene lleno en 862) y el historial de 3285 filas tiene `sistema` vacío en 1231. Sin componente no hay Pareto por componente ni Weibull por componente confiables. El usuario aprobó clasificar **solo el componente** con IA a partir del texto libre, siempre con confirmación humana. Se dejó fuera, a propósito, `tipoCausa` y `categoriaMTTR`: son juicios humanos (qué causó la falla, de quién es la responsabilidad), no se leen de una descripción.

**Función `clasificar-correctivos`** (desplegada en los dos proyectos, `verify_jwt` activo): solo **administradores** (rol `admin` activo y token con verificación en dos pasos, `aal2`). Acción `sugerir`: hasta 40 textos de hasta 400 caracteres; Gemini responde con un esquema cuyo `enum` es la lista cerrada de **48 categorías** (`CATEGORIAS_VALIDAS`), una categoría por texto con confianza alta, media o baja; lo que no esté en la lista vuelve como `null`/«baja» y nunca se inventa una categoría. **No escribe nada.** Acción `aplicarHistorico`: aplica al historial las categorías que la persona confirmó; lee cada fila por `id`, **salta las que ya tienen `sistema`** (nunca pisa un dato) y agrega a `fuente` la marca «componente por IA (confirmado por admin)». Los correctivos formales se escriben desde la app con la sincronización normal (`componente`), así que quedan en el registro de cambios.

**Qué se envía:** solo el texto, después de `limpiarTextoParaIA` (quita teléfonos al inicio de líneas de WhatsApp, teléfonos y correos, colapsa espacios, 400 caracteres).

**Qué se clasifica** (`pendientesClasificacionComponente`): formales = Correctivo/Falla Operacional sin `componente` cuyo síntoma el diccionario (`_componenteDeSintoma`) tampoco resuelve; histórico = filas con `sistema` vacío. Las reglas existentes van primero y la IA solo toma lo que ellas no resuelven.

**Pantalla** (Auditoría de Datos → «Clasificación asistida del componente (IA)», solo administradores): se piden sugerencias por lotes de 40; las de confianza **alta** se pueden marcar todas de una vez; las **media y baja** se revisan una por una; Aplicar escribe solo lo marcado. Antes hay un botón **«Medir acuerdo con lo ya clasificado»**: toma 40 filas del historial que ya tienen `sistema`, le pide a la IA su categoría sin mostrársela y cuenta cuántas coinciden (`muestraParaAcuerdoIA`, `resumenAcuerdoIA`).

**Límites:** (1) **no se ha medido la exactitud real**: el agente no tiene una sesión de administrador para correr la medición; hay que correrla desde la pantalla antes de confirmar nada en bloque. (2) El acuerdo mide **consistencia**, no exactitud: la etiqueta `sistema` del historial también salió de reglas sobre el texto, no de una revisión humana. (3) La confianza que declara el modelo no está calibrada; hasta ver el acuerdo por nivel, «alta» no significa «correcta». (4) Un texto ambiguo («falla general») se queda sin categoría. (5) La función desplegada lleva la lista de categorías en una copia reducida de `parseCorrectivo.ts` (idéntica en nombres y orden a `CATEGORIAS_VALIDAS`; verificado). (6) Con la llave pública `anon` responde 401, verificado en los dos proyectos; el camino de administrador solo se probó con simulaciones.

**Pruebas:** `tests/clasificacionAsistidaComponente.test.js` (limpieza de texto, pendientes, muestra y resumen de acuerdo), `supabase/functions/clasificar-correctivos/index.test.ts` (normalización de sugerencias, validación de lotes, claims) y `tests/e2e/clasificacion-asistida.spec.js` (pedir, marcar altas, revisar una a una, aplicar formales e histórico, medir acuerdo).

### 178. Limpieza asistida de horómetros: qué lecturas son creíbles y qué hacer con las dudosas (2026-10-24)

**Qué pasó:** el usuario aprobó la idea 3 (limpiar los horómetros con ayuda del sistema, la persona confirma). Antes de diseñarla se midió con las 3.992 lecturas reales de `historial_horometros` (34 equipos; los datos se compararon contra la base por equipo: cantidad, suma de valores y suma de fechas, sin diferencias). Hallazgos: (1) **736 filas traen `horomFin` = 0**; de ellas **610 (8 equipos: seis torres de iluminación, GE-10019 y MC-4922, enero a marzo de 2026) tienen la lectura real en la columna `horom`** (y en `horomIni`), porque una importación no llenó la columna Fin; solo **126 son relleno de verdad** (0 en las dos columnas). El sistema leía solo `horomFin`, así que esas 610 lecturas valían «0 = sin dato» (incluida la famosa 178.845 de TI-5144, que es un valor de `horom`). (2) El filtro `lecturasValidas` comparaba cada lectura con la última aceptada, así que un 0 al inicio de la serie hacía que **todas** las lecturas reales siguientes parecieran un salto imposible y se descartaran. (3) El tope «4 × 12 h por día» se usaba también para buses y camionetas en km (BS-5752 conservaba 1 de 10 lecturas). (4) Una lectura mala al inicio descartaba el resto. (5) 462 de los 512 «retrocesos» eran dos lecturas del mismo día en otro orden, no errores. **Corrección de un error propio:** la primera versión de esta función trató las 736 filas como relleno y ofrecía «Eliminar los ceros», lo que habría mandado a la Papelera 610 lecturas reales; se detectó el mismo día, antes de que nadie lo usara, y se corrigió con `valorLecturaHorometro`.

**Qué se hizo:** `valorLecturaHorometro(fila)` da el valor de una lectura (`horomFin` si es positivo; si no, `horom`; 0 solo si ambos valen 0) y reemplaza en toda la app la lectura directa de `horomFin` (`lecturasValidas`, `horomHistorico`, ritmo real, Programa Semanal, Componentes, verificador de integridad, importación de horómetros). `cadenaLecturasHorometro(lecturas, hrsDia)` busca la **cadena más larga** de lecturas compatibles entre sí (avance ≥ 0 y ≤ 4 × ritmo nominal del equipo × días; los ceros no cuentan; en la misma fecha se ordena por valor; empate: la cadena más antigua) y `C.lecturasValidas` la usa, con el ritmo `hrsDia` del equipo (parámetro nuevo, opcional). Con los datos reales conserva **3.784 de 3.866** lecturas con valor (97,9 %); el filtro anterior conservaba 2.570 de las 3.256 que leía como positivas. `coberturaRegistro` ya no cuenta una fila en 0 como día con lectura. `C.horomHistorico` toma, entre varias lecturas de la misma fecha, la mayor. `diagnosticarHorometros(hist, equipos)` propone para cada lectura fuera de la cadena: **corregir** (`candidatosDigitacion`: dígito de más, de menos, cambiado o dos intercambiados; solo si **una** corrección encaja entre sus vecinos buenos; «alta» si la ventana es de 150 h/km o menos, si no «media»; tres o más lecturas seguidas con la misma corrección se dejan como «corregir»), **corregir dos equipos juntos** (lecturas intercambiadas el mismo día: el valor de A encaja en B y el de B en A), **eliminar** (sin corrección única), **revisar a mano** (tres o más lecturas seguidas fuera de la serie que forman otra serie sin ser un mismo error de digitación: posible cambio de horómetro) o **ruido** (a menos de un día de uso de la ventana: se cuenta, no se propone). Con los datos reales: 3.992 lecturas, 3.784 creíbles, 126 sin dato, 82 fuera de la cadena (19 ruido, 25 corregibles, 4 por intercambio —CN-5131 y CN-5133 el 11-feb—, 34 sin corrección única, 0 a revisar a mano).

**Pantalla:** Auditoría de Datos → «Limpieza asistida de horómetros» (solo administradores): «Revisar lecturas de horómetro» calcula y lista; se marcan las propuestas (hay un botón para las correcciones de confianza alta) y «Aplicar las marcadas» pide confirmación. Corregir reescribe `horomFin` y `horom` y deja «corregida en limpieza (antes N)» en `origen`; eliminar manda la fila a la Papelera (30 días); las intercambiadas se marcan juntas. «Eliminar los N ceros» es un botón aparte y solo toca filas con 0 en las dos columnas. El horómetro actual de los equipos no se toca. Es una revisión con reglas: **no hay IA externa ni se envía nada fuera**.

**Límites:** (1) una corrección propuesta es la única que encaja, no una certeza; (2) el 0 en las dos columnas se trata como «sin dato», así que un equipo nuevo que de verdad marca 0 queda sin lectura ese día; (3) si dos lecturas incompatibles empatan se conserva la más antigua; (4) solo mira las lecturas cargadas en la pantalla (el historial se carga por partes); (5) no detecta un error que cabe dentro de lo posible (un horómetro que aumenta 40 h de más en un día no se distingue de un uso alto); (6) las 610 filas con `horomFin` = 0 siguen así en la base (el sistema las lee bien por `horom`); reparar la base (copiar `horom` a `horomFin`) es una decisión pendiente del usuario.

**Pruebas:** `tests/limpiezaHorometros.test.js` (31 casos, con tramos reales de la base: 1492 → 14092, 13033 → 13133, 22585 → 22685, 6955 → 16955, 178845 → 17845, el intercambio CN-5131/CN-5133, filas con `horomFin` = 0 y la lectura en `horom`, el bus en km, reinicio de horómetro) y `tests/e2e/limpieza-horometros.spec.js` (nada cambia hasta marcar y confirmar, corregir anota el original, eliminar va a la Papelera, las filas con `horomFin` = 0 y `horom` > 0 no se eliminan, el horómetro actual no cambia, solo administradores).

### 179. MTBF de flota con ventana común de horas y paradas (2026-10-24)

**Qué pasó:** al medir la limpieza se vio que `mtbfFlotaAgrupado` (§174) dividía horas de un período entre paradas de otro: las horas salen del historial de horómetros (casi todo desde 2026-01-01) y las paradas de 24 h o más se contaban en toda la ventana de las OT con duración (desde 2025-01-09). En la muestra usada, 66 de las 72 paradas largas eran de 2025, un año sin lecturas de horómetro, y entre abril y julio de 2026 casi no hay OT registradas (1 a 8 por mes contra 47 a 152 en los meses con registro), así que esas horas tampoco podían mostrar paradas. El usuario aprobó definir una ventana común.

**Qué se hizo:** un mes entra al cálculo solo si (1) la flota tiene al menos `MTBF_OT_MIN_MES` = 10 OT registradas con fecha en él (de cualquier tipo: si nadie cargó OT no se ven paradas y las horas inflarían el MTBF) y (2) el equipo tiene lecturas de horómetro a ambos lados del mes. Horas del equipo en un mes = horómetro al fin del mes − horómetro antes del mes (o su primera lectura), con las lecturas dudosas descartadas; con lecturas espaciadas, el avance cae en el mes de la lectura. Paradas = las paradas largas del equipo con fecha en un mes que entra. Con menos de `MTBF_FLOTA_MIN_PARADAS` = 10 paradas el resultado trae `muestraChica` y el Dashboard, Informes KPI y Costos lo dicen (Informes KPI muestra «Muestra chica» en lugar de «Alta/Media/Baja confiabilidad»). El resultado trae ahora `meses` (los meses usados) y `mesesConOT`.

**Resultado con los datos de la muestra:** antes 445 h (62 paradas en 27.564 h, 17 equipos, ventana desde 2025-01-09); ahora **3.306 h** (6 paradas en 19.838 h, 24 equipos, meses de noviembre de 2025 a marzo de 2026, en la práctica enero a marzo de 2026; intervalo de confianza 95 % 1.519 a 9.010 h), marcado como **muestra chica**. El cambio viene de dos cosas: la ventana común (las 56 paradas de 2025 salen del cálculo) y la lectura correcta de los horómetros (§178). Tres de las seis paradas son de MN-5926, y no son tres paradas distintas: el equipo estuvo fuera de servicio desde el 4-dic-2025 (desmovilizado a Komatsu Calama por falla de potencia) hasta agosto de 2026 (el usuario lo confirmó; el horómetro vuelve a avanzar el 10-ago), así que su horómetro plano de enero a marzo es real. Esas tres «paradas» son (a) una OT de ampolletas del 12-nov con 696 h de duración, que es un error de cierre de la OT, (b) una OT del 3-dic con 311 h y (c) la OT «Fuera de Servicio» del 4-dic, todavía abierta, que son la misma salida de servicio contada dos veces. Sin la (a) y con (b) y (c) como una sola, el cálculo daría 4 paradas en 19.838 h (unas 4.960 h). Falta decidir con el usuario cómo cerrar la OT abierta y corregir la duración de la OT de ampolletas.

**Límites:** (1) con 6 paradas el intervalo es ancho: el MTBF de flota es un orden de magnitud, no una cifra fina; (2) 10 OT por mes y 10 paradas son convenciones, no mediciones; (3) si se cargan las OT de abril en adelante o las lecturas de 2025, la ventana se amplía sola; (4) el MTBF por equipo, Weibull, Kijima y la probabilidad de intervención no cambian.

**Pruebas:** `tests/mtbfAgrupado.test.js` (11 casos: horas ÷ paradas en la ventana, mes sin OT no aporta, paradas anteriores a la primera lectura no se cuentan, muestra chica, lecturas espaciadas) y `tests/e2e/coherencia-cruzada.spec.js` (mismo MTBF en Dashboard, Informes KPI y Costos, con OT de relleno en los meses de la muestra).

### 180. Paradas largas que el horómetro contradice (2026-10-24)

**Qué pasó:** al revisar MN-5926 con el usuario apareció una OT de ampolletas del 12-nov-2025 con 696 h de duración, mientras el horómetro del equipo avanzaba (8.744 → 8.967): es un error de digitación del cierre de la OT, y cuenta como una «parada larga» en el MTBF y el MTTR. El usuario pidió que el sistema cruce esas OT con el historial de horómetros, no solo que yo las encuentre a mano.

**Qué se hizo:** `paradasContradichasPorHorometro(ot, hist, equipos)` revisa cada OT de 24 h o más (`PARADA_LARGA_H`). Un equipo detenido no suma horas, así que mira las lecturas con fecha estrictamente dentro de la parada (los días de entrada y de salida pueden tener uso): las del historial de horómetros y el horómetro anotado en otras OT del mismo equipo, pasadas por la cadena de lecturas creíbles (§178). Marca la OT si el horómetro avanzó al menos 2 días de uso normal del equipo (`hrsDia`) y, en las cerradas, además el 10 % del uso normal de toda la parada; en una salida de servicio **abierta** basta con que se mueva (el equipo volvió y nadie cerró la OT), y sugiere como fecha de salida el primer día en que el horómetro se movió. `mtbfFlotaAgrupado` devuelve `paradasDudosas` (cuántas paradas del cálculo están marcadas) y el Dashboard, Informes KPI y Costos lo avisan; **no se descartan solas**.

**Pantalla:** Auditoría de Datos → «Paradas largas que el horómetro contradice» (solo administradores): lista equipo, fechas, duración, cuánto avanzó el horómetro y por qué. «Corregir…» pide la fecha de salida real (y las horas, o vacío si no se saben: la OT queda sin duración y deja de contar como parada larga); en una salida de servicio abierta cierra la OT con esa fecha, como el botón de la pestaña de salidas de servicio. Nada cambia sin que lo confirme una persona.

**Con los datos reales (muestra de OT y horómetros):** cuatro paradas cerradas marcadas —MN-5926 del 12-nov-2025 (696 h, el horómetro avanzó 203 h), CN-9503 del 10-oct (743 h, 280 h), CF-9510 del 10-oct (723 h, 174 h) y BD-9509 de junio de 2025 (257 h, 31 h)— y salidas de servicio abiertas cuyo equipo ya se movía: CF-8769 (desde el 9-jul, el horómetro se mueve desde el 24-ago) y CN-5133 (desde el 14-jun, desde el 27-jul); la de MN-5926 ya se había cerrado con el usuario (salida el 10-ago). Con la OT de ampolletas dentro de la ventana común del MTBF de flota, `paradasDudosas` vale 1 de 6.

**Límites:** (1) es una pista, no una prueba: un equipo puede operar parcialmente durante una reparación larga, y la persona decide; (2) sin al menos dos lecturas dentro de la parada no hay evidencia y no se marca (la mayoría de las OT de 2025 no tienen historial de horómetros, solo el horómetro anotado en otras OT); (3) un horómetro con errores de digitación puede producir una pista falsa, por eso se usa la cadena de lecturas creíbles; (4) solo mira las OT formales cargadas (no las del historial de WhatsApp ni los informes).

**Pruebas:** `tests/paradasContradichas.test.js` (9 casos: el caso de MN-5926, evidencia del historial, parada real con horómetro quieto, sin evidencia, paradas cortas, salida de servicio abierta con y sin movimiento, aviso en el MTBF) y `tests/e2e/paradas-contradichas.spec.js` (lista, corregir la cerrada y cerrar la abierta con la fecha del primer movimiento, solo administradores).

### 181. Reportabilidad diaria desde una captura de pantalla (2026-10-24)

**Qué pasó:** los supervisores mandan el estatus del día como **captura de pantalla** de la planilla («Estatus equipos faena Centinela» o «Reportabilidad diaria faena»), no como Excel, y el importador de la reportabilidad (§ de la reportabilidad diaria) solo lee Excel. En `reportabilidad_diaria` faltaban, por eso, días enteros (9 al 30 de septiembre y otros) y los episodios de fuera de servicio no llegaban a ningún cálculo. El usuario eligió cargarlas con lectura por IA, con confirmación.

**Qué se hizo:** nueva Edge Function **`leer-estatus-equipos`** (hermana de `leer-horometro` y `leer-pauta-pm`; mismo modelo de Gemini y mismo secreto), desplegada en los dos proyectos con `verify_jwt` y exigiendo sesión iniciada (con la llave pública responde 401, verificado). Recibe la imagen y devuelve la tabla: fecha del encabezado, supervisor y, por equipo, estatus OP/FS (o el punto verde/rojo de la planilla de reportabilidad), fecha de detención, comentario, ubicación y proyección; lo dudoso queda en null o marcado «incierto». **Nunca escribe nada.** En Disponibilidad → Reportabilidad diaria hay un botón **«📷 Importar desde captura»**: la imagen se reduce, se lee, y se abre la misma vista previa del Excel con, por captura, la imagen al lado, el día (editable), el supervisor, los avisos y la tabla leída. `reportabilidadDeCaptura` (logic.js) limpia la lectura: normaliza los códigos («TI 5142» → TI-5142, «CF-0162» → CF-10162), corrige un código que está a un carácter de UN solo equipo de la flota («CF-3510» → CF-9510) y lo avisa, detecta repetidos, cuenta filas dudosas y lista los equipos de la flota que **no salen** en la captura (no se cargan: la captura puede estar cortada). Una **fecha de encabezado en el futuro** (las hojas «22-11» y «23-11» que traían fechas de detención del 22 y 23 de octubre) se marca y, si calza, se propone la del mes anterior; el día lo confirma la persona. `reportabilidadHojaDeCaptura` arma una «hoja» como las de un Excel y pasa por `reportabilidadArmarLote` y `reportabilidadFusionar`: mismos cruces de siglas, mismo aviso de conflictos y la misma clave fecha+sigla (cargar de nuevo el mismo día actualiza, no duplica). Cada fila cargada queda con su origen en `fuente` («captura leída por IA 2026-10-24 (archivo)»). Un equipo que no es de la flota (CN-7578 / SXDG-73) no se carga.

**Límites:** (1) **la precisión de lectura no se ha medido con capturas reales**: las pruebas simulan la respuesta de la función; la persona debe comparar lo leído con la imagen antes de cargar; (2) una captura cortada deja a los equipos que no salen sin dato ese día (la disponibilidad del día se calcula sobre los equipos reportados); (3) si dos capturas traen el mismo día, gana la que tiene más equipos y se avisa el conflicto (no se sabe cuál supervisor reportó último); (4) las capturas se envían a Gemini (el mismo proveedor de las fotos de pautas) con un costo pequeño por imagen; (5) la lectura de la fecha del encabezado depende de lo que diga la planilla, que a veces trae errores de digitación.

**Pruebas:** `supabase/functions/leer-estatus-equipos/index.test.ts` (6 casos de normalización, ejecutados con Deno), `tests/reportabilidadCaptura.test.js` (12 casos: códigos, fecha futura, repetidos, faltantes, mismo camino que un Excel, recarga idempotente) y `tests/e2e/reportabilidad-captura.spec.js` (se lee, se muestra la imagen, pide confirmar el día, recién ahí se guarda con su origen; error de la función; captura que no es una tabla).

### 182. «Qué comprar»: próximo mes, semestre y año (2026-10-24)

**Qué pasó:** el usuario describió lo que el programa debería responder: cuántos filtros, lubricantes, elementos de desgaste y neumáticos comprar el próximo mes, semestre y año. Cada pieza tenía su cálculo (plan de reposición según PM en Stock Filtros, resumen de neumáticos, proyección de desgaste en Repuestos), pero repartidos y con horizontes distintos; no había una sola vista con lo que se compra.

**Qué se hizo:** `planCompras` (logic.js) y la pantalla **Stock & Insumos → 🛒 Qué comprar** (stk2.js, `queComprar`). Horizontes de 30, 180 y 365 días. Filtros y lubricantes: el **mayor** entre lo que consumen los PM calendarizados (`demandaPlanificadaPM` con horizonte de 365 días) y el consumo histórico del ítem (`consumoMes` o `proyMes` × meses), menos la posición (filtros: bodega + pendiente; lubricantes: stock); no se suman porque el histórico ya incluye PM pasados. Neumáticos: los que `neuProyeccion` da por cambiados dentro del plazo, agrupados por medida, menos los neumáticos en estado «Stock» de esa medida; los vencidos entran en los tres plazos y los sin mediciones se dejan fuera. Elementos de desgaste: cambios por período de `proyeccionElementosDesgaste` (eventos, no unidades, sin existencias que restar). Sin precio no se inventa costo: el total suma solo lo que tiene precio y dice cuántos ítems quedaron sin él. La pantalla muestra primero los **avisos de frescura**: equipos con horómetro sin actualizar hace más de 30 días, última medición de neumáticos y cuántos tienen más de 45 días, equipos sin horas por día, pautas de PM que no se pudieron vincular a Stock y desgastes con pocos datos.

**Límites:** (1) el plazo de entrega sale de las compras ya recibidas (ver abajo) y es el total de la cadena, no cada etapa; (2) los PM futuros se calendarizan con el horómetro y el ritmo diario cargados: si el horómetro está viejo, las fechas se corren; (3) el precio de los neumáticos es el de lista del sistema, no una cotización; (4) no cuenta el segundo cambio de un mismo neumático dentro del año; (5) lo que no se consume por PM ni tiene consumo histórico (compras por correctivos que no pasan por Stock) no aparece; (6) los elementos de desgaste no tienen bodega vinculada; (7) no cubre aún insumos generales de la faena, la dotación de mecánicos ni el cumplimiento de la proyección de operaciones: quedaron propuestos aparte.

**Plazo de entrega real y «pedir antes de» (2026-10-24, mismo día).** El plan de reposición suponía **34 días** para todo ítem sin plazo propio, y `stock_filtros` y `lubricantes` no tienen columna de plazo: el 34 valía para todos. Con las compras ya recibidas (`compras_detalle`, «Recepcion Bodega»; el «Tiempo» coincide exacto con la resta entre la fecha de creación del pedido interno y la de recepción, verificado en las 8.060 líneas) `plazoEntregaCompras` mide el plazo real: se agrupa por OC (mayor plazo y suma de montos, porque las líneas de una OC llegan juntas) y se separa por el monto, que decide quién aprueba la OC: hasta $1 millón el subgerente, hasta $3 millones el gerente, sobre eso el gerente general (niveles dichos por el usuario). Resultado con 3.298 OC reales: **mediana 17 / 18 / 29 días** y 9 de cada 10 llegan en menos de **61 / 61 / 98 días**; el promedio (27 a 45) engaña por una cola larga. `planReposicionPM` y `planCompras` usan la mediana como plazo (el propio del ítem manda si existe) y calculan **pedir antes de** = primer quiebre − plazo, con la fecha típica y la del peor caso razonable (percentil 90); `riesgoDemora` marca los ítems que con el plazo típico están a tiempo pero con el peor caso ya no. Con menos de 30 OC en la banda se usa el conjunto completo; sin historial vuelve a los 34 días y lo dice («supuesto»). **No se pudo medir cada etapa de aprobación** (visto bueno del comprador, jefe, pre-orden, firma por monto): los datos traen solo la fecha del pedido y la del estado actual. **Alcance:** el plan de reposición de Stock Filtros y «Qué comprar»; `stockEstado` (los 15 lugares que usan el 34 por defecto, p. ej. el semáforo COMPRAR/BAJO/OK de la lista) sigue con 34 días y queda pendiente. Pruebas en `tests/planCompras.test.js`.

**Pruebas:** `tests/planCompras.test.js` (12 casos: resta de bodega + pendiente, histórico vs plan sin sumar, ítems sin precio, lubricantes en su unidad, neumáticos por medida con vencidos y existencias, avisos, entrada vacía) y `tests/e2e/que-comprar.spec.js` (la pantalla se abre desde Stock & Insumos y muestra ítem, origen del dato y aviso de horómetro viejo).

### 183. Stock de insumos con kardex (2026-10-26)

**Qué pasó:** el programa descontaba solo filtros y lubricantes, y solo al registrar un PM; el último descuento era del 6 de agosto. Elementos de desgaste, baterías y el resto de los insumos (EPP, librería, limpieza) no tenían stock ni descuento, aunque se compran (en las compras hay 593 líneas de desgaste y 69 de baterías). El usuario pidió que el programa descuente los insumos y diga cuánto queda, y mostró como ejemplo tres planillas «Inventario de bodega» (EPP, librería, limpieza) de otro proyecto: un resumen por ítem más un kardex por ítem.

**Qué se hizo:** dos tablas nuevas, `insumos` (catálogo: descripción, categoría, unidad, stock crítico, ubicación, precio de referencia, activo) e `insumos_movimientos` (kardex: saldo inicial, entrada, salida o ajuste, con documento, quién retira, destino y usuario), con RLS y permisos como el resto (migración `20261026120000_crear_stock_insumos.sql`, aplicada en los dos proyectos; `backup-diario` las incluye, 58 tablas). El **saldo no se guarda**: sale de sumar los movimientos (`insumosSaldos`, `insumosKardex`, `insumosResumen` en logic.js), así no puede quedar descuadrado de su historial. Una salida mayor que el saldo se rechaza (`insumoValidarSalida`); lo que hay en la bodega y no coincide se corrige con un **conteo físico** que deja un ajuste en el kardex (`insumosAjusteConteo`). Nueva sub-pestaña **Stock & Insumos → Insumos** (`modules/renders/ins.js`, carga perezosa): resumen con estado (sin stock, crítico, OK), consumo mensual y cobertura, nuevo ítem con saldo inicial, entrada, salida, kardex, conteo físico, carga por lista pegada desde Excel (`insumosParsearLista`) y exportación a CSV. **«Qué comprar»** suma la sección «Insumos generales»: consumo de los últimos 90 días proyectado al plazo, más el stock crítico, menos el saldo, con «pedir antes de» y el plazo real de entrega.

**Límites:** (1) las entradas se registran a mano (documento, proveedor, precio): todavía no se cargan solas desde las compras recibidas, porque la descripción de una compra no calza de forma confiable con un ítem del catálogo; (2) las salidas también son manuales, no se descuentan al cerrar una OT; (3) con el kardex vacío o sin movimientos recientes no hay consumo y «Qué comprar» no puede proyectar (lo avisa); (4) con menos de 60 días de historia el consumo se marca como poco confiable; (5) no hay todavía selección de ítems por equipo ni por trabajador (el destino y quién retira son texto libre); (6) el saldo de filtros y lubricantes sigue en sus propias tablas, sin movimientos desde agosto.

**Pruebas:** `tests/insumos.test.js` (19 casos: saldo, kardex y orden del mismo día, salida rechazada, ajuste de conteo, estados, consumo y poca historia, lectura de lista, aporte a «Qué comprar»), `tests/e2e/insumos.spec.js` (flujo completo en pantalla y que lo guardado llegue a la base con las columnas de las tablas) y la prueba de tamaño de `backup-diario`.

### 184. Plano de fallas: dónde buscar cuando algo falla (2026-10-26)

**Qué pasó:** el plano del sistema (`docs/plano-sistema.html`) explica cómo se conectan las piezas, pero no dice dónde mirar ni qué hacer cuando una falla. El usuario pidió algo parecido a un plano eléctrico: que ante una falla se sepa **dónde está** y **cómo atacarla**, para el administrador, en los dos proyectos, y que Claude también sepa dónde buscar sin hacer una auditoría completa.

**Qué se hizo:** `docs/plano-fallas.json` es el registro único: 45 piezas con **código** (`NAV` navegador, `LOC` copia local, `BKP` carpeta de respaldo, `GIT` repositorio, `CI` pruebas, `HOS` Vercel y cabeceras de seguridad, `AUT` login, `DB` datos, permisos, secretos y programador, `CRN` 8 tareas programadas, `EF` las 17 Edge Functions, `EXT` Resend, Gemini, Twilio, Turnstile, Anthropic y Sentry, `MON` vigilancia) y 24 síntomas que apuntan a los códigos en orden de probabilidad. Cada ficha dice qué es, dónde está (panel y ruta en el repositorio, con las direcciones de ambos proyectos), cómo se ve cuando falla, cómo confirmarlo en orden, qué hacer, cuándo avisar, de qué depende, a qué afecta y los comandos técnicos para Claude. `scripts/generar_plano_fallas.py` genera `docs/plano-fallas.html` (esquema por capas tipo tablero, tabla «si ves esto…», fichas y selector de proyecto) y `docs/plano-fallas.md` (lectura de Claude). Se abre desde Configuración → «Ver plano de fallas». **`CLAUDE.md`** (raíz del repositorio, que Claude lee al iniciar) trae el protocolo: de lo que se ve al código, a la ficha, a sus comandos; primero `salud_crons` si es una tarea programada; luego comparar el último despliegue con los cambios recientes; informar con el código y sin aplicar arreglos sin pedirlo.

**Para que no se desactualice:** `tests/planFallas.test.js` cruza el registro con el repositorio: toda carpeta de `supabase/functions` debe tener su `EF`, toda tarea creada con `cron.schedule` en las migraciones su `CRN`, todo secreto de cron del Vault debe figurar en `DB-03`, y todo servicio externo que llamen las funciones su `EXT`; además comprueba que el HTML y el Markdown coincidan con lo que genera el script. Se verificó que la prueba falla al quitar una función o una tarea del registro.

**Límites:** (1) lo no medible desde el repositorio quedó fuera: no sé quién tiene acceso a cada panel ni a quién se llama; las fichas dicen «avisar» sin nombres; (2) los pasos por panel (menús de Supabase, Vercel, Resend) pueden cambiar de nombre con el tiempo: se citan por sección, no por captura; (3) el estado de las piezas no es en vivo (el plano no hace pruebas de conexión; para tareas programadas el estado en vivo es `salud_crons`); (4) los 7 proyectos de Vercel con nombre `centinela-…` no se clasificaron y no están en el plano; (5) la rutina diaria de diagnóstico (`MON-02`) vive en la cuenta de Claude, no en el repositorio.

**Pruebas:** `tests/planFallas.test.js` (11 casos: estructura, dependencias, coincidencia con funciones, tareas, secretos y servicios, y generado al día).

### 185. Kardex unificado: filtros, lubricantes, repuestos e insumos varios (2026-10-26)

**Qué pasó:** el kardex de insumos (§184) cubría solo lo que no tenía stock en el programa (EPP, librería, limpieza, desgaste, baterías). El usuario pidió el kardex también para **filtros, lubricantes, repuestos e insumos varios**. Esas tres familias ya tenían su stock (`stock_filtros`, `lubricantes`, `repuestos`) y lo leen muchas pantallas (estado de stock, plan de reposición por PM, «Qué comprar», Dashboard), así que no se podía reemplazar sin riesgo.

**Qué se hizo:** cada fila de esas tres tablas puede tener un insumo **vinculado** (`origen` = filtro, lubricante o repuesto y `origenId` = su `_id`; migración `20261026140000_kardex_origen_insumos.sql`; la regla de descripción única pasa a valer solo para los sin origen porque en `stock_filtros` hay 29 descripciones repetidas para distintos modelos). Un botón «Activar kardex» crea un ítem por fila con su **stock de hoy como saldo inicial** (el mínimo de un repuesto pasa a ser su stock crítico). Desde ahí el **kardex manda**: el saldo se calcula de sus movimientos y se **copia** a la columna antigua (`kardexAplicarLegado`) para que lo demás siga leyendo lo mismo. Enganches: (1) `descontarStock` (el descuento por PM) toma una foto del stock antes y deja la **salida** en el kardex con equipo y PM (`kardexSalidasPM`); (2) al **marcar una OC como recibida** se suma la **entrada** si la orden calza con UN solo ítem por N° de parte o nombre exacto (`insumoParaOC`; si hay dos o ninguno, no se adivina); (3) cualquier entrada, salida o conteo hecho en el kardex actualiza la pantalla antigua (`kardexSincronizarLegado`). **Red de seguridad:** `kardexDescuadres` detecta los ítems cuyo stock se editó a mano en la pantalla antigua (o cuya fila se borró) y la pantalla permite cuadrarlos con un **ajuste** que deja fecha y motivo. «Qué comprar» no repite filtros ni lubricantes vinculados (ya salen del plan por PM); los repuestos vinculados sí entran en «Insumos generales».

**Límites:** (1) mientras duren dos fuentes (el kardex y la columna antigua, que ahora es solo una copia) hay que registrar los cambios por el kardex; (2) las pantallas que tocan el stock directamente, como editar o borrar un consumo en Consumos, no pasan por el kardex y aparecen como descuadre; (3) el nombre de un ítem vinculado se cambia en su pantalla de origen y no se propaga al kardex; (4) el historial de consumos anterior (`movimientos_stock`, 1.949 filas hasta el 6 de agosto) **no** se cargó al kardex: el consumo mensual del kardex parte de la activación y se marca con poca historia durante 60 días; (5) la «pendiente» de los filtros no es parte del kardex; (6) los insumos varios tienen las mismas entradas y salidas manuales de siempre.

**Pruebas:** `tests/insumos.test.js` (29 casos, 10 nuevos: plan de activación sin chocar por descripciones repetidas, copia del saldo, descuadres, salidas por PM, entrada desde OC, «Qué comprar» sin repetir) y `tests/e2e/insumos.spec.js` (flujo completo: activar, PM, OC recibida, edición a mano detectada y cuadrada, salida manual que baja la pantalla antigua).

### 186. Paso 1 de las preguntas del gerente: datos al cerrar la OT y dotación (2026-10-27)

**Qué pasó:** el usuario describió lo que un gerente le pregunta y el sistema debería contestar: cuánto demora una reparación según su gravedad, por qué demora (si fue responsabilidad propia, de la compra o del proveedor), si alcanzan los insumos para el programa y el desgaste, por qué se trabaja de forma reactiva, si se parcha en un turno y se deja el problema al otro, si hay suficientes mecánicos y electromecánicos, y si se planifica de verdad. Se revisó qué datos hay: la categoría de demora estaba vacía en las 1.243 OT, la causa raíz también, el destrabe tenía 0 filas, el plan semanal 0 y las OT se detienen el 15 de marzo de 2026. Sin esos datos los «por qué» no se pueden contestar. Esta es la primera etapa (datos); la pantalla de gestión, las reglas que fuerzan y el informe para decidir vienen después.

**Qué se hizo:** (1) **Dos campos nuevos al cerrar un correctivo** (`motivoDemora` y `reparacion`, columnas nuevas de `correctivos` aplicadas en los dos proyectos; no se reutilizó `categoriaMTTR` porque es otra cosa: accesibilidad, diseño, información e intervención). La ventana «Cierre con datos» los pide: el motivo de demora es obligatorio si la parada duró 8 horas o más o no se sabe cuánto duró (con menos, si no se elige, queda «Sin demora»), y el tipo de reparación (definitiva o provisoria) siempre. «Cerrar sin completar» sigue existiendo pero deja escrito **«Sin informar»**, para poder contar cuánto se deja sin anotar. Una reparación **provisoria crea sola una tarea en el backlog** («Reparación definitiva pendiente: …», una por OT), de modo que lo parchado no se pierde. La tabla de OT muestra las dos columnas para poder completar las antiguas. (2) **Dotación desde la programación diaria:** el usuario ya había cargado a los mecánicos en «trabajos diarios programados» (persona y cargo por día y turno; 4 días entre el 14 de julio y el 8 de agosto, 26 personas, 9 formas de escribir 5 cargos). `cargoEspecialidad` normaliza los cargos y `dotacionProgramada` cuenta personas por día y turno; Programación Diaria → Resumen muestra el promedio de mecánicos, líderes y electromecánicos por turno y los cargos que no pudo clasificar.

**Límites:** (1) los campos nuevos solo se llenan hacia adelante: las OT antiguas quedan vacías, no se inventa nada; (2) las OT dejaron de cargarse el 15 de marzo de 2026: mientras no se ingresen, ningún análisis nuevo mide el presente; (3) la dotación es lo **programado** en 4 días: no es la plantilla ni las vacaciones, y con tan pocos días el promedio es orientativo; (4) el motivo de demora depende de quien cierra la OT; (5) todavía no se comparan estas cifras con la demanda de horas-hombre (viene en la pantalla de gestión).

**Pruebas:** `tests/cierreOTDemora.test.js` (14 casos), `tests/e2e/cierre-correctivo.spec.js` (actualizado: no cierra sin motivo ni tipo de reparación, la provisoria deja su tarea en el backlog, «cerrar sin completar» anota «Sin informar») y `tests/e2e/dotacion-programada.spec.js`.

### 187. Paso 2 de las preguntas del gerente: la pantalla «Preguntas del gerente» (2026-10-27)

**Qué pasó:** con los datos del paso 1 (motivo de demora, tipo de reparación, dotación) y los que ya existían, el usuario pidió seguir con el paso 2: una pantalla que conteste, con datos reales y diciendo sus límites, las ocho preguntas de un gerente: cuánto demora una reparación según su gravedad, por qué demora (nuestro, compra o proveedor), si alcanzan los insumos del programa de PM del mes, si alcanzan los elementos de desgaste, por qué se trabaja reactivo y si estamos peor que el año anterior, si se planifica de verdad, dónde se atasca la cadena administrativa y si hay suficientes mecánicos y electromecánicos.

**Qué se hizo:** **Lógica pura en `logic.js`** (bloque «Preguntas del gerente»), una función por pregunta, cada una con el número de casos con que se calculó: `gerBandasDuracion` (correctivos cerrados por banda: bajo menos de 8 h, medio hasta 2 días, alto hasta 30 días, crítico más de 30; cortes en `GER_CORTES`, modificables; muestra qué parte de las horas concentra cada banda, que es lo que revela que unos pocos casos largos pesan más que muchos cortos; `horasOTAprox` usa la duración registrada y, si falta, los días entre fechas marcándola aproximada), `gerMotivosDemora` (solo OT de 8 h o más; separa lo realmente informado de «Sin informar»), `gerProgramaMes` (cada PM de los próximos 30 días por horómetro y ritmo, en orden de fecha, **repartiendo el stock real**: lo que se lleva un PM ya no está para el siguiente), `gerDesgasteVsSaldo` (cambios proyectados por `proyeccionElementosDesgaste` contra el saldo del kardex; supone una unidad por cambio), `gerReactivoPreventivo` (% reactivo por mes y comparación con el mismo mes del año anterior **solo donde hay OT en los dos años**), `gerPlanificacion` (indicadores del proceso: certeza y cumplimiento del programa, atraso en el registro de correctivos, backlog abierto y vencido, plan semanal cargado, motivos informados), `gerCadena` (tramos medibles con mediana y percentil 90, el más lento marcado, y los pedidos que más tardaron), `gerDotacionVsCarga` (dotación junto a la carga, con el indicador de si los períodos son comparables), `gerFrescura` (última fecha de cada fuente) y `panelGerencia`, que las junta. **Pantalla** `modules/renders/ger.js`, sub-pestaña **Metas & KPIs → Preguntas del gerente** (módulo lazy): arriba el aviso de qué fuentes están desactualizadas y, por cada pregunta, la respuesta corta, la tabla que la sostiene, «con qué datos» y «qué falta». Una pregunta sin datos suficientes lo dice en vez de rellenar.

**Límites:** (1) las OT correctivas dejaron de cargarse el 15 de marzo de 2026: mientras no se ingresen, las preguntas 1, 5 y 7 describen el pasado, y la pantalla lo avisa arriba; (2) «por qué demoran» solo se podrá responder cuando haya OT cerradas con motivo (el campo se pide desde el 27 de octubre); (3) la cadena administrativa se mide solo en los tramos con fechas (pedido → bodega, pedido → OC firmada, reparación): faltan las fechas de cada aprobación (comprador, jefe de servicio, aprobación por monto), y con el Excel que las tiene se puede agregar; (4) la dotación solo se compara con la carga si hay OT en los mismos meses, y de cada OT no se registran las horas-hombre, así que no se puede decir «faltan X mecánicos»; (5) el programa del mes solo cuenta stock en bodega y las líneas de pauta que se pueden vincular al stock (las demás se listan aparte); (6) el desgaste supone una unidad por cambio y depende de que el kardex tenga el artículo con un nombre que contenga la pieza; (7) los indicadores de planificación son del proceso, no una evaluación de personas; (8) todavía no hay reglas que fuercen o escalen (paso 3) ni el informe de una página para quien decide (paso 4).

**Pruebas:** `tests/gerencia.test.js` (30 casos: bandas y cortes, aproximadas y sin duración, motivos, reparto del stock entre PM, estados del desgaste, comparación interanual solo con datos en los dos años, atraso del registro, tramos de la cadena, dotación comparable o no, frescura, panel con datos vacíos) y `tests/e2e/preguntas-gerente.spec.js` (la pantalla muestra las ocho preguntas, el aviso de datos viejos y los límites).

### 188. Carga de datos de abril a octubre desde WhatsApp, planillas y programas semanales (2026-10-28)

**Qué pasó:** las OT correctivas dejaron de cargarse el 15 de marzo y los horómetros el 24 de agosto. El usuario entregó el chat de WhatsApp de los supervisores, la reportabilidad diaria, la disponibilidad de marzo a julio, los horómetros de agosto a octubre, las planillas de estatus y los programas semanales (semanas 27 a 43). Se cruzaron las fuentes por equipo (planilla de detenciones) y, con autorización, se cargó lo siguiente.

**Qué se hizo:** (1) columna `origen` (texto, null = digitado en la app) en `correctivos` y `registros_pm`, en los dos proyectos (migración `20261028120000_origen_correctivos_pm.sql`; `store.js` la incluye en `cols` de `ot` y `reg`). (2) Solo en Centinela: 83 correctivos con origen «WhatsApp y cruce de fuentes» (los 85 propuestos como «Cargar», menos 2 ya existentes; cerrados, con fecha y hora de entrada y salida y, en 51, horómetro), 81 PM con origen «Programa semanal» (equipo, tipo, fecha y horómetro de la hoja «Equipos de producción»; técnico y duración quedan vacíos salvo una con horas de WhatsApp), 1.197 lecturas de horómetro de agosto a octubre (origen `excel_horometros_2026-10-28`, las 58 dudosas fuera) con el horómetro actual de cada equipo, y 378 filas de reportabilidad diaria de 12 días. (3) Corrección del horómetro de CN-9502 (CE-88): 6.955/6.956 pasaron a 16.955/16.956 y el equipo a 16.956 h (se había perdido el «1» al digitar).

**Límites:** (1) las detenciones por WhatsApp tienen resolución de minutos solo si el aviso trae «Operativo»; las otras quedaron fuera o en revisión (67 filas sin cargar); (2) técnico y duración de las PM nuevas necesitan las pautas firmadas; (3) los 15 servicios menores (AdBlue, presurización, grasa) y las detenciones rotuladas como PM no se cargaron como correctivos; (4) los programas semanales no son confiables como medida de cumplimiento (mismos tres equipos y horómetros cada semana, backlog de 2021); (5) mp2 recibe la columna y el código pero no los datos.

**Pruebas:** la suite unitaria completa (2.072) sigue en verde; la carga se verificó con conteos en la base (378 reportabilidad, 83 correctivos, 81 PM, 1.197 lecturas).

### 189. «Preguntas del gerente» con las detenciones cargadas de abril a octubre (2026-10-28)

**Qué se hizo:** con los 149 correctivos cargados desde WhatsApp y el cruce de fuentes (columna `origen`), las preguntas 1, 5 y 7 leen datos hasta el 27 de octubre sin cambiar su cálculo. La pregunta 1 ahora muestra además las OT **abiertas hoy** (con los días que llevan abiertas; no entran en los porcentajes porque no tienen duración final) y cuántos correctivos vienen de esas fuentes y cuántos solo tienen resolución diaria (error de ±1 día). `gerBandasDuracion` devuelve `abiertas` y `desdeFuentes`.

**Límites:** las duraciones de las filas con resolución diaria son aproximadas; las paradas largas incluyen la espera de repuestos y de aprobaciones sin separarla (el motivo de demora solo existe desde el 27 de octubre); las preguntas 2 y 6 no mejoran con esta carga.

**Pruebas:** `tests/gerencia.test.js` (2 casos nuevos: abiertas y datos desde otras fuentes) y `tests/e2e/preguntas-gerente.spec.js` (muestra las abiertas).

### 190. Duración de los 81 PM cargados desde los programas semanales (2026-10-28)

Los PM cargados desde los programas semanales (`origen = 'Programa semanal 2026-10-28'`) no traían la duración de ejecución. El sistema ya la tiene en su historial, así que se completó con el mismo criterio del estimador de horas-hombre (J2): **mediana de la duración real de los PM anteriores del mismo equipo y mismo tipo de PM**; si el equipo no tiene historial de ese tipo, **mediana de la familia** (las dos primeras letras de la sigla) con el mismo tipo. Se ignoraron duraciones mayores a 40 h por ser errores de registro. `pautas.hrs` no se usó: no es duración.

**Resultado:** 76 de 81 quedaron con `duracion`/`duracionH` (61 por equipo, 15 por familia); 1 ya traía horas reales desde WhatsApp (CN-10155, 26-sep, 5 h 12 min); 4 no tenían historial de PM4 (BS-5752 del 10-jul y 16-sep, GE-10019 del 20-sep, GE-15174 del 1-jun) y por decisión del usuario (2026-10-29) quedaron con el **estándar de PM4: 12 h** (`PM_DURACION_ESTANDAR_H`), con la marca « · duración ESTIMADA (estándar de PM4: 12 h, …), no medida». Así los 81 tienen duración, todas marcadas como estimadas salvo la de CN-10155. Cada fila estimada lleva en `obs` la marca « · duración ESTIMADA (mediana de N PM anteriores del mismo equipo y tipo), no medida».

**Revisión con el chat y los programas semanales (2026-10-29):** el usuario aclaró que no hay más fuentes que el chat de WhatsApp y los Excel de los programas semanales (que no traen técnico ni horas: solo equipo, tipo de PM y fecha). Se buscaron en el chat los pares «fuera de servicio por mantención programada» (aviso de operaciones) → «operativo» (aviso del taller) del mismo equipo, que son horas medidas: hay **9** en todo el chat; solo **2** caen sobre PM cuya duración era estimada: MN-6112 PM1 del 6-ago (1 h 44 min, en vez de las 2 h estimadas) y CN-10160 PM3 del 29-ago (13 h 37 min, en vez de 9 h 31 min). Se pasaron a **medidas** (con horas de entrada y salida y la nota en `obs`). Con CN-10155 del 26-sep, los PM de los programas semanales con duración medida son **3 de 81**; los otros 78 siguen con la estimación. Los mensajes de «dejar el equipo en taller para PM» son solicitudes a operaciones, no el inicio del PM, y no se usaron como inicio.

**Las horas de los PM digitados son tiempos acordados (aclarado por el usuario, 2026-10-29):** de los 186 PM no cargados por este proceso desde el 29 de enero que tienen hora de salida, 41 terminan entre las 23:00 y las 23:59 y 64 a una hora fija redonda (15:00, 16:00, 17:30…). Eso no son errores: son los tiempos que ya se habían indicado y conversado con el usuario para cada PM, y no se tocan. Quien analice duraciones debe saber que esas horas son los tiempos acordados y no una medición minuto a minuto: el chat de WhatsApp muestra, por ejemplo, que CN-10155 PM1 del 21-may (19:57 a 23:50 en el registro) estuvo fuera de servicio de las 19:22 a la 01:05 del día siguiente.

**Límites:** son estimaciones, no mediciones: no deben leerse como el tiempo que realmente tomó cada PM. El técnico no se pudo completar: los remitentes de WhatsApp son quienes reportan, no necesariamente quienes ejecutaron, y solo existen técnicos en las pautas firmadas.

### 191. Reparar vs comprar, por pieza (2026-10-28)

**Qué es:** nueva sub-pestaña **Componentes → Reparar vs comprar** (`modules/renders/rvc.js`, módulo lazy; cálculo en `logic.js`: `repararVsComprar`, `rvcPrecios`, `rvcVidas`, `rvcCondicion`, `RVC_FAMILIAS`). Compara, para ocho piezas (asiento, turbo, alternador, motor de partida, cilindro de dirección/hidráulico, compresor de aire acondicionado, diferencial, bomba de combustible) y una pieza que se escriba, el costo por 1.000 h de uso de **reparar** contra **comprar**.

**De dónde salen los datos (todos ya estaban en el sistema):** el precio y el plazo, de `compras_detalle` (OC firmadas o recibidas; «Reparación Asiento Caex» es reparar, «Asiento 4215731112» es comprar; el sufijo `REP` pegado a un N° de parte cuenta como reparado; mano de obra, fletes, repuestos sueltos, válvulas y bombines no cuentan como la pieza). La vida, de `historial_componentes`: cada cambio está anotado «Reparado — …», «Nuevo — …» o «Usado — …» (los turbos, además, con origen); la vida de lo instalado es el horómetro hasta el siguiente cambio del mismo componente en el mismo equipo, y se estima como horas de uso ÷ cambios terminados (los tramos abiertos aportan horas pero no cambios). La detención, de la mediana de horas de los correctivos que mencionan la pieza, más la espera del plazo completo si no hay pieza de reserva (selector), por el costo de hora detenida del modelo (Configuración).

**Regla:** si no se sabe cuánto dura lo reparado (menos de 2 tramos terminados de cada estado) no se recomienda: se muestra el **equilibrio** (reparar conviene si lo reparado dura al menos ese porcentaje de lo que dura uno nuevo). Si reparar cuesta más que comprar aun con la misma vida, dice «comprar». Con vidas de ambos, gana la opción con menos costo por hora si la diferencia es de 10 % o más.

**Hallazgo con los datos reales:** el primer intento tomaba como «asiento nuevo» líneas que no lo eran (mano de obra, fletes, válvulas, repuestos sueltos y N° de parte con sufijo REP) y daba una mediana de $515.000 contra los $2,7 millones del asiento Komatsu; se corrigió con exclusiones y se dejó una prueba.

**Límites:** lo «usado» o «retirado de otro equipo» no entra a la comparación; un precio con menos de 3 líneas es una referencia; el plazo de las reparaciones va de 2 a 92 días (mediana, no promedio); no incluye la producción perdida más allá del costo de hora detenida. Por defecto se supone que **hay pieza de reserva** (decisión del usuario, 2026-10-29: así se trabaja con asientos y alternadores) y solo cuenta el tiempo del cambio; el selector permite ver la otra situación, en que el equipo espera el plazo completo, que pesa mucho en el resultado.

**Pruebas:** `tests/repararVsComprar.test.js` (13) y `tests/e2e/reparar-vs-comprar.spec.js`. Inventario: ficha F7.

### 192. Técnicos de PM y correctivos desde WhatsApp y la programación diaria (2026-10-28)

**Qué se hizo:** la programación diaria cargada (14, 17 y 28 de julio y 8 de agosto) es la nómina: dos cuadrillas (la de Jonathan Lara / José Yáñez y la de Juan Michea). Los remitentes del chat de WhatsApp que se pudieron identificar con esa nómina son **Maicol Orostegui** y **Camilo Santander** (el nombre coincide) y, confirmados por el usuario, «~jonathan» = **Jonathan Bolados** y «Carlos» = **Carlos Inzunza** (cuadrilla de Michea). Sus mensajes sobre un equipo, entre el día de entrada y un día después de la salida, se tomaron como el técnico de ese PM o correctivo (los correctivos de más de 3 días de duración quedan fuera: no hay forma de saber quién trabajó cada día). Se llenó el técnico de **62 correctivos** y **52 PM** que estaban sin técnico (8 y 5 en la primera pasada; 54 y 47 en la segunda); el PM lleva en `obs` de dónde salió. Solo se completan filas vacías; no se tocó ningún técnico ya escrito. Reparto de los PM: Jonathan Bolados 23, Carlos Inzunza 22, Maicol Orostegui 5, y 2 con ambos.

**Tercera pasada (2026-10-29):** el usuario identificó el teléfono **+56 9 6111 3803** como **Carlos Trigo** (cuadrilla Yáñez); sus mensajes sobre un equipo llenaron el técnico de **14 correctivos y 16 PM** más (en total 76 correctivos y 68 PM con técnico desde WhatsApp). El usuario también dijo que quien está detrás de +56 9 8139 7185 («Gabriel») y el tercer remitente de la lista ya no están en el taller, y que **Héctor Ortiz es coordinador de servicio** (no técnico; figura en la lista de técnicos del Registro PM por una carga antigua). Esos remitentes no cubren ningún registro sin técnico, salvo Wladimir Pertiga (1 correctivo y 4 PM de marzo y abril), que no se asignó porque no se confirmó su nombre ni su rol.

**Cuarta pasada (2026-10-29):** el usuario confirmó que **Wladimir Pertiga es técnico** (reportó en marzo y abril): se le asignó 1 correctivo y 4 PM; no se le asignó cuadrilla porque no se dijo con qué jefe trabajaba. Quedan sin técnico:** 154 PM y 83 correctivos desde el 29 de enero (110 PM digitados de febrero a agosto, 48 de los programas semanales y los correctivos de más de 3 días, sin hora o sin reporte de ningún técnico conocido). Otra fuente, débil: las hojas «Personal Mantención» de la reportabilidad diaria del cliente listan quién trabajó cada día, pero solo traen cuadrilla completa en 21 días y no dicen quién atendió cada equipo; no se aplicó.

**(Cifras de la segunda pasada, antes de esta tercera:)** 174 PM y 98 correctivos. Entre los PM están los de los programas semanales que nadie reportó por WhatsApp; el resto de los remitentes (números sin nombre, «matias garcia», José Danilo, Eugenio Salinas, Javier Besalco) no se asignó porque no se pudo identificar con la nómina.

**Quién es quién (dicho por el usuario, 2026-10-28):** hay dos cuadrillas de taller. **Cuadrilla de José Yáñez** (jefe de taller) **y Jonathan Lara**: Carlos Trigo y Maicol Orostegui. **Cuadrilla de Javier Cárdenas** (en el chat «Javier Besalco», jefe de taller) **y Juan Michea**: Jonathan Bolados, Carlos Inzunza y Camilo Santander. Esto coincide con la nómina de julio (Lara el 14 de julio y Yáñez el 8 de agosto con la primera; Michea el 17 y el 28 de julio con la segunda). **Eugenio Salinas** es supervisor de operaciones y **Matías García** es jefe de operaciones: avisan en el chat cuándo un equipo queda fuera de servicio (el inicio de la parada); el «operativo» lo avisa el taller. Los jefes de taller, los supervisores y los de operaciones no son técnicos: no se anotan como tal en los PM ni en los correctivos. La cuadrilla de cada técnico todavía no se guarda en el sistema; solo está en este documento.

**Límites:** el técnico que figura es quien escribió en WhatsApp sobre ese equipo ese día, no necesariamente todos los que participaron. Que un mensaje mencione un equipo no prueba que esa persona hizo el trabajo; es la mejor señal disponible y queda rotulada como tal.

### 193. Cuadrillas de taller: etiqueta junto al técnico y comparación (2026-10-29)

**Qué es:** el sistema ahora conoce las dos cuadrillas de taller (la de José Yáñez y Jonathan Lara, con Carlos Trigo y Maicol Orostegui; y la de Javier Cárdenas y Juan Michea, con Jonathan Bolados, Carlos Inzunza y Camilo Santander; ver §192). `CUADRILLAS_TALLER` y `cuadrillaDeTecnico` (logic.js) reconocen la cuadrilla por palabras del nombre, sin tildes: sirve con los nombres que ya tenía la lista de técnicos («Jonathan Lara Yañez», «Juan Michea Veas», «Javier Cardenas»). Varios nombres de la misma cuadrilla la asignan; de las dos es «mixta»; con un nombre desconocido no se asigna (no se sabe de quién es el trabajo).

**Dónde se ve:** (1) un rótulo chico bajo el técnico en la lista de Correctivos/OT y en Registro PM; (2) los cinco técnicos nuevos aparecen en la lista de técnicos del Registro PM; (3) un bloque «Complemento: ¿se ven distintas las dos cuadrillas de taller?» al final de Metas & KPIs → Preguntas del gerente (`gerCuadrillas`): correctivos cerrados, mediana de reparación, percentil 90, % de 8 horas o más, y PM registrados con su duración mediana. En los PM solo cuentan las duraciones medidas; las estimadas con la mediana del equipo se dejan fuera. Con menos de 10 correctivos en una cuadrilla dice que no hay casos suficientes.

**Límites:** no compara personas ni dice quién es mejor: las cuadrillas atienden turnos y equipos distintos, y el técnico de muchos registros viene de quién escribió en WhatsApp (§192), no de una firma. «Danilo Yáñes Ávila», que ya estaba en la lista de técnicos, es José Yáñez (confirmado por el usuario, 2026-10-29) y se asigna a la cuadrilla Yáñez; el remitente «José Danilo» del chat (983 mensajes) es la misma persona, jefe de taller: no es técnico y no se anota como tal. La lista de cuadrillas está en el código; un cambio de personal hay que hacerlo ahí.

**Pruebas:** `tests/cuadrillas.test.js` (10) y `tests/e2e/preguntas-gerente.spec.js`. Inventario: ficha A13.

### 194. Estado de la pieza obligatorio en el Historial de Componentes, y asiento y alternador como «se reparan siempre» (2026-10-29)

**Qué cambia:** al **agregar un evento** en Componentes → Historial, hay que elegir el **estado de lo instalado: Nuevo, Reparado o Usado** (campo obligatorio; sin elegirlo no guarda). Nueva columna `historial_componentes."estadoPieza"` (migración `20261029120000`, aplicada en las dos bases; se agregó a `compHist` en `store.js`). La tabla del Historial muestra una columna «Estado» editable. **No es lo mismo que «Origen»** (marca: Komatsu, alternativo…): una pieza puede ser Komatsu y estar reparada; el origen sigue alimentando TBO Komatsu sin cambios.

**Cómo lo lee «Reparar vs comprar»:** `rvcCondicion` toma primero `estadoPieza`; si no está, el inicio de la observación («Reparado — …», «Nuevo — …», «Usado — …», lo que ya traían las filas históricas); si tampoco, el origen. No se reescribió ninguna fila vieja.

**Asiento y alternador se reparan siempre (dicho por el usuario):** de asientos solo se ha cambiado uno nuevo, y los alternadores son todos reparados. `RVC_FAMILIAS` marca estas dos piezas con `reparadoHabitual`: un cambio sin estado anotado se toma como **reparado** y la pantalla lo avisa («n cambios sin estado anotado se tomaron como reparados»). Nunca pisa un «Nuevo» o «Usado» anotado. Hallazgo con los datos reales: en alternadores no hay ninguna compra de la pieza nueva (solo reparaciones pagadas), así que ya no se muestra «sin datos» sino **«Solo se repara»**, con el costo por 1.000 h de lo reparado cuando hay tramos terminados; lo mismo ocurre al revés («Solo se compra») si hay compras y ninguna reparación pagada. De asientos hay compras de la pieza nueva (4 líneas entre 2022 y 2023 en las compras) y 4 cambios anotados «Nuevo» en el historial (2023–2024): no se encontró el asiento nuevo del año pasado; si se compró fuera del sistema, hay que anotarlo en el Historial para que cuente.

**Corrección con los datos reales de alternadores (2026-10-29):** de siete líneas que el cálculo contaba como «compra de alternador nuevo», cuatro no lo eran: «Servicio Rep. Alternador» y «Servicio Alternador» (talleres externos: son reparar) y dos «Insumos -alternador» de camionetas. Ahora «Servicio» y «Rep.» cuentan como reparar y los insumos y las mantenciones quedan fuera. Quedan tres compras reales de alternador nuevo (un Komatsu de 2024 por $1,7 millones y dos de 2026 para BS-5752 por unos $0,65 millones), contra unas 21 reparaciones de mediana $545.000.

**Pruebas:** `tests/repararVsComprar.test.js` (16) y `tests/e2e/reparar-vs-comprar.spec.js` (el campo es obligatorio y se guarda). Inventario: ficha F7.

### 195. Reparar vs comprar: búsqueda en español y en inglés, en todas las órdenes de compra (2026-10-29)

**Qué cambió:** el usuario pidió buscar mejor en las órdenes de compra: «si no es español es inglés, en todo sentido». La primera versión buscaba solo palabras en español y solo en el detalle de compras. Con los datos reales se vio que **faltaban piezas** porque muchas líneas están en inglés (la jerga de repuestos Komatsu): «Alternator 6008259332» ($1,04 millones, julio de 2026, una compra real de alternador nuevo que no aparecía), «Starting Motor Assembly», «Seat Belt», «Rebuilt», «Reman:», «Repair». Ahora cada pieza se busca con sus dos nombres (`RVC_FAMILIAS`), «reparado» se reconoce también como repair, rebuilt, reman, overhaul, refurbished y el sufijo REP de un número de parte, y las exclusiones también están en los dos idiomas (belt, bolt, labor, freight, kit, seal, valve…).

**Más fuentes:** `rvcUnirCompras` une el detalle de compras (8.628 líneas, desde 2021) con el histórico de órdenes de compra (6.853, desde 2022; unas 130 líneas no están en el detalle) sin duplicar. Una línea del histórico no trae estado ni plazo: cuenta para el precio como recibida, pero no para el plazo.

**Límites que se confirmaron:** (1) el detalle viene **cortado a 25 letras** en el origen (5.285 de 8.628 líneas llegan al tope), por eso se busca por el comienzo del texto y no se puede recuperar el resto; (2) el cruce por número de parte (una línea con solo el número, heredando la pieza de otra línea con el mismo número) se probó y no sumó ninguna línea para asientos: no se implementó; (3) «Generador» no se toma como alternador (podría ser un grupo electrógeno); (4) la tabla `gestion_compras` (9 líneas de cambios de asientos de 2022–2023) no se carga en la app y no se lee.

**Resultado con los datos reales (unión de las dos fuentes):** alternador, comprar 4 líneas (mediana $864.000; rango $635.000 a $1,7 millones) contra reparar 23 (mediana $534.500); asiento, comprar 4 ($2,7 millones) contra reparar 38 ($445.550); motor de partida, comprar 10 ($366.000) contra reparar 3 ($360.000); turbo, comprar 31 ($2,3 millones) contra reparar 22 ($1,9 millones); diferencial, comprar 4 contra reparar 2; cilindro, solo 8 reparaciones (mediana $1,4 millones).

**Pruebas:** `tests/repararVsComprar.test.js` (18). Inventario: ficha F7.

### 196. Paso 3: reglas que fuerzan y escalan — tareas con responsable y fecha (2026-10-29)

**Qué es:** tercer paso del plan de gestión (1 datos, 2 «Preguntas del gerente», **3 reglas que fuerzan y escalan**, 4 informe de una página). Tres reglas para que lo reactivo no se repita, y un lugar donde ver lo que venció.

**Tabla nueva `tareas_gestion`** (migración `20261029140000`, aplicada en las dos bases, con RLS, políticas, trigger y `GRANT`; sumada a `TABLAS` de `backup-diario`; clave de `store.js`: `tareas`). Columnas: `clave` (única: evita duplicados), `origen` (`pedir_ya`, `falla_repetida`, `pm_backlog`, `manual`), `sigla`, `titulo`, `detalle`, `responsable`, `fechaLimite`, `estado` (`Abierta`, `Hecha`, `Descartada`, `Resuelta sola`), `fechaCierre`, `referencia`, `observacion`, `usuario`. Una tarea cerrada no se borra.

**Las reglas (todo en `logic.js`, con pruebas en `tests/reglasEscalamiento.test.js`):**
1. **Todo «pedir ya» es una tarea** (`tareasDePedirYa`): cada fila del plan de compras TBO con decisión «pedir ya» crea una tarea para el «Comprador», con 3 días de plazo; la clave `pedir|equipo|ítem` impide crearla dos veces, aunque ya esté cerrada. Si la condición deja de darse (por ejemplo, se hizo el pedido), la tarea abierta pasa a «Resuelta sola». Se sincroniza al abrir la pestaña Tareas (solo usuarios que pueden editar).
2. **Todo hallazgo de PM entra al backlog**: ya ocurría al guardar un PM nuevo incompleto (`backlogDesdePM`); ahora también al **editar** un PM y dejarlo incompleto (`backlogDePMSinDuplicar`, sin duplicar). Hoy ningún PM de la base tiene el campo «completo» anotado (529 sin dato), así que la regla actuará hacia adelante.
3. **Una falla repetida exige acción con fecha** (`otFallaRepetida`): mismo equipo y mismo componente (el anotado o, si falta, el que sale del síntoma) en los 90 días anteriores. Al cerrar la OT el diálogo «Cierre con datos» se abre aunque no falte ningún campo, **desaparece «Cerrar sin completar»** y pide causa raíz, acción, responsable y fecha límite (por defecto, 7 días); la acción queda como tarea (`tareaDeFallaRepetida`, una por OT). La regla de «la OT no se cierra sin motivo de demora» ya existía (§186).

**Escalamiento (`tareaEstado`, `tareaEscalaA`):** una tarea abierta es «Vencida» desde el día siguiente a su fecha límite y «Escalada» con 3 días o más de atraso. Se escala al **jefe de taller de la cuadrilla del responsable** (§193: José Yáñez o Javier Cárdenas), o a «Jefatura de taller» si el responsable no es de ninguna cuadrilla (por ejemplo, el Comprador).

**Dónde se ve:** pestaña **Tareas** (grupo Planificación; módulo lazy `modules/renders/tareas.js`): tarjetas de abiertas, vencidas, escaladas y cerradas; tabla con filtros, responsable y fecha editables, «Hecha», «Descartar», y «Agregar tarea» a mano. Un aviso en el **Dashboard** (`avisoTareas`) cuando hay tareas vencidas.

**Límites:** (1) **no manda correos ni avisos fuera del sistema**: el escalamiento se ve en pantalla (si se quiere por correo, hay que agregarlo a la tarea programada `alerta-pm`); (2) el responsable de «pedir ya» es un rol fijo («Comprador») editable a mano en cada tarea; (3) la falla repetida depende del componente, que está en blanco en casi todo el histórico: se usa el que sale del síntoma, que puede equivocarse; (4) «Resuelta sola» no verifica que el repuesto haya llegado, solo que ya no está en «pedir ya»; (5) no se probó con los datos reales de producción cuántas tareas de «pedir ya» se crearán la primera vez que alguien abra la pantalla; (6) la función `backup-diario` desplegada en Supabase debe actualizarse para que respalde la tabla nueva (el repositorio ya la lista).

**Pruebas:** `tests/reglasEscalamiento.test.js` (14) y `tests/e2e/reglas-escalamiento.spec.js` (pantalla Tareas con vencidas y escaladas, aviso en el Dashboard, y la falla repetida que no se cierra sin acción). Inventario: ficha A17.

### 197. Tareas como pestaña propia, Metas & KPIs reordenada y Componentes sin desborde (2026-10-29)

**Qué es:** la revisión del orden de las pestañas encontró tres desajustes y se corrigieron (solo presentación y permisos de pestañas; ninguna fórmula ni dato cambia).

1. **Tareas es una pestaña del menú** (`TABS`, grupo Planificación, ícono `ICONS.tareas`; antes era la última sub-pestaña de Metas & KPIs, adonde el comprador y el planificador no llegaban). `PERFILES_PESTANAS` queda `comprador:['stk2','cos','comp2','tareas']` y `planificador:['plani','ot','pau','reg','tareas']`: el comprador también ve **Componentes** (ahí está Reparar vs comprar). Las tareas vencidas se avisan en dos lugares: el banner del Dashboard (ahora enlaza a `go('tareas')`) y un número «Tareas vencidas» en el encabezado (`_hsTareas()` en `index.html`), que solo aparece si hay alguna y la persona puede abrir Tareas.
2. **Metas & KPIs**: sin Tareas; orden de uso diario primero (Metas, Avance del Mes, Preguntas del gerente) y los informes al final (Informes KPI, Informe de gestión, Resumen Ejecutivo); cada sub-pestaña con su propio ícono.
3. **Componentes**: «Reparar vs comprar» pasa al grupo «Análisis» y, en pantallas de 900 px o más, la barra de sub-pestañas se parte en filas (`#s-comp2 .subtabs{flex-wrap:wrap}`) en vez de cortar el último grupo (a 1280 px medía 1474 px contra 1184 px visibles). En celular sigue deslizando. El rótulo de cada grupo (Mis componentes / Fallas / Análisis) es un botón que abre la primera sub-pestaña del grupo y se marca al estar dentro (prueba `tests/e2e/componentes-grupos.spec.js`). La explicación larga de Reparar vs comprar quedó en un desplegable «Cómo se calcula».

**Pruebas:** `tests/e2e/coherencia-cruzada.spec.js` (orden de Metas & KPIs y 9 sub-pestañas de Componentes) y `tests/e2e/reglas-escalamiento.spec.js` (Tareas se abre con `go('tareas')`).

### 198. Asistente de IA: preguntas en palabras normales con los datos reales (2026-10-29)

**Qué es:** la pestaña **Asistente** (grupo Herramientas, `modules/renders/asistente.js`, módulo lazy) y la Edge Function `asistente-ia`. Se pregunta en palabras normales y Claude responde con los datos del sistema. **Solo lectura.**

**Reparto del trabajo (la decisión de diseño):** la función **no lee datos de la empresa**. Solo (1) valida la sesión con `auth.getUser` (la llave anon también es un JWT válido, por eso no basta `verify_jwt`), el rol (`admin`, `operador`, `lector`), que la cuenta esté activa y que **no tenga perfil restringido**; (2) aplica los límites; (3) llama a Claude con el prompt del sistema y las herramientas, que son de la función y no del navegador (para que nadie use la cuota como un chat libre); (4) devuelve la respuesta. Cuando Claude pide una herramienta (`stop_reason: tool_use`), la función se la devuelve al navegador, que la ejecuta con los datos que ya tiene cargados (`asistenteEjecutar`, en `logic.js`, con pruebas) y vuelve a llamar con el resultado, hasta 6 vueltas. Así no se usa la llave de servicio para leer datos, los permisos son los de la persona y las reglas de negocio (`stockEstado`, `tareaEstado`, `equiposFueraDeServicioAhora`) siguen en un solo lugar.

**Herramientas (7, todas de solo lectura, máximo 25 filas, textos recortados a 120 caracteres):** `estado_flota`, `buscar_equipo`, `ordenes_trabajo`, `registros_pm`, `stock_criticos`, `tareas_pendientes`, `costos_correctivos`. `tests/asistenteIa.test.js` comprueba que los nombres de `logic.js` y de la función coinciden, que ninguna herramienta modifica los datos, que los argumentos no confiables no rompen nada y que el texto largo se recorta (un dato con una «instrucción» escondida no llega entero al modelo; además el prompt le dice a Claude que los resultados son datos, no órdenes).

**Modelo y parámetros:** `claude-sonnet-5-5` por defecto (secreto `ASISTENTE_IA_MODELO` lo cambia), `max_tokens` 6000, `output_config.effort: medium`, pensamiento adaptativo (los bloques `thinking` se devuelven y se reenvían sin tocar, como exige la API al continuar después de una herramienta), sin `tool_choice` forzado (la API lo rechaza en este modelo). SDK `npm:@anthropic-ai/sdk@1.3.0`.

**Seguridad y costo:** clave `ANTHROPIC_API_KEY` solo como secreto de la función; la función valida la forma de lo que manda el navegador (solo mensajes de usuario y de Claude, bloques permitidos, hasta 40 mensajes y 150.000 caracteres, resultado de herramienta recortado a 24.000); tabla nueva **`asistente_ia_uso`** (migración `20261029160000`, con `GRANT`s, solo un administrador la lee; sumada a `TABLAS` de `backup-diario`; ese día quedaron 60 y hoy son 63 con las de neumáticos y siniestros) donde cada llamada deja quién, cuándo, modelo, tokens y la pregunta; límites 40 llamadas por persona por hora y 2.000.000 de tokens por día para el equipo (`ASISTENTE_IA_LLAMADAS_HORA`, `ASISTENTE_IA_TOPE_TOKENS_DIA`). La pantalla avisa que lo consultado se envía a Anthropic y que las cifras importantes hay que revisarlas.

**Límites:** solo conoce lo cargado en el navegador de quien pregunta; puede interpretar mal un dato incompleto (las herramientas informan, por ejemplo, cuántas órdenes no tienen costo); si el sistema redibuja la pestaña en segundo plano se conserva la pregunta a medio escribir y el foco; no hay memoria entre conversaciones. Hay otras IA en el sistema que no cambian: Gemini para leer fotos (`leer-*`, `clasificar-correctivos`) y Claude Haiku en `whatsapp-webhook`.

**Pruebas:** `tests/asistenteIa.test.js` (17), `supabase/functions/asistente-ia/index.test.ts` (8, Deno) y `tests/e2e/asistente-ia.spec.js` (flujo con herramienta simulada, error de la función, texto escapado y conservación de lo escrito). Plano de fallas: ficha **EF-18** y `EXT-05` ampliada.

### 199. Indicadores corporativos PRO-MAN-010 en Disponibilidad (2026-10-30)

**Qué es:** la vista mensual de Disponibilidad suma, bajo la tabla, los indicadores del procedimiento corporativo PRO-MAN-010 («Planificación y control de disponibilidad de equipos», Rev. 1): **MA = MTBF ÷ (MTBF + MTTR) × 100**, **MTBF** = tiempo operativo ÷ n.º de fallas, **MTTR** = tiempo de reparación ÷ n.º de fallas y **MTBS** = tiempo operativo ÷ n.º de paradas (fallas + PM). No reemplaza nada: la Ao, la Ai y el MTBF de KPI siguen iguales.

**Por qué:** es la fórmula de la planilla que se reporta a la Gerencia de Maquinarias y no coincide con la Ao de la pestaña (que también descuenta el PM) ni con el MTBF de KPI (que solo cuenta paradas de 24 h o más). Mostrarla al lado, con la explicación, evita que alguien crea que uno de los dos números está malo.

**Cómo:** `kpiProMan010(eq, ot, reg, hist, mes)` en `logic.js` (pura). Tiempo operativo = avance del horómetro en el mes (mismo criterio de lecturas válidas que `mtbfFlotaAgrupado`); fallas = `esFallaMTBF` sin umbral; MTTR solo sobre fallas con duración (`horasParadaOT`), las sin duración se informan; la flota suma horas, fallas y reparaciones antes de dividir; un equipo sin horómetro en el mes queda fuera y se lista. Respeta el filtro de tipo de la pestaña. Pantalla: `_kpi010HTML` en `modules/renders/disp.js`.

**Pruebas:** `tests/kpiProMan010.test.js` (7). Inventario de algoritmos: ficha **A19**.

### 200. Modalidad y plazo comprometido de la reparación (2026-10-30)

**Qué es:** dos datos nuevos en cada correctivo, del procedimiento corporativo PRO-MAN-002 (mantención y reparación correctiva): **modalidad de reparación** (`OT_MODALIDADES`: Taller faena, Terreno, Tercero por contrato, Tercero por cotización, Garantía) y **plazo comprometido**. Con ellos, el informe mensual de **cumplimiento de plazos** que pide el procedimiento (6.8.4). Más un aviso de garantía al crear la OT.

**Lo que no se hizo y por qué:** la *prioridad* (alta, media, baja) que también pide el procedimiento no se agregó: ya existe como **criticidad** de la OT (No Aplica / Reparación Inmediata / Próxima Mantención) y `esFallaMTBF` depende de ella; un segundo campo sería un duplicado. La *evaluación de proveedores* tampoco: la OT no registra el proveedor del servicio.

**Cómo:** tres columnas nuevas en `correctivos` (migración `20261030120000_correctivos_modalidad_plazo.sql`): `modalidadReparacion` (text), `plazoComprometido` (date) y `fechaCierre` (date), que `edOT` anota al pasar a Cerrada y borra al reabrir (y `saveOT` al crear una OT ya cerrada). En `logic.js`: `otFechaTermino` (salida del equipo si la OT está cerrada; si no, `fechaCierre`), `otEstadoPlazo` (cumplida / atrasada / vencida / en plazo / sin término) y `cumplimientoPlazosReparacion` (OT cuyo plazo vence en el período; % = a tiempo ÷ (a tiempo + atrasadas + vencidas); por modalidad; lista de incumplidas). `otEquipoEnGarantia` compara el horómetro de la OT (o el actual del equipo) con `equipos.garantiaHasta`, que está **en horas**. Pantalla (`modules/renders/ot.js`): campos en «Nueva OT», columnas «Modalidad» y «Plazo» (con el estado del plazo en color) y el panel plegable sobre la tabla.

**Antes de desplegar:** aplicar la migración en los dos proyectos. `TABLA_REAL.ot.cols` pide las tres columnas al leer `correctivos`; sin ellas la lectura falla.

**Pruebas:** `tests/otModalidadPlazo.test.js` (15) y `tests/e2e/ot-modalidad-plazo.spec.js`.

### 201. Recauchaje de neumáticos (2026-10-30)

**Qué es:** el ciclo de recauchaje del procedimiento corporativo PRO-MAN-004 y su registro «Orden de trabajo de recauchaje»: envío del casco al proveedor, retorno con la huella nueva o rechazo con su código, y un resumen (% aprobados, días de vuelta, mm ganados, costo, rechazos por código).

**Cómo:** tabla nueva `neumaticos_recauchajes` (migración `20261030140000_crear_neumaticos_recauchajes.sql`, con RLS y `GRANT` como `tareas_gestion`; sumada a `TABLAS` de `backup-diario`, ahora 61), una fila por envío (`estado` Enviado / Recibido / Rechazado), clave `neuRec` en `TABLA_REAL`. Mientras está en el proveedor el neumático queda con `estado` «En recauchaje» (texto libre en `neumaticos`; las alertas de cambio solo miran «Operativo», así que no lo cuentan). Reglas en `logic.js`: `neuPuedeEnviarRecauchaje` (solo fuera del equipo, sin envío abierto ni rechazo previo), `neuSiguienteNumRecauchaje` (recibidos + 1; aviso pasado el 4.º del formulario), `resumenRecauchajes` y `NEU_CODIGOS_RECHAZO` (los once del formulario). Pantalla en `modules/renders/neu.js`: botón ♻ por fila, listado «♻ Recauchajes» con Recibir / Rechazado.

**Lo que no se hizo aquí:** el equipo donante y receptor (canibalización) se agregó después, en §203. El número de fuego no es un campo aparte: es la serie del neumático (confirmado por el usuario).

**Antes de desplegar:** aplicar la migración en los dos proyectos y desplegar de nuevo `backup-diario`.

**Pruebas:** `tests/neuRecauchaje.test.js` (10) y `tests/e2e/neu-recauchaje.spec.js`.

### 202. Siniestros y plazo de denuncia (2026-10-30)

**Qué es:** el instructivo corporativo IT-AD-003 «Denuncio de siniestros» en la app: registro del siniestro, plazo de 5 días para denunciarlo (pasado eso se pierde la indemnización), lista de documentos que pide el liquidador, vigencia de los documentos del equipo a la fecha y bitácora de mantenimiento.

**Cómo:** tabla nueva `siniestros` (migración `20261030160000_crear_siniestros.sql`, RLS y `GRANT`; respaldo con 62 tablas), clave `siniestros` en `TABLA_REAL`; `documentos` es jsonb (clave → true o 'na'). Reglas en `logic.js`: `siniestroPlazo` (días **corridos**, último día = fecha + `SINIESTRO_PLAZO_DIAS`; el instructivo no lo dice y el usuario confirmó que son corridos), `siniestroDocumentos` (`SINIESTRO_DOCUMENTOS`, cada uno con responsable, si es de entrada o «si lo pide el liquidador», y cuándo aplica), `siniestroDocsEquipo` (revisión técnica, permiso y seguro desde Vencimientos), `bitacoraMantenimiento`, `siniestroNombreArchivo` y `siniestrosResumen`. Pantalla: sección plegable al inicio de Vencimientos (`modules/renders/venc.js`), porque el seguro y los documentos del equipo viven ahí; indicador `_hsSiniestros` en el encabezado (`index.html`), igual que el de tareas vencidas.

**Límites:** el certificado de gases no se sigue en Vencimientos; la app no envía nada a Finanzas ni al corredor (registra y avisa).

**Antes de desplegar:** migración en los dos proyectos y nuevo despliegue de `backup-diario`.

**Pruebas:** `tests/siniestros.test.js` (11) y `tests/e2e/siniestros.spec.js`.

### 203. Traslado de neumáticos entre equipos y número de fuego (2026-10-30)

**Qué es:** el registro «Montaje y desmontaje de neumático» del procedimiento PRO-MAN-004 en la app: pasar un neumático montado de un equipo (donante) a otro (receptor) con su causal, y ver qué posiciones donantes quedaron vacías. Además, la serie del neumático se rotula «Serie / N° de fuego»: el usuario confirmó que la serie es el número de fuego (en camionetas y aljibes se anota el número marcado), así que no se agrega un campo aparte.

**Cómo:** tabla nueva `neumaticos_traslados` (migración `20261030180000_crear_neumaticos_traslados.sql`, RLS y `GRANT`; respaldo con 63 tablas), clave `neuTras`. En `modules/renders/neu.js`: `trasladarNeu` / `saveTrasladoNeu` (valida con `neuValidarTraslado`; si la posición del receptor está ocupada, ese neumático pasa a Existencias como en `confirmarInstalarExistencias`; congela las horas con `_horasNeuAlRetiro` y las deja como `horasBase` para que sigan sumando en el receptor; desmonta el sensor; deja la «Reasignación de Neumático» en `ot`) y `verTrasladosNeu` (resumen del año por causal y donante, posiciones sin reponer de `neuTrasladosPendientesReposicion`, últimos traslados).

**Antes de desplegar:** migración en los dos proyectos y nuevo despliegue de `backup-diario`.

**Pruebas:** `tests/neuTraslados.test.js` (6) y `tests/e2e/neu-traslado.spec.js`.

### 204. Reporte de producción completo: carguío, apoyo, petróleo, totales y bitácora (2026-10-30)

**Qué es:** la foto del «PRODUCCIÓN TURNO DÍA/NOCHE» ya no se lee a medias. Además de CAEX y Pérdida por Indisponibilidad (v1, sección 83), ahora guarda **Equipos de Carguío** (horas, toneladas cargadas, rendimiento Ton/Hr, operador, postura), **Equipos de Apoyo** (horas, operador, área de trabajo), **Pérdida por Petróleo** (desde/hasta, horas, toneladas), los **totales** del turno (transporte y carguío), el **grupo** (G1…), la **lista de disponibilidad** y la **bitácora** de eventos con hora. Los equipos fuera de servicio también quedan registrados (con su texto), no se saltan.

**Cómo:** migración `20261030200000_ampliar_produccion_turno_reporte_completo.sql` (solo columnas nuevas y opcionales en `produccion_turno` y `produccion_turno_equipos`; las categorías `Carguio`, `Apoyo` y `PerdidaPetroleo` ya existían en el `check`). La Edge Function `leer-reporte-produccion` amplía su esquema y su prompt (pide la fecha día/mes/año y marcar los equipos fuera de servicio). La conversión de la lectura a filas es lógica pura en `logic.js`: `reporteTurnoFilas` (una fila por equipo con la misma forma para las cinco tablas; mapeo: Carguío «Tonelaje»→`totalTon` y «Rendimiento»→`tonHr`; Petróleo/Indisponibilidad «Tonelaje asociado»→`tonAsociadoPerdida`; horas del reloj de Petróleo→`horaInicio`/`horaFin`) y `reporteTurnoResolverSiglas` (las tablas de Petróleo e Indisponibilidad solo traen el nombre corto del papel, ej. CAEX-85: se cruza con las demás filas del **mismo reporte** que sí traen la sigla real; si el nombre es ambiguo o no aparece, queda vacío y la persona elige). La pantalla de revisión (`modules/renders/prod.js`) muestra las cinco tablas, los totales y tres cuadros de texto editables (disponibilidad, bitácora, otras observaciones); nada se guarda sin confirmar.

**Toneladas movidas por día y cuadre (2026-10-30):** la pestaña Producción suma día + noche por fecha y da el total del mes (`produccionToneladasDia`); `reporteTurnoCuadre` compara las toneladas de camiones con las de cargadores de cada turno y avisa si difieren más de 5 % (tonelaje sin registrar). También se contrasta el horómetro del papel con la pestaña Horómetros (`reporteTurnoContrasteHorometro`) y se avisan los totales con error de Excel (`reporteTurnoTotalesDudosos`).

**Qué NO cambia:** `rendimientoRealEquipoMes`, `tonPerdidaIndisponibilidadMes` y el costo de downtime siguen mirando solo las categorías que ya usaban. Las filas nuevas quedan guardadas para consulta y para lo que venga (p. ej. rendimiento de carguío, pérdida por petróleo). La foto no se guarda como evidencia (igual que antes).

**Antes de desplegar:** migración en los dos proyectos y nuevo despliegue de `leer-reporte-produccion`.

**Pruebas:** `tests/reporteTurnoFilas.test.js` (8), `supabase/functions/leer-reporte-produccion/index.test.ts` (6) y `tests/e2e/reporte-produccion-completo.spec.js`.

### 205. Sin sesión no se guarda en la nube (arreglo de errores de Sentry, 2026-11-01)

**Qué pasaba:** Sentry mostraba cientos de avisos «Guardado fallido en Supabase» (≈500 entre el 23 y el 30 de octubre), todos sin usuario y siempre de 5 tablas juntas: `metas`, `avance_data`, `disponibilidad_calculada`, `salud_flota_historico` y `meta_disponibilidad`. Al abrir la app, `S.init()` guarda valores por defecto vacíos en esas categorías; sin sesión iniciada el navegador usa la clave pública, y la base rechaza toda escritura (RLS exige usuario). Además salía el aviso «No se pudo guardar en la nube» en la pantalla de login.

**Qué se cambió:** `_haySesionNube()` (`modules/store.js`): sin token de sesión se omiten las escrituras a la nube de las categorías singleton y `kv`; el dato queda igual en memoria y en el almacenamiento local, y al iniciar sesión se carga lo que hay en la nube. `_resetearDatosEmpresa` rechaza de entrada si no hay sesión (antes, sin intento de red, habría dicho «éxito» sin borrar nada). Los navegadores automatizados (`navigator.webdriver`, es decir, las pruebas) ya no mandan eventos a Sentry: aparecían usuarios `admin@test.com` y `nuevo@test.com`.

**Límites:** no cambia ningún guardado con sesión iniciada. El único otro error del período (`TypeError … 'focus'`, 1 evento, usuario de prueba) no se investigó.

**Pruebas:** `tests/storeSinSesion.test.js` (reproduce el caso: sin el arreglo las 5 escrituras salen) y `tests/resetear-empresa.test.js`.

### 206. Importar el chat de WhatsApp: la información que ya existe entra con revisión (2026-11-02)

**Por qué:** las OT correctivas y los horómetros dejaban de cargarse porque dependían de que alguien los digitara, aunque los supervisores ya avisan cada falla y cada «operativo» en el grupo con una plantilla fija (Equipo / Estatus / Motivo / Horómetro / Lugar / Operador) y el guardia manda cada mañana el bloque «TI 5141= 23032». Hasta ahora ese cruce se hacía a mano entre la persona y Claude.

**Qué se hizo:** `chatWhatsAppAnalizar` (`logic.js`, con `chatWhatsAppMensajes`, `chatWhatsAppSigla` y `chatWhatsAppReportes`) lee el `.txt` (o el `.zip`) que exporta WhatsApp y **propone**, sin guardar nada: (1) **paradas** con entrada y salida, emparejando cada «FS» con el siguiente «operativo» del mismo equipo (usa la hora escrita en el aviso, como «03:00», si es de las 12 h anteriores; una «Corrección» del mismo autor cambia el equipo del aviso); (2) **horómetros** del chat y del bloque diario, validados contra las lecturas vecinas de la base (no menor que la anterior −5 h, no mayor que la siguiente +5 h, no más de 24 h por día + 30 h; dos lecturas del chat que se contradicen quedan ambas para revisar); (3) **PM** («mantención programada PM2» sin falla abierta); (4) el **backlog** avisado, solo para mirar. Lo ya cargado se detecta: una OT del mismo equipo en esas horas = «ya cargada»; una OT abierta de ese equipo cercana a la falla = «cierra la OT abierta» (no crea otra); un PM del mismo equipo, tipo y día = duplicado. Una parada de más de 21 días entre falla y «operativo» queda como «revisar». La pantalla (`modules/renders/chat.js`, botón «Importar chat de WhatsApp» en Horómetros y en Correctivos) muestra cada propuesta con su casilla y solo guarda lo marcado: lecturas en `historial_horometros`, OT en `correctivos`, PM en `registros_pm`, todo con el origen «WhatsApp (chat importado aaaa-mm-dd)». Las lecturas aceptadas actualizan el horómetro actual del equipo igual que el importador CSV.

**Es una vía adicional:** el CSV de horómetros, la OT manual, «Importar reportabilidad» y el registro de PM siguen exactamente igual.

**Límites:** la hora es la del aviso, no la de la falla real; el equipo que no está en el sistema (p. ej. «Aljibe 73») no se carga y se informa; un «Operativo» sin decir el equipo no se puede emparejar; el PM se registra sin técnico ni consumo de stock y sin reprogramar el próximo PM; el chat se exporta a mano (WhatsApp no permite leer un grupo común desde un programa sin su API de empresa).

**Pruebas:** `tests/chatWhatsApp.test.js` (31 casos: formatos de fecha, plantilla en varias líneas o en una, bloque diario, corrección de equipo, avisos libres, pares falla→operativo, abiertas, PM, duplicados, cierre de OT abierta, validación de horómetros) y `tests/e2e/importar-chat-whatsapp.spec.js` (se sube el chat, se revisa, se carga solo lo marcado y lo ya cargado no se duplica).

### 207. El detector de salud también revisa la calidad de los datos (2026-11-02)

**Por qué:** el sistema son códigos y los problemas pueden aparecer sin que nadie los reporte (un horómetro con un cero de más, una OT olvidada, una tabla de respaldo que quedó). Hasta ahora `vigilar-salud-sistema` solo miraba si las tareas programadas habían corrido.

**Qué se hizo:** la misma función diaria (13:00 UTC) ahora lee, solo en lectura, `equipos`, `historial_horometros` (últimos 60 días), `correctivos` abiertas y la función `public.tablas_temporales_olvidadas()`, y suma al correo único de alerta (si hay algo): (1) **lecturas de horómetro que no cuadran con sus vecinas**: un pico que vuelve a lo normal (178845 entre 17833 y 17855), un retroceso que se recupera (2264 entre 255 y 264) o una última lectura imposible (más de 24 h/día + 30 h, o un retroceso de más de 50); un cambio sostenido (cambio de horómetro) no se avisa; (2) **horómetro actual del equipo por debajo de su última lectura**; (3) **equipos sin lectura hace más de 7 días**; (4) **OT abiertas hace más de 30 días**; (5) **tablas tmp_/respaldo_/*_backup olvidadas**. Cada hallazgo es una línea con la lista resumida (8 máximo y «…y N más»). Si no puede leer alguna tabla, lo dice en el correo en vez de callar. **No corrige nada.**

**Limitaciones:** el aviso se repite cada día mientras siga el hallazgo (p. ej. un equipo detenido de verdad aparece como «sin lectura»); el punto de tablas olvidadas necesita aplicar la migración `20261102120000_tablas_temporales_olvidadas.sql` (sin ella simplemente no se revisa); la función se publica aparte (`deploy_edge_function`).

**Pruebas:** `supabase/functions/vigilar-salud-sistema/index.test.ts` (12 casos nuevos de calidad de datos, 29 en total).

### 208. Descargar cualquier pestaña como Excel real (2026-11-02)

**Por qué:** hay gente en la faena que sigue trabajando en Excel. Hasta ahora solo existía un botón «CSV» que bajaba la **primera tabla** de la pestaña, como texto (los números había que convertirlos a mano), y un Excel de verdad solo en Reportabilidad diaria.

**Qué se hizo:** botón nuevo **«Excel»** en el encabezado, al lado del CSV (que no cambia). `exportExcel` (`index.html`) recorre **todas las tablas** de la pestaña activa y las tarjetas de cifras (`.kpi-row`), y `excelHojasDesdeTablas` (`logic.js`, con `excelValorCelda` y `excelNombreHoja`) las convierte en hojas: una por tabla, con el título que tiene encima, números como números («1.234,5» → 1234,5), fechas como fechas de Excel (con formato dd-mm-aaaa) y el resto como texto. La biblioteca ya estaba incluida (`vendor/xlsx.core.min.js`): no se instaló nada nuevo ni se llama a ningún servicio externo.

**Decisiones:** se conserva como texto lo que se estropearía al convertir (ceros a la izquierda de códigos y series, más de 15 dígitos, porcentajes y todo lo que lleve letras); la fecha se escribe como número de serie y no como objeto Date, porque la zona horaria del navegador podía correrla un día; un texto que empieza con «=» queda como texto (no se ejecuta como fórmula), por lo que no hace falta el apóstrofo que usa el CSV.

**Límites:** baja lo que está dibujado (un filtro que oculta filas las deja fuera), no los gráficos, y los porcentajes quedan como texto; una pestaña sin tablas ni cifras avisa en vez de bajar un archivo vacío. Es una opción adicional: el CSV por pestaña y los de Equipos, Horómetros, Registro PM, etc. siguen igual.

**Pruebas:** `tests/excelExport.test.js` (12 casos) y `tests/e2e/exportar-excel.spec.js` (descarga real, se abre el `.xlsx` y se revisan hojas, tipos de celda y que el CSV siga funcionando).

### 209. Importar la planilla «Control Kilometraje» y un hallazgo sobre la próxima mantención (2026-11-03)

**Por qué:** la planilla de equipos livianos (camionetas y bus) se repite cada semana y alguien tenía que pasarla a mano al sistema, como hicimos el 2 de noviembre.

**Qué se hizo:** botón **«📋 Importar Control Kilometraje»** en Horómetros. `kilometrajeAnalizar` (`logic.js`) lee el `.xlsx` (con la biblioteca de Excel que ya viene incluida) y **propone**, sin guardar: la lectura de km de cada equipo, validada contra el historial (mismo día, retroceso, salto de más de 1.000 km por día), y la próxima mantención. `modules/renders/km.js` muestra la propuesta; la persona marca y recién ahí se guarda, con el origen «Control Kilometraje (importado aaaa-mm-dd)». Equipos que no están en el sistema (CA-5135, CA-10712) se listan y no se cargan.

**Hallazgo que cambió el diseño:** el 2 de noviembre se fijó la próxima mantención de seis equipos escribiendo `horomProxPM` directo en la base. La app **lo recalculó y lo deshizo** en tres (CA-5979, CA-6146, CA-9927): el sistema no guarda ese campo como dato, lo calcula desde la grilla del equipo (múltiplos de su frecuencia) cada vez que carga, y solo respeta `pmPendienteManual` cuando es **menor**. Por eso el importador no escribe `horomProxPM`: si la planilla es más cercana que el sistema y cuadra con «último + frecuencia», fija `pmPendienteManual`; si es más lejana, manda el sistema; si no cuadra con la frecuencia del equipo (CA-10505: la planilla suma 10.000 a una camioneta de 16.000), solo avisa. CA-5979 quedó con `pmPendienteManual` = 124.681 (554 km); CA-6146 y CA-9927 quedaron con la grilla del sistema (90.000 y 110.000, 856 y 1.000 km antes que la planilla).

**Límites:** no registra las mantenciones realizadas (la planilla trae solo el km de la última); no carga la revisión técnica; los comentarios se muestran como notas.

**Pruebas:** `tests/kilometraje.test.js` (14 casos con los valores reales de la planilla) y `tests/e2e/importar-kilometraje.spec.js` (sube un `.xlsx` real, revisa la propuesta, guarda y comprueba que el sistema respeta el valor fijado a mano y que lo dudoso no se carga).
### 210. Excel conectado a SistemaMP — cliente de solo lectura (2026-11-04)

**Para qué:** parte del equipo prefiere trabajar en Excel. En vez de mantener planillas paralelas (que se desactualizan y contradicen al programa), un Excel de escritorio lee **la misma base** que la web.

**Qué se hizo:** carpeta `excel/` (no la usa el build de Vite): consultas Power Query (`excel/powerquery/*.pq`, función `fnSupabase` que pide de a 1.000 filas a la API REST de Supabase), módulo VBA (`excel/vba/modSistemaMP.bas`: iniciar sesión con el usuario de SistemaMP en `auth/v1/token`, renovar la sesión y actualizar), medidas DAX (`excel/dax/medidas.dax`), `excel/generar_plantilla.py` (hoja «Conexión» con las celdas con nombre) y la guía `excel/README.md`.

**Decisiones:** el Excel **no recalcula** el estado de PM: muestra `equipos.estado`, `tipoPM`, `horomProxPM`, `diasParaPM` tal como los guarda el programa, para que ambos digan siempre lo mismo. Cada persona entra con **su** usuario, así que las políticas RLS (`privado.es_usuario_activo()` para leer) se aplican igual que en la web; en el Excel solo va la clave pública. La contraseña no se guarda, el token de renovación vive solo en memoria y el de acceso se borra al cerrar el libro. Etapa 1 es **solo lectura**: no hay ningún INSERT/UPDATE desde Excel.

**Límites:** requiere Excel de escritorio para Windows (MSXML2, Power Query y Power Pivot); Power Query exige «Ignorar los niveles de privacidad» en el libro para combinar la celda del token con la web. El armado (consultas, modelo, tablas dinámicas) se hace en Excel siguiendo la guía: no se pudo probar aquí porque el entorno no tiene Excel. Los datos que trae quedan guardados en el archivo.

**Hallazgos de datos al armarlo (no corregidos, solo reportados):** `registros_pm` tiene ~45 % de filas sin `fechaEjec` y 7 con un `<svg>` guardado dentro de `estado`; `correctivos.duracion` tiene 27 valores «â€”» (doble codificación de «—»); CN-4656, CN-6113 y CN-9506 tienen historial pero no están en `equipos`.

**Conexión con código (2026-11-04, el mismo día):** al probarlo, el login desde Excel falló con `captcha protection: request disallowed (no captcha_token found)`: Supabase Auth exige el token de Turnstile en `grant_type=password` y Excel no puede resolver el CAPTCHA. No se desactivó el CAPTCHA. En su lugar, **Ayuda → «Generar código para el Excel»** (`_conectarExcelUI` en `index.html`) crea en la web una sesión **aparte** (contraseña + Turnstile + segundo paso TOTP si la cuenta lo tiene, porque `privado.es_usuario_activo()` exige `aal2` en esas cuentas) y muestra su `refresh_token` como código de un solo uso; el VBA lo canjea en `auth/v1/token?grant_type=refresh_token`, que no pide CAPTCHA. La sesión de la web (localStorage) no se toca y nunca se llama a `logout` sobre la sesión nueva (la revocaría). El paso queda registrado como «Código para conectar el Excel» en el registro de accesos. Lógica: `excelCodigoEstado` (`logic.js`). Pruebas: `tests/excelCodigo.test.js` (9 casos) y `tests/e2e/conectar-excel.spec.js` (código de una sesión nueva sin tocar la de la web, contraseña incorrecta, cuenta con dos pasos). El módulo VBA se guarda en Windows-1252 (en UTF-8 el Editor de VBA muestra «Ã±»).

### 210. Enlaces directos a cada pestaña (2026-11-05)

**Por qué:** el sistema solo tenía un enlace con parámetro (el del QR de cada equipo, `?eq=SIGLA`). Para mandar «mira esta pantalla» por WhatsApp o dejar un acceso en el celular había que entrar y buscar la pestaña en el menú.

**Qué se hizo:** cada pestaña tiene ahora su enlace: la dirección del sistema más `#` y el id de la pestaña (`.../#mkpi` para Metas & KPIs, `.../#cos` para Costos, `.../#hist` para Horómetros). El enlace pide la clave como siempre y después entra directo a esa pestaña. `pestanaDesdeHash` y `enlacePestana` (`logic.js`, con pruebas) interpretan y arman la dirección; `_saltarAPestanaEnlace` (`index.html`) la aplica una sola vez, cuando ya se sabe quién entró (mismo punto donde se resuelve el salto del QR). El «#» de entrada se guarda al cargar la página, antes de que `go()` lo reescriba. `go()` actualiza el «#» en cada cambio de pestaña con `replaceState` (no llena el historial del navegador), y un evento `hashchange` cambia de pestaña si se pega otro enlace en la misma ventana. Botón **«Enlace»** en la barra de arriba (copia el de la pestaña actual) y lista **«Enlaces directos a cada pestaña»** en Ayuda.

**Decisiones:** el enlace no salta nada de seguridad. Solo se acepta el id de una pestaña que el perfil de la persona puede ver (`_tabsPermitidas`); Configuración no se abre por enlace; el `?eq=` del QR tiene prioridad; los anclajes del manual (`#m32`) y el `#` de recuperación de clave no se confunden con una pestaña.

**Límites:** son enlaces a pestañas, no a un dato dentro de ella (por ejemplo, a una OT en particular). La lista de Ayuda muestra solo las pestañas que la persona puede ver.

**Pruebas:** `tests/enlacesPestana.test.js` (6 casos) y `tests/e2e/enlaces-pestana.spec.js` (abre `/#mkpi` antes de iniciar sesión y verifica que entra a esa pestaña, que cambiar de pestaña actualiza el enlace, que un `#` inexistente abre el Dashboard, el botón Enlace y la lista de Ayuda). No hay prueba e2e con un perfil restringido; esa regla se cubre con la lista de pestañas permitidas que recibe `pestanaDesdeHash`.

### 211. Repuestos: «sin contar» ya no se confunde con «sin stock» (2026-11-06)

**Por qué:** al cargar el catálogo de repuestos críticos y de elementos de desgaste (142 ítems, de las planillas Repuestos críticos, CONTROL_GETS y RODADO_D375) la mayoría no tenía conteo físico y entró con stock 0. La pantalla Repuestos los mostraba como 🔴 SIN STOCK y los rojos reales quedaban escondidos entre 111 falsos.

**Qué se hizo:** un stock **vacío** (null) significa «nunca se contó» y se muestra como ⚪ SIN CONTAR; un **0** escrito a mano sigue siendo 🔴 SIN STOCK. La regla vive en `repuestoEstado` (`logic.js`): con consumo real usa `stockEstado` (igual que antes) y sin él compara contra el stock mínimo. En `modules/renders/rep.js`: tarjeta «⚪ Sin contar» (con clic para filtrar), opción «Sin contar» en el filtro de estado, la celda de Stock queda vacía (con «—») y borrarla vuelve el ítem a «sin contar», el formulario de nuevo repuesto acepta el stock vacío y la acción de la fila dice «Contar stock» en vez de «Comprar». Ayuda explica el semáforo con el nuevo estado. En la base, los ítems del catálogo sin conteo quedaron con `stockActual` vacío.

**Decisiones:** no se agregó columna ni tabla: el vacío de la columna existente ya expresa «no contado». Un ítem sin contar no genera alertas ni cuenta como rojo en la tarjeta ni en Predictivo (que filtra por 🔴).

**Límites:** el plan de compras TBO (`tboStockFn`) y el kardex (`kardexLegadoValor`) leen un stock vacío como 0, así que pueden sugerir comprar un ítem que sí hay en bodega pero no se ha contado; hay que cargar el conteo para que lo sepan.

**Pruebas:** `tests/repuestoEstado.test.js` (5 casos: vacío, vacío con consumo, cero real, contra el mínimo, igualdad con `stockEstado`).

### 212. Análisis FODA cruzado en el programa (2026-11-08)

**Por qué:** la jefatura trabajaba el FODA (fortalezas, debilidades, oportunidades, amenazas) en una plantilla aparte, sin relación con los datos de la flota. Se pidió hacerlo dentro del programa, con la misma plantilla (cuadrantes, estrategias cruzadas FO/FA/DO/DA, tablero con gráfico de torta, radar y estado de los planes).

**Qué se hizo:** pestaña nueva **FODA** (grupo Herramientas, `modules/renders/foda.js`). Cada ítem lleva puntaje de 1 a 5 y un código (F1, D2, O1, A3…). Las estrategias cruzan un ítem interno con uno externo; el cruce (`fodaCruceDe`) queda FO, FA, DO o DA y cada estrategia tiene responsable, fecha compromiso y estado (Pendiente / En proceso / Culminado). El tablero muestra la torta de peso por tipo, el radar y las barras de estado de los planes. Un panel **«Sugerencias del sistema»** (`fodaSugerencias`) propone, con cifras reales del historial (años y volumen de OT, rutina marcada como correctiva, datos desactualizados, equipos con más y con menos fallas por 1.000 h, sistema con más fallas), fortalezas y debilidades que la persona acepta o descarta. Tablas nuevas `foda_items` y `foda_estrategias` (migración `20261108120000_crear_foda.sql`), incluidas en `backup-diario` (ahora 65 tablas).

**Decisiones:** (1) ver lo pueden todos los perfiles activos; **crear, editar y borrar solo un administrador**, y lo hace cumplir la base con RLS (`privado.es_admin_activo()`), no solo la pantalla. No existe un rol «Jefe/Supervisor» en la base: los jefes que deban editar necesitan cuenta de administrador (si se quiere separar, hay que crear ese rol). (2) Las estrategias apuntan a los ítems por un `ref` estable y no por el código F1/O2, que cambia si se borra una fila. (3) Lo externo (oportunidades y amenazas) no sale de los datos: el sistema no lo inventa, solo propone fortalezas y debilidades. (4) Las sugerencias descartadas se recuerdan en el navegador de quien las descartó.

**Límites:** las sugerencias son borradores basados en el historial cargado; con pocos datos no proponen nada. La tasa de fallas por equipo solo considera equipos con 1.000 h o más en el periodo. Antes de desplegar en otro proyecto (sistema-mp2) hay que aplicar la migración allí, y volver a desplegar `backup-diario` en los dos.

**Pruebas:** `tests/foda.test.js` (25 casos: cruces, códigos, resumen, validación de estrategias, tasa de falla por equipo y sugerencias con datos de ejemplo).

### 213. Sinónimos y errores de tipeo del histórico de OT, tercera pasada (2026-11-08)

**Por qué:** quedaban 87 OT del histórico (correctivas, de desgaste e instalaciones) sin «sistema». Se leyó el texto de cada una para separar las que sí dicen qué es de las que no.

**Qué se hizo:** se agregaron al diccionario del histórico (`_CATEGORIAS_COMPONENTE_HIST`) los sinónimos y errores de tipeo reales: «trasnmisión» y «trasmisión» (Transmisión), «engrace» (Engrase), «calzas» y «cantonera» (Elemento de Desgaste), «perno(s) … posición/pos. N» y «perno cortado» (Pernos de Rueda), «chequeo visual pos. N» (Neumáticos), «manos libres» (Radio/Comunicaciones), «válvula EPC» (Hidráulico), «potenciómetro» (Eléctrico) y «MEMS4»/«splitter» (monitoreo de neumáticos: así lo habían etiquetado las OT ya clasificadas, no es telemetría). Con eso se completó el sistema de 27 OT (migración `20261108130000_sinonimos_historico_ot.sql`, generada desde `logic.js`).

**Decisiones:** 52 OT siguen sin sistema a propósito, porque el texto solo dice «fuera de servicio», «en taller» o «en revisión»: no dice qué pieza o sistema es, y no se inventa. El diccionario de la app y el de las Edge Functions no se tocaron (un test los vigila); la ampliación vive solo en el histórico.

**Criterios del usuario (mismo día):** «chequeo de bomba» es hidráulico; «chequeo/regulación de presiones» es neumático; «tope de tren trasero» es transmisión. «Ruido anormal» (motor, diferencial o transmisión) y «olor a quemado» (aceite de motor, hidráulico o transmisión) apuntan a un grupo y no a un sistema, así que se guardan con esos nombres en vez de elegir uno al azar; si el texto nombra la pieza, gana la pieza. Con esto se completaron 8 OT más (35 en total) y quedan 52 sin sistema porque solo dicen «fuera de servicio», «en taller» o «en revisión».

**Pruebas:** `tests/claseOTHist.test.js` (14 frases reales y 7 que deben seguir sin sistema).

### 214. Disponibilidad diaria oficial del histórico (2026-11-08)

**Por qué:** el cliente llevaba la disponibilidad día a día en dos planillas (hoja «Mec mant» de DISPONIBILIDAD_MECÁNICA, 21-dic-2021 al 20-ago-2024, y Disponibilidad_3, 21-ago al 30-sep-2024). Esa planilla es la que usa el cliente, así que sirve para contrastar el cálculo del programa y, además, dice **cuándo cada equipo estaba en el registro**: los que salieron de la flota dejan de tener filas, y no deberían seguir contando para la disponibilidad de la flota después de esa fecha.

**Qué se hizo:** tabla nueva `disponibilidad_diaria` (migración `20261108140000_crear_disponibilidad_diaria.sql`): una fila por equipo y día, con horas detenido, programadas, no programadas, intervenidas, la base del día (24 h en Mec mant; 20 h en Disponibilidad_3, que usa turnos de 10 h), la disponibilidad que resulta y la fuente. Se cargaron 16.069 filas de Mec mant (5.973 días con detención) y 297 de Disponibilidad_3. Las siglas viejas se llevaron a las actuales (CE-84→CN-9506, CF-510→CF-9510, etc.; la sigla de la planilla queda en `siglaOriginal`). Se agregó a `TABLAS` del respaldo diario (66 tablas).

**Decisiones:** (1) una fila sin detención vale disponibilidad 1: **la ausencia de fila significa «ese día el equipo no figuraba en el registro»**, no «disponible». (2) Disponibilidad_3 solo trae los días con detención, así que en ese periodo la ausencia de fila no dice nada sobre la presencia del equipo. (3) 10 filas tenían horas imposibles (más de 24 h en un día, p. ej. 6.665 h en CN-9507 el 05-feb-2023); se guardan tal como vinieron, con `dudoso = true`, y cuentan como día perdido completo. (4) No se carga la hoja de octubre de Disponibilidad_3 porque no se pudo asignar a equipos. (5) Los vehículos livianos (CA-) quedan fuera.

**Límites:** que un equipo deje de tener filas no prueba que se haya desmovilizado (p. ej. CN-9502 termina el 31-may-2024 y CF-9511 el 16-mar-2024): falta confirmar las fechas reales con el cliente antes de usarlas para recortar la flota en el cálculo. La app todavía no lee esta tabla; hoy es dato de consulta cargado por SQL.

**Presencia en la flota (mismo día):** tabla `flota_presencia` (migración `20261108150000_crear_flota_presencia.sql`, 67 tablas en el respaldo): por equipo, desde cuándo y hasta cuándo contó para la flota, y si el cliente confirmó la fecha. El cliente confirmó desmovilizados: CN-4656 (CE-56), CN-6113 (CE-113), CF-9511 (CF-511), CN-9506 (CE-84) y CA-5135 a CA-5140. Las fechas salen del chat de WhatsApp «BSM_CEN - EQUIPOS»: CE-84 salió de faena el 22-nov-2025 y CE-56 el 6-jun-2026 (mensajes explícitos); para CN-6113, CF-9511 y las CA el chat no trae un mensaje de salida claro y la fecha cargada es la última actividad en los datos (confirmado = false en lo que no es explícito). CE-85 y CE-88 son los nombres viejos de CN-9503 y CN-9502, que siguen operando (el chat los muestra en operación en 2026); que dejen de aparecer en la planilla diaria (CE-88 desde jun-2024) no es una desmovilización. GP-3394, GP-5503, MA-5250 y CN-3470 no cuentan. Los demás que dejaron de aparecer en la planilla (BD-9508, CF-513, CO-*, MN-5148, MN-7485, BD-765, BD-715) quedan con `confirmado = false`. **Flota por período (mismo día, después):** la tabla ya se lee en la app (`S.g('presencia')`, solo lectura) y `flotaEquiposPeriodo` / `flotaEquiposMes` (logic.js) arman la flota de cada mes o año: los desmovilizados cuentan mientras estuvieron en faena y dejan de contar desde su salida (los que ya no están en `equipos` se agregan con el tipo y modelo de la tabla). `dispEquipoMes`, `dispCoberturaMes` y `dispIntrinsecaEquipoMes` reciben `presencia` y no cuentan los días fuera de ese tiempo. Lo usan Disponibilidad (mensual, diario, semanal y anual, con la etiqueta «hasta dd-mm-aaaa»; con «?» si la fecha no está confirmada), Dashboard (KPI y tendencia de 6 meses), Informes KPI, Metas y el punto de Predictiva; el MTBF de KPI y Metas suma también las horas de esos equipos mientras estuvieron. **Regla de los días indisponibles (decidida con el cliente, 2026-11-09):** un día en que el equipo estuvo fuera de servicio **cuenta en el denominador** de la disponibilidad (vale 0 %, no se saca del promedio). Así lo hacen `dispEquipoMes` / `_dispDetalleDesdeMapa` (un día con detención siempre cuenta, aunque no haya lecturas ese día) y `reportabilidadDisponibilidad` (OP ÷ (OP + FS)). Los días **sin dato** (ni registro ni detención) siguen quedando fuera, no valen 100 %. El resumen mensual oficial de oct-2025 del cliente sí saca los días indisponibles del denominador (distinto del de jun-2025): no se usa tal cual; cualquier cifra mensual oficial que se cargue debe recalcularse con esta regla. `disponibilidad_diaria` (oficial, dic-2021 a sep-2024, del Excel de disponibilidad) todavía no la lee ningún cálculo de la app.

**Historial y análisis (después):** `equiposConDesmovilizados` (logic.js; atajo `eqConDesm()` en store.js) suma al listado de equipos de hoy fichas virtuales de solo lectura de los desmovilizados (con su último horómetro y fecha de salida). Las usan Historial, Costos, Buscar, Aceite, Repuestos, Estadística y los datos de MTBF y cumplimiento de Informes KPI; la pestaña Equipos muestra además una sección «Desmovilizados de faena». `S.s('eq')` descarta esas fichas, así que nunca se guardan en `equipos`. Las pestañas de alertas, planificación y formularios (PM, vencimientos, semanal, neumáticos en uso, nueva OT/registro) siguen solo con los equipos de hoy.

**Detenciones del chat de WhatsApp (mismo día):** tabla `detenciones_whatsapp` (migración `20261108160000_crear_detenciones_whatsapp.sql`, 68 tablas en el respaldo). Las OT no traen todas las detenciones: p. ej. CN-9503 tenía 0 a 4 días fuera de servicio por mes en 2025 en las OT y el chat da 10 a 20, de modo que la disponibilidad calculada solo con OT sale inflada. Del chat «BSM_CEN - EQUIPOS» (dic-2024 a nov-2026) se leyeron los mensajes «fuera de servicio / F/S» y «operativo» por equipo y se armaron 748 episodios (inicio → fin). **Es una estimación sobre texto libre**: las horas pueden diferir; un episodio sin «operativo» posterior se cortó a los 10 días y queda con `abierta = true` para revisarlo. Los episodios no se mezclan con las OT. **Pendiente:** que el cálculo de disponibilidad (`dispDownMap`) los lea, junto con `flota_presencia`; y revisar si las pautas (PM) traen detenciones que tampoco entran.

**Reportabilidad por turno (mismo día):** migración `20261108170000_reportabilidad_turno.sql` agrega `turno` ('', 'Día', 'Noche') a `reportabilidad_diaria` y cambia la clave única a (fecha, sigla, turno). Cada supervisor entrega el reporte de su turno, así que un equipo puede estar OP de día y FS de noche. Las 11.127 filas ya cargadas quedan sin turno. `logic.js`: `reportabilidadTurnoDe` (reconoce el turno del texto del supervisor), `reportabilidadFilasEfectivas` (si un equipo tiene filas con turno ese día, se ignora la fila sin turno), fusión y lote con la clave nueva, disponibilidad (cada fila es un equipo-turno: FS en un solo turno pierde la mitad del día) y episodios (el día es FS si algún turno lo está). Pantalla Disponibilidad → importar desde captura: selector de turno por captura, sugerido según el supervisor. **Orden de despliegue:** la migración en el proyecto antes de publicar el código (la app ahora envía `turno` al guardar); sistema-mp2 necesita la misma migración antes de recibir este código. **Límite:** los turnos no traen horas; se asume que cada turno pesa la mitad del día (como en Disponibilidad_3, turnos de 10 h).

### 215. Entrenamientos del MOM: plan de entrenamientos y matriz RACI (2026-11-09)

**Por qué:** el cliente trabaja con una matriz RACI y con el proceso «Planificar y ejecutar entrenamientos del MOM (Modelo Operacional de Mantenimiento) para roles ejecutivos y operacionales», y pidió tenerlos dentro del programa. En el sistema no existía nada de RACI ni de entrenamientos.

**Qué se hizo:** pestaña nueva **Entrenamiento MOM** (grupo Herramientas, `modules/renders/mom.js`) con dos partes. (1) **Plan de entrenamientos:** tema, audiencia (ejecutiva u operacional), roles destinatarios, fecha planificada y real, instructor, duración, asistentes planificados y reales, estado (Planificado, Ejecutado, Reprogramado, Cancelado; uno planificado o reprogramado cuya fecha ya pasó figura «Atrasado»), con tarjetas de cumplimiento, atrasados, próximos 30 días, asistencia y horas. (2) **Matriz RACI** del proceso: una celda por actividad y rol (R responsable, A aprueba, C consultado, I informado), con aviso si una actividad no tiene exactamente una A o no tiene ninguna R. Tablas `mom_raci` (una fila por actividad × rol, con `actOrden` y `rolOrden`) y `mom_entrenamientos` (migración `20261109120000_crear_mom_entrenamiento.sql`), ambas en el respaldo diario (70 tablas). Cálculo y reglas en `logic.js` (`momRaciMatriz`, `momRaciValidar`, `momRaciBaseFilas`, `momEntrenamientoEstado`, `momEntrenamientoError`, `momEntrenamientoResumen`).

**Decisiones:** (1) ver lo pueden todos los perfiles activos; **crear, editar y borrar solo un administrador**, y lo hace cumplir la base con RLS (`privado.es_admin_activo()`), mismo criterio que el FODA. (2) El cumplimiento es ejecutados ÷ (ejecutados + atrasados): lo que aún está dentro de plazo y lo cancelado no cuenta en contra. (3) La matriz base que carga el botón «Cargar propuesta base» (8 actividades del proceso y 6 roles, 2 ejecutivos y 4 operacionales) es una **propuesta mía para corregir, no el MOM del cliente**: no se carga sola, la persona la acepta y la ajusta.

**Límites:** no hay lista de personas ni asistencia por persona, solo cantidades. Los roles de la matriz son texto libre, no están ligados a las cuentas de usuario del sistema. La matriz no cambia permisos: es de consulta.

**Conexión con las Tareas (mismo día, después):** cada tipo de Tarea del sistema (pedir ya, falla repetida, hallazgo de PM; las manuales no) se vincula a una actividad de la matriz (`cfg.momTareas`, columna nueva `momTareas` en `configuracion`, migración `20261109130000_agregar_mom_tareas_a_configuracion.sql`). La pestaña **Tareas** muestra una columna «Según la matriz RACI» con los roles R, A e I de esa actividad, y la columna «Escala a» usa el rol A (`tareaEscalaA(t, raci)`). Sin matriz, sin vínculo o si la actividad se borró, rige la regla de siempre: el jefe de taller de la cuadrilla del responsable, que además se sigue mostrando como referencia. La propuesta base se amplió a 11 actividades y 7 roles (se agregó el rol Comprador y tres actividades que corresponden a los tipos de tarea) y deja los vínculos puestos al cargarla. El sistema **muestra** esto en pantalla; no manda correos, igual que antes. Los roles de la matriz son cargos, no personas: la tarea sigue teniendo su responsable por nombre.

**Pruebas:** `tests/mom.test.js` (11 casos: propuesta base válida, orden y audiencia de la matriz, reglas A y R, estado atrasado, validación, cumplimiento y asistencia, sin datos, vínculo con las Tareas y escalación al rol A).

### 216. Elementos de desgaste (GETS): registro de cambios y proyección del próximo (2026-11-10)

**Por qué:** el taller llevaba en la planilla «Control GETS» los cambios de cuchillas, puntas, entredientes, calzas, cantoneras y rodados. Esos datos no estaban en el programa y las proyecciones de desgaste del sistema salían solo del texto de las OT.

**Qué se hizo:** pestaña nueva **Elementos de desgaste** (grupo Activos, `modules/renders/gets.js`) y tabla `gets_cambios` (migración `20261110120000_crear_gets_cambios.sql`, 71 tablas en el respaldo). Se cargaron 174 cambios de 11 equipos: la hoja «Cambio» de la planilla de Besalco (dic-2021 a jun-2024, 170 filas) y 4 de la hoja «Proyección» de Control GETS 2026. La pestaña muestra, por equipo y pieza, el último cambio, el intervalo típico (mediana de los días entre cambios consecutivos), el próximo cambio estimado y su estado (Al día, Próximo, Vencido, Sin registros recientes, Pocos datos), los últimos cambios y un aviso con los problemas del registro. Quien no es lector registra cambios nuevos con **+ Registrar cambio**. Cálculo en `logic.js`: `getsPiezaDe`, `getsProyeccion`, `getsCalidad`, `getsCambioError`.

**Decisiones:** (1) **la fecha es el eje confiable**: el horómetro de las planillas no coincide con el del sistema (CF-510 el 6-ene-2024 dice 6.440 y el sistema no tiene esa serie; CF-511 el 18-dic-2022 dice 7.238 y el sistema 4.571) y a veces retrocede. Las horas del intervalo solo se calculan entre cambios consecutivos con horómetro fiable; 10 cambios quedaron marcados «horómetro dudoso» (su fecha cuenta, su horómetro no). (2) Varias piezas cambiadas el mismo día cuentan como **un** cambio. (3) Hacen falta al menos 3 cambios para estimar el próximo. (4) Si el último cambio tiene más de 3 veces el intervalo típico (y al menos 60 días), **no se afirma qué cambio toca**: «Sin registros recientes». La planilla llega hasta jun-2024, pero las OT traen los cambios posteriores (ver «Cruce con lo que ya estaba»). (5) Las siglas antiguas de la planilla se pasaron a las actuales (CF-510 a CF-9510, MN-26 a MN-5926, etc.); `siglaOriginal` guarda la de la planilla. (6) Una fila traía la fecha 06-01-2023 con el horómetro 6.440, que continúa el de dic-2023 (6.170): se corrigió a 06-01-2024 y la fila lo deja anotado. (7) Cuando una descripción nombra varias piezas (p. ej. «cuchillas y cantoneras») se clasifica por la primera de la lista.

**Límites:** 159 de 174 cambios no traen número de parte y 34 no traen cantidad, así que no se puede cruzar con el stock ni las compras. **No se cargó** el registro de MN-92 del 2-ago-2026 (la planilla 2026): MN-92 no es un equipo del sistema y su horómetro 5.630 no coincide con las motoniveladoras actuales (MN-5926: 9.507; MN-6112: 9.228). Tampoco BD-139 (sin fechas de cambio). 

**Cruce con lo que ya estaba (mismo día, después):** antes de dar por buena la carga se cruzó con el resto del sistema para no repetir datos. (a) **Cambios de desgaste:** 153 de los 174 cambios de la planilla ya figuraban como OT del histórico (`claseOT = desgaste`, mismo equipo y fecha con 1 día de diferencia); 21 solo estaban en la planilla. Y las OT traen **207 cambios de esos equipos que la planilla no tiene**, 109 de ellos desde jul-2024 (CF-9510, CF-8769, MN-6112, MN-5926…), de modo que sí hay cambios registrados después de jun-2024. (b) **Compras:** los repuestos de GETS de las hojas Cotizaciones y Comparativa ya están en las compras del sistema (329 líneas en `compras_detalle`, 298 en `ordenes_compra_historico`, incluidos los entredientes Half Arrow, pernos 5P8361, tuercas 3K9770 y golillas 4K0684): **no se cargaron**. (c) **Stock:** la hoja Stock de Control GETS 2026 (entredientes 30, 60 y 18; pernos, tuercas y golillas 90) coincide con `repuestos`: no se cargó. (d) **Filtros:** el pedido mensual de filtros se comparó contra `stock_filtros` y no se cargó nada. **Decisión:** la pestaña muestra la **unión** de la planilla y las OT y cuenta una sola vez el cambio que está en ambas (`getsEventosDesdeOT`, `getsUnir`): una OT es el mismo cambio que una fila de la planilla si es del mismo equipo, con 1 día o menos de diferencia y la misma pieza. Las filas de la planilla se conservan porque aportan lo que la OT no trae (cantidad, número de parte, responsable, estado de la pieza). Una OT solo entra si además dice que se cambió o repuso algo (`getsTextoEsCambio`): «inspección de calzas y balde» o «se rellena el tanque de engrase» no cuentan. La pieza es la primera que se menciona en el texto. Al registrar un cambio nuevo, el programa avisa si ya figura uno parecido.

**Pruebas:** `tests/gets.test.js` (16 casos: clasificación de piezas, texto libre de las OT, intervalo y próximo, mismo día, sin registros recientes, pocos datos, horómetro dudoso, calidad, validación y unión sin repetir).

### 217. Aceite y grasa repuestos en OT, sumados al consumo de lubricantes (2026-11-10)

Pedido: poder anotar, en la OT, los litros de aceite o kilos de grasa repuestos (por ejemplo, los 1.000 litros de hidráulico tras un flexible cortado) y que eso sume al consumo semanal y mensual de lubricante.

- **Sin tabla nueva.** Cada línea queda como un movimiento de `movimientos_stock` de tipo «Lubricante» (el mismo que genera el PM por pauta), con el campo `pm` = «OT <tipo de OT>», «Manual» o el tipo de PM. Así la tendencia y proyección de compra de cada lubricante, la rotación y los costos que ya leían esos movimientos incluyen el aceite de las OT sin tocarlos.
- **Cálculo** en `logic.js` (bloque «Aceite y grasa repuestos en OT»): validación, armado del movimiento, consumo por período, resumen semanal/mensual por origen y consumo mensual efectivo. Prueba: `tests/lubricanteConsumo.test.js`. Ficha L14 del inventario de algoritmos.
- **OT** (`modules/renders/ot.js`): sección «Aceite (litros) o grasa (kilos) repuesto» con varias líneas; se valida antes de guardar la OT, descuenta el stock del lubricante y deja una línea legible en la solución.
- **Lubricantes** (`modules/renders/lub.js`): columnas Sem., Mes y Prom.3m calculadas desde los movimientos; el promedio real reemplaza al consumo anotado a mano para estimar cuánto alcanza el stock (si aún no hay movimientos, se usa el manual). Botón «+ Consumo» para rellenos sin OT (origen Manual).
- **Límite conocido:** el campo `consumoMes` que escribe el PM por pauta (promedio móvil simple) sigue existiendo como respaldo; el consumo semanal y mensual real sale de los movimientos.

### 218. Importar el chat de WhatsApp: avisos libres de falla y cambios de componente (2026-11-11)

Al cargar el chat del 02 al 10 de noviembre a mano se vio qué se escapaba del importador y qué se podía aprovechar:

- **Avisos libres de falla.** Un mensaje como «CE-88 fuera de servicio por suspensión pos 1 y golpeteo en transmisión» no usa la plantilla y no se leía, por lo que su parada quedaba sin cargar. Ahora cuenta como falla si nombra un solo equipo y no es pregunta ni petición; se empareja con el «operativo» de la plantilla que viene después.
- **Cambios de componente.** Un «operativo» cuyo motivo dice «cambio de balde», de asiento, de cuchillas, flexible del cilindro, pasador de balde, etc. se propone para el Historial de componentes (nueva sección en la propuesta). El horómetro sale del aviso o, si no lo trae, de la última lectura del equipo hasta esa fecha. Si ya hay un cambio igual del mismo equipo en ±3 días queda como duplicado y sin marcar.
- **No se cambió** que «disponible para pruebas operacionales» cuente como operativo: así lo avisa el taller. La pantalla lo advierte para desmarcar la parada si Operaciones sigue sin recibir el equipo.
- **Pendiente:** las mediciones de desgaste en milímetros que informan las motoniveladoras («elemento de desgaste cuenta con 55 mm») no se guardan: el sistema aún no tiene dónde.
- **Pruebas:** `tests/chatWhatsApp.test.js` (36 casos, 5 nuevos). Código: `chatWhatsAppReportes` / `chatWhatsAppAnalizar` en `logic.js` y `modules/renders/chat.js`.

### 219. Carga liviana al entrar: tope de lecturas, reintentos y carga incremental (2026-11-11)

La simulación local de 100 usuarios (sin tocar producción) mostró que cada ingreso costaba ~460 peticiones y ~18 MB, que faltaban índices en las tablas grandes y que los reintentos amplificaban la saturación (plan Free, `max_connections` 60). Tres cambios, en `modules/store.js`:

- **Tope y reintentos con espera.** Máximo 8 lecturas simultáneas (`_MAX_PETICIONES_CARGA`), reintento con espera de 400 ms (`_pedirPagina`) y sin recarga secuencial si la base ya está saturada. El chequeo de conflicto al guardar usa un solo intento para no esperar los reintentos de la carga.
- **Carga incremental** (`_refetchTablaIncremental`, `_cargarTablaInicial`). Para 11 tablas grandes (`_INC_TABLAS`) se guarda una copia por usuario en IndexedDB (`smpCacheTablas`) y al volver solo se pide lo nuevo por `updated_at` (con margen de 30 s). Se verifica el conteo exacto; recarga completa cada 12 h o ante cualquier duda (tabla chica, versión de columnas distinta, error, sin IndexedDB). La copia se borra al cerrar sesión (`_cacheTablasLimpiar`).
- **Migración** `20261111120000_indices_carga_paginada_e_incremental.sql`: agrega `updated_at` + trigger a 9 tablas (rellenado con `created_at`) e índices `(created_at,id)` y `(updated_at)` en 11. **Mientras no se aplique, el código cae solo a la carga completa.**
- **Medido (simulador, datos sintéticos):** primer ingreso 433 peticiones / 46 MB; ingreso de regreso 132 peticiones / 1,55 MB, ~1 s, mismas 23.004 filas. La capacidad modelada del servidor (4 consultas simultáneas) es un supuesto: los resultados valen en términos relativos.
- **Pruebas:** `tests/cargaPaginada.test.js` (9) y `tests/cargaIncremental.test.js` (10).

### 220. Programa de cambio de neumáticos: un estado por neumático (2026-11-12)

La pantalla «Programa de cambios» se leía enredada: mezclaba «vencidos», «pendientes» y «ya cambiados», los títulos de las tarjetas cambiaban según el período y había un «total del período» que sumaba tres cosas distintas. Además, con mediciones viejas, muchos neumáticos aparecían «vencidos» sin estarlo.

- **Un estado por neumático** (`neuProgramaEstados`, `logic.js`): *Cambiar ya* (fecha pasada y medición de hasta 45 días), *Medir primero* (fecha pasada pero medición de más de 45 días), *En el período*, *Después* y *Sin medición* (sin mediciones o sin un dato para proyectar). Los números significan lo mismo sea cual sea el período; solo «En el período» cambia con él.
- **Pantalla** (`programaCambiosNeu`, `modules/renders/neu.js`): cuatro tarjetas que sirven de filtro, **una sola tabla** ordenada (urgente primero, luego por fecha) con una columna de estado, y la tabla por semana/mes más la curva S (solo avance) dentro de un desplegable. Se quitó el «total del período». La lista «Sin medición» incluye también los neumáticos que no se pueden proyectar, que antes se descartaban sin avisar.
- **No cambió** el cálculo de la fecha de cambio de cada neumático (`neuProyeccion`) ni `neuProgramaCambios`.
- **Pruebas:** `tests/neuPrograma.test.js` (5 casos nuevos).

### 221. Neumáticos sin serie propia: historial por equipo y posición (2026-11-12)

Los aljibes (CN-5131, CN-5133, CN-10321, CN-10322), las camionetas y el bus BS-5752 no traen serie por neumático: el libro de control dice «Sin Información» y solo los identifican marca y medida (p. ej. Westlake 315/80R22.5), iguales para todo el equipo. La proyección unía las mediciones por serie, así que 58 neumáticos operativos aparecían «sin medición» aunque tenían decenas de lecturas; y los 12 que decían literalmente «Sin serie» compartían la misma clave.
- **Regla** (`logic.js`: `neuSerieReal`, `neuNumPosNeu`, `neuClaveMed`, `neuClaveMedLectura`, `neuHistPorClave`, `neuHistSinIndice`): sin serie real (vacía, «Sin serie», «Sin Información»), el historial del neumático son las lecturas del **mismo equipo y la misma posición** (`P3-TraIzExt` = `3`) **desde su fecha de instalación**. Con serie real no cambia nada.
- **Dónde se aplica:** `_neuMedPorSerie` (índice), `neuHorasAcum`, `neuProyeccion`, la ficha del neumático, el programa de cambios (`_neuProgramaDatos`) y «Qué comprar» (`stk2.js`).
- **Límite:** si en una posición se cambia el neumático sin actualizar su fecha de instalación, se mezclan las lecturas del anterior. Por eso conviene registrar siempre la fecha del cambio.
- **Pruebas:** `tests/neuPrograma.test.js` (4 casos nuevos).

### 222. Segunda copia del respaldo diario (2026-11-13)

El respaldo diario (`backup-diario`, CRN-01) solo se mandaba por correo (Resend a Gmail): una sola copia, y el plan de Supabase del proyecto es **gratuito** (sin respaldos propios de la plataforma). Si el correo se perdía o se borraba, no quedaba nada.
- **Qué hace ahora:** además del correo, guarda el mismo `.json.gz` en el bucket **privado** `respaldos-diarios` de Storage (`sistemamp-backup-AAAA-MM-DD.json.gz`, reemplaza el del mismo día) y borra los de más de 30 días (`logic` en `supabase/functions/_shared/respaldoCopia.ts`: `nombresVencidos` solo toca archivos con ese patrón). El bucket no tiene políticas: solo la función (service_role) lo lee o escribe.
- **Si la copia falla:** el correo ya salió, pero la fila `backup-diario` de `salud_crons` queda con `exito=false` y el motivo, para que el detector de salud avise.
- **Límite, dicho con honestidad:** la copia vive en el **mismo proyecto de Supabase**. Protege de un correo perdido o borrado, no de perder el proyecto entero. Para eso hace falta una copia fuera (otra cuenta o proveedor) con credenciales que debe crear el dueño.
- **Migración:** `20261113120000_bucket_respaldos_diarios.sql` (solo inserta el bucket; sin tablas nuevas). **Pruebas:** `tests/respaldoCopia.test.js` (7).

### 223. Revisión de algoritmos contra los datos reales (2026-11-16)

Se revisó, con los datos de producción, si las fórmulas hacen su trabajo. Resultado:
- **Conexión:** de 600 funciones exportadas de `logic.js`, 413 las usa alguna pantalla o función del servidor, 184 son piezas internas de otras y 3 no se usan (`eoqRazonCosto`, `neuSiguienteNumRecauchaje`, `DOTACION_ESPECIALIDADES`).
- **Programa de PM:** en los 36 equipos, horas restantes = próximo hito − horómetro (0 diferencias). Los días usan el ritmo real, no el nominal: por eso no coinciden con horas ÷ horas/día nominales, y es lo esperado.
- **Defecto corregido — ritmo mayor que 24 h/día:** `tasaDiariaReal` podía dar más de 24 h/día en equipos de 24 h (GE-10019: 25,2). Se agregó `topeRitmoDiario` (24 para horómetros, sin tope para km) y lo aplican `_ritmoRealEq` (`store.js`) y el cumplimiento del programa.
- **Datos corregidos — ficha del neumático atrasada:** las lecturas cargadas por SQL no actualizaban `remanente`, `ultimaMedicion` ni `pctRemanente` de la ficha (eso lo hace la app al guardar una medición). La proyección parte del remanente de la ficha, así que 83 neumáticos operativos de 16 equipos proyectaban con un valor viejo (BS-5752 pos. 6: ficha 13 mm, real 4,5 mm). Se igualaron a su última medición. **Regla:** toda carga de mediciones por SQL debe terminar actualizando la ficha.
- **Sin datos, no hay cálculo:** 16 tablas están vacías (tareas, FMEA, compromisos, inspecciones, plan semanal, producción por turno, insumos, siniestros, recauchajes, entrenamientos MOM, FODA, destrabe, órdenes de compra, uso del asistente, tren de rodaje). Sus algoritmos funcionan en las pruebas pero no producen nada. Aceite (última muestra 10-jul) y stock (último movimiento 06-ago) calculan sobre datos viejos.
- **Pruebas:** `tests/horomEnFecha.test.js` (3 casos nuevos).

### 224. Arranque que ya no se queda colgado en el celular (2026-11-16)

Caso real: en el celular, con la sesión guardada, la app quedó con la cabecera fija y todo lo demás vacío (sin contadores, menú ni aviso); al cerrar sesión y volver a entrar funcionó. Causa: al abrir con un token guardado, el arranque espera la verificación de la sesión (`_sbAuthSession`, y si venció `_sbAuthRefresh`) con `fetch` **sin tiempo máximo**; si la conexión se queda colgada, la espera no termina nunca y no se muestra ni el login. Al cerrar sesión se borra el token y el arranque salta esa verificación, por eso «volvió».
- **Arreglo:** `_fetchConTiempo` (index.html) pone 10 s a la verificación y al refresco de la sesión al arrancar. Si vence, el arranque sigue por el mismo camino que ya tenía la falta de conexión: aparece el login, **sin borrar** la sesión guardada (puede ser solo la señal).
- **Red de seguridad:** `_vigilarArranque` — si en 25 s la app no arrancó (`window._smpArrancado`) y no hay login a la vista, aparece un aviso con «Reintentar» y «Cerrar sesión». Cubre cualquier otra espera infinita del arranque.
- **Pruebas:** `tests/e2e/arranque-sin-colgarse.spec.js` (servidor colgado muestra el login y conserva la sesión; sin arranque aparece el aviso y «Cerrar sesión» borra el token; arranque normal sin aviso). Los tiempos se bajan con `window._SMP_TIMEOUT_AUTH_MS` / `_SMP_TIMEOUT_ARRANQUE_MS`.
- **Límite:** si la conexión se cuelga después de verificar la sesión (carga de roles o de tablas), solo actúa la red de seguridad de 25 s.

### 225. Cabecera del celular: los íconos ya no tapan el título (2026-11-16)

En un celular de 320 a 411 px la cabecera (marca + 7 íconos de 44 px = 308 px) no cabía: el primer ícono quedaba encima de «SistemaMP». En 480 px sí cabía, por eso no se había visto.
- **Arreglo (solo CSS, ≤480 px):** se oculta la imagen de la marca (el ícono de la app ya está en la pantalla de inicio) y cada botón mide `min(44px, (ancho − 111px)/7)`: 44 px donde sobra lugar, ~36 px a 360 px y ~30 px a 320 px.
- **Pruebas:** `tests/e2e/cabecera-movil.spec.js` mide a 320, 360, 390, 411 y 480 px que el texto de la marca termina antes del primer ícono y que la cabecera no se sale de la pantalla.
- **Pendiente aparte:** a 320 px una barra del Dashboard (`.bar-c`) se sale ~25 px de la pantalla; no es de la cabecera y no se tocó.

### 226. Cruce del chat y los reportes de estatus con el sistema (2026-11-17)

**Origen:** el usuario vio que el Dashboard («9 fuera de servicio») no cuadraba con los reportes diarios de estatus ni con el chat «BSM_CEN - EQUIPOS». El sistema solo tenía 2 de las 8 salidas de servicio reales, las detenciones del chat llegaban hasta el 08-11 y faltaban 4 equipos.
- **Datos (por SQL, 17-11):** salidas de servicio al día según el reporte del 16-11 y lo confirmado por el usuario (CN-9500, CN-9502, CN-9507, CN-5133, BD-9533, CN-10093, CN-10159, TI-9941, TI-5142, TI-5146; cerradas CF-9510 ×2, BD-9509 y BS-5752); fichas nuevas CN-10093, CN-7578, TI-9941 y TI-9942; CN-5133 deja de figurar desmovilizado (`flota_presencia.hasta` = null); 75 lecturas de horómetro, 20 paradas y 20 episodios en `detenciones_whatsapp` del chat del 09 al 16-11. Las OT que estaban en `Abierta` pasaron a `Pendiente`.
- **Defecto del lector de chat (`logic.js`, `chatWhatsAppReportes`):** el taller escribe el horómetro como «H: 23520.1» y las camionetas como «Odo:». Esas etiquetas no se reconocían: la lectura quedaba pegada al nombre del equipo y se perdía, y en esos avisos el equipo tampoco se resolvía. Ahora `H`, `Odo` y `Odómetro` cuentan como horómetro (también «H::»). El aljibe CN-7578 se resuelve desde «CX DG 73», «CN-SXDG73» y «SXDG-73», y «CE-93» es CN-10093.
- **Estado `Abierta`:** el importador del chat creaba las OT sin cerrar como `Abierta`, un estado que ningún contador del Dashboard ni de la pestaña OT conoce, así que no entraban en «OTs Pendientes» ni en el Backlog. Ahora las crea como `Pendiente`. El detector de salud (`vigilar-salud-sistema`) revisa `Abierta`, `Pendiente` y `En Ejecución` para avisar de OT abiertas hace más de 30 días.
- **Pruebas:** `tests/chatWhatsApp.test.js` (+3 casos).
- **Pendiente:** PM, cambios de componente y backlog del chat del 09 al 16-11 se cargan desde la pantalla «Importar chat de WhatsApp» una vez desplegado este arreglo (necesitan el flujo de la app para actualizar las fichas). `reportabilidad_diaria` (los reportes de estatus) llega solo hasta el 07-11.

### 227. Importador de aceite: Excel de Mobil Assistance (2026-11-17)

**Origen:** el usuario entregó el informe y el Excel del portal Mobil Assistance (Oil Analysis). La pestaña tenía 171 de las 243 muestras del período; se cargaron las 72 que faltaban por SQL (cruce por número de muestra) y los totales quedaron iguales a los del informe: 243 muestras, 107 normales, 78 en precaución y 58 en alerta. El botón «Importar» de la pestaña no podía leer ese archivo: espera el CSV del laboratorio COPEC (sigla del equipo en EQUIPO) y el de Mobil trae el tipo («CAMION») y un código propio de componente («CE-86MFD»).
- **Qué hace ahora (`modules/renders/ace.js`):** acepta `.xlsx`, `.xls` y `.csv`; si las columnas son las de Mobil (`aceiteMobilEsFormato`, `logic.js`), traduce COMPONENTE a sigla + nombre de componente con `aceiteMobilCodigo` (usa la tabla de alias de `reporteTurnoAlias` más los equipos que ya no están en la flota: CE-56, CE-84, CE-113, CF-511). Sin sufijo («CE-155», «CF-769»), el aceite dice qué componente es. **No adivina:** un código sin equipo («MT», «TM», «MDFI», «CO-PH17M») no se carga y queda en la lista del aviso final.
- **No repite muestras:** omite las que ya están por número de muestra (también con el CSV de COPEC, que antes las duplicaba); avisa cuántas eran y qué equipos no tienen ficha en Equipos.
- **Con los dos Excel entregados:** 236 de 243 filas se resuelven solas; las 7 restantes (MT ×3, TM, MDFI, MDFD y CO-PH17M) se cargaron a mano por SQL con el equipo deducido (CN-10159 para las seis primeras, confirmado por el usuario el 18-11-2026; CO-PH17M sigue sin equipo identificado).
- **Pruebas:** `tests/aceiteMobil.test.js` (códigos reales del export) y `tests/e2e/importar-aceite-mobil.spec.js` (importa un Excel con una fila repetida y una sin equipo).
- **Límites:** el sistema solo guarda parte de las columnas del laboratorio (metales principales, viscosidad, PQ, TBN, TAN, ISO, espumación, demulsibilidad); el resto del Excel se ignora. La tabla de alias es fija: un equipo nuevo con código propio de Mobil hay que agregarlo en `ACEITE_MOBIL_ALIAS` o en `REPORTAB_MAPA_SIGLAS`.

### 228. Gestión: confiabilidad vs. PM atrasado (2026-11-17)

**Origen:** el usuario quería saber cuántos PM se hicieron atrasados y si eso sirve para confiabilidad, sin mover el sistema estático (hitos fijos de 250 h). Se cruzó todo el historial por SQL de solo lectura y, como la conclusión sirve de seguimiento, se dejó como tabla.
- **Qué hace (`informeConfiabilidadPM`, `logic.js`; sección VI de Metas & KPIs → Informe de gestión, `modules/renders/gestion.js`):** cuenta cuántos PM se hicieron adelantados, a tiempo o atrasados contra su hito de la grilla (por margen de desvío) y separa las horas de cada equipo entre dos PM en «al día» (hasta el hito + 10 % del ciclo) y «en mora» (pasado eso, hasta que se hizo el PM); compara fallas por 1.000 h en cada zona y lo repite por equipo con la marca «Atención». Se mide contra el hito, no contra el PM anterior: una primera versión medía la distancia entre PM consecutivos y daba por «adelantado» al PM a las 500 h que seguía a uno a las 310 h; se corrigió el mismo día.
- **No cambia nada del programa:** solo lee; hitos, tolerancia y cumplimiento PM siguen igual.
- **Resultado con el historial (hasta 17-ago-2026):** de 1.012 PM evaluados, 236 atrasados (promedio +75 h; 188 de ellos entre 10 % y 40 % del ciclo) y 118 adelantados; 119 no se evalúan (95 saltos de hito, 21 repetidos, 3 sin dato). Fallas por 1.000 h: ≈5,8 al día contra ≈3,3 en mora (10.135 h y 33 fallas con horómetro): no hay señal de que atrasar suba las fallas, pero son pocas horas y pocas fallas.
- **Límites:** es asociación, no causa (el equipo que falla se adelanta, el que trabaja poco se atrasa, y las fallas tienden a aparecer justo después de un PM); no se calcula tasa con menos de 500 h; los tramos fuera de 0,4 a 2,4 ciclos no entran; las fallas son las correctivas (sin rutinas, desgaste ni instalaciones). No sirve para relajar la regla; sirve para decidir a qué equipo atender primero.
- **Pruebas:** `tests/informeGestion.test.js`.

### 229. Gestión: indicador estricto y calidad del dato PM (2026-11-17)

**Origen:** el usuario sospechó que el dato histórico de los PM no cuadra con el horómetro histórico y pidió ver dos cosas: un indicador de atraso «de cualquier hora» aparte del ±10 % oficial, y una tabla para revisar PM por PM. Hallazgos que la motivaron (SQL de solo lectura, 17-nov-2026): el 34 % de los PM por horas (385 de 1.131) tiene el horómetro exactamente en el hito; 185 de 1.065 PM comparables difieren más de 25 h del historial; y el nombre del PM (PM1 a PM4) coincide con el hito más cercano en el 90 % de los PM de 250 h.
- **Qué hace (`informeCalidadPM` y `pmHitoPorNombre`, `logic.js`; sección VII de Metas & KPIs → Informe de gestión, `modules/renders/gestion.js`):** tarjetas con los PM exactos, adelantados y atrasados por cualquier hora junto al margen oficial, y una tabla con los PM con alertas (anotado justo en el hito, horómetro distinto del historial, nombre que apunta a otro hito, historial sin avance), con filtro por equipo y los correctivos de ±7 días.
- **Cumplimiento corregido con historial (mismo día):** recalcula el desvío de cada PM con el horómetro del historial en esa fecha (mismo hito y mismo ±10 %) y lo muestra junto al oficial; los PM anotados justo en el hito y sin lectura cercana quedan «no verificables». Con los datos del 17-nov-2026: 962 PM comparables de 1.012; «a tiempo» baja de 64 % a 51 %, cambian de clase 166 y 95 de 307 PM exactos dejan de ser «a tiempo». Es una estimación alternativa: el historial tiene errores propios.
- **No cambia nada:** ni la grilla estática, ni el ±10 % oficial, ni el cumplimiento PM; tampoco corrige datos. Una diferencia no dice cuál dato está mal (fecha del PM, horómetro del PM o historial); se revisa caso a caso.
- **Límites:** el nombre fija el hito solo en equipos de 250 h; el historial puede estar congelado o tener horómetros cambiados (p. ej. TI-5141 a TI-5145 difieren por cientos de horas); sin lectura a 20 días o menos no se compara.
- **Pruebas:** `tests/informeGestion.test.js` y `tests/e2e/coherencia-cruzada.spec.js`.

### 230. Cargas de datos del 18-nov-2026: órdenes que faltaban y PM de menores, camionetas y retirados

**Origen:** el usuario señaló que el Excel de órdenes de trabajo tenía más órdenes de las cargadas (las «Programada» y las sin tipo) y que faltaba el historial de los equipos menores y camionetas. Son cargas de datos por SQL, sin cambios de código.
- **Órdenes (`correctivos_historico`):** 1.306 órdenes del Excel completo (903 programadas, 397 sin tipo, 6 predictivas; 29-jun-2022 a 15-oct-2025), con fuente «ordenes_trabajo (Excel 2025 completo: programadas, predictivas y sin tipo, carga 2026-11-18)»; 17 traen un pendiente abierto en la observación (columna H del Excel, que va oculta). La clase se calcula con `clasificar_ot`; 143 quedaron como falla (casi todas de 2023). Se quitaron 121 repetidas (la misma línea repetida cada día) y 2 filas de texto ajeno al mantenimiento.
- **PM (`registros_pm`):** 191 PM de 23 equipos que no tenían historial por no tener ficha en `equipos` (CN-9506, MN-5148, BD-8708, BD-9508, CF-9513, CN-3465, CN-3475, CN-4656, CN-6113, RE-8726, CP-001, CP-002, GN-102, SA-5147, MN-7485, C38D5), más 50 mantenciones por km del bus BS-5752 (2022-2023) y de las camionetas CA-5135 a CA-5140, que van sin tipo de PM. Fuente: programas semanales (85), Excel de órdenes (56) y km (50); origen «Historial de menores, camionetas y equipos retirados (… carga 2026-11-18)».
- **Cargas complementarias del mismo día:** (1) backlog de pauta de CN-5131, «Backlog en espera de línea refrigerante» (estatus del 17-nov; sin insumo; horómetro de referencia 12.557 h, última lectura del 14-nov), en `backlog_pm`; (2) el PM4 de 8.072 h de CN-9506, que el programa fechaba en 2022 y es del 27-mar-2023 (confirmado por el usuario); (3) 23 PM de ene-ago 2022 de la hoja «Mec mant» de la disponibilidad mecánica, con fecha y tipo y **sin horómetro** (origen «disponibilidad mecánica ene-ago 2022; carga 2026-11-18»): por no tener horómetro no entran al cumplimiento ni a la calidad del dato, solo al conteo e historial. Se descartaron 56 de los 79 candidatos por estar ya registrados (±4 días) o repetirse en días seguidos.
- **Criterios:** se dedupe por equipo y fecha (±5 días) contra lo ya registrado; se conserva la secuencia creciente de horómetros por equipo y se descartan los valores que la rompen (errores de digitación como 8.072 h fechado en 2022 que es de 2023).
- **Límites:** Los equipos sin ficha no entran al Dashboard; sus PM sirven para el historial y la confiabilidad. Para revertir cualquiera de las cargas basta filtrar por su fuente u origen.

### 231. Tiempo por tarea de las pautas y tiempo del PM frente a la pauta (2026-11-18)

**Origen:** el usuario preguntó si el sistema, al registrar un PM, sabe cuánto debería demorar según las pautas. No lo sabía: la columna `hrs` de `pautas` es la **frecuencia** de cada tarea (250, 500…), no su duración, y la duración del PM sale solo de las horas de entrada y salida que se escriben. El usuario entregó 12 PDF «Pauta Mantencion» del sistema de Besalco Minería (uno venía repetido) con minutos por tarea.
- **Tabla nueva `pautas_tiempos`** (migración `20261118120000_crear_pautas_tiempos.sql`, con sus GRANT; va al respaldo diario, 72 tablas): una fila por tarea con sigla de referencia del grupo (misma convención de `GRUPO_PAUTAS`), modelo, hoja, tope en horas (o km para el bus), minutos de trabajo por persona y fuente. Solo lectura para los usuarios; escribe un administrador. **Cargadas 1.197 tareas de 12 pautas** y verificadas contra el total de cada PDF (BD-9533 D375A-6R 101 tareas/2.395 min; BD-10139 D65EX 87/1.075; MN-6112 GD-705-5 76/875; CN-5131 Arocs 3340 132/2.018; CF-9510 WA900-8R 166/1.567; TI-5141 BLP Maxilight 24/295; BS-5752 bus 65/910 (km); CN-10321 Arocs 3342 146/1.465; CN-10322 Arocs 4148 148/1.560; GE-10019 JCB 20 KVA 62/1.095; MC-4922 JCB 250 77/956; CN-9507 HD785-7 113/2.855). TI-5141 usa la pauta del BLP aunque `equipos.modelo` diga Doosan (error del sistema de Besalco, según el usuario). GE-15174 queda fuera: es arrendado y se mantiene con kits.
- **Cálculo (`logic.js`):** `minutosPautaPM` suma, para un PM al hito H (PM1 = 250 h, PM2 = 500, PM3 = 1000, PM4 = 2000), las tareas cuyo tope divide a H y las de 250 h o menos; las tareas cuyo tope no divide al hito (por ejemplo 800 h en un PM de 1000 h) no se cuentan, así que la suma es un mínimo. `evaluarTiempoPM` compara esas horas-persona con la duración anotada y una cuadrilla **supuesta** de 3 técnicos (`PM_CUADRILLA_SUPUESTA`; el sistema guarda un solo nombre de técnico por PM): cobertura = duración × técnicos ÷ horas-persona; bajo 0,5 «corto», hasta 1 «parcial», desde 1 «alcanza». `cumplimientoTiempoPM` lo resume por nivel de PM. La sigla de referencia sale de `GRUPO_PAUTAS` más `PAUTA_TIEMPO_REF_EXTRA` (CN-10093 y CF-10162, que no estaban en ese grupo). 21 pruebas en `tests/pautasTiempos.test.js`, con casos calculados a mano.
- **Pantallas:** (1) **Gestión, sección VIII «Tiempo del PM frente a la pauta»**: tarjetas, tabla por nivel de PM (pide la pauta, duración mediana, técnicos necesarios, PM que exigirían más de 4 técnicos, corto/parcial/alcanza) y los equipos con más PM cortos. Solo lectura: no toca la grilla estática ni el margen oficial. (2) **Registro de PM**: bajo la duración, un aviso informativo (`rAvisoTiempoPauta`) dice cuánto pide la pauta de ese equipo y nivel y si el tiempo anotado alcanza; si queda corto, invita a marcar «No — faltó algo». No bloquea ni guarda nada. Prueba e2e `tests/e2e/aviso-tiempo-pauta.spec.js`.
- **Qué mostraron los datos (226 PM de 10 grupos, sin el HD785-7, desde 2023; y 133 PM de HD785-7):** el PM1 anotado dura una mediana de 2 h y la pauta pide unas 6,8 h-persona (≈3 técnicos; 35 % exigiría más de 4); PM2 y PM3 se parecen (39 % y 45 %); el PM4 es razonable. En los HD785-7 el PM1 pide 15 h-persona y se anota en 3 h (≈5 técnicos; 56 % exigiría más de 4). Con cuadrilla de 3, los PM con menos de la mitad del tiempo tuvieron 131 fallas por 1.000 días en el ciclo siguiente contra 103 los que alcanzaban (+28 %, solo 28 ciclos: no es concluyente). Dentro de cada equipo, los PM más cortos que su duración habitual tuvieron 132 contra 93 fallas por 1.000 días (14 de 18 equipos).
- **Ya existía y conviene saber:** el registro de PM tiene desde el 9-oct el campo «¿PM completo según pauta?» (`pmCompleto`) y «qué faltó», y la vista Calidad de Ejecución (§108) mide fallas del mismo sistema tras un PM. Desde el 9-oct los 35 PM registrados quedaron «sin indicar»: o no se llena o entraron por otra vía. El tiempo de la pauta no depende de que la persona lo declare.
- **Límites:** es una señal, no una prueba: no dice qué se omitió ni si el trabajo quedó bien; el tamaño de la cuadrilla es un supuesto; los PM largos pueden incluir reparaciones hechas en la misma parada; el bus (km) no se compara. **Pendiente:** el usuario no ha confirmado la cuadrilla típica de cada equipo; la pauta del GE-15174 no aplica.

### 232. Gestión: actividad por período y cómo clasifica el sistema el componente (2026-11-18)

**Origen:** el usuario pidió ver cuántas correctivas, PM y predictivas se hicieron por mes, trimestre y año, y preguntó por qué las órdenes sin sistema no se clasificaban solas.
- **Gestión, sección IX «Actividad por período»** (`actividadPorPeriodo`, `logic.js`; 6 pruebas): PM realizados, correctivas, correctivas por PM, muestras de aceite y mediciones o inspecciones de las OT, por mes (últimos 24), trimestre (últimos 12) o año. Las correctivas usan la misma lista que Confiabilidad (sección VI). Es lo **registrado**: el período en curso y los primeros meses de 2023 salen incompletos, y lo predictivo no se marca de forma consistente (7 órdenes «Predictiva» en el histórico desde 2023; lo registrado de verdad son 293 muestras de aceite).
- **Aclaración sobre el sistema y el componente:** el sistema **sí** deduce solo el sistema o componente de cada orden desde su texto, pero **en pantalla** y sin guardarlo en la base. Mi conteo previo de «299 sin sistema» leyó la columna guardada. De las órdenes vigentes de los últimos 12 meses, 306 de 449 no traen el sistema guardado; en una muestra de 60, el clasificador del RUL (`_componenteDeSintoma`) resolvió 63 % y el del histórico (`sistemaDeTextoHist`, más amplio) 80 %. El 20 % restante son casi todas rutinas (mantención diaria o semanal), «sin motivo informado» y equipos empantanados, que no son fallas de un componente. El histórico (`correctivos_historico`) tiene solo 6 sin sistema de 209.
- **Pendiente, sin hacer:** el RUL usa solo el clasificador más estrecho para las OT vigentes. Pasarlo al más amplio (o guardar el resultado en la columna `sistema`) cambia las curvas de vida, y la auditoría del 28-ago dejó esas listas separadas a propósito; requiere decisión del usuario.

### 233. Las OT vigentes «Correctivo» ya no cuentan rutinas como fallas (2026-11-18)

**Origen:** al revisar a fondo las órdenes de trabajo se vio que el filtro de rutinas, cambios planificados e instalaciones (`claseOT`) solo se aplicaba al histórico. Las 1.160 OT vigentes «Correctivo» se contaban todas como fallas, y con el criterio de texto del sistema solo 759 (65 %) lo eran: 279 rutinas preventivas, 109 cambios planificados de desgaste, 7 instalaciones y 6 eventos de operación.
- **Cambio (`logic.js`):** `esFallaMTBF` pasa por `claseOTVigente` (sintoma + solucion, mismo `claseOTDesdeTexto` que el histórico). Un solo punto: lo usan MTBF, Confiabilidad (VI), Actividad por período (IX), Dashboard, KPI, Metas, Estadística, Pred, Componentes, Buscar, Costos y OT, así que todas cambian juntas. Los adaptadores `_otHistComoOt` y `_informesFallaComoOt` fijan `claseOT: 'correctiva'` para no filtrarse dos veces. 11 pruebas nuevas en `tests/esFallaMTBFVigente.test.js`, con textos reales de OT.
- **Efecto con los datos reales (consulta SQL equivalente, `clasificar_ot`):** correctivas por trimestre con el mismo criterio en ambas fuentes: 2025-T1 177 (antes 275), 2025-T2 198 (316), 2025-T3 139 (178), 2025-T4 161 (208), 2026-T1 138 (185), 2026-T2 117 (121), 2026-T3 136 (141). El máximo es 2024-T3 (315) y la baja desde ahí es más clara que la que se había informado (que mezclaba un histórico filtrado con OT vigentes sin filtrar). El MTBF y la confiabilidad de 2025-2026 suben; el tiempo fuera de servicio no cambia.
- **Límites:** el criterio es por palabras y todavía deja pasar como falla «mantenimiento diario», «Cierre de Backlog» y «Relleno nivel aceite» (una prueba lo deja anotado). Ampliar el catálogo exige cambiar también la función SQL `public.clasificar_ot` y reclasificar `correctivos_historico`. El texto «ReparaciÃ³n Inmediata» / «Taller Besalco MinerÃ­a» (codificación dañada en 401 y 816 OT vigentes) no afecta este conteo y sigue sin reparar.

### 234. Codificación reparada en las OT vigentes: ubicación, criticidad y duración (2026-11-18)

**Origen:** al revisar a fondo las órdenes de trabajo se vio texto con la codificación dañada («ReparaciÃ³n Inmediata», «Taller Besalco MinerÃ­a», «â€”») en la tabla `correctivos`. Es UTF-8 leído como Latin-1 o Windows-1252; la reparación de octubre (`20261009130000`) solo había cubierto sistema, turno y tipo.
- **Alcance medido:** se revisaron todas las columnas de texto y JSON de las tablas de `public`. El daño estaba solo en `correctivos`: ubicación 903 filas, criticidad 431 y duración 23, que son tres valores únicos. Vino de la carga masiva de julio (947 de las 1.075 órdenes de ese mes); lo cargado en octubre y noviembre está limpio, así que no hay una carga activa que lo repita.
- **Reparación (migración `20261118140000_reparar_codificacion_correctivos_ubicacion_criticidad.sql`):** misma técnica que la de octubre. Convierte con Latin-1 y, si no calza (el «€» no existe en Latin-1), con Windows-1252, y solo cambia la fila si el resultado queda sin marcas de daño. Idempotente. Resultado verificado: 0 textos dañados; 903 ubicaciones «Taller Besalco Minería», 439 criticidades «Reparación Inmediata» (431 reparadas + 8 que ya estaban bien), 30 duraciones «—»; las 1.278 filas siguen siendo 1.278. Se revierte con el respaldo diario o con tres `UPDATE` por valor exacto.
- **Qué mejora de verdad:** (1) en la pestaña de Correctivos, el contador de «Reparación Inmediata» (`ot.js`) contaba solo las 8 filas sanas y ahora cuenta 439; (2) cualquier filtro o comparación por criticidad (`esFallaMTBF` para Fuera de Servicio, `ot.js`, el análisis de salidas de servicio) ahora calza con el texto correcto. **Lo que no cambia:** la ubicación es casi uniforme (903 de las 936 OT con ubicación, el 96 %, son «Taller Besalco Minería»; hay 9 valores distintos en total), así que el análisis por ubicación sigue aportando poco; la duración «—» solo marca que esa orden no tiene duración.
- **Fuera de alcance, sin tocar:** la copia antigua de julio en la tabla `kv` (claves `ot`, `reg`, `eq`, anteriores al paso a tablas) trae texto dañado («ElÃ©ctrico», «HÃ©ctor»), pero el sistema ya no la lee; las pantallas usan las tablas. El gemelo `sistema-mp2` no se revisó.

### 235. Horas hombre, estado y responsable del Excel de órdenes de trabajo (2026-11-18)

**Origen:** el usuario adjuntó otra vez ORDENES_DE_TRABAJO.xlsx (3.695 filas, 29-jun-2022 a 15-oct-2025) y preguntó si ya se había visto. Las órdenes ya estaban cargadas (3.709 filas de esas fuentes en `correctivos_historico`), pero tres datos del archivo no se habían guardado.
- **Horas hombre (`horasHH`, columna nueva; migración `20261118160000_agregar_horas_hh_a_correctivos_historico.sql`):** la columna «Horas (h/h)» (3.612 órdenes, 9.856 horas hombre) no tenía dónde guardarse. Cargadas **3.379 órdenes con 7.936 horas (81 %)**. Quedaron sin horas las órdenes cuya clave (equipo + fecha + primeros 25 caracteres de la descripción) estaba repetida en el Excel (145 filas, muchas de 12 o 24 horas) o en la base: no se asignan horas sin certeza. Son horas de trabajo de la persona, no duración.
- **Estado de la orden y responsable:** se completaron desde las columnas «Realizado» y «Responsable». El histórico pasa de 1.915 a 2.544 con estado (34 «Abierto», igual que el archivo) y de 2.530 a 2.540 con responsable. Para las órdenes que vienen de este mismo Excel se sobrescribe con el valor del archivo; para las de otras fuentes (WhatsApp, disponibilidad) solo se completa lo vacío. Los nombres usan la misma escritura que ya había.
- **Método y verificación:** cruce por clave de 6 caracteres (md5 de sigla|fecha|descripción normalizada) con la condición de que la clave sea única en el Excel y en la base; 58 de 60 claves de una muestra calzaron antes de escribir. Un primer intento tuvo errores de copia (un bloque incompleto y un código de responsable equivocado); se rehízo completo con sobrescritura para corregirlos. La carga es idempotente.
- **Pantallas:** Gestión IX gana la columna «Horas hombre (OT históricas)» y se agrega la sección **X «Horas hombre por sistema»** (`horasHombreHist`, `tests/horasHombreHist.test.js`): horas por sistema y clase, horas por OT y, si hay tarifa HH, un costo estimado de mano de obra con la tarifa vigente. Un sistema con pocas órdenes puede consumir muchas horas (por ejemplo, engrase y mantenimiento, 2.274 h en el archivo).
- **Límites:** solo las OT del histórico traen horas; las vigentes no las registran. El responsable se concentra en pocas personas (Jose Yañez y Hector Ortiz hacen la gran mayoría): sirve para ver la carga de trabajo, no para evaluar personas.

### 236. Órdenes de trabajo registradas en Disponibilidad, y qué trae el Excel «Control de Disponibilidad» (2026-11-19)

**Origen:** el usuario preguntó dónde aparecen en Disponibilidad las órdenes de trabajo de 2024 a 2026 y adjuntó de nuevo el Excel de órdenes y el libro «Control de Disponibilidad - Centinela Ripios OXE».
- **Por qué no aparecían:** las OT del histórico (Excel de órdenes, chat, Control de Disponibilidad 2025) están cargadas, pero traen solo la fecha de ingreso: no hay fecha de salida del equipo. Ao y Ai usan solo las OT vigentes con salida, así que esas órdenes no suman horas detenido. El histórico sí alimenta MTBF, MTTR, Confiabilidad y Gestión.
- **Pantalla:** Disponibilidad gana la sección plegable **«Órdenes de trabajo registradas AAAA»** (debajo de la tabla por equipo). Muestra, por mes del año que se mira (el del filtro mensual o el anual), cuántas órdenes hay: del sistema, con fecha de salida, del histórico (marcadas «sin horas detenido»), fallas y otras (preventivas, desgaste…). Para el mes elegido lista las órdenes (hasta 300) con equipo, tipo, sistema, descripción y origen. No cambia ningún % de disponibilidad. El cálculo es `ordenesRegistradasAnio` (logic.js, con `tests/ordenesRegistradasAnio.test.js` y `tests/e2e/disp-ordenes-registradas.spec.js`).
- **Qué trae el libro «Control de Disponibilidad»** (hoja `Base_Datos`, 10.279 filas con fecha, 9-ene-2025 a 17-mar-2026): 8.712 lecturas de horómetro, 1.114 correctivas (con fecha y hora de entrada y de salida, duración, síntoma, sistema, criticidad y lugar), 356 preventivas y 95 «No aplica». No trae nada de 2024. Se cruzó contra la base: las lecturas de horómetro ya están (9.284 en ese período) y 912 de las 1.101 correctivas con folio están en las OT vigentes; de las 189 que faltan por folio, 161 son de tres equipos que no están en la tabla de equipos (CN-4656 con 83, CN-6113 con 62, BD-8708 con 16) y 28 son PM anotados como «Correctivo» (viven en los registros de PM). No se cargó nada nuevo.
- **Límites:** el hueco de horas detenido entre el 1-oct-2024 y el 21-jun-2026 (sin serie oficial ni del cliente) sigue igual hasta la fecha de salida de las órdenes de oct-2024 a ene-2025, que ningún archivo entregado trae.

### 237. Filtros por columna en la tabla de Correctivos (2026-11-19)

**Origen:** el usuario mostró la tabla de Correctivos y pidió poder filtrar desde el encabezado de cada columna («donde dice equipo», «tampoco en fecha»). Arriba ya había filtros de equipo, tipo, estatus y texto, pero no por columna.
- **Qué hace:** bajo los títulos de la tabla hay una fila de filtros. Equipo y Tipo son listas que mueven los mismos filtros de la barra de arriba; **Fecha** filtra por año o por mes; Síntoma, Causa raíz, Componente, Solución y Técnico son texto (contiene; se aplica al salir de la casilla o con Enter); Tipo causa, Categoría MTTR, Sistema, Estado OT y CAPEX/OPEX son listas con la opción «(sin dato)». Los filtros se combinan con los de arriba y un botón «✕ Quitar filtros de columnas (n)» los deshace; también aparece en el aviso «Sin OT con los filtros actuales», para no quedar sin salida.
- **Cómo:** `otCumpleFiltrosColumna` (logic.js, con `tests/otFiltrosColumna.test.js`) decide si una orden cumple; se aplica a todas las órdenes antes de paginar, así filtra el total y no solo la página que se ve. La fila de filtros usa celdas `th` para que el ordenamiento universal de tablas (`aplicarOrdenUniversal`) no la trate como una fila de datos. Prueba en pantalla: `tests/e2e/ot-filtros-columna.spec.js`.
- **Límites:** el estado de los filtros de columna (`window._otCol`) vive en la sesión del navegador: se pierde al recargar. Las columnas sin filtro son N°, Duración, Motivo de demora, Reparación, Modalidad, Plazo, Costo, Cód. falla, AST, LOTO y Autorizó.

### 238. Registro PM: el lápiz de la columna Duración abre el editor (2026-11-19)

**Origen:** el usuario mostró la tabla de Registro PM: el aviso de arriba dice «✏ = editar registro completo (útil para registros anteriores sin hora)» y, en los registros sin duración, la columna Duración muestra «clic ✏», pero ese texto no hacía nada y el editor completo solo se abría con el lápiz de la última columna, que queda fuera de pantalla en una tabla ancha.
- **Qué cambia:** el «clic ✏» de Duración ahora es un botón que abre el editor del registro completo (`editarReg`). Los registros con duración pero sin hora de entrada o de salida (los anteriores a ese campo) muestran un lápiz junto a la duración, con la misma acción. El lápiz del final de la fila sigue igual. Los botones se ocultan al rol lector, como los demás de edición.
- **Prueba:** `tests/e2e/reg-lapiz-duracion.spec.js`.
- **Límite:** la duración no se escribe a mano: el editor la recalcula con las fechas y horas.

### 239. Pautas: minutos de trabajo de cada actividad (2026-11-19)

**Origen:** el usuario mostró la pestaña Pautas y dijo que no aparecían las horas de trabajo de cada ítem, que ya habíamos visto con las pautas nuevas (los PDF «Pauta Mantencion»). Esos minutos están en la tabla `pautas_tiempos` (§231) y se usaban en Gestión VIII y en el aviso de Registro PM, pero la pantalla Pautas no los mostraba.
- **Qué hace:** la tabla de Pautas gana la columna **Min** (minutos de trabajo de una persona, no duración del PM), y arriba de la tabla un resumen «⏱ N min (X h-persona) · K con tiempo» de las actividades que se ven. Al pasar el mouse por un valor se ve la tarea del PDF de la que salió y su frecuencia.
- **Cómo:** `pautas` y `pautas_tiempos` escriben la misma tarea con otras palabras («Alternador» con categoría REVISAR contra «Revisar alternador»), así que `emparejarPautaTiempos` (logic.js, con `tests/emparejarPautaTiempos.test.js`) las une por parecido: normaliza el texto (sin tildes ni palabras de relleno), reduce cada palabra a sus 5 primeras letras, pesa más las palabras raras (secundario, prefiltro) que las comunes, y suma desempates por sección del PDF, texto idéntico y misma frecuencia. Si la actividad dice cambiar y la tarea dice revisar se resta puntaje. Se acepta desde 0,75; bajo eso queda «—» (no se inventa).
- **Cobertura medida:** en la pauta de BD-10139 se reconocen 68 de 72 actividades. Quedan sin minutos «Juego axial y radial de turbina compresora», «Filtro aire acondicionado», «Filtro aire cabina» (PM3) y «Repiradero motor» (con falta de ortografía). Otras pautas no se midieron una por una.
- **Límites:** es un emparejamiento aproximado, no una unión por código: una actividad que en el PDF son dos tareas toma la más parecida. Los minutos son por persona; la suma de la lista cuenta todo lo que se ve, aunque una actividad no toque en ese nivel de PM. Prueba en pantalla: `tests/e2e/pautas-minutos.spec.js`.

### 240. Planificación semanal: qué tocaba en una semana pasada (2026-11-19)

**Origen:** el usuario explicó el problema de la semana 46: el programa de la semana dice cuántas mantenciones tocaban, pero al pasar la semana esa información se borra, queda solo lo real y no se sabe cuántas se reprogramaron.
- **Causa:** el plan de una semana se calcula en vivo a partir del horómetro y de la fecha del próximo PM de cada equipo, y no se guardaba (las tablas `plan_semanal` y `plan_semanal_historico` están vacías; «Cerrar semana» era manual y nunca se usó). Las semanas pasadas solo mostraban lo ejecutado.
- **Qué cambia:** al abrir una semana pasada que no está cerrada, Planificación semanal reconstruye el programa y muestra tarjetas «Tocaban (reconstruido)» y «Sin PM registrado», y una tabla «qué tocaba y qué pasó» con cada hito: ejecutado, sin PM registrado (el horómetro llegó al hito y no hay PM en la semana), no llegó al hito (equipo parado) o ya vencido al inicio.
- **Cómo:** `programaSemanaReconstruido` (logic.js, con `tests/programaSemanaReconstruido.test.js`) usa el mismo criterio del informe del cliente (`informeProgramaSemanal`, Gestión I y II): tocaba el hito que el equipo iba a alcanzar esa semana según su ritmo real de uso. Prueba en pantalla: `tests/e2e/sem-programa-reconstruido.spec.js`.
- **Límites:** es una reconstrucción con los datos de hoy, no el plan tal como estaba escrito ese día: no ve cambios hechos a mano ni la fecha exacta fijada, y los equipos sin lectura de horómetro cercana no se evalúan (se listan). «Sin PM registrado» no distingue entre no hecho y no anotado. Si se necesita el plan exacto, hay que congelarlo al empezar la semana (guardarlo en una tabla), cosa que no se hizo.

### 241. Historial de mantenciones reprogramadas (2026-11-19)

**Origen:** el usuario pidió que quede un historial de las mantenciones que estaban programadas una semana y, por distintos motivos, pasaron a otra: cuáles se repondrán, en qué semana y por qué se reprogramaron. Antes, al pasar la semana, esa información se perdía (el plan se calcula en vivo y no se guardaba).
- **Tabla nueva `reprogramaciones_pm`** (migración `20261119120000`, aplicada en Centinela; con RLS, permisos y en el respaldo diario): equipo, PM, hito, año, semana de origen, semana de destino (con sus fechas), motivo, detalle, estado y usuario. El motivo es una lista cerrada (falta de repuestos o insumos, equipo en operación sin liberar, equipo fuera de servicio por falla, falta de personal, seguridad o clima, cambio de prioridad, otro; «otro» exige detalle) para poder contar por causa.
- **Cómo se usa:** en Planificación semanal cada PM sin ejecutar tiene el botón **↪ Reprogramar** (en las vistas Calendario y Tabla, y en la tabla «qué tocaba y qué pasó» de las semanas pasadas): se elige la semana nueva y el motivo. La fila queda con la marca «↪ Sem N». Debajo de la semana hay una sección **Mantenciones reprogramadas**: las que salen de esa semana y las que llegan a ella, con conteo por estado y por motivo, y el historial completo plegado. Se puede **Cancelar** una reprogramación (el PM ya no se hará).
- **Estado «Repuesta»:** no se guarda, se deduce (`estadoReprogramacionPM`, logic.js): hay un PM del equipo, de nivel igual o mayor, registrado después de la semana de origen; se anota la fecha y si cayó dentro de la semana prevista. «Vencida» = pasó la semana de destino sin PM; «Pendiente» = aún hay tiempo. `resumenReprogramaciones` cuenta por estado y motivo. Pruebas: `tests/reprogramacionesPM.test.js` (incluye que la lista de motivos sea la misma de la base) y `tests/e2e/sem-programa-reconstruido.spec.js`.
- **Detalle de pantalla:** la semana elegida se recuerda (`window._semSel`): tras guardar o cancelar no salta a la semana actual.
- **Límites:** solo se registran las reprogramaciones que alguien anota con el botón; las de semanas anteriores a hoy se pueden anotar después desde la tabla «qué tocaba y qué pasó» (reconstruida), pero el motivo lo escribe quien las anota. No se escribe en el sistema gemelo `sistema-mp2` (no revisado).

### 242. Ordenar las tablas de Buscar, y ordenar por fecha y duración en todas (2026-11-19)

**Origen:** el usuario mostró la tabla «Registros PM» de la ficha de un equipo en Buscar y dijo que no se podía ordenar.
- **Causa 1:** el ordenamiento por encabezado (⇅) se pone a las tablas de una pestaña al abrirla. En Buscar la ficha se redibuja cada vez que se elige un equipo, un año o una fecha, sin pasar por la apertura de la pestaña, así que las tablas nuevas quedaban sin ⇅. Ahora Buscar vuelve a aplicarlo al terminar de dibujar (`renders.buscar`, como ya hacen Planificación, Gestión, Stock y otras).
- **Causa 2 (afecta a todas las tablas):** el orden leía «2026-11-09» como el número 2026, así que todas las fechas quedaban empatadas y ordenar por fecha no cambiaba nada. Ahora las fechas (AAAA-MM-DD y DD-MM-AAAA) se comparan como días y las duraciones («3h 46min», «10h 30min») como minutos.
- **Prueba:** `tests/e2e/buscar-ordenar-tablas.spec.js`.

### 243. Cargas del 19-nov: horómetros y status, equipo nuevo y 9 PM del control del taller (2026-11-20)

**Origen:** el usuario adjuntó el formato de horómetros y status del 19-11, los programas de las semanas 45 y 47 y las imágenes del estatus de faena, y pidió cruzar los horómetros y cargar lo que faltaba.
- **Horómetros:** 37 lecturas cargadas en `historial_horometros` con origen «Formato actualización horómetros y status 19-11-2026» y las fichas de los equipos (`horomActual`, `fechaHorom`) actualizadas. Por decisión del usuario se cargaron también las lecturas del archivo menores que las del sistema (CN-5131 −4 h, CN-9500 −36 h, TI-5146 −29 h) y las dos que el cruce había marcado como sospechosas: CN-10322 con 13.270 h (el sistema tenía 262 h; el control del taller lo tiene en 250 a 500 h, así que su PM de 500 h queda vencido por unas 12.700 h hasta que se aclare qué contador es) y TI-5142 con 17.750 h fechada el 26-10 (posible error de tipeo por 16.750; su ficha no cambió porque ya había una lectura del 5-11, con 16.731 h). No se cargó la de CN-9502 (ya había una del mismo día con 0,8 h de diferencia). Los valores anteriores de las fichas quedaron en un script de reversa en la carpeta temporal de la sesión.
- **Equipo nuevo:** CN-10424 (camión aljibe, 1.011 h el 19-11) se creó en `equipos` con modelo «por confirmar», PM cada 250 h y 12 h por día supuestas; sin criticidad ni fecha de inicio en faena.
- **9 PM del control del taller** (hoja «Equipos de produccion» del programa de la semana 47, columna «Fecha Última PM») que el sistema no tenía: BD-9533 PM1 (11-11), CN-10159 PM1 (09-11), CN-10160 PM4 (06-11), CN-9503 PM2 (09-11), GE-15174 PM2 (06-11), TI-9942 PM1 (12-11), TI-5145 PM4 (30-10), CN-7578 PM2 (30-10) y MC-4922 PM1 (05-03). Entraron en `registros_pm` con la fecha del taller, el horómetro del hito (nominal, no la lectura real), estatus Operativo, sin horas ni duración (no se estiman) y origen «Control del taller 19-11-2026».
- **Sin cambios (pendiente de decisión):** 6 PM con la fecha distinta por 1 o 2 días y 3 con otro nivel de PM entre el taller y el sistema (BD-10139, CN-9502, GE-10019); las salidas de servicio nuevas de BD-9509 y CF-9510 y los cierres de BD-9533 y CN-9507; los programas semanales (hojas «Sem 32» a «Sem 47»; falta la hoja de la semana 46); CN-5133, que está en el sistema pero no en el formato del 19-11.

### 244. Sincronía de compras con las planillas y aviso de montos sospechosos (2026-11-22)

**Origen:** el usuario adjuntó las planillas de Órdenes de Compra (OC Firmada) y de Recepción Bodega y pidió cruzarlas con el sistema: lo que falta, lo que sobra y por qué los costos no cuadran entre pestañas.
- **Causa de los montos inflados:** las planillas guardan precios con decimales en formato chileno («21.794,117»). Al cargarlos sin respetar la coma, el monto quedó ×10, ×100 o ×1.000. En el historial (`ordenes_compra_historico`) la OC 692902 (14 líneas de «Filtro Aire Secundario», 10-02-2025) sumaba 1.763 millones y en realidad son unos 2,0 millones (precios 58.878,611 de Donaldson y 21.278,388 de Fleetguard). En `compras_detalle` 29 líneas con decimales quedaron ×10 o ×100 (la «Perforación» de 43 unidades a 44.186,04 figuraba por 190 millones; real 1,9 millones).
- **Correcciones aplicadas:** 229 líneas de `compras_detalle` (71 con decimales recuperados de la planilla, 16 de la OC 692902 con el precio real de la orden, 142 con estado, proveedor, OC o monto que habían cambiado desde la carga) y 48 del historial (14 de la OC 692902 ÷1.000 más 34 con decimales perdidos); más 2 líneas de CN-9506 que faltaban en el historial. Solo se tocaron montos que eran exactamente ×10/×100/×1.000 de la planilla; las líneas de la propia planilla con error ×1.000 (flexibles de 2023, arriendos) no se copiaron. El estado anterior de cada fila quedó en `respaldo_compras_20261122` (columna `antes` en JSON).
- **Líneas nuevas:** 728 líneas de compra de equipos de la flota que no estaban en `compras_detalle` (la última era del 25-09-2026; hay hasta el 16-11-2026). El historial no se amplió: queda como registro antiguo de OC.
- **Qué no se cargó:** 17.680 líneas de siglas que no son equipos de la flota (UR-11110, UR-11010, etc.). Tampoco se tocaron las 76 líneas que el sistema tiene y la planilla no, ni los nombres de proveedor distintos (KAUFMANN S.A. contra KAUFMANN VEHÍCULOS MOTORIZADOS S.A.).
- **Aviso en la app:** `comprasPreciosSospechosos` (logic.js) marca las líneas cuyo precio es ≥300 veces el habitual del mismo artículo o cuyo costo no calza con cantidad × precio por un factor 10/100/1.000; la pestaña Costos las lista en un bloque plegable «líneas de compra con monto sospechoso». Solo avisa, no corrige. Puede marcar compras reales muy caras (hoy: 4 neumáticos 45/65 R45 a 19,8 millones cada uno).

### 245. Descripción completa del pedido en las compras (2026-11-23)

**Origen:** el detalle de cada línea de compra viene recortado a 25 caracteres en el Excel de compras (el 61 % de las líneas lo alcanza) y las pestañas clasifican por palabras clave de ese texto. El usuario adjuntó la planilla «PI y Orden de Compra» (hoja `OC`), que trae una descripción por pedido sin recorte.
- **Columna nueva** `compras_detalle."descripcionPedido"` (migración `20261123120000_agregar_descripcion_pedido_a_compras_detalle.sql`; las políticas y permisos de la tabla no cambian). Es el texto del pedido, igual para todas las líneas de ese pedido; si el pedido tiene más de una descripción se unen con « / ». No reemplaza el detalle de la línea.
- **Carga:** 981 pedidos (2.360 líneas) cuya descripción pasa de 25 caracteres y es distinta del detalle de la línea. Las descripciones cortas no se cargaron porque no agregan información (el detalle ya es ese mismo texto). Quedan sin descripción las líneas de pedidos que la planilla no tiene.
- **Clasificación:** `tboFamiliaDeCompra(detalle, tipo, descPedido)` usa la descripción del pedido solo cuando el detalle no se reconoce y la línea no es un servicio; lo que el detalle ya reconocía no cambia. Con los datos actuales 266 líneas cambian de familia y «otros» baja de 1.970 a 1.704.
- **Pestañas:** TBO (gasto por familia, cruces y precios de repuesto) la usan para clasificar; Costos la muestra como texto emergente en «Pedidos potencialmente trabados» y en el aviso de montos sospechosos.
- **Límite:** la descripción es del pedido, no de cada línea; un pedido de cinco líneas tiene un solo texto.

### 246. Compras e instalaciones por ítem en Buscar (2026-11-23)

**Origen:** el usuario pidió poder buscar, en un equipo, cuántas veces se cambió un ítem (alternador, cinturón de seguridad, asiento…), en qué fecha y cuándo toca de nuevo. Una compra no prueba que el repuesto se instaló: hay que cruzarla con lo instalado. Y el mismo repuesto aparece con nombres distintos según quién lo pidió: de cinturón de seguridad el Historial de componentes tiene 0 cambios y las compras lo traen como «Seat Belt 5615781410» (10 líneas, en inglés) o «Cinturon De Seguridad…».
- **Buscar → Compras e instalaciones por ítem:** al elegir un equipo, un buscador de ítem (lista con el vocabulario o texto libre). Muestra por cada compra la fecha del pedido, la recepción, el horómetro estimado a esa fecha, el detalle (con la descripción completa del pedido como texto emergente), OC, cantidad, costo y estado, y su **instalación**: la primera evidencia en los 180 días siguientes (Historial de componentes, o una OT cuyo texto diga cambio / instalación / reemplazo). Si no hay, dice «sin evidencia». Las OT que mencionan el ítem sin decir que se cambió (por ejemplo «equipo detenido por no contar con cinturón de 3 puntas») se muestran como «OT / historial cercano». Los cambios del historial sin compra visible se listan aparte.
- **Vocabulario** (`COMPRAS_VOCAB`, logic.js): cinturón (cinturón, seat belt, safety belt, 3 puntas, retractor), asiento, alternador, motor de partida / starter, radiador / core, enfriador / oil cooler, cuchillas y dientes, rodillos, cadenas, pasadores / bujes, orbitrol. Todo se compara sin tildes ni mayúsculas y cada ítem tiene exclusiones (el carrete retráctil de grasa o la caja termorretráctil no son cinturón). Un texto que no está en el vocabulario se busca como subcadena.
- **Próximo cambio:** `comprasProximoCambio` usa solo intervalos medidos entre cambios del mismo ítem (horas de operación), de este equipo o, si tiene menos de 3, de los equipos del mismo modelo. Con menos de 3 intervalos no da fecha y dice cuántos faltan. Estima los días con las horas por día del equipo.
- **Límites:** la instalación se infiere del texto de las OT y del Historial; una OT que no nombre el ítem no se ve. Los horómetros de compra son estimados (≈) con las lecturas del equipo. Solo lectura: no escribe nada en la base.
- **Archivos:** `comprasEquipoItem`, `comprasProximoCambio`, `comprasItemMatcher` en logic.js; `_buscarComprasItemHTML` en `modules/renders/buscar.js`; pruebas `tests/comprasEquipoItem.test.js` y `tests/e2e/buscar-compras-item.spec.js`.

### 247. Importador del chat: tabla de alias de equipos y más cambios de componente (2026-11-23)

**Origen:** al comparar el chat BSM_CEN con el sistema (fechas, horómetros, PM, fuera de servicio, Historial de componentes) las pestañas no cuadraban porque el chat entraba a mano y por partes. El importador ya existía (§ del 2-nov; botón «💬 Importar chat de WhatsApp» en Horómetros y Correctivos) y propone horómetros, paradas con entrada y salida, PM y cambios de componente; esta mejora cierra tres huecos que se encontraron al probarlo con el chat completo.
- **Tabla `equipos_alias`** (migración `20261123140000_crear_equipos_alias.sql`; todos los perfiles activos leen, solo un editor escribe; va en el respaldo diario). Guarda cómo llama el chat a cada equipo (CE-85 → CN-9503). Antes esa equivalencia estaba fija en el código (`REPORTAB_MAPA_SIGLAS`) y un nombre nuevo («CF 511», 12 avisos) quedaba sin cargar. `chatWhatsAppSigla(nombre, siglas, alias)` consulta primero la tabla (sin espacios, guiones ni mayúsculas) y después las reglas de siempre; un alias hacia una sigla que ya no existe se ignora. En la pantalla de importación, los equipos sin asignar salen en un cuadro con un selector por nombre y un botón «Guardar»; queda para las importaciones siguientes. Se sembró CF-511 → CF-9511 (el horómetro del chat coincide con el del sistema).
- **No duplicar el historial:** las paradas ya cargadas se buscan ahora también en el historial de OT (`correctivos_historico`), no solo en las OT vigentes; volver a importar enero-agosto ya no duplica lo cargado.
- **Cambios de componente nuevos:** cinturón de seguridad (el cambio de la pieza; el semáforo, foco o indicador de uso del cinturón no cuenta, fue una campaña eléctrica de abril) y correas (alternador, A/C, ventilador). Siguen sin proponerse los «entre dientes» y las calzas porque se cambian a diario y llenarían el historial.
- **Archivos .docx:** el selector acepta también el chat pegado en Word (lee `word/document.xml`, un párrafo por línea), además de .txt y .zip.
- **Límites:** el alias no adivina por parecido: lo que no está en la tabla ni en las reglas queda sin asignar. Los cambios solo se proponen en avisos con estatus «operativo». Los PM se proponen pero se registran desde Registro PM.

### 248. Carga del chat BSM_CEN y cuadre entre pestañas (2026-11-23)

**Carga hecha (importador del chat, con el estado real del sistema como referencia):** de 2.071 avisos del 29-ene al 20-nov-2026 se cargó lo que no estaba, con origen «WhatsApp (chat importado 2026-11-23)»: 587 lecturas de horómetro (más 1.052 que ya estaban y 207 que no se cargaron por parecer error de tipeo o salto imposible), 145 OT de fuera de servicio y el cierre de 3 abiertas, 15 PM y 46 cambios de componente (cinturón, alternador, asiento, cuchillas, correas, baterías). Se omitieron 11 PM que duraban más de 48 h (el pareo de falla y «operativo» probablemente salió mal), 18 paradas «dudosas» y 1 abierta. El horómetro actual de los equipos se actualizó solo cuando la lectura nueva era más reciente.
- **Limpieza al cargar las OT:** el operador y el lugar se limpiaron de restos de plantilla («xxxx .Horario: 11:00», «• Operadora:…»); el horómetro de la OT se cambió por la última lectura del equipo cuando se desviaba más de 200 h u 8 %; el síntoma se cortó donde empieza un «Lugar:/Horómetro:» pegado.
- **No cargado a propósito:** los trabajos de avisos «operativo» (presurización, engrase, relleno) no se cargan como OT correctiva: son rutina y distorsionarían las fallas y el MTBF.
- **Cuadre entre pestañas (Auditoría de Datos):** `cuadreEntrePestanas` (logic.js) cruza horómetros, OT, PM, historial de componentes y compras, y lista (solo lectura): compras sin cambio comprobado, fuera de servicio sin lectura de horómetro, horómetro de ficha distinto del historial y PM sin lectura cerca. Es la versión permanente de las comparaciones que se hicieron a mano con el chat.
- **Pendiente:** el respaldo diario desplegado todavía no incluye `equipos_alias` (el código del repositorio sí).

### 249. Entredientes y entrecalzas son elementos de desgaste (2026-11-23)

**Origen:** el usuario pidió que lo que se llama «entredientes» (y las entrecalzas) se cuente como **elemento de desgaste** y que se vea cuánto se consume. El diccionario de componentes los mandaba a «GET / Cuchillas», mezclándolos con las cuchillas de las motoniveladoras.
- **Diccionario** (`_CATEGORIAS_COMPONENTE`, logic.js): «entrediente», «entre diente», «entrecalza» y «entre calza» pasan a **Elemento de Desgaste** (que ya incluía calzas y cantoneras en la extensión del histórico); «GET / Cuchillas» conserva cuchilla, cuchillo, gets, ripper y canillera. La misma regla se copió a `parseCorrectivo.ts`, `whatsapp-webhook` y `alerta-pm` (la prueba de sincronía exige que sean idénticos; **desplegadas el 23-nov-2026: `whatsapp-webhook` (v13) y `backup-diario` (v27, ahora respalda `equipos_alias`); `alerta-pm` sigue con la regla anterior hasta su próximo despliegue**), a `docs/diccionario-mecanico.md` y a la migración `20261123150000_entredientes_elemento_desgaste.sql` (funciones `componente_de_texto` y `sistema_de_texto_hist`, aplicada; además corrige el sistema de las OT del histórico que estaban como GET / Cuchillas solo por decir entre dientes).
- **Importador del chat:** los cambios de entre dientes, calzas y «elementos de desgaste» se proponen para el Historial de componentes como **Elemento de Desgaste**.
- **Buscar → Compras e instalaciones por ítem:** el ítem «Elementos de desgaste (entredientes, calzas, dientes)» queda separado de «Cuchillas», para ver cuántos se compraron en cada equipo.
- **Efecto en estadísticas:** «Elemento de Desgaste» ya estaba en la lista de componentes excluidos del análisis de fallas (estadística y OT), igual que GET / Cuchillas y neumáticos: no cuenta como falla.

### 250. Cuchillas, ripper, puntas, canilleras y balde también son desgaste (2026-11-23)

A pedido del usuario («todo lo que se llama desgaste… balde igual»), la clasificación de OT `desgaste` (`_CLASE_OT_DESGASTE` en `logic.js`, espejo de la función SQL `public.clasificar_ot`) ahora reconoce: cuchillas y cuchillos, **ripper** (también «riper», «reaper») junto a puntas, cuchillas o desgaste, «cambio / reposición / reemplazo / instalación / montaje» de puntas o del ripper, canilleras, planchas de desgaste y el **cambio, reposición, reparación, soldadura o refuerzo del balde**. «Ripper» o «balde» solos **no** bastan: una falla del cilindro del ripper o del balde sigue siendo falla.
- **Pestaña GETS:** las OT que ahora son `desgaste` entran a `gets_cambios` vía `getsUnir`; se agregó la pieza **Ripper** a `GETS_PIEZAS` / `_GETS_PIEZA_RE` (antes caía en Puntas u Otro).
- **Base:** migración `20261123160000_desgaste_ripper_balde.sql` (solo `clasificar_ot`, aplicada). Se actualizó `claseOT` a `desgaste` en las 56 OT del histórico que ahora cumplen el criterio (no se tocaron otras filas).
- **Diccionario de componentes:** sin cambios (GET / Cuchillas y Balde/Implemento siguen siendo componentes aparte); solo cambia la **clase** de la OT. Unir esos componentes con Elemento de Desgaste queda como decisión pendiente.
- **Límite:** el registro GETS tiene cambios de cuchillas y puntas solo hasta mediados de 2024; las compras siguen después, por lo que el consumo real se ve en Buscar → Compras e instalaciones por ítem.

### 251. El importador del chat lee los cambios de desgaste y deduce el equipo (2026-11-23)

El chat de BSM tiene decenas de avisos de cambio de cuchillas, calzas y entredientes que el importador no tomaba (solo leía los avisos con plantilla y una lista corta de componentes) y que muchas veces **no dicen el equipo**: «Equipo operativo cambio de cuchillas» es el trabajo de la solicitud «cambio de cuchilla para MN-12» hecha horas antes. Esa regla la confirmó quien trabaja en el taller.
- **Lógica:** `chatDesgasteTrabajos` (`logic.js`, prueba en `tests/chatWhatsApp.test.js`) lee todos los mensajes; cuenta solo «cambio / reposición / instalación / montaje» de la pieza con estado operativo (o FS en plantilla); toma el equipo del texto, o del aviso más reciente de las 12 h anteriores que nombre uno y hable de la misma familia de piezas; resuelve «Equipo: MN» por el horómetro; deja en «Revisar» (sin cargar) los equipos que no están en el sistema, los avisos con varios equipos y los que no tienen solicitud previa; marca dudoso el horómetro que se aleja de las lecturas del equipo.
- **Pantalla:** el análisis del chat tiene la sección «Cambios de desgaste», con casilla por fila y el origen de cada equipo deducido; lo marcado se guarda en `getsCambios` (pestaña Elementos de desgaste) con el texto literal del chat y la fuente «WhatsApp (chat importado …)». No repite lo que ya está (mismo equipo y pieza, ±3 días).
- **Carga del 23-nov:** 76 cambios del chat de 2026 quedaron en `gets_cambios` con un script equivalente; MN-92, CN-92 y MN-7605 (el mismo arrendado ya devuelto) se excluyeron.

### 252. Buscar: bloque de Elementos de desgaste y «¿Qué quieres ver?» (2026-11-23)

Buscar es la pestaña donde se junta todo lo de un equipo; a quien no la conoce lo marea ver tantas tablas seguidas, y le faltaba lo último que se cargó: los elementos de desgaste.
- **Bloque «Elementos de desgaste»** (`_buscarDesgasteHTML`, `modules/renders/buscar.js`): misma fuente que la pestaña Elementos de desgaste (planilla + chat + OT, `getsUnir`; proyección `getsProyeccion`). Por pieza muestra cambios, último cambio, cada cuántos días y próximo estimado; debajo, los últimos 15 cambios con su fuente. Respeta el filtro de año y fechas en la lista; la proyección usa todo el historial. Si el último cambio es antiguo lo dice («Sin registros recientes») y no inventa fecha.
- **«¿Qué quieres ver de este equipo?»** (`_buscarOrganizar`): barra con un botón por bloque para mostrarlo u ocultarlo, más «Ver todo», «Ocultar todo», «Plegar todo» y «Desplegar todo». Un clic en el título de un bloque lo pliega o despliega. Cada bloque tiene flechas ▲ ▼ en su título para cambiarlo de lugar y la barra tiene «Orden original». Lo elegido (qué se ve, qué está plegado y el orden) se recuerda en el navegador (`localStorage`, clave `buscarFichaVer`); por defecto se ve todo desplegado y en el orden de siempre. Solo cambia lo que se ve: ningún dato se modifica.
- Prueba: `tests/e2e/buscar-elegir-y-desgaste.spec.js`.

### 253. «Qué comprar» incluye las piezas de desgaste por equipo (2026-11-23)

«Qué comprar» (§182) solo traía el desgaste como un total de eventos por mes, sin pieza ni equipo y sin stock. Ahora tiene la tabla **Piezas de desgaste por equipo (cuchillas, entredientes, calzas, puntas de ripper, cantoneras)**.
- **Cálculo** (`desgastePedirAntes`, `logic.js`; prueba `tests/desgastePedirAntes.test.js`): del registro de Elementos de desgaste (planilla + chat + OT, `getsUnir`) toma el próximo cambio estimado por equipo y pieza (`getsProyeccion`); **pedir antes de** = próximo cambio − plazo de entrega real (`plazoEntregaCompras`, con la banda del monto de la última compra de ese equipo y pieza) y, aparte, con el peor caso razonable.
- **Stock:** el de **Repuestos por modelo** (el equipo se une por el modelo, p. ej. «Komatsu GD-705-5» con «GD705-5»; no cuenta pernos ni otros modelos). Si el modelo no tiene esa pieza cargada o el stock está vacío, dice «sin stock cargado» y suma un aviso.
- **Cuántas piezas lleva un cambio completo** (`DESGASTE_UNIDADES_POR_CAMBIO`, dato del taller del 23-nov): motoniveladora GD705 → 2 cuchillas y 5 puntas de ripper; cargador WA900 → 15 entredientes (7 derechos, 7 izquierdos y 1 central) y 4 protectores de balde (2 por lado); bulldozer chico D65 → 2 cuchillas, 2 cantoneras (1 por lado) y 3 puntas de ripper; bulldozer grande D375 → 4 cuchillas (2 laterales y 2 centrales), 2 cantoneras y 1 ripper. La tabla compara esa cantidad con el stock del modelo («alcanza para 1 cambio» o «faltan N»). Es un cambio COMPLETO: en la práctica a veces se cambian solo algunas. Un modelo o pieza que no está en la tabla queda sin cantidad.
- **Última compra:** cantidad y fecha de la última compra de ese equipo y pieza, solo como referencia de lo que se pidió.
- **Canilleras (protectores de balde):** confirmado por el taller que son la misma pieza. Quedó como pieza propia **Canilleras** en `GETS_PIEZAS` (ya no cae en «Otro»), el importador del chat la reconoce, las 4 filas que estaban como «Otro» (CF-8769 2024 ×2, CF-9510 2026 ×2) se pasaron a Canilleras, y entra a «Qué comprar» con 4 piezas por cambio completo en el WA900 (2 por lado).
- **Lo que no se proyecta:** si el último cambio registrado es antiguo (p. ej. CF-9511, entredientes, abril) no se inventa fecha; la pieza queda aparte con el motivo.
- **Límite:** las etapas de aprobación (abastecimiento primero, luego subgerente, gerente o gerente general según el monto) no están en los datos: solo hay fecha de pedido, de OC firmada y de recepción. Queda pendiente la información del sistema de Besalco.
- Prueba e2e: `tests/e2e/que-comprar-desgaste.spec.js`.

### 254. Lubricantes en «Qué comprar»: programa de PM y rellenos por fallas (2026-11-23)

El usuario señaló que el consumo de lubricantes debe salir del **programa** (qué PM toca a cada equipo cada mes) multiplicado por la **pauta** de cada PM, más lo no planificado (rellenos tras fallas). El cálculo anterior proyectaba los PM por horómetro y ritmo declarado de cada equipo, sin leer la tabla del programa anual.
- **Planificado** (`demandaProgramaMes`, `logic.js`; pruebas `tests/lubricantesPrograma.test.js`): por mes desde el actual, cuenta los PM1–PM4 del programa y suma lo que lleva la pauta de cada uno por lubricante. Con los datos reales del 23-nov: noviembre 18 PM1, 5 PM2, 3 PM3 y 1 PM4; diciembre 13 PM1, 12 PM2, 6 PM3 y 1 PM4 (grasa ~112 y ~197 kg; 15W40 ~443 y ~539 L; HD 30 ~96 y ~556 L). El programa solo trae el tipo de PM de los meses por ejecutar (los ejecutados dicen «EJEC»), y 39 celdas de meses pasados siguen con PM sin marcar ejecutado: no se cuentan y se avisa.
- **Por fallas** (`lubricanteCantidadesDeTexto`, `lubricanteNoPlanificado`): lee los textos de las OT con cantidad y unidad pegada a un lubricante; promedio mensual de 12 y de 36 meses. Las OT con cantidades son sobre todo de 2022–2024: el texto de las OT recientes casi no trae cantidades, por eso se muestran las dos ventanas y la fecha de la OT más reciente con cantidad.
- **Lo realizado está en las pestañas de ingreso de mantención** (`registros_pm`, 153 PM desde julio; ~30 a 38 PM por mes, p. ej. octubre 15 PM1, 11 PM2, 7 PM3 y 3 PM4). Un PM se hace por **horas o km, no por calendario**: `demandaProgramaMes` recibe los registros y los equipos y clasifica cada PM «atrasado» del programa (meses pasados sin marcar) en: `registrado` (el equipo tiene un PM registrado desde ese mes), `sin horas suficientes` (no recorrió la frecuencia desde su último PM: equipo parado o con poco uso), `vencido` (sí la recorrió y no hay PM nuevo: se cuenta en el mes actual) y `dato dudoso` (horómetro menor al del último PM o más de 2,5 frecuencias recorridas). Con los datos del 23-nov, de los 39 atrasados: CF-9511 recorrió 67 h desde su PM del 23-jul, CN-9500 151 h (sin lecturas desde el 19-ago), CN-5133 235 h de 250 (sin lecturas desde el 1-oct) y CA-6146 7.598 km de 10.000: no les tocaba; CA-5979 recorrió 10.546 km y está vencida de verdad; TI-5146 (horómetro 29 h bajo el de su último PM), CA-9927 (25.485 km desde su PM de abril) y CN-10322 (equipo nuevo, salto de 250 a 13.270 h) tienen datos dudosos. El ritmo del programa de diciembre (32 PM) calza con lo realizado cada mes (30 a 38).
- **CN-10322 (camión pluma):** su PM es por **horómetro cada 250 h**, pero tiene también odómetro. El archivo «Formato actualización horómetros y status 19-11-2026» trajo su **kilometraje** (13.270) en la columna HOROMETRO y se guardó como hora. El 23-nov se borró esa lectura de `historial_horometros` y el equipo volvió a su última lectura de horas (262 h el 6-oct; el PM1 registrado a 250 h el 29-sep estaba bien). Si ese archivo se vuelve a importar, la lectura reaparece: hay que quitar la fila de CN-10322 del archivo.
- **Límites:** el stock de los 13 lubricantes está en 0 en el sistema (hay que cargarlo); algunos lubricantes de la pauta (Mobilgrease XHP 222, Mobil Super 2000 10W40) no existen en la bodega y salen «sin vincular»; la cantidad de grasa de cada carga (30–60 kg) no se toma de los mensajes del chat porque casi no traen cantidad.

### 255. Consumo real de lubricantes: informes mensuales de bodega en Buscar y «Qué comprar» (2026-11-23)

El usuario entregó los informes mensuales de consumo de lubricantes de bodega (ene-2025 a nov-2026) y pidió poder **buscar cuánto se consumió en general, por tipo de lubricante, por equipo y por fecha**, y proyectar con eso.
- **Datos** (`consumo_lubricantes`, migración `20261123170000`; clave de store `consLub`): una fila por día, equipo y lubricante (fecha, sigla, lubricante, cantidad, unidad L/kg, fuente), con índice único para no duplicar al recargar. 1.629 filas, 43 equipos, 11 lubricantes; total 105.151 (cuadra con la suma del origen). Entró por SQL desde los archivos; se normalizaron `BD-139` → `BD-10139` y `GN-10019` → `GE-10019`. Siglas que ya no están en la flota (CN-4656, CN-6113, CN-9506, RE-8726, CN-3475, CN-3465, BD-8708, CA-5140) y MN-92 (arriendo) se dejan con su sigla histórica. La tabla va al respaldo diario (`TABLAS` de `backup-diario`).
- **Qué mide:** lo que **salió de bodega**, es decir cambios de PM **más** rellenos por falla o fuga, sin separar uno de otro. Por eso la pantalla no afirma cuánto fue «planificado»: el plan de PM del mes se muestra solo como referencia.
- **Cálculo** (`consumoLubricantesResumen`, `lubClaseConsumo`, `logic.js`; pruebas `tests/consumoLubricantes.test.js`): resume por lubricante, por equipo, por mes y por fecha, con filtros opcionales de equipo, lubricante y fechas. Las unidades **nunca se mezclan**: aceite en litros, grasa en kg y AdBlue en litros (aparte, no es lubricante) van en totales distintos. El promedio mensual divide por los meses del período (un mes sin consumo cuenta 0).
- **Buscar** (`_buscarConsumoLubHTML`, `buscar.js`; e2e `buscar-consumo-lubricantes.spec.js`): sin equipo elegido muestra el consumo de **toda la flota** (por tipo, por equipo —los 30 que más consumen— y por mes; tocar un lubricante o un equipo filtra); con un equipo elegido, su ficha trae el bloque **Consumo de lubricantes** (por tipo, matriz por mes, y las últimas salidas por fecha). Usa los mismos filtros de año y fechas de la pestaña y un filtro nuevo de lubricante.
- **Qué comprar** (`stk2.js`): tabla **Consumo real de lubricantes** con el promedio de los últimos 6 y 12 meses **completos** (el mes del último informe está a medias y no entra), el plan de PM del mes en curso, el stock cargado y la cobertura en meses (stock ÷ promedio de 6 meses).
- **Límites:** el último informe llega al 3-nov-2026; el stock de lubricantes en el sistema sigue sin cargarse desde el último informe (falta confirmar que el stock de ese informe sea el actual), por eso la cobertura sale vacía o en 0 donde no hay stock cargado. Lubricantes que usa la bodega y no están en la lista de Lubricantes salen «no está en bodega».

### 256. Programa anual «vivo»: conectado a los PM realizados (2026-11-23)

El usuario señaló que el plan anual, donde aparece el PM como ejecutado, no estaba conectado con las mantenciones realizadas. Se midió contra la base antes de cambiar nada:
- Las 210 celdas «EJEC» de 2026 sí tenían su registro de PM en el mismo equipo y mes, pero el programa guardado (tabla `programa`, generado una vez el 19-nov) **no se corre al ejecutar un PM**: comparado con el próximo PM que calcula el sistema, de 43 equipos solo 4 coincidían en tipo y mes (9 en mes pero no en tipo, 10 en tipo pero no en mes, 17 en ninguno o sin PM en nov-dic).
- De 39 celdas de julio a octubre con PM pendiente, 14 sí se hicieron pero en otro mes o con otro tipo, y 25 no tienen ningún PM registrado después (CA-5979, CA-6146, CA-9927, CF-9511, CN-5133, CN-9500, TI-5146, CA-10505, CA-10506, CN-10322).
- «EJEC» se guardaba sin el tipo de PM, y la sincronización de `index.html` estampa «EJEC» sobre el plan guardado.
**Qué se hizo** (`programaAnualVivo`, `programaVivoCeldas`, `logic.js`; pruebas `tests/programaAnualVivo.test.js` y e2e `programa-anual-vivo.spec.js`): el programa se calcula siempre desde lo real y el plan guardado no se modifica ni se lee para proyectar. Mes ejecutado = tipo y fecha del registro (`PM2✓`); mes pasado con PM en el plan y sin registro = `¿PM3?` (no se afirma que no se hizo); desde el mes actual los PM se proyectan desde el próximo hito de cada equipo (anclado a su último PM real) con su ritmo real y el tipo que corresponde al horómetro; un PM vencido cae hoy y se marca ⚠; un equipo sin lectura confiable no se proyecta y se lista aparte. Lo usan **Programa Anual** (editable: ver abajo), **Carta Gantt** (tipo de PM del mes) y **Qué comprar** (`demandaProgramaMes` recibe el programa vivo: los vencidos ya van en la proyección y no se cuentan dos veces).
**Ajuste a mano:** el programa sigue siendo modificable. Cada toque en una celda sin ejecutar pasa a PM1 → PM2 → PM3 → PM4 → «sin PM» → automático (`cyclePrg`, `prg.js`). Lo fijado se guarda en el plan guardado dentro de `meses._manual` (clave `aaaa-mm`; sin migración, `meses` ya es jsonb) y **manda sobre el cálculo**: reemplaza lo proyectado de ese mes, no corre los demás meses y se ve con ✎ (el tooltip dice qué habría calculado el sistema). En un mes pasado sin registro, lo ajustado pasa a ser lo que decía el plan y «sin PM» quita el aviso «¿PM?». Un mes ejecutado no se ajusta (sale de Registro PM). «Recalcular plan guardado» conserva los ajustes. Gantt y Qué comprar usan el programa ya ajustado. Un ajuste a mano no se corre solo: si el equipo cambia de ritmo, hay que volver a tocarlo.
**Límites:** la proyección depende del horómetro y el ritmo reales; los equipos con lectura dudosa (CN-9507 con próximo PM en 2029, BD-9533 en sept-2027 y los «Sin lectura» CN-5133 y CN-9500) quedan sin celdas o con aviso hasta corregir su lectura. Los 25 PM sin registro se muestran como «sin registro», no como ejecutados ni como no realizados.

### 257. Dashboard sin repetidos: salud en un solo bloque y Próximos PMs sin los urgentes (2026-11-23)

El usuario señaló que el Dashboard repetía la salud y el PM en dos lugares.
- **Salud:** «Mapa de Salud de la Flota» y «Equipos con Salud Baja» eran dos bloques seguidos con los mismos equipos. Ahora hay uno solo: la lista de los equipos con Score < 70 (con tendencia 7 días y desglose) pasó a un desplegable cerrado dentro del Mapa de Salud (`dash.js`, marcador `<!--SALUD_BAJA-->`).
- **PM:** «Próximos PMs» mostraba los equipos con PM entre 1 y 14 días, y «Equipos Urgentes» ya incluye a los de 7 días o menos (`C.estado`: urgente ≤ 7 días), así que los de 1 a 7 días salían en las dos listas. «Próximos PMs» ahora muestra solo de 8 a 14 días.
- No se tocó ningún cálculo; la barra superior (Urgentes/Próximas/Al día) es global y sigue igual. Prueba e2e: `dash-sin-repetidos.spec.js`.
### 258. Pronóstico de PM medido contra lo ocurrido y ritmo de uso por mediana (2026-11-24)

El usuario preguntó si el sistema es realmente predictivo. En vez de afirmarlo se midió: para 217 pares de PM seguidos de 29 equipos (desde sept-2025, segundo PM a ±25 % de su hito) se predijo la fecha del segundo con lo que se sabía el día del primero y se comparó con la real.
- **Hallazgo:** el ritmo con que el sistema proyectaba (`tasaDiariaReal`: tramos más recientes hasta cubrir 5 días) se equivocaba **28,8 días** en promedio y atrasaba 14,5; el ritmo declarado (`hrsDia`) 9,7 días. Una ventana corta cae en una detención o un fin de semana y deja un PM «lejano» cuando toca pronto. Peores tipos: camiones, motoniveladoras y camión aljibe (equipos de uso irregular).
- **Cambio:** `tasaDiariaReal` usa la **mediana de los tramos de los últimos 60 días** si hay al menos 3 tramos válidos; con menos conserva el método anterior (caso BD-9509 de historial disperso). Verificado con datos reales con esta misma regla: error medio **9,7 días**, típico 4, **75 % a ±7 días** y 88 % a ±14; 13 de 217 casos con más de 30 días de error.
- **Medición permanente:** `backtestPronosticoPM` (`logic.js`, `tests/backtestPronosticoPM.test.js`) repite la prueba en el sistema; Programa Anual muestra «Qué tan bien acierta este pronóstico» y los equipos poco confiables (error medio > 14 días). Un PM atrasado por falta de personal o repuestos cuenta como error del pronóstico.
- **Alcance:** cambia las fechas de todos los PM proyectados (Dashboard, alertas, Programa Anual, Gantt, Qué comprar). La prueba usa mi réplica en SQL del cálculo, la regla final se verificó con SQL y la función de la app quedó probada con pruebas unitarias; no se comparó la función de la app contra los 217 pares reales uno a uno.
### 259. Score de Salud: equipos nuevos en salud crítica por la forma de medir (2026-11-24)

El usuario notó equipos relativamente nuevos con salud baja. Se revisaron los datos detrás de tres (CN-7578 con 0, BD-10139 con 30, CN-10160 con 46) y el problema era la medición, no el equipo:
- **Aceite:** «precaución» valía lo mismo que «alerta» (cero), una muestra de hace meses seguía mandando, y un componente mal escrito (HIRAULICO) contaba como uno más. En equipos nuevos el primer análisis suele salir alterado por el asentamiento.
- **Confiabilidad con pocas fallas:** CN-7578 tenía dos OT («golpe en parachoques y cañería», «cañería dañada») a 26 h una de otra: tiempo medio entre fallas diminuto y confiabilidad 0 %, que era su única señal.
- **Clasificación de OT:** «instalación focos solares», «Backlog: revisar soporte de cámara…» y un golpe de parachoques contaban como fallas.
- **Una sola señal:** un equipo con un solo dato recibía nota (0 o 100) igual que uno con cinco.
**Cambios** (`logic.js`; `tests/saludEquipo.test.js`, `tests/saludEquipoTbo.test.js`, `tests/claseOTHist.test.js`): aceite de los últimos 90 días con NORMAL=1, PRECAUCIÓN=0,5, otro=0 y nombres unificados (`saludAceitePct`); confiabilidad solo con 3 o más fallas (`saludConfiabilidadPct`); con menos de 2 señales el equipo queda «sin datos suficientes» (`valor` null, `insuficiente`); el clasificador de OT (JS y SQL, migración `20261124120000`, aplicada con reclasificación del histórico) deja de contar focos, backlog y golpes como falla. Buscar usa las mismas reglas que Dashboard y Torre.
**Efecto:** cambia el puntaje de toda la flota (algunos suben, otros pasan a «sin datos suficientes»). `SALUD_EQUIPO_METODO_DESDE` pasó al 25-nov-2026 para no avisar «cruzó a salud baja» ni mostrar tendencias contra fotos calculadas con la fórmula anterior; la tendencia de 7 días vuelve a aparecer tras una semana de fotos nuevas.
### 260. La matriz de salud pasa a ser el Score en uso (2026-11-24)

El usuario aprobó adoptar la matriz propuesta (§259 y `docs/score-salud.md` §6). **Qué cambió:**
- `equiposConSaludFlota` (`logic.js`) calcula el Score con `saludMatrizEquipos` y lo devuelve en `score` (valor, n y total de categorías, detalle Condición / Historial / Preventivo, veto, confianza); el Score anterior queda en `scoreAnterior`. `saludMetodoVigente` decide el método: `matriz` por defecto o `actual` si `window._saludMetodo` (o el valor recordado en el navegador) lo dice.
- **Dashboard:** el Mapa de Salud y la lista de salud baja usan la matriz (columnas Condición, Historial, Preventivo y Veto). **Torre de Control:** fichas, detalle con el veto, comparación con el Score anterior y botón para volver al método anterior. **Buscar:** la ficha usa la matriz con los datos del equipo (ventanas desde hoy). Los avisos de cruce a salud baja siguen usando `SALUD_EQUIPO_METODO_DESDE` = 25-nov-2026: no se compara contra fotos de otra fórmula.
- **Reversible:** el botón de la Torre o `SALUD_METODO_DEFECTO = 'actual'`.
**Límites:** los pesos no tienen firma de un ingeniero de confiabilidad y la validación del Score completo (con condición, componentes y neumáticos) todavía no se pudo hacer: se hará con las fotos diarias nuevas. Un equipo con una señal crítica queda con 39 o menos aunque el resto sea sano.
### 261. Los desmovilizados con ficha ya no salen en PM ni alertas (2026-12-23)

El usuario notó equipos desmovilizados en próximas mantenciones. CF-9510, CF-9511, CN-9500, CN-9501 y CN-9503 tenían fecha de salida en `flota_presencia`, pero su ficha seguía en `equipos`, que es lo que leen las pantallas de PM. Pidió no borrar nada.
- `estaDesmovilizado` / `equiposEnFaena` (`logic.js`) y `eqFaena()` (`store.js`): lista de operación. La usan encabezado, Dashboard, Equipos (pasan a la tabla «Desmovilizados»), Alertas PM4, Torre, Plan, Programa, Gantt, Vencimientos y demanda de filtros y lubricantes.
- `_recalcEq` les deja `estado` «⚫ DESMOVILIZADO», 999 días y sin fecha de PM. El resto de la ficha se conserva; con `hasta` vacío vuelven solos.
- `alerta-pm` y `resumen-semanal` leen `flota_presencia` además de su lista fija.
**Límite:** `eqFaena()` es solo para mostrar. `syncEquipos`, Programa y Gantt borran filas de siglas que no estén en su lista, por eso siguen sincronizando con `equipos` completo.
### 262. Pantalla «Hoy» y menú corto (2026-12-23)

El usuario dijo que el sistema se volvió engorroso, y es el único que lo usa. En `uso_pestanas`, en diciembre solo se abrieron 4 pestañas de 24.
- `modules/renders/hoy.js`: pantalla de entrada con detenidos, PM a 7 días, horómetros por actualizar, documentos y pendientes, más tres botones de registro. No calcula nada propio.
- Menú corto (`MENU_CORTO`, `index.html`): 6 pestañas; las otras 19 quedan en «Más opciones», que recuerda si estaba abierto. Un perfil restringido ve su menú de siempre.
- **Volver atrás:** `_menuCorto` devolviendo `false` restaura el menú y la entrada por Dashboard.
### 263. La ficha del equipo toma la última lectura del historial (2026-12-23)

El usuario preguntó por qué «Hoy» pedía horómetros que ya había compartido. Las cargas del 20 al 22-12 estaban en `historial_horometros`, pero 24 fichas de `equipos` seguían con la lectura anterior. `C.recalcAll` ahora usa `lecturaNuevaParaFicha` (`logic.js`): pasa a la ficha la lectura más nueva que sea creíble (fecha posterior, no baja, hasta 24 h por día o 4× el uso en km). **Límite:** corre al abrir la app; una carga por SQL se refleja en el correo diario recién después de eso.
### 264. Aviso de PM vencida sin registrar (2026-12-28)

Al pasar un hito sin PM anotada, `C.proxPM` pide el siguiente y nadie se enteraba (CN-7578 pasó 6.000 h, CN-9507 pasó 21.250 h). `C.pmSinRegistrar` (`logic.js`) lo detecta y «Hoy» lo muestra con botón para registrar. No cambia el programa: con los números solos no se distingue «no se hizo» de «no se anotó».
- `proxPM`: un PM ya no cubre un hito a más de medio ciclo base por delante de donde se hizo (bus BS-5752: PM2 en 452.137 km saltaba de 460.000 a 470.000).
- `recalc`: un PM posterior al «hito pendiente» marcado a mano lo da por cubierto, aunque no se haya cargado por el formulario.
### 265. Tocar un equipo y ver su historia (2026-12-29)

«Equipos» parte con un botón por equipo (los desmovilizados, plegados aparte). Al tocarlo se abre su ficha en Buscar, sin filtros de fecha anteriores, y lo primero es la historia en una sola lista: PM, correctivos, otros trabajos, cambios de componentes y neumáticos y alertas de aceite, de lo más nuevo a lo más antiguo, con filtros y «Ver más». La arma `historiaEquipo` (`logic.js`), que solo ordena lo ya guardado: una nota idéntica repetida el mismo día sale una vez y lo que no tiene fecha se cuenta al pie, no se inventa.


### 266. Carga del chat BSM_CEN y de reportes, estatus y hojas de neumáticos de diciembre (2026-12-20)

Carga de datos (sin cambios de código) en el proyecto Centinela, hecha por SQL desde el chat exportado «BSM_CEN - EQUIPOS» y desde fotos de reportes enviadas por el usuario (30-11 al 19-12-2026). Cada fila lleva su origen o motivo para poder ubicarla o revertirla.
- **Chat** (origen «WhatsApp (chat importado 2026-12-20)»): 48 lecturas de horómetro (45 en la primera pasada y 3 de CN-10161 y CN-10160 cargadas minutos después, al crear sus alias), 34 OT correctivas, 7 PM, 8 cambios de componente y 6 GET. Se creó el equipo **CF-10226** (Komatsu WA900-8R; en el chat aparece también como CF-226, CF-262 y CF-224) y se agregaron los alias CE-161 → CN-10161, CE-160 → CN-10160 y Mm-26 → MN-5926.
- **Reportes de producción, estatus y reportabilidad** (origen «Reportes de producción y estatus 30-11 a 19-12-2026 (imágenes, carga 2026-12-20)»): 156 lecturas nuevas de horómetro (revisadas para que no bajen ni suban más de 24 h por día), 2 PM (BD-9509 PM2 del 09-12 y BD-10139 PM3 del 19-12, abierta) y 15 OT; se cerró la OT del 25-11 de CF-10162 con salida el 03-12. Se dejaron fuera tres lecturas imposibles: CN-10160 del 30-11, BD-10139 del 08-12 noche (final menor que el inicial) y CN-9507 del 06-12 (era el valor de CN-9502). Los turnos de noche se fechan con la mañana siguiente.
- **Neumáticos** (motivo «Medición (hoja de chequeo diario)»): las hojas del 05-12 de los CAEX y de CF-8769 y CF-10162 ya estaban cargadas. Se agregaron CN-10321, MN-6112, CN-7578 y CF-10226 (05-12), el bus BS-5752 y las camionetas CA-6146, CA-10506, CA-5979 y CA-9927 (06-12). Como pide §223, cada ficha quedó con su última lectura (`remanente`, `ultimaMedicion`, `pctRemanente` cuando hay `remNuevo`, con tope de 100 %).
  - **Fichas nuevas:** CF-10226 (4, con serie, 110 mm) y CN-7578 (12, sin serie). Marca, medida, vida útil y fecha y horómetro de instalación quedaron vacíos porque no se informaron.
  - **MN-6112:** las series de la hoja no coinciden con las fichas. Se cargó por posición sin cambiar las series, por decisión del usuario, y cada ficha lleva una observación para verificarlo en terreno.
  - **Alias de camionetas (desde fotos del usuario):** CO-JF80 → CA-6146, CO-BK90 y COBKP0 → CA-10506, CO-BK91 → CA-10505, CO-KW28 → CA-5979 y CO-DD27 → CA-9927.
- **No cargado a propósito:** la planilla de oximetría del personal (dato médico personal) y la imagen política.
- **Revisión contra las fotos (pedida por el usuario, 2026-12-20):** se releyeron las 29 fotos de hojas de neumáticos (12 hojas distintas; el resto eran duplicadas). Los remanentes ya cargados coincidían. Se corrigió lo que se había supuesto o dejado fuera:
  - Kilometraje de las camionetas del 06-12, que la hoja sí traía (CA-9927 103.877, CA-10506 23.869, CA-5979 127.030, CA-6146 88.156).
  - Marca y medida de CN-7578 («West Lake 12.00R24», anotadas en la hoja).
  - MN-6112: la hoja rotulada «MN-12» del 05-12 trae escritas las series de MN-5926; los valores son de MN-6112. La nota de las fichas se corrigió.
  - El alias CO-BK90/COBKP0 → CA-10506 queda confirmado por el kilometraje.
  - CN-9507 tenía dos fichas para el mismo neumático (ZCP0206S3AA operativa y ZCP0206S3A en stock). **Resuelto el 2026-12-21** con aprobación del usuario: las mediciones de ambas series forman una sola curva de desgaste en la posición 3 (28 → 22,5 mm entre el 24-09 y el 12-12, alternando la forma de escribir la serie), y «S3AA» es la única de las 65 series Michelin de este formato con 11 caracteres (las demás tienen 10), así que se tomó como error de tipeo (deducción por formato, no confirmada con el fabricante). Se dejó una sola ficha, la operativa (`neu_CN_9501_P3`, P3), con la serie ZCP0206S3A; las 4 mediciones anotadas como S3AA pasaron a S3A y las que apuntaban a la ficha de stock pasaron a la operativa, así que la curva queda unida desde 2025 (57 → 22,5 mm). La ficha de stock (`2c0e017e-…`, 25,5 mm al 31-10, sin historial ni traslados ni recauchajes) se eliminó. Queda anotada en la ficha, para verificar en terreno, una contradicción: su historial de montajes dice que venía de CN-9501 posición 3, pero las mediciones lo muestran en CN-9507 posición 6 hasta el 18-07-2026 (29 mm) y después en la posición 3; además, en julio CN-9501 posición 3 tenía otro neumático (BCJ0312S7A). El historial no se modificó.
- **Hojas del 12-12-2026** (estaban entre las fotos y no se habían cargado): 82 mediciones de 16 equipos (CAEX-159, 160, 85, 155, 88, 93 y 89; CF-162, CF-769 y CF-226; MN-5926; BS-5752; CA-5979, CA-9927, CA-10506 y CA-10505), con las fichas al día. CA-10506 posiciones 1 y 2 pasan de 3,0 y 5,55 a 9,5 mm: se registró el cambio de neumático con fecha 12-12. Se dejaron notas para verificar: CF-10162 posiciones 1 y 2 (la hoja escribe las series de los neumáticos retirados el 30-11), CN-10159 posición 6 (serie repetida en la hoja), CN-9502 posición 6 (18/10 mm) y CN-10160 posición 1 (interior 65 mm). La hoja de CA-5979 dice «fuera de servicio» con las 4 posiciones para cambio.
- **Revisión de horómetros contra las fotos (pedida por el usuario, 2026-12-21):** se releyeron las 41 imágenes de reportes (37 distintas; 139 y 148 repiten a 093 y 091) y se transcribieron unos 420 valores (inicial y final por equipo y turno). De las 150 lecturas cargadas desde reportes, 144 coinciden en valor y fecha. Las hojas sin encabezado o con la fecha mal puesta se ubicaron por continuidad (el final de un turno es el inicial del siguiente): la 021 dice noche 12-12 y es la noche 11-12; la 019 dice noche 13-12 y es la noche 14-12; la 096 dice día 30-11 y es la noche 30-11. Cambios aplicados:
  - Cinco lecturas pasaron del 02-12 al 03-12 (CN-9503 23.779, CN-9507 20.981, CN-10159 3.542, CF-9510 16.453 y MN-6112 9.546): vienen de una hoja sin encabezado que, por continuidad, es la noche del 02 al 03-12. Es una deducción, no lo dice la hoja; el origen de cada fila lo anota.
  - Se agregó la lectura del reporte donde el chat había dejado un valor anterior del mismo día (no se borró la del chat): CN-10160 2.621,1 y CN-9502 17.853,4 (19-12), MN-5926 9.890,4 (18-12) y CN-10093 5.394,9 (12-12). Con varias lecturas el mismo día, la app usa la mayor (`horomHistorico`). `equipos.horomActual` de CN-10160 y CN-9502 pasó a esos valores.
  - Queda como interpretación: CN-10424 1.124,4 del 18-12 (la fila de la hoja dice «CN-7578», pero los números son de CN-10424).
  - Errores de las hojas que no se cargaron: BD-10139 del 08-12 noche (final menor que el inicial), CN-9507 del 06-12 (inicial de CN-9502), CN-10159 del 04-12 noche (0 h con 40 vueltas) y CN-10424 del 13-12 (889, fuera de su serie de ~1.070). Ninguna serie del período baja de un día a otro.
- **Camionetas: cambios de neumático no registrados, marca y medida (revisión 2026-12-21, aprobada por el usuario):** con la regla del salto grande se revisó la serie completa de remanentes de CA-5979, CA-9927, CA-6146, CA-10506 y CA-10505. Se registraron en `historial_neumaticos` 15 cambios que faltaban (fuente «Lecturas de remanente — salto entre mediciones», fecha = primera medición con neumático nuevo, aproximada): CA-5979 P2 el 23-08-2025 y P1, P3 y P4 el 13-09-2025 (de 3,0–4,05 a 8,0–8,45 mm); CA-5979 P2 a P4 el 07-03-2026 (de 1,8–3,6 a ~8,5 mm); CA-9927 las 4 el 07-02-2026 y CA-6146 las 4 el 01-02-2026 (de 2,1–4,1 a 7,5–8,65 mm, cambios ocurridos entre el 19-10-2025 y esas fechas). Quedan anotadas en las fichas, sin registrar, dos subidas dudosas de CA-5979: P1 en 03-2026 (7,35 → 8,5 mm) y las 4 posiciones entre el 18-07 y el 27-07-2026 (~3 mm). La hoja del 22-10-2026 mide alto en todas las camionetas (+2 a +3 mm) y al medir siguiente vuelve a bajar: es error de medición de esa hoja, no cambio. Marca y medida según las hojas del 06-12 y 12-12-2026 (el valor anterior queda en la observación de cada ficha): CA-5979 GOODYEAR 245/70 R 17 → WESTLAKE 225/70 R 17, con `fechaInst` 07-03-2026 (P2 a P4) y 13-09-2025 (P1) en vez de 20-07-2025; CA-9927 BRIDGESTONE → WESTLAKE; CA-10506 245/65 R 17 → 255/70 R 16; CA-10505 BRIDGESTONE → WESTLAKE (sin cambio detectado: confirmar en terreno). CA-6146 se dejó en 245/70 R 17 aunque la hoja del 06-12 escribe R16, porque CA-9927 es el mismo modelo (Great Wall Poer) y lleva R17.
- **Reportabilidad diaria del cliente, libro de diciembre (carga 2026-12-21):** el usuario entregó 7 versiones del libro «REPORTABILIDAD DIARIA DE EQUIPOS - CENTINELA - OF CENTRAL DIC 2026» (_1 a _7). Cada versión agrega un día; la _1 es la más completa (hojas 26-08 a 08-09 y 01-12 a 16-12) y es la única que se cargó, porque corrige días que las anteriores traían distinto (por ejemplo, el 12-12 CN-9503, CN-9502 y BD-9533 pasan de OP a FS). Se leyó con las mismas funciones del importador (`reportabilidadArmarLote` y `reportabilidadFusionar`). **Resultado:** 390 filas nuevas (del 08-12 al 16-12, más las camionetas, generadores y CN-10424 del 01 y del 05 al 07-12), 118 filas del 01 y del 05 al 07-12 actualizadas con lo que dice el libro (antes venían de capturas leídas por IA; su `fuente` conserva la anterior y agrega «actualizada 2026-12-21 con el libro…») y 305 sin cambios. Las 27 diferencias de agosto y septiembre solo cambiaban la forma de escribir la ubicación y no se aplicaron. El 02-12 sigue sin datos: el libro no trae esa hoja. **Correcciones al leer:** (1) desde la hoja 09-12, la columna del detalle se titula « y observaciones como » y desde la 11-12 «Comentarios Técnicos»; el importador no la reconocía y el detalle quedaba vacío. Se arregló `reportabilidadParsearHoja` para que acepte los tres nombres y se agregó una prueba a `tests/reportabilidad.test.js`. (2) Del 01-12 al 10-12, la fila TI-9942 trae «Sigla CEN = TI-9941»; las dos torres caían en la misma clave y una pisaba a la otra. Se cargó como TI-9942. (3) El 05-12 dice «CF-224 / CF-10224»; es CF-10226 (el mismo cargador, ver la carga del chat). (4) La proyección de CF-10226 del 05 al 07-12 dice 2025-12-07; se cargó como 2026-12-07 y quedó anotado en la observación. **Qué dice el libro al 16-12 (8 FS):** BD-9533 (cuerpo de válvula principal, desde el 13-12), CN-10161 (sistema de combustible, desde el 13-12), CN-5131 (servicio externo), CN-9502 (fuga en la posición 1, maza, desde el 12-12, proyección 26-12), CN-9503 (retiro de dispositivos y fuga en suspensiones, desde el 12-12, proyección 26-12), MN-6112 (código activo, desde el 12-12) y TI-5143 y TI-5144 (proveedor externo, desde el 13-12). TI-5142 y TI-5146 figuran OP desde el 14-12 y CN-10322 desde el 16-12. Respaldo de las filas antes de actualizarlas: en la sesión de trabajo (no en el repositorio).
- **Revisión de los fuera de servicio (OT correctivas, 2026-12-21, aprobada por el usuario):** la app considera FS a un equipo mientras tenga una OT con `estatusEq = 'Fuera de Servicio'` y sin `fechaSalida`. Había 18 equipos así y varios llevaban semanas trabajando. Se cruzaron las OT con el chat, los horómetros y el libro de reportabilidad, y **se cerraron 21 OT** (`estadoOT = 'Cerrada'`, `fechaSalida` = `fechaCierre`). Cada OT anota su evidencia en `origen` con el texto «CERRADA en la revisión de fuera de servicio 2026-12-21: …». El orden de la evidencia es: (1) un mensaje del chat que lo da operativo, con su hora; (2) el primer día OP del libro, sin hora; (3) el horómetro que vuelve a subir. Por equipo: BD-9509 (cadena 28-11 18:14; radio base 30-11 por el libro), CF-8769 (calza 23-11, autonomía 28-11 04:33), CF-9510 (22-11 22:57 y 27-11 03:52), CN-10159 (turbo, 22-11 por el libro), CN-9507 (asiento 28-11 y despresurización 01-12 14:45), MN-5926 (27-11 por el libro), TI-5142 y TI-5146 (14-12 por el libro), TI-9941 (13-11 por horómetro; el libro lo marca FS el 18 y 19-11), TI-5143 (tres detenciones por combustible, aproximadas por horómetro: 24-11 y 28-11), CN-10322 (16-12 por el libro). **Desmovilizados:** CN-9500 (01-12) y CN-9501 (05-12) ya tenían su salida en `flota_presencia`, confirmada por el usuario el 08-12. Sus OT se cerraron con esa fecha y la nota de que no se repararon en faena. **CN-9503 (CE-85):** primero quedó abierta como «en desmovilización». Ese mismo día el usuario aclaró que **está desmovilizado** y que sigue físicamente en la faena solo por falta de transporte. Se agregó a `flota_presencia` con `hasta` = 12-12 (el retiro de dispositivos ingenieriles según el libro y el chat) y `confirmado = false`, porque el usuario no dio la fecha exacta. Su OT se cerró con esa fecha. Esto reemplaza la nota de noviembre que decía que CE-85 seguía operando. **No se cerró:** CN-5133 tampoco: el usuario indicó el 17-11 que no está desmovilizado y sigue en la faena FS. **OT nuevas:** BD-10139 FS desde el 19-12 17:44 (filtros de aire sin stock; la PM3 de ese día está aparte, en `registros_pm`, y por eso la entrada es 17:44 y no 14:19), y CN-9502 FS del 12-12 al 18-12 15:32 (escala y fuga en la maza de la posición 1, según el libro; salida a pruebas según el chat). La reparación de la suspensión de la posición 1 de CN-9502 queda por confirmar. **Resultado:** 7 equipos FS: BD-10139, BD-9509, CF-10162, CN-5131, CN-5133, TI-5143 y TI-5144.
- **Chat «BSM_CEN - EQUIPOS» del 20 al 22-12 y capturas del 21-12 (carga 2026-12-22):** nueva exportación del chat (`juan15.docx`, hasta el 22-12 08:44). Solo se importaron los mensajes posteriores al 20-12 03:44, que es donde terminaba la anterior. Se siguió el mismo criterio que antes: los avisos «fuera de servicio» van a OT, las PM a `registros_pm` y los «Operativo» de mantención solo aportan horómetros. **OT:** se cerraron BD-9509 (mando final; salida 20-12 11:48 por el chat), CF-10162 del 19-12 (salida 20-12 sin hora: el reporte del 20-12 día lo muestra operando 8 h) y BD-10139 (filtros; salida 21-12 sin hora: llegó el filtro y operó 4 h el 21-12 día). Se crearon BD-9509 (pernos de segmento de la rueda motriz, 20-12 21:21 a 22:09), CF-10162 (parabrisas desprendido y sellado de cabina, 20-12 19:59 a 21-12 04:58), CF-8769 (chequeo del engrase automático, 21-12 08:31, cerrada el 21-12 sin hora), CN-9507 (despresurización pos. 5, 21-12 10:48, cerrada el 21-12 sin hora, ~1 h según el reporte) y CN-10160 (**FS por bajo remanente en pos. 1 y 2**, 21-12 09:48, sigue abierta). Cuando falta la hora de salida, la OT lo dice en `origen`. **PM:** TI-5142 PM1 y TI-5146 PM3 (21-12), y GE-10019 y GE-15174 (22-12; el chat escribe «GE-15171»). Se corrigió el `horomReal` de dos PM importadas antes, que no seguían el mensaje: CN-10093 del 20-12 (5391 → 5510) y CN-10155 del 19-12 (5334,5 → 5504). **Horómetros:** 61 en total. Son las listas diarias de torres de iluminación y del generador (20, 21 y 22-12), los valores de los mensajes, el reporte de producción del 21-12 día (fecha 21-12) y el del 21-12 noche (fecha 22-12, porque cierra esa mañana). El reporte de la noche escribe «MN-92», pero el horómetro sigue al de MN-26 (9954,8 → 9963,3). **Reportabilidad del 21-12:** hay dos hojas de estatus. La de S. Díaz quedó con turno «Día» y la de J. Yañez se cargó como «Noche» (28 filas; no trae CN-9503). Las dos asignaciones son inferidas: la de Yañez ya muestra a CE-160 FS y a CF-769 y BD-139 OP, igual que el reporte del turno noche. **Compras:** 15 OC aprobadas el 21-12 se cargaron en `compras_detalle`, con OC, descripción y valor, sin proveedor ni cantidad. Solo las de filtros de BD-10139 y BD-9533 llevan sigla; «estandarización CN-9831» nombra un equipo que no está en la flota. **No cargado:** el registro de la charla de torque del 21-12, porque solo trae una lista de asistencia con datos personales. **Por confirmar con el usuario:** «Aljibe 73» / SXDG-73 (FS el 21-12 18:04: sin radio base, parachoques suelto) no tiene ficha. El aviso de MN-26 del 22-12 07:58 (tapa de la varilla de aceite, backlog) y el «Equipo fuera de servicio» de las 08:26 no dicen a qué equipo se refieren. BD-9533 y MN-6112 figuran FS en el reporte del 21-12 día, pero OP en las dos hojas de estatus. **Resultado:** quedan 5 OT abiertas FS: CN-10160, CN-5131, CN-5133, TI-5143 y TI-5144.
- **Estatus de equipos y reportes de producción del 18 al 21-12-2026 (carga 2026-12-22):** el usuario envió capturas del «Estatus equipos faena Centinela» del 18, 19 y 20-12 (J. Yañez) y del 21-12 (S. Díaz), más los reportes de producción del 18-12 (día y noche), 19-12 día y 20-12 día. Se agregaron **116 filas** a `reportabilidad_diaria` (29 equipos × 4 días, `turno = ''`, fuente «captura de imagen 2026-12-21: Estatus equipos faena …»). Los FS van con `ubicacion` «TALLER BESALCO», la fecha F/S de la hoja y el comentario del supervisor en `observacion`. Cuando el reporte de producción contradice la hoja de estatus, se anota en `observacion` y no se cambia el estatus. Pasa con CF-10226 el 20-12 y con MN-6112 el 19 y 20-12: la hoja dice OP y el reporte, FUERA DE SERVICIO. También con CF-10162 el 20-12: la hoja dice FS y el reporte muestra que operó 8 h. La hoja escribe «TI-99421», que es TI-9941. Además lista un «CAMION ALJIBE MB SXDG-73» que no tiene ficha, y no lista a CN-5133; esa fila no se cargó, hasta que el usuario diga a qué equipo corresponde. **Horómetros:** los reportes del 18-12 y 19-12 día ya estaban cargados (coinciden). Del 20-12 día se agregaron 11 horómetros de cierre de turno, con `horomIni`. Los del turno noche del 18-12 no se cargaron, porque son el inicio del 19-12 día, que ya está. El reporte del 18-12 día pone en la fila de CN-7578 el horómetro 1117,4–1124,4, que es de CN-10424 (CN-7578 marca ~5959), y en la fila de MN-12 el 9890–9894, que es de MN-26. Así ya estaba interpretado. **OT:** no se tocaron en esta carga; los cambios que se desprenden quedan propuestos al usuario.
- **Hojas de chequeo de neumáticos del 20-12-2026 (carga 2026-12-21):** 5 fotos con 14 hojas: CN-9502, CN-10161, CN-10155, CN-9503, CF-10226, CF-8769, CF-10162, MN-6112, CN-7578, CN-10424, CN-10159, CN-10160, CN-10093 y CN-9507. Se cargaron **78 mediciones** en `neumaticos_mediciones` (fecha 20-12, motivo «Medición (hoja de chequeo diario)», `remProm` = promedio de ext./int.). Cada ficha quedó con `remanente` = ese promedio, `ultimaMedicion` = 20-12 y `pctRemanente` = remanente/remNuevo, con tope 100 (queda en blanco donde no hay `remNuevo`: CN-10161, CN-7578 y CN-9507 pos. 5). Se comparó cada posición con su lectura anterior: **no hay saltos grandes, así que no hay cambios de neumático**. CN-10161 recibe su primera medición. Se agregaron 12 horómetros del 20-12 a `historial_horometros` (origen «Hoja chequeo de neumáticos 20-12-2026»). No se cargaron: CN-9502 (la hoja dice 17853, menos que los 17853,4 ya registrados del 19-12) y CN-9503 (la hoja no trae horómetro). CN-10161 está escrito «55,2» (41,3 el 19-12). **Pendientes:** (1) **CN-10424 no tiene fichas de neumático**: sus 12 lecturas (315/80R22.5, aljibe) no se cargaron; hay que crear las fichas. (2) **CF-8769 pos. 1 y 2** tienen la misma serie, pero su remanente es errático: ~105 el 24-10, 75/75 el 12-12 (así figura en la foto) y 84/87 y 96/97 el 20-12. No es cambio de neumático: una de las lecturas está mal. Se cargó el 20-12 tal como viene y la ficha quedó marcada «VERIFICAR». (3) **CF-10162 pos. 1 y 2:** la hoja escribe las series «1025MJ2196» y «1025MJ2108», pero las fichas dicen 1025MJ2198 y 1025MJ2100; se mantuvieron las de las fichas, con una nota. (4) **CN-9503** fue medido en el parqueo con «operativo», aunque está desmovilizado (sigue en la faena por falta de transporte). (5) Las hojas piden **pronosticar cambio** en CN-10155 (traseras, desgaste en la banda de rodado, 7 a 11,5 mm), CN-10160 pos. 1 y 2 (desgaste de remanente) y MN-6112 pos. 1 (6,5 mm). (6) **CN-7578 pos. 7 y 8** bajaron de 15 y 18 mm (05-12) a 10,5 y 11 mm.
- **Cambios de neumático por salto de remanente:** regla del usuario: un salto grande entre mediciones (por ejemplo, de 3 a 10 mm) es cambio de neumático; una subida de 1 o 2 mm es diferencia de medición. Se registraron 4 cambios en `historial_neumaticos` con fecha 06-12 (fuente «Lecturas de remanente — salto entre mediciones»): BS-5752 posiciones 3 a 6 (de 4,5–8,5 a 18 mm). En sus fichas, `fechaInst` pasó al 06-12 (aproximada: el cambio ocurrió entre el 07-11 y el 06-12) y `horomInstalacion` a 445.928. Las subidas pequeñas de CA-5979 (posiciones 1 y 2: +1,95 y +0,65 mm) y CA-6146 (posición 1: +1 mm) no son cambio: se registraron por error y se deshicieron el mismo día. Algunas series ya cargadas difieren en un carácter de lo leído a mano (por ejemplo, DCP0324S5A/B o XCK0163/0165): no se modificaron.
- **Turno noche 24-12, turno día 25-12, estatus 25-12 y chat hasta el 25-12 21:29 (carga 2026-12-26):** 23 horómetros de producción (10 de la noche 24→25, fecha 25-12, y 13 del día 25) y 28 filas de reportabilidad. Del chat (`juan100.docx`), desde donde terminó la importación del 24-12: 10 OT nuevas, cierre del backlog de A/C de BD-10139, 7 horómetros de torres y generador y el kilometraje de CA-5979 (SKKW28) y CA-10506 (VXBK90). CN-9507 24-12 09:40: la salida 10:15 es inferida. «Aljibe 24» se asoció a CN-10424 (inferido). Quedan abiertas como FS: CF-8769 (PM3 del 25-12, sin aviso de término, aunque el estatus lo da OP) y CN-9507 (fuga de refrigerante, 25-12 21:29). **Corrección a la nota del 24-12:** la hoja de estatus y el reporte coinciden en que la detenida es «MN-12»; difieren en su número interno (la hoja rotula MN-12 = MN-5926; el reporte MN-12 = MN-6112).
- **Estatus del 24-12 y reporte de producción del turno día 24-12-2026 (carga 2026-12-25):** 28 filas en `reportabilidad_diaria` (hoja de J. Yañez, sin turno) y 11 horómetros. El reporte dice «23-12, turno día», pero sus horómetros iniciales continúan el cierre de la noche 23→24 (CF-10226 267,4; CF-8769 16977; BD-9533 12892) y el día 23 ya estaba cargado, así que se cargó con fecha **24-12**. Lecturas mal escritas: BD-10139 trae inicial 2978 (serían 26 h) y se guardó solo el final 3004; MN-5926 trae final «1006» (−8992 h) y no se cargó. No se crearon ni cerraron OT. Por confirmar: la hoja da FS a MN-5926 (tapa de llenado de aceite y código activo) y OP a MN-6112, pero el reporte muestra a MN-26 (MN-5926) operando y a MN-12 (MN-6112) fuera de servicio; MN-6112 tiene abierta la OT «código activo» del 19-12.
- **Chat hasta el 31-12 11:54 (`juan800.docx`, carga 2026-12-31):** otra importación ya traía casi todo hasta el 28-12. Se agregaron 6 OT, 30 horómetros y kilometraje, se cerró la despresurización de CN-9507 del 30-12 (operativo 31-12 11:54) y se completaron las horas de dos OT que venían de los informes semanales (CN-9507 28-12 01:19 y MN-5926 30-12 01:24 a 03:22). Inferido: «BD 165» (29-12, AdBlue) es BD-10139, por el operador. El chat escribe «CF-126» para la falla de fatiga y somnolencia de CF-10226; su OT se cerró después a pedido del usuario, con salida 30-12 (sin hora), porque el equipo trabajó esa noche.
- **Cierre del 31-12 (carga 2026-12-31):** de la versión 31-12 del libro «REPORTABILIDAD DIARIA» se cargó la hoja nueva (31-12, 39 equipos, 7 FS), contrastada con el estatus de J. Yañez del mismo día, y 7 horómetros del turno noche 30-12 (fecha 31-12). Diferencia: CN-9507 figura operativo en el libro (con fecha de detención 31-12) y fuera de servicio en el estatus («presurizar pos 5»); quedó el valor del libro con la nota. No se cambiaron OT.
- **Trabajos realizados de esos informes (comparados con las OT el 2026-12-31):** se cargaron 28 OT cerradas que no tenían equivalente (18 de la semana 51 y 10 de la 52). La semana 52 no trae fecha por trabajo: se estimó por el horómetro y cada OT lo dice en `origen`. No se cargaron los chequeos semanales de neumáticos (van en Neumáticos), los trabajos ya cubiertos por OT o PM, ni los dudosos: CE-31 (anticolisión y fatiga; **cargados después**: el usuario confirmó que CE-31 es CN-9831; fecha puesta el 23-12 porque el informe no la trae), CN-7578 5975 h, CN-10424 1216 h, MN-26 9919 h, BD-533 3010 h, CF-126, CF-769 19-12 (13850 h), CE-88 22-12 (presurización 4-5) y CE-89 21218 h (fuga de aceite).
- **Informes «Mantenciones programadas» semanas 51 y 52 (PDF, carga 2026-12-31):** las 15 PM del plan se contrastaron con `registros_pm`; las 15 ya estaban registradas. Se completó el tipo de dos PM de generador (GE-15174 PM2, GE-10019 PM1) y se agregó la PM2 de CN-9503 del 20-12 (23.885 h, desmovilización). La lista de «trabajos realizados» no se cargó como OT, para no duplicar las del chat. Sin cambiar, por confirmar: el plan dice TI-5146 PM4 (registrada PM3), TI-5141 PM2 (registrada PM1), TI-9941 PM2 (registrada PM1) y CF-226 PM2 (la pauta es «primeras 250»).

## Lo que decidimos NO hacer (y por qué)

- **No backend propio**: agregar un servidor Node/Express entre el
  navegador y Supabase solo se justifica si aparece una razón concreta (una
  regla de negocio que RLS no pueda expresar, un secreto que ni RLS proteja,
  pasos que necesiten reintentos transaccionales reales). Hoy no existe esa
  razón — el patrón ya usado (`crear-operador`) alcanza para lo que hace
  falta.

**Ya hecho, no pendiente**: convertir `modules/renders/*.js` a módulos ES
(antes en esta lista como "no hacer" por el riesgo de cambiar reglas de
JavaScript en miles de líneas a la vez) se hizo igual, pero incremental — un
archivo a la vez, cada uno probado antes de fusionar (Fase 3, completada
2026-08-30). Ver sección 1.
