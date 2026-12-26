#!/usr/bin/env node
/**
 * gate:eficiencia — cuánto le pide el portal al sistema de origen, y que eso
 * no crezca sin que nadie lo haya decidido.
 *
 * ── Por qué existe ────────────────────────────────────────────────────────────
 *
 * El 2026-08-20 el usuario preguntó si un barrido nuevo no estaría saturando el
 * sistema. Medido, el barrido era **1 disparo en 24 h**. El que pedía de verdad
 * era otro: la vigilancia de los cortes de caja, con **2.863 disparos** y 13
 * peticiones cada uno — unas 25.000 al día. Llevaba semanas corriendo así y
 * nadie lo había mirado con esa pregunta en la mano, porque **no había forma de
 * verlo**: la cadencia de un cron vive en producción, el costo por corrida vive
 * en el código, y nada los juntaba.
 *
 * Este gate los junta. No mide velocidad —eso es `gate:perf`—: mide **volumen y
 * silencio**. Cuántas veces por día el portal toca el sistema de origen, y si
 * algo de eso está fallando sin que nadie se entere.
 *
 * ── Cuatro cosas que este gate SÍ puede afirmar ───────────────────────────────
 *
 * 1. Que ningún cron nuevo apareció sin que su costo quedara declarado.
 * 2. Que ninguna cadencia se apretó en silencio.
 * 3. Que lo declarado sigue vivo en producción — un cron que dejó de existir es
 *    una protección que se apagó sola. `backup-critical-tables` estuvo **17
 *    días sin correr** y lo delató una alerta, no un gate.
 * 4. Que las llamadas salientes están saliendo bien. Un redeploy sin
 *    `--no-verify-jwt` deja al cron contestando 401 **antes de ejecutar una
 *    línea**, y ya pasó tres veces.
 *
 * ── Una cosa que NO puede afirmar, y hay que decirla ──────────────────────────
 *
 * Cuántas peticiones hace cada corrida. Eso sale del código y de cuántas vueltas
 * dé su bucle: no se lee de afuera. Así que se DECLARA, con su motivo escrito, y
 * lo que el gate vigila es que la suma no crezca. Los que todavía no se midieron
 * están anotados como tales y se cuentan aparte: un número que no se midió no se
 * puede sumar a un presupuesto sin mentir. Esa deuda **sólo baja**.
 *
 * Uso:
 *   npm run gate:eficiencia                    todo (necesita red)
 *   npm run gate:eficiencia -- --hook          sólo lo local (para el pre-commit)
 *   npm run gate:eficiencia -- --update-baseline  baja los números a lo medido
 */
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { abrirCanal } from './lib/canal-supabase.mjs';
import { clasificarSalientes, cuentaComoCronRoto } from './lib/salientes.mjs';


const BASELINE_FILE = 'scripts/eficiencia-gate-baseline.json';
/* La lectura anterior NO va en el baseline, aunque ahí nació.
 *
 * El baseline es un acuerdo del repo —lo que no puede subir— y se commitea; la
 * lectura anterior es de ESTE clon y cambia en cada corrida. Mezclarlos hacía
 * que correr el gate dejara el archivo sucio, y en un árbol con varias sesiones
 * eso es ruido permanente en `git status` y un conflicto esperando. Va afuera y
 * sin versionar: un clon nuevo simplemente no tiene lectura anterior, que es un
 * caso que el gate ya sabe contestar. */
const ESTADO_FILE = 'scripts/.eficiencia-gate-estado.json';
const SOLO_LOCAL = process.argv.includes('--hook');
const REGENERAR = process.argv.includes('--update-baseline');

/* ── Churn INTENCIONAL (sección B0) ───────────────────────────────────────────
 *
 * Tablas que escriben seguido A PROPÓSITO. No entran al tope de escrituras sin
 * inserción —que existe para cazar una tabla que se reescribe sola— pero
 * tampoco quedan libres: cada una tiene un techo ESTRUCTURAL, derivado de lo
 * que hace y del tamaño de la tabla, no de una medición que haya que ir
 * subiendo. Pendiente escrito en este gate desde el 2026-09-02 y cerrado el
 * 2026-09-23, cuando el total dio 2,104/h y dos tercios eran estas tablas.
 *
 * Dos formas de techo:
 *   · `porFilaHora`: un latido o un reloj por fila (N escrituras por hora cada una).
 *   · `reescriturasDia`: un recálculo que como mucho reescribe la tabla entera
 *     esa cantidad de veces al día. Todos usan `IS DISTINCT FROM`, así que en un
 *     día normal tocan una fracción; reescribirla entera más de una vez al día
 *     es exactamente la regresión que hay que ver.
 *
 * Agregar una tabla acá es una DECISIÓN: exige el motivo escrito y un techo que
 * salga de su mecánica. Nunca para que el tope calle. */
const CHURN_INTENCIONAL = [
  { tabla: 'public.impresion_dispositivos', porFilaHora: 120,
    motivo: 'el latido de cada caja de impresión. `reclamar_impresion` lo escribe como mucho '
          + 'una vez cada 30 s por caja (migración 20260820154318), y la pantalla necesita un latido '
          + 'de menos de 2 min para decir si la caja responde.' },
  { tabla: 'public.cortes_caja_vistazos', porFilaHora: 20,
    motivo: 'el reloj de repaso de movimientos de `sync-cortes-caja`: una fila por sala, se '
          + 'escribe al mirar (cada 5 min, más cada corte nuevo). 12/h por sala es lo normal.' },
  { tabla: 'public.product_stock_params', reescriturasDia: 1,
    motivo: 'el recálculo de MIN·MAX (`calculate_stock_params` y su publicación): escribe sólo '
          + 'lo que cambió.' },
  { tabla: 'public.product_sales_rollup', reescriturasDia: 1,
    motivo: 'el rollup de ventas de la madrugada (`refresh_product_sales_rollup`), con '
          + '`IS DISTINCT FROM`.' },
  { tabla: 'public.product_last_sale', reescriturasDia: 1,
    motivo: 'la última venta por producto y sala: el disparador y la reconstrucción diaria '
          + '(`refresh_product_last_sale`), con `IS DISTINCT FROM`.' },
  { tabla: 'public.producto_cantidad_habitual', reescriturasDia: 1,
    motivo: 'la cantidad habitual por producto de la madrugada '
          + '(`refresh_producto_cantidad_habitual`), con `IS DISTINCT FROM`.' },
  { tabla: 'public.customer_activity', reescriturasDia: 1,
    motivo: 'la actividad por cliente de la madrugada (`refresh_customer_activity`), con '
          + '`IS DISTINCT FROM`.' },
].map(d => ({ ...d, techoTexto: d.porFilaHora
  ? `${d.porFilaHora} por fila por hora`
  : `${d.reescriturasDia} reescritura completa por día` }));

/** Cuántas escrituras le caben a una tabla declarada en una ventana de `horas`.
 *  Los recálculos diarios se cuentan por días EMPEZADOS: una ventana de 6 h
 *  puede contener entera la corrida de la madrugada. */
function techoDeclarado(d, filas, horas) {
  const f = Math.max(Number(filas) || 0, 1);
  return d.porFilaHora
    ? Math.ceil(d.porFilaHora * f * horas)
    : Math.ceil(d.reescriturasDia * f * Math.max(1, Math.ceil(horas / 24)));
}

/* ── El manifiesto ────────────────────────────────────────────────────────────
 *
 * Un cron por fila, con lo que cuesta CADA corrida en peticiones al sistema de
 * origen. `sistema: 0` no es «no hace nada»: es «no toca el sistema», y para
 * varios eso es cierto sólo mientras no haya trabajo — está dicho en el motivo.
 *
 * `sistema: null` significa SIN MEDIR. No se inventa un número: se cuenta como
 * deuda en su propia línea del baseline y se baja midiendo, no estimando.
 *
 * La cadencia se compara contra producción tal cual: si alguien la aprieta, el
 * gate lo dice con el número viejo y el nuevo a la vista.
 *
 * `apagado: { desde: 'AAAA-MM-DD', motivo }` es un cron que el usuario decidió
 * dejar APAGADO sin sacarlo del manifiesto (2026-11-26). Inactivo en producción
 * no falla: se imprime como aviso con su fecha y su motivo. Si alguien lo
 * enciende, falla hasta que se quite la marca en el mismo commit: un cron
 * apagado a propósito que vuelve a correr también es una decisión. */
const CRONS = [
  {
    job: 'familias-recalcular-minmax', slug: null, cadencia: '*/15 * * * *',
    corridasDia: 96, sistema: 0,
    motivo: 'Familias de productos, etapa B (2026-12-19, modo observar aprobado por el usuario): el Mín/Máx de '
          + 'cada familia confirmada por sucursal, en unidades base, sale de la velocidad ya calculada de sus '
          + 'empaques. Un INSERT … ON CONFLICT con IS DISTINCT FROM sobre decenas de filas. Sólo la base propia.',
  },
  {
    job: 'avisar-bolsas-entregadas-sin-recibir', slug: null, cadencia: '23 12-23,0-3 * * *',
    corridasDia: 16, sistema: 0,
    motivo: 'Traslados (2026-11-12): una bolsa que la ruta de reparto dio por entregada hace más de 24 h '
          + 'y la sala no recibió avisa a Bodega y a quien la entregó, una vez por bolsa. Un SELECT sobre '
          + '`ruta_bolsas` (decenas de filas) y, si hay, una notificación. Sólo la base propia.',
  },
  {
    job: 'tick-minuto', slug: null, cadencia: '* * * * *',
    corridasDia: 1440, sistema: 0,
    motivo: 'El despachador (2026-11-10, docs/PLAN-MEMORIA-DE-LA-BASE-2026-11-10.md fase 2a): en UN proceso '
          + 'corre los crons marcados `via: \'tick-minuto\'` —siete que sólo encolan un net.http_post—, '
          + 'leyendo comando y horario de su propia fila y sólo si esa fila está apagada. No toca el sistema '
          + 'por sí mismo: lo que cada trabajo cuesta sigue en su propia fila. Ahorra ~6 procesos nuevos de la '
          + 'base por minuto, que eran el pico de memoria de cada minuto en un servidor de 2 GB.',
  },
  {
    job: 'tick-minuto-sql', slug: null, cadencia: '* * * * *',
    corridasDia: 1440, sistema: 0,
    motivo: 'El segundo despachador (2026-12-22): en UN proceso corre los crons marcados '
          + '`via: \'tick-minuto-sql\'` —cinco de SQL corto, de 0.1 a 0.2 s cada uno—, con la misma regla de la '
          + 'fila apagada. Aparte de `tick-minuto` para que un SQL lento no atrase lo que se encola. Ahorra '
          + '~4 procesos nuevos de la base por minuto. No toca el sistema por sí mismo.',
  },
  {
    job: 'bitacora-dispensaciones-1min', via: 'tick-minuto-sql', slug: null, cadencia: '* 12-23,0-5 * * *',
    corridasDia: 1080, sistema: 0,
    motivo: 'Pasa al libro bajo receta las ventas de los últimos 3 días, cada minuto en horario de sala. '
          + 'Medido el 2026-12-22: 0.2 s de media. Sólo la base propia.',
  },
  {
    job: 'notas-credito-automaticas', slug: 'cargar-compra-erp', cadencia: '5-59/10 13-23,0-3 * * *',
    corridasDia: 90, sistema: 0,
    motivo: 'Cargar compra (2026-12-10, pedido del usuario): una nota de crédito que entra se procesa sola. '
          + 'Sin notas nuevas la corrida es un SELECT de la base y ningún viaje al sistema. Cuando hay una nota, '
          + 'son las lecturas y descargos de «Dar salida» de cada producto que cuadra (una vez por nota, no por corrida).',
  },
  {
    job: 'avisar-conteos-sin-aprobar', slug: null, cadencia: '20 14-22 * * *',
    corridasDia: 9, sistema: 0,
    motivo: 'Conteo (2026-12-22): lo que lleva un día terminado sin aprobar le avisa una vez a quien '
          + 'puede aprobarlo, de 8 a 5. Un SELECT de los conteos terminados. Sólo la base propia.',
  },
  {
    job: 'avisar-traslados-sin-aprobar-2h', slug: null, cadencia: '3-59/10 13-23,0-3 * * *',
    corridasDia: 90, sistema: 0,
    motivo: 'Traslados (2026-12-10, decisión del usuario): lo que lleva 2 h sin aprobar con la sucursal '
          + 'abierta le avisa una vez al jefe de la sucursal que tiene que actuar. Un SELECT de las '
          + 'solicitudes PENDING de traslado (casi siempre cero o pocas). Sólo la base propia.',
  },
  {
    job: 'traslados-propuestas-al-dia', slug: null, cadencia: '1-59/5 * * * *',
    corridasDia: 288, sistema: 0,
    motivo: 'Traslados (2026-11-05): a la hora le recuerda a la sala que pidió la propuesta de un lote '
          + 'que vence antes, y a las 3 horas la acepta sola avisando a las dos salas. Un SELECT de las '
          + 'solicitudes PENDING con propuesta pendiente (casi siempre cero). Sólo la base propia.',
  },
  {
    job: 'precios-por-revisar-0820-sv', slug: null, cadencia: '20 14 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Precios por revisar (2026-12-22): una pasada al día por los precios del catálogo, ~0.1 s, y sólo '
          + 'escribe lo que cambió. Avisa a las 8:20 a. m. si hay algo nuevo. Sólo la base propia.',
  },
  {
    job: 'leer-fichas-nuevas-0245-sv', slug: 'leer-fichas-productos', cadencia: '45 8 * * *',
    corridasDia: 1, sistema: 5,
    motivo: 'Productos nuevos (2026-12-22): lee una vez los datos de los activos que no los tienen, a las 2:45 a. m. '
          + 'Un login más una lectura por producto, con tope de 25. La primera noche son 21 (20 productos); después, '
          + 'los del día: 19 altas en 11 días, ~2. El propio cron no llama si no falta ninguno o con el circuito cortado.',
  },
  {
    job: 'purge-compra-carga-simulada', slug: null, cadencia: '5 10 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Cargar compra (2026-10-30): borra las revisiones «simulada» de más de 30 días que nunca se '
          + 'mandaron ni tienen reparto o erróneo colgado. Un DELETE sobre decenas de filas. Sólo la base propia.',
  },
  {
    job: 'compra-soltar-trabados', slug: null, cadencia: '7-59/10 * * * *',
    corridasDia: 144, sistema: 0,
    motivo: 'Cargar compra (auditoría 2026-10-30): pasa a «sin verificar» lo que quedó más de 15 min a '
          + 'medio camino (envío, reparto, recepción, salida, nota en el libro) porque la función se '
          + 'cortó. Cinco UPDATE sobre tablas de decenas de filas, por índice de estado. Sólo la base propia.',
  },
  {
    job: 'seguridad-vigilancia-diaria', slug: null, cadencia: '0 13 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'La vigilancia de seguridad (2026-10-28, PENDIENTES 13): cuentas sin uso en 60 días, cuentas '
          + 'abiertas sin dueño activo y entradas de noche, avisadas una vez a gerencia y TH. Lee '
          + '`auth.users`/`auth.sessions` (~130 filas) y `employees`. Sólo la base propia.',
  },
  {
    job: 'impresion-mantener-1min', via: 'tick-minuto-sql', slug: null, cadencia: '* * * * *',
    corridasDia: 1440, sistema: 0,
    motivo: 'La limpieza de la cola de impresión (2026-12-21): devuelve a la cola lo trabado, pasa a ERROR '
          + 'lo que falló 3 veces y vence lo que esperó más de 10 min (avisando a quien lo mandó). Antes '
          + 'corría dentro de CADA pregunta de cada caja (~129K/día); ahora una vez por minuto. Tres UPDATE '
          + 'sobre `cola_impresion`, que se purga a diario. Sólo la base propia.',
  },
  {
    job: 'puntos-cupones-diario', slug: null, cadencia: '15 13 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Da el cupón mensual del nivel Platino (puntos que vencen a fin de mes). El día 1 a todos; '
          + 'los demás días sólo a quien llegó a Platino en el mes (índice único por mes). Sólo la base propia.',
  },
  {
    job: 'app-cantidad-habitual', slug: null, cadencia: '50 8 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Rehace la cantidad habitual por producto (percentil 95 de unidades por factura, 90 días) '
          + 'para preguntarle al cliente de la app cuando reserva de más. ~0.6 s. Sólo la base propia.',
  },
  {
    job: 'app-catalogo-destacados', slug: null, cadencia: '40 8 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Rehace «lo más vendido» del catálogo de la app (60 días, 300 productos) de noche, '
          + 'para no sumar ~70,000 renglones cada vez que alguien abre la pestaña. Sólo la base propia.',
  },
  {
    job: 'reservas-vencer-15min', slug: null, cadencia: '4-59/15 * * * *',
    corridasDia: 96, sistema: 0,
    motivo: 'Vence las reservas de la app: «lista» con el plazo de 24 h cumplido, o «pendiente» cuya '
          + 'oferta ya terminó. Un UPDATE sobre la propia tabla (decenas de filas a lo sumo).',
  },
  {
    job: 'invitado-pagos-revisar-15min', slug: null, cadencia: '11-59/15 * * * *',
    corridasDia: 96, sistema: 0,
    motivo: 'Compras sin cuenta de la app que siguen sin pagar a los 35 min: le pregunta al cobro en línea '
          + '(n1co, no al sistema de caja) si se pagaron. Sin nada pendiente sale tras un índice parcial, sin '
          + 'ninguna petición; con pendientes, UNA llamada a app-clientes de hasta 10 pedidos.',
  },
  {
    job: 'reservas-vigilar-15min', slug: null, cadencia: '7-59/15 13-23,0-3 * * *',
    corridasDia: 60, sistema: 0,
    motivo: 'Dos vigías de reservas (2026-10-21): apaga el saldo a favor vencido (lo deja en su libro) '
          + 'y avisa a la sala si la existencia cae bajo lo apartado. Sólo mira los productos con una '
          + 'reserva abierta (`app_existencias_netas` por índice), nunca el inventario entero ni un '
          + 'disparador sobre `inventory`. 7:00–21:45 SV.',
  },
  {
    job: 'encargos-sugerir-producto', slug: null, cadencia: '23 * * * *',
    corridasDia: 24, sistema: 0,
    motivo: 'Producto nuevo encargado que ya entró al catálogo (2026-10-22): busca por trigramas sólo '
          + 'los encargos «producto nuevo» sin vincular ni sugerir (unos pocos) contra los productos '
          + 'creados desde el encargo. Avisa a Bodega una vez por encargo. Sin llamadas salientes.',
  },
  {
    job: 'preventas-cerrar-facturadas', slug: null, cadencia: '*/3 12-23,0-5 * * *',
    corridasDia: 400, sistema: 0,
    motivo: 'Cierra la reserva cuando llega la factura de su preventa (2026-10-21): liga '
          + '`preventas.externo_id` con `sales_invoices.erp_invoice_id` por su índice único (3 bloques '
          + 'con cero preventas vivas, medido). Corre en las horas de la sincronización de ventas. '
          + 'Sólo la base propia.',
  },
  {
    job: 'recetas-escalar-15min', slug: null, cadencia: '2-59/15 * * * *',
    corridasDia: 96, sistema: 0,
    motivo: 'Avisa a supervisión de las recetas de la app que llevan más de 4 h sin que la sala las '
          + 'revise (una vez por foto). SQL puro sobre `app_reservas` por el índice parcial de '
          + '`en_revision` (LIMIT 50) + `notify_employees`: ninguna petición afuera.',
  },
  {
    // (2026-10-14) Reemplazó a `chat-recordar-espera-5min`: los escalones son a los 15 y 20 min.
    job: 'chat-vigilar-espera-1min', via: 'tick-minuto-sql', slug: null, cadencia: '* * * * *',
    corridasDia: 1440, sistema: 0,
    motivo: 'Vigila esperas del chat: 15 min aviso a la sala del asignado, 20 min registro y supervisión, '
          + 'sólo con farmacia abierta; SQL puro (`chat_vigilar_espera`, LIMIT 100 + `notify_employees`): '
          + 'ninguna petición afuera.',
  },
  {
    job: 'wallet-pases-minuto', via: 'tick-minuto', slug: 'wallet-pases', cadencia: '* * * * *',
    corridasDia: 1440, sistema: 0,
    motivo: 'La tarjeta de Wallet que se actualiza sola: cada minuto mira si alguna tarjeta '
          + 'guardada (Apple `wallet_registros` o Google `wallet_google_tarjetas`) cambió de saldo '
          + 'después de su último aviso, y SÓLO entonces llama a la función (`WHERE EXISTS` en la '
          + 'base, 2026-11-24: antes llamaba los 1,440 minutos). No habla con el ERP; APNs y '
          + 'Google Wallet son gratis.',
  },
  {
    job: 'wallet-google-reconciliar-diario', slug: 'wallet-pases', cadencia: '40 9 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Quién tiene la tarjeta en Google Wallet: lista los objetos del emisor (una página '
          + 'por material) y siembra `wallet_google_tarjetas`, para que el aviso de cada minuto '
          + 'llegue a todas las guardadas y a nadie más. No habla con el ERP.',
  },
  {
    job: 'avisos-clientes-minuto', via: 'tick-minuto', slug: 'avisos-clientes', cadencia: '* 13-23,0-3 * * *',
    corridasDia: 900, sistema: 0,
    motivo: 'Avisos INMEDIATOS de la app de clientes: puntos ganados y oferta nueva, cada minuto '
          + 'de 7:00 a 22:00 SV desde el 2026-10-12 (horario de atención del chat; antes 8:00 a 20:00 — decisión del usuario, 2026-10-06: la venta tarda ~1 min en llegar '
          + 'de la caja, así que el aviso llega 1–2 min después de pagar). `sistema: 0`: no habla '
          + 'con el ERP; lee la propia base (sesiones con avisos + lotes de las últimas 2 h) y sale '
          + 'antes si nadie tiene avisos. Envía por Expo, gratis. La bitácora impide repetir.',
  },
  {
    job: 'avisos-clientes-diario', slug: 'avisos-clientes', cadencia: '0 15 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Recordatorios de la app de clientes a las 9:00 SV: puntos que vencen en 15 días e '
          + 'inyección pagada hace 3 días sin aplicar. Una vez al día, a hora fija.',
  },

  {
    job: 'puntos-referidos-hora', slug: null, cadencia: '20 * * * *',
    corridasDia: 24, sistema: 0,
    motivo: 'Premia los referidos de la app (50+50 con la primera compra de $10 del invitado). '
          + 'SQL puro sobre la propia base; sólo recorre las invitaciones pendientes.',
  },
  {
    job: 'purge-app-cliente-avisos', slug: null, cadencia: '40 9 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Retención de 180 días de la bitácora de avisos de la app de clientes.',
  },
  {
    job: 'purgar-app-android-intentos', slug: null, cadencia: '17 9 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Borra los intentos de registro de la app Android de más de un día (el freno mira 15 minutos).',
  },
  {
    job: 'purgar-lectores-remotos-daily', slug: null, cadencia: '25 7 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Borra los lectores de códigos del teléfono que nadie cerró, con sus lecturas.',
  },
  {
    job: 'purge-puntos-consulta-intentos', slug: null, cadencia: '35 9 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Retención de 30 días de los intentos de entrar a Mis puntos y a la app (guardan la IP).',
  },
  {
    job: 'purge-app-cliente-correo-envios', slug: null, cadencia: '50 9 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Retención de 1 año del registro de facturas enviadas por correo desde la app (2026-10-24, '
          + 'Ley de Protección de Datos). SQL puro sobre la propia base.',
  },
  {
    job: 'avisar-incidentes-datos', slug: null, cadencia: '9 * * * *',
    corridasDia: 24, sistema: 0,
    motivo: 'Vigila las 72 horas del Art. 25 de la ley de datos sobre los incidentes abiertos (2026-10-24). '
          + 'SQL puro; recorre sólo los incidentes sin cerrar, que son casi siempre cero.',
  },
  {
    job: 'avisar-reclamos-clientes', slug: null, cadencia: '15 14 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Avisa los reclamos de clientes que vencen sus diez días hábiles (2026-10-24). SQL puro sobre '
          + 'los reclamos sin responder.',
  },
  {
    job: 'purge-app-cliente-sesiones', slug: null, cadencia: '45 9 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Borra las sesiones de la app de clientes revocadas hace 30 días o sin uso hace 210 '
          + '(2026-10-19). SQL puro sobre la propia base, con tope de 5000 por corrida.',
  },
  {
    job: 'espejo-descuentos', slug: 'espejo-descuentos', cadencia: '0 13,19,1 * * *',
    corridasDia: 3, sistema: 6,
    motivo: 'Copia las campañas de descuento del sistema de ventas (PENDIENTES 30, 2026-10-29): login, '
          + 'salas, lista y los productos SÓLO de las vigentes, futuras o nuevas (hoy 2-3). Las '
          + 'terminadas no se releen. ~6 peticiones por corrida.',
  },
  {
    job: 'promocion-control-hora', slug: null, cadencia: '11 * * * *',
    corridasDia: 24, sistema: 0,
    motivo: 'Red del control de promociones: el revisor corre al final de cada pasada de '
          + 'sync-dte-sales con las facturas recién entradas (2026-11-27); esto relee los últimos 3 días '
          + 'por si alguna pasada se saltó algo y cubre las horas sin sync. SQL puro; sin reglas '
          + 'vigentes sale en la primera línea.',
  },
  {
    job: 'avisar-equipo-nuevo-5min', slug: null, cadencia: '*/5 * * * *',
    corridasDia: 288, sistema: 0,
    motivo: 'Avisa cuando una cuenta de administración entra desde un equipo nuevo (2026-12-25). SQL puro sobre '
          + 'las entradas sin revisar de cuatro personas.',
  },
  {
    job: 'purge-app-cliente-codigos', slug: null, cadencia: '58 9 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Borra los códigos de WhatsApp de más de un día, con la huella de la conexión (2026-12-25). SQL puro.',
  },
  {
    job: 'purge-app-cliente-preregistros', slug: null, cadencia: '55 9 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Borra los pre-registros de la app no vinculados a los 60 días (PENDIENTES 29, 2026-10-29). '
          + 'SQL puro, tope de 2000 por corrida.',
  },
  {
    job: 'purgar-chat-clientes-diario', slug: 'purgar-chat-clientes', cadencia: '5 10 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Borra los chats de la app con 12 meses sin mensajes, con sus fotos y audios del bucket '
          + '(PENDIENTES 29, 2026-10-29). Sólo base y Storage, tope de 200 conversaciones por corrida.',
  },
  {
    job: 'refresh-product-last-sale-daily', slug: null, cadencia: '45 6 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Recalcula `product_last_sale` —la fecha de la última venta de cada producto en cada '
          + 'sala— desde las ventas reales. Existe porque el disparador que la llena escribe al '
          + 'INSERTAR el renglón y sólo sabe SUBIR la fecha, y la anulación de la factura llega '
          + 'después: sin este barrido, cada factura anulada deja su fecha adentro para siempre. '
          + 'Medido el 2026-09-01 al estrenarlo: 34 fechas equivocadas (hasta 195 días más nuevas '
          + 'de lo real) y 11 productos que NUNCA se vendieron pero figuraban vendidos, con nueve '
          + 'de esas 45 cruzando el corte de 90 días con el que Mín·Máx decide si congela una '
          + 'baja de máximo. Se anulan ~65 facturas por mes de forma sostenida, así que la '
          + 'suciedad se re-acumula sola: por eso es un cron y no un arreglo de una vez. '
          + '`sistema: 0` porque es SQL puro contra la propia base — no habla con el ERP ni con '
          + 'Hacienda. Una vez al día y a las 06:45 UTC: cuesta ~1.07 s entrando por índice, va '
          + 'después del rollup de las 06:30 para no pelearle el `work_mem`, y cae en la ventana '
          + 'en que los crons de sync están quietos (corren 12-23,0-5).',
  },
  {
    job: 'soltar-capturas-abandonadas', slug: 'soltar-captura', cadencia: '19 * * * *',
    corridasDia: 24, sistema: 0,
    motivo: 'Vacía el buzón `capturas/` — la copia temporal que el teléfono deja para que la '
          + 'computadora la baje. El caso normal NO llega acá: quien la baja llama a '
          + '`soltar-captura` en el acto. Esto recoge lo abandonado (el diálogo que se cerró, la '
          + 'señal que se fue), que sin barrido se acumula sin techo: medido antes de la primera '
          + 'corrida, 31 archivos y 12.4 MB en tres días, y son DUIs y contratos de personas. '
          + '`sistema: 0` porque no habla con el ERP ni con Hacienda: sólo lista y borra en el '
          + 'Storage del propio proyecto. Cada hora y no cada día porque la variable que este '
          + 'cron controla es cuánto tiempo pasa un papel ajeno en un buzón que ya nadie mira.',
  },
  {
    job: 'ordenar-documentos-de-personal-diario', slug: 'ordenar-documentos-de-personal',
    cadencia: '0 6 * * *', corridasDia: 1, sistema: 0,
    motivo: 'El otro buzón, el del expediente. El formulario de personal sube el archivo en '
          + 'cuanto se elige —de esa subida sale la lectura del DUI— pero en el ALTA todavía no '
          + 'hay id, así que cae en `employee-documents/unassigned/`, una ruta que no dice de '
          + 'quién es. Este barrido MUEVE lo que alguna ficha nombra a `employees/<id>/` y BORRA '
          + 'lo que nadie nombra. Medido en la primera corrida: 2 movidos y 18 huérfanos '
          + 'borrados, de 20. `sistema: 0` porque sólo lista, copia y borra en el Storage del '
          + 'propio proyecto. Una vez al día y a medianoche de El Salvador porque la gracia son '
          + '12 horas: lo que se está por guardar no se toca, y a esa hora nadie llena un '
          + 'expediente.',
  },
  // ── Los que hablan con el sistema en cada corrida ──────────────────────────
  {
    job: 'creditos-cada-10min', slug: 'sync-creditos', cadencia: '9-59/10 13-23,0-4 * * *',
    corridasDia: 102, sistema: 6,
    motivo: 'Trae al portal las cuentas por cobrar de las seis salas. Son 6 listados, uno por '
          + 'sala y EN SERIE: la sucursal vive en la sesión del origen, así que dos a la vez se '
          + 'pisan la sala y devuelven la cartera equivocada sin dar error. Mira SÓLO EL DÍA DE '
          + 'HOY, y eso es lo que la hace barata — medido el 2-sep: la ventana de un día son '
          + '1.8 s y 2 kB contra 17.3 s y 1.4 MB del histórico entero, o sea diez veces menos '
          + 'tiempo del origen y setecientas veces menos datos. Lo viejo ya está guardado y su '
          + 'fecha no cambia. La VENTANA horaria (7am-10:59pm SV, corregida por el usuario: «a las '
          + '10 sigue abierto») saca las corridas nocturnas, que no '
          + 'cambian un dato. Escribe sólo lo que cambió (`IS DISTINCT FROM`): medido, una '
          + 'corrida sobre las 2,387 filas escribió 0.',
  },
  {
    job: 'creditos-barrido-completo', slug: 'sync-creditos', cadencia: '0 8 * * *',
    corridasDia: 1, sistema: 6,
    motivo: 'El histórico entero, una vez al día a las 2am SV con el origen quieto. NO es '
          + 'redundante con la pasada de los diez minutos y omitirlo deja un defecto silencioso: '
          + 'un abono hecho EN EL ORIGEN sobre un crédito de hace ocho meses no aparece en la '
          + 'ventana de hoy —lo que cambió es su saldo, no su fecha—, así que el espejo mostraría '
          + 'una deuda ya pagada para siempre y el aviso del plazo cobraría lo que nadie debe. '
          + 'Cuesta 17.3 s y 1.4 MB, una vez.',
  },
  {
    job: 'creditos-vencidos-0800-sv', slug: 'avisar-creditos-vencidos', cadencia: '0 14 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Avisa a quien vendió y a la jefatura de sala cuando un crédito se pasó del mes. '
          + '`sistema: 0` porque lee el espejo del portal, no el origen. Un aviso por SALA y no '
          + 'uno por crédito —34 avisos serían ruido que se aprende a ignorar en una semana—, y '
          + 'la clave antiduplicado lleva el día adentro, así que suena una vez por día mientras '
          + 'haya algo vencido. A las 8 SV y DESPUÉS de la corrida de las 13:00 UTC: al revés '
          + 'avisaría sobre créditos que alguien ya pagó ayer.',
  },
  {
    job: 'cortes-caja-5min', slug: 'sync-cortes-caja', cadencia: '*/5 13-23,0-4 * * *',
    corridasDia: 192, sistema: 12,
    motivo: 'Red de seguridad cada 5 min de 7:00 a 22:55 SV, ya no la vía principal. Hasta el '
          + '2026-11-10 era `cortes-caja-30s` (1.920 corridas × 6.6 = 12.672 al día, el 84% de todo '
          + 'el presupuesto) porque la sala podía cortar en la pantalla de la caja sin avisar a '
          + 'nadie. Medido ese día sobre 6 semanas: 1.361 de 1.363 cortes están en '
          + '`caja_cortes_del_portal` y los otros 2 son Z del cierre automático, que también pasa '
          + 'por `hacer-corte-caja` — y esa función ya dispara el barrido de SU sala apenas hace el '
          + 'corte, así que quien corta ve la fila en segundos sin depender de este reloj. Pedido '
          + 'del usuario: reducir en vez de subir el tope. Un corte hecho directo en la caja '
          + 'aparece en 5 min como mucho. `sistema: 12` es el peor caso de cada corrida: 6 listados '
          + 'de cortes + 6 de movimientos (el repaso de movimientos es cada '
          + '`MINUTOS_ENTRE_REPASOS` = 5 min por sala, o sea casi cada corrida). Baja el día que el '
          + 'origen avise sus movimientos en vez de haber que preguntárselos.',
  },



  {
    job: 'avisos-diferidos-5min', slug: null, cadencia: '4-59/5 * * * *',
    corridasDia: 288, sistema: 0,
    motivo: 'Entrega los avisos que nacieron fuera del horario laboral de quien los recibe '
          + '(regla del usuario 2026-09-25). SQL puro sobre la cola; casi siempre vacía. '
          + 'Sólo llama a send-push-notification cuando hay algo que entregar.',
  },
  {
    job: 'puntos-motor-1min', via: 'tick-minuto', slug: 'puntos-motor', cadencia: '* 12-23,0-5 * * *',
    corridasDia: 1080, sistema: 0,
    motivo: 'El programa de puntos desde el 2026-10-01: acumula las ventas del día, detecta los '
          + 'canjes y devuelve los puntos de una venta anulada. `sistema: 0`: lee y escribe sólo '
          + 'en el portal (reemplazó a `sync-puntos-1min`, que escribía por MySQL). Cada minuto '
          + 'y en horario de sala, la misma cadencia que tenía su antecesor y por la misma razón '
          + 'del mostrador: el saldo tiene que estar al día cuando el cliente vuelve a la caja.',
  },
  {
    job: 'puntos-vigilar-motor', slug: null, cadencia: '1-59/15 * * * *',
    corridasDia: 96, sistema: 0,
    motivo: 'Avisa si en horario de ventas hubo ventas con cliente y ninguna acumuló puntos en '
          + 'la última hora (el motor detenido no da error visible). SQL puro; no hace nada '
          + 'mientras el programa siga en el sistema anterior ni fuera de 8:00–21:00.',
  },
  {
    job: 'puntos-vigilar-irregularidades', slug: null, cadencia: '1-59/5 12-23,0-5 * * *',
    corridasDia: 216, sistema: 0,
    motivo: 'Avisa al momento de los movimientos de puntos fuera de lo normal (una ficha con '
          + '4+ vendedores en un día, ajustes a mano, canjes grandes…; pedido del usuario '
          + '2026-10-01). SQL puro sobre las ventas de hoy y ayer, ~26 ms por vuelta.',
  },
  {
    job: 'puntos-cumpleanos-diario', slug: null, cadencia: '10 12 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Regala los puntos de cumpleaños del día (decisión del usuario, 2026-09-28). SQL puro; '
          + 'no hace nada mientras el programa siga en el sistema anterior.',
  },
  {
    job: 'puntos-dui-tardio-hora', slug: null, cadencia: '25 12-23,0-5 * * *',
    corridasDia: 18, sistema: 0,
    motivo: 'Pasa los puntos del sistema anterior a la ficha que recibió su DUI después de la '
          + 'migración (caso DAVID SERRANO GUARDADO, 2026-11-05: 203 puntos invisibles). SQL puro, '
          + '~72 ms; casi siempre no encuentra nada.',
  },
  {
    job: 'puntos-vencer-diario', slug: null, cadencia: '5 12 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Vence los lotes cumplidos (lo primero vence el 1-oct-2027). SQL puro, con guarda de '
          + '`puntos_fuente() = portal`: programado desde ya para que nadie tenga que acordarse.',
  },



  {
    job: 'vigilar-reinicio-de-la-base', slug: null, cadencia: '2-59/5 * * * *',
    corridasDia: 288, sistema: 0,
    motivo: 'CERO peticiones al sistema de origen: SQL puro, compara `pg_postmaster_start_time()` '
          + 'contra el último arranque anotado y avisa al rol de alertas técnicas si cambió. Nació '
          + 'porque el 10-sep la base se cayó de golpe a las 14:31 SV y nadie se enteró '
          + '(docs/INCIDENTE-CAIDA-2026-09-14.md). Todo el día y no en horario de sala a propósito: '
          + 'un reinicio de madrugada también deja la estadística en cero y hay que saberlo. '
          + 'Cada 5 minutos alcanza: el aviso sirve para explicar un rato de lentitud, no para '
          + 'evitarlo, y la consulta es una inserción que casi siempre no inserta nada.',
  },
  {
    job: 'vigilar-servicios', slug: null, cadencia: '3-59/5 * * * *',
    corridasDia: 288, sistema: 0,
    motivo: 'CERO peticiones al sistema de origen: SQL puro. Desmarca las fotos de caja que ya '
          + 'llegaron a storage, abre y cierra un aviso a Alertas Técnicas cuando el portal anota '
          + '3+ fallas de un servicio en 10 min, avisa de una foto que no llegó en 2 h y purga '
          + '`fallas_de_servicio` a 90 días. Nació del 2-nov: el servicio de archivos se trabó 40 '
          + 'min en Salud 1 y nadie se enteró hasta el día siguiente. Todo el día: una falla de '
          + 'madrugada también hay que verla, y casi siempre no encuentra nada que hacer.',
  },
  {
    job: 'aperturas-caja-30min', slug: 'sync-aperturas-caja', cadencia: '0 12-23,0-4 * * *',
    corridasDia: 17, sistema: 19,
    motivo: 'Quién tiene la caja abierta en cada sala, a qué hora la abrió y cuánto espera el '
          + 'sistema. Existe porque ese dato hoy no está en ningún lado: tres de las seis salas '
          + 'cortan bajo una cuenta compartida («MI CAJA LA POPULAR») —185 de 452 cortes desde el '
          + '14-ago— y en los 452 `cortes_caja.employee_id` está en NULL. '
          + 'Son 19 peticiones: un ingreso + tres por sala (cambiar de sala, la pantalla con las '
          + 'cajas, y el panel de cada caja). No se cachea la caja de cada sala a propósito: una '
          + 'caja nueva tiene que aparecer sola. '
          + 'CADA HORA desde el 2026-11-11 (antes 30 min): 257 de 258 aperturas salen del portal y '
          + '`operar-caja` le pide a esta función que mire ESA sala apenas abre (`branchId`, ~4 '
          + 'peticiones), así que el reloj es sólo la red de lo hecho directo en la caja. Antes, '
          + 'cada 30 minutos y no más seguido porque la hora de apertura que se guarda es EXACTA '
          + '—la da el panel, no el reloj de la corrida—, así que mirar más veces no la mejora; lo '
          + 'único que gana precisión es el cierre, y el turno se cierra una vez al día. La '
          + 'ventana va en el cron Y en la función: acá acota el disparo, allá porque `forzar` la '
          + 'saltea para un repaso a mano.',
  },
  {
    job: 'aperturas-manana-antes-de-las-7', slug: 'sync-aperturas-caja', cadencia: '50,55 12 * * *',
    corridasDia: 2, sistema: 17.5,
    motivo: 'El aviso de la mañana: a qué hora abrió cada sala, quién la abrió, y a las 7:20 cuál '
          + 'no abrió. Refresca y avisa en la MISMA corrida porque la captura de cada 30 minutos '
          + 'no alcanza para decidir — medido el 2026-09-04, Salud 2 abrió 7:05 y Salud 3 a las '
          + '7:10 y sus filas nacieron a las 7:30: el aviso habría acusado a dos salas que ya '
          + 'estaban abiertas. '
          + 'El costo por corrida DEPENDE de cuántas salas falten: en modo `manana` sólo se le '
          + 'pregunta a las que todavía no abrieron, y con el aviso ya mandado no se gasta ni el '
          + 'ingreso. La unidad ya estaba medida en la fila de arriba —1 ingreso + 3 por sala— y '
          + 'las salas que faltan a cada disparo salen de las aperturas REALES de los ocho días '
          + 'capturados (28-ago a 4-sep): estos dos disparos costaron entre 17 y 35 peticiones, '
          + 'media 29. Se declara el PEOR: 35 en los dos, o sea 17.5 cada uno. '
          + 'La mañana entera (los ocho disparos de los dos jobs) va de 21 a 50 peticiones, media '
          + '40, contra las ~150 que costaría barrer las seis salas en cada disparo.',
  },
  {
    job: 'aperturas-manana-hasta-la-hora-tope', slug: 'sync-aperturas-caja',
    cadencia: '0,5,10,15,20,35 13 * * *',
    corridasDia: 6, sistema: 3,
    motivo: 'La segunda mitad de la misma ventana (7:00 a 7:20 SV) más un repaso a las 7:35. Son '
          + 'dos jobs porque la ventana cruza la hora en punto y `pg_cron` no admite dos horas en '
          + 'una expresión sin barrerlas enteras. '
          + 'El de las 7:35 no manda un segundo aviso: la marca de `avisos_emitidos` hace que '
          + 'sólo haga algo si el de las 7:20 no llegó a mandar nada — una corrida que habla con '
          + 'el origen puede fallar, y un aviso que depende de un disparo puntual es uno que un '
          + 'día no sale y nadie se entera. '
          + 'Sus seis disparos costaron entre 4 y 18 peticiones en los ocho días medidos, media '
          + '11. Se declara el peor: 18 entre 6, o sea 3 por corrida. En la mayoría de las '
          + 'mañanas los últimos cuatro disparos cuestan CERO — el aviso ya salió antes de las '
          + '7:10 y la primera guarda de la función corta sin tocar el origen.',
  },
  {
    job: 'avisar-asistencia-de-ayer-0820-sv', slug: null, cadencia: '20 14 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro contra la propia base: la asistencia de ayer al resumen de la mañana de Talento Humano '
          + '(decisión del usuario, 2026-12-14). 08:20 SV: después de la consolidación (02:00) y antes del resumen (08:45).',
  },
  {
    job: 'avisar-dui-por-vencer-diario', slug: null, cadencia: '0 13 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'CERO peticiones al sistema de origen: es SQL puro contra la propia base. Sin `slug` '
          + 'porque no llama a ninguna edge function — `pg_cron` ejecuta la función directamente. '
          + 'Diario y no semanal a propósito: la ventana es de 30 días y el freno vive en el '
          + '`metadata` del aviso (fuente + persona + etapa), así que correr todos los días no '
          + 'produce un aviso de más; lo que evita es que alguien espere una semana para '
          + 'enterarse de que su documento ya venció. A la persona se le avisa una vez por etapa '
          + 'y a Talento Humano se le manda UN resumen diario con la lista, no un aviso por '
          + 'cabeza: cuarenta y nueve avisos iguales el mismo día se archivan de una pasada.',
  },
  {
    job: 'avisar-bultos-viejos-daily', slug: 'avisar-bultos-viejos', cadencia: '0 15 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'CERO peticiones al sistema de origen: sólo lee la base y escribe avisos. Una vez al '
          + 'día porque lo que vigila —una bolsa que lleva días encima de alguien— se mueve en '
          + 'días, no en minutos. Su antiduplicado lleva los días adentro del check_key, así que '
          + 'el aviso vuelve una vez por día que pasa en vez de sonar una sola vez y callarse.',
  },
  {
    job: 'barrer-traslados-recibidos', slug: 'barrer-traslados-recibidos', cadencia: '11 12-23,0-3 * * *',
    corridasDia: 16, sistema: 13,
    motivo: 'Un ingreso + un cambio de sala y una lectura de cola por cada sala con tarjetas '
          + 'abiertas (6 hoy). Cada hora y no más seguido: lo único que cubre —que alguien reciba '
          + 'un traslado a mano en el sistema— deja el producto YA en la sala, no hay nada trabado.',
  },
  {
    job: 'leer-traslados-erp', slug: 'leer-traslados-erp', cadencia: '20 12-23,0-3 * * *',
    corridasDia: 16, sistema: 50,
    motivo: 'Un ingreso, dos cambios de sala y dos páginas para la tabla de direcciones, más una '
          + 'lectura por traslado nuevo (~350 al día, ~22 por hora) y 25 de cierre sobre números que '
          + 'todavía no existen. Cada hora y no más seguido: alimenta un reloj de seis meses.',
  },
  {
    job: 'conteo-caja-cada-minuto', via: 'tick-minuto', slug: 'aplicar-conteo-caja', cadencia: '* * * * *',
    corridasDia: 1440, sistema: 0,
    motivo: 'El cron sólo llama a la función si hay productos en cola (WHERE EXISTS en el propio '
          + 'SQL del cron): sin un conteo autorizado para la caja, con la sucursal cerrada, cero peticiones al '
          + 'sistema de origen. Con '
          + 'cola, ~6 por producto (sesión, lectura, carga, relectura, descargo) y sólo esos días.',
  },
  {
    job: 'confirmar-pendientes-caja', via: 'tick-minuto', slug: 'confirmar-pendientes-caja', cadencia: '* * * * *',
    corridasDia: 1440, sistema: 0,
    motivo: 'El cron sólo llama si caja_hay_por_confirmar() (WHERE en el propio SQL): sin un cobro '
          + 'del kiosco o una solventación en duda, cero peticiones. Con pendientes, una sesión por '
          + 'sucursal y una lectura de la lista de preventas por cobro, y sólo hasta que se decide.',
  },
  {
    job: 'continuar-traslados-pedido', via: 'tick-minuto', slug: 'trasladar-pedido-erp', cadencia: '* * * * *',
    corridasDia: 1440, sistema: 0,
    motivo: 'Cada minuto, pero sin corrida en curso contesta NADA_QUE_CONTINUAR mirando SOLO la '
          + 'base: cero peticiones al sistema. Cuando hay un despacho a medias, esa corrida sí '
          + 'trabaja —y es exactamente cuando tiene que hacerlo—.',
  },
  {
    job: 'reintentar-ingreso-pedido', slug: 'trasladar-pedido-erp', cadencia: '4-59/10 * * * *',
    corridasDia: 144, sistema: 0,
    motivo: 'Igual: `recepciones_por_reintentar` es una consulta a la base y devuelve vacío casi '
          + 'siempre. Sólo toca el sistema cuando hay una recepción que se cortó.',
  },
  {
    job: 'continuar-envios', slug: 'enviar-producto-erp', cadencia: '3-59/10 * * * *',
    corridasDia: 144, sistema: 0,
    motivo: 'Retoma un envío cuyo despacho se cortó por tiempo. NO toca el sistema de origen en '
          + 'la corrida normal: `envios_por_continuar` es una consulta a la base y devuelve vacío '
          + 'casi siempre, porque un envío entero entra en una sola corrida. Cuando hay algo a '
          + 'medias sí trabaja, y es exactamente cuando tiene que hacerlo. '
          + '⚠️ El detector NO lo ve solo: su `net.http_post` vive dentro de '
          + '`continuar_envios_pendientes()` y el comando del cron sólo la llama, así que no '
          + 'aparece en el barrido de `functions/v1/` que arma la lista de crons sin declarar. '
          + 'Está acá a mano, y por eso mismo: un cron que dispara peticiones y que el gate no '
          + 'puede descubrir es el que más falta hace declarar.',
  },
  {
    job: 'resumen-diario-salas-0530-sv', slug: 'resumen-diario-salas', cadencia: '30 11 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'CERO peticiones al sistema de origen: los números salen de la base '
          + '(`resumen_sala_preparar`) y la única salida es UNA llamada a la IA para todas las '
          + 'salas, y ninguna si ningún día tuvo novedades. A las 5:30 SV, después del refresco '
          + 'completo de ventas (00:20) y dentro de la ventana sin sincronizaciones.',
  },
  {
    job: 'avisar-bitacora-por-vencer-30min', slug: 'avisar-bitacora-por-vencer', cadencia: '9-59/30 13-23,0-1 * * *',
    corridasDia: 26, sistema: 0,
    motivo: 'CERO peticiones al sistema de origen: una consulta a la base y, cuando hay algo por '
          + 'vencerse, un aviso. Cada media hora de 07:00 a 19:30 SV —la ventana en que hay '
          + 'franjas abiertas— porque lo que vigila dura dos horas: espaciarlo a una hora dejaría '
          + 'franjas sin aviso. Su antiduplicado NO lleva los minutos adentro, así que suena una '
          + 'vez por ventana y por día en vez de dos: sobre trece registros diarios, repetir el '
          + 'mismo aviso es la forma más rápida de enseñar a ignorar la campana.',
  },
  {
    job: 'bitacora-anomalias-diario', slug: null, cadencia: '10 15 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'No llama a ninguna función: una consulta a la base y, si hay algo, un aviso. Una vez '
          + 'al día (09:10 SV) mira dos cosas que una lectura sola no muestra: la misma temperatura '
          + '7 veces seguidas y el refrigerador sin calibración vigente. Antiduplicado por semana.',
  },
  {
    job: 'avisar-envios-sin-decidir', slug: null, cadencia: '0 15 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'No llama a ninguna función: es una consulta y un aviso. Le recuerda a la sala de '
          + 'destino el envío que lleva dos días sin contestar — producto que no está en ninguna '
          + 'de las dos salas y que nadie puede vender mientras tanto.',
  },
  {
    job: 'promociones-ciclo-diario', slug: null, cadencia: '30 13 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro: no llama a ninguna función ni toca el sistema de origen. Cierra los '
          + 'renglones de promoción que terminaron —por lote agotado o por vencimiento— y avisa '
          + 'al 80% y al 100% del lote de CADA SALA. Se declara acá aunque no cueste peticiones '
          + 'porque un cron de SQL puro sin declarar es invisible al gate por construcción: la '
          + 'consulta de la sección B sólo trae de producción los que llaman a functions/v1/ o '
          + 'los ya declarados. Una vez al día a las 7:30 SV, antes de que abran las salas, para '
          + 'que el aviso llegue con margen para pedir un traslado y no cuando ya no hay nada '
          + 'que hacer.',
  },
  {
    job: 'ensayo-cobro-caja', via: 'tick-minuto-sql', slug: 'ensayo-cobro-caja', cadencia: '* 0-2,14-16 * * *',
    corridasDia: 360, sistema: 3,
    motivo: 'Ensayo del cobro en paralelo (2026-11-18), TEMPORAL: etapa 1 del cobro desde el '
          + 'kiosco. Cada minuto en las horas pico (8:00-10:59 y 18:00-20:59 SV, pedido del usuario: '
          + '«sólo un tiempo, no todo el día»), en Salud 2 y Salud 1 (Salud 4 salía siempre vacía): la lista de preventas '
          + '(1 por sala, con la sesión guardada entre corridas; login y sesión de la sala sólo '
          + 'cada 20 min o si falla), más ~1 petición de media por las preventas nuevas o '
          + 'cambiadas (cargar_data + datos del cliente, hasta 12 por sala). '
          + 'Sólo lee: no guarda, no finaliza ni borra nada en la caja. Cada minuto porque una '
          + 'preventa se cobra a los pocos segundos de armarse y el ensayo tiene que leerla ANTES. '
          + 'Se apaga cuando termine el ensayo (unos días).',
  },
  {
    job: 'ensayo-cobro-comparar', slug: null, cadencia: '*/10 * * * *',
    corridasDia: 144, sistema: 0,
    motivo: 'SQL puro: `cobro_caja_ensayo_comparar` enfrenta cada ensayo del cobro (los arma '
          + '`preventa-caja` al enviar la preventa, 2026-11-18) con la factura que la caja guardó. '
          + 'No le pide nada a la caja. Temporal: se borra al terminar el ensayo.',
  },
  {
    job: 'cierre-automatico-caja', slug: 'cierre-automatico-caja', cadencia: '*/10 23,0-5 * * *',
    corridasDia: 42, sistema: 0,
    motivo: 'El día que nadie cerró se cierra solo (2026-09-23): una hora después de la hora de '
          + 'cierre, si la caja sigue abierta y hay un corte cerca del cierre, emite el Z. Cada 10 '
          + 'minutos entre las 17:00 y las 23:50 SV. `sistema: 0` es cierto en la noche normal y '
          + 'no siempre: la decisión se toma ENTERA en la base (`caja_cierre_automatico_salas`), '
          + 'así que una sala que ya hizo su Z o que todavía está en horario no le cuesta ni una '
          + 'petición al sistema de la caja. Sólo una sala que cumple la regla —medido desde el '
          + '1-ago: dos días en siete semanas— llama a `hacer-corte-caja`, que es el mismo camino '
          + 'que el botón de la sala: login, sesión de la sala, el listado para comprobar que no '
          + 'haya Z, el panel de la apertura y el formulario del Z (~8 peticiones), una vez por '
          + 'sala y por día porque después el juez contesta «ya tiene Z».',
  },
  {
    job: 'estados-de-venta-desconocidos', slug: null, cadencia: '20 * * * *',
    corridasDia: 24, sistema: 0,
    motivo: 'SQL puro: `avisar_estados_de_venta_desconocidos` mira si apareció un estado de '
          + 'factura que no es ninguno de los tres conocidos —que `venta_valida` deja fuera de las '
          + 'ventas— y le avisa al cargo de alertas técnicas una sola vez por estado. Lee por '
          + '`idx_si_no_finalizada`: medido en producción, 1 ms y 9 bloques. No toca el sistema de '
          + 'origen (U2, 2026-09-26).',
  },
  {
    job: 'clientes-sin-reconocer', slug: null, cadencia: '40 14-23,0-3 * * *',
    corridasDia: 14, sistema: 0,
    motivo: 'SQL puro: `avisar_clientes_sin_reconocer` cuenta fichas nuevas sin número interno, '
          + 'casos viejos de «fusión con puntos», puntos en otra ficha que su factura y fichas '
          + 'sin número de más de 3 días; avisa al cargo de alertas técnicas una vez por tipo y '
          + 'día. Nació el 5-nov, cuando 16 de 16 clientes nuevos quedaron sin reconocer y nada '
          + 'lo dijo. Medido: 33 ms y ~17k bloques (la ventana de 7 días de los puntos es la que '
          + 'lo mantiene ahí; con 120 días eran 61k). No toca el sistema de origen.',
  },
  {
    job: 'facturas-descuadradas', slug: null, cadencia: '25 * * * *',
    corridasDia: 24, sistema: 0,
    motivo: 'SQL puro: `avisar_facturas_descuadradas` suma el detalle de las facturas de los '
          + 'últimos 3 días contra su total y avisa una vez por factura cuyo detalle no cuadra '
          + '(error de facturación, no puntos). Medido: 16 ms y ~8,300 bloques por corrida, por '
          + '`idx_sales_invoices_fecha` + `idx_sii_invoice_covering`. No toca el sistema de origen.',
  },
  {
    job: 'facturas-descuadradas-al-momento', via: 'tick-minuto-sql', slug: null, cadencia: '* 12-23,0-5 * * *',
    corridasDia: 1080, sistema: 0,
    motivo: 'La misma `avisar_facturas_descuadradas(0)`, sólo las facturas de HOY (fecha de SV), '
          + 'cada minuto en las horas del sincronizador de ventas: el aviso tiene que llegar con '
          + 'el cliente todavía en la sala para poder cancelar y corregir (usuario, 2026-11-12). '
          + 'Medido: 2.5 ms y ~1,600 bloques a media tarde. La pasada horaria de 3 días queda de red. '
          + 'No toca el sistema de origen.',
  },
  {
    job: 'dias-sin-cierre-0700-sv', slug: null, cadencia: '0 13 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro: `avisar_dias_sin_cierre` le avisa a la sala y a supervisión, a las 7:00 SV, '
          + 'que el día anterior nadie hizo el cierre — si el portal lo cerró solo o si quedó sin '
          + 'cierre y por qué. No toca el sistema de origen. Se declara porque un cron de SQL puro '
          + 'es invisible al barrido de `functions/v1/`.',
  },
  {
    job: 'lotes-al-dia', slug: null, cadencia: '*/5 12-23,0-5 * * *',
    corridasDia: 216, sistema: 0,
    motivo: 'SQL puro: `lotes_al_dia` copia la existencia de `inventory` a `lote_existencias` por '
          + 'lote y sucursal, y completa viñeta y costo de cada lote desde la carga de compras. '
          + 'Escribe sólo lo que cambió (0.35 s sin cambios). No toca el sistema de origen.',
  },
  {
    job: 'inventario-propio-alimentar', slug: null, cadencia: '7-59/10 12-23,0-5 * * *',
    corridasDia: 108, sistema: 0,
    motivo: 'SQL puro: `inv_alimentar(false)` pasa al inventario propio en sombra lo que el portal '
          + 'registró en las últimas horas (ventas, compras, traslados por lote, cargas y descargas). '
          + 'Escribe sólo la diferencia (0.2 s medido). No toca el sistema de origen.',
  },
  {
    job: 'inventario-propio-cierre', slug: null, cadencia: '35 6 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro: `inv_cierre_nocturno` repasa todo desde el inicio y compara el inventario propio '
          + 'contra el espejo por lote (0.8 s medido). No toca el sistema de origen.',
  },
  {
    job: 'lotes-cierre-del-dia', slug: null, cadencia: '20 6 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro: `lotes_cierre_del_dia` arma el kardex por lote del día que terminó '
          + '(apertura, compras, ventas y lo que queda como traslado o ajuste). No toca el sistema de origen.',
  },
  {
    job: 'antibioticos-lote-foto-diaria', slug: null, cadencia: '50 7 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro: `antibioticos_lote_foto` guarda la existencia de cada lote de antibiótico '
          + 'por sucursal (~700 filas) a la 01:50 SV, después de `inventory-daily-snapshot`. Es el '
          + 'saldo inicial del registro por lote (Guía SRS 3.3/3.4). No toca el sistema de origen.',
  },
  {
    job: 'cuadre-antibioticos-0700-sv', slug: null, cadencia: '5 13 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro: `avisar_cuadre_antibioticos` recuerda desde el día 20 el conteo mensual de '
          + 'antibióticos a la sala y al regente, y el día 1 avisa a supervisión del mes que quedó sin '
          + 'conteo. Una vez por sala y mes (avisos_emitidos). No toca el sistema de origen.',
  },
  {
    job: 'cierre-del-dia-hora-tope', slug: null, cadencia: '50 5 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro: no llama a ninguna función ni toca el sistema de origen. Es la RED del '
          + 'aviso de cierre del día, que normalmente lo manda el trigger del último corte Z. '
          + 'Corre una vez, a las 23:50 SV —diez minutos después del repaso de cortes de las '
          + '23:40, que es el que puede traer un Z capturado tarde— y sólo hace algo si alguna '
          + 'sala no cerró: la marca en `avisos_emitidos` evita el duplicado cuando el trigger ya '
          + 'lo mandó. Se declara acá aunque no cueste peticiones por el mismo motivo que '
          + '`promociones-ciclo-diario`: un cron de SQL puro es invisible al barrido de '
          + '`functions/v1/`, así que si no está escrito no lo vigila nadie.',
  },
  {
    job: 'avisar-cierre-quincena-8am-sv', slug: null, cadencia: '0 14 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Asistencia (2026-11-23): a las 08:00 SV le avisa a Talento Humano que la quincena cierra '
          + 'el 15 o el último día del mes y cuántas decisiones quedan. Corre todos los días pero sólo '
          + 'avisa 3 días antes y el día del cierre, y sólo si hay pendientes. Tres conteos sobre '
          + '`timesheets` de una quincena (cientos de filas). Sólo la base propia.',
  },
  {
    job: 'encuestas-quejas-del-dia', slug: null, cadencia: '50 3 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Encuestas a clientes (2026-11-14): a las 21:50 SV junta en UN aviso por persona a los '
          + 'clientes poco satisfechos del día (satisfacción 4–5 de 10, y lo grave que el freno de '
          + 'ráfaga no avisó al momento). Un SELECT de las respuestas del día (decenas). Sólo la base propia.',
  },
  {
    job: 'resumen-manana-0845-sv', slug: null, cadencia: '45 14 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Resumen de la mañana de administración (2026-11-14): SQL puro. A las 08:45 SV junta en '
          + 'UN aviso por persona los renglones que dejaron los avisos de la mañana (créditos, '
          + 'antibióticos, Hacienda, clientes). Lee una tabla de decenas de filas. Sólo la base propia.',
  },
  {
    job: 'resumen-manana-reintento-0915-sv', slug: null, cadencia: '15 15 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Reintento del resumen de la mañana a las 09:15 SV: idempotente, sólo manda lo que la '
          + 'corrida de las 08:45 no llegó a mandar. Normalmente no encuentra nada. SQL puro.',
  },
  {
    job: 'encuestas-cerrar-vencidas', slug: null, cadencia: '10 6 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro: a las 00:10 SV cierra las encuestas a clientes publicadas cuya fecha de '
          + 'cierre ya pasó y avisa a quien la diseñó. No llama a ninguna función ni toca el '
          + 'sistema de origen. El cierre por META no es de este cron: lo hace la misma respuesta '
          + 'que la completa.',
  },
  {
    job: 'marketing-recordatorios-8am-sv', slug: null, cadencia: '0 14 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro: no llama a ninguna función ni toca el sistema de origen. A las 8:00 SV '
          + 'pasa a publicadas las piezas programadas cuyo día ya pasó y avisa al diseñador lo que '
          + 'toca publicar hoy, lo vencido y la fecha límite del calendario siguiente. Se declara '
          + 'porque un cron de SQL puro es invisible al barrido de `functions/v1/`.',
  },
  {
    job: 'cortes-diferencia-de-ayer-0800-sv', slug: null, cadencia: '0 14 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'SQL puro: no llama a ninguna función ni toca el sistema de origen. Una vez al día a '
          + 'las 8:00 SV le dice a la sala si su caja cerró AYER con faltante —el último corte '
          + 'confirmado del día, con `corte_diferencia`—. Media hora después del aviso de '
          + 'pendientes de las 7:30 y a propósito: primero se nombra lo que quedó sin confirmar, '
          + 'que es la mitad de los casos en que no hay cifra que dar. Va a sonar MUY poco y está '
          + 'medido: en 84 días-sala, uno solo cerró en negativo, porque el corte que no cuadra '
          + 'se descarta y se rehace. Se declara acá aunque no cueste peticiones porque un cron '
          + 'de SQL puro es invisible al barrido de `functions/v1/`.',
  },
  {
    job: 'avisar-diferencias-vencidas', slug: null, cadencia: '0 15 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'No llama a ninguna función: es una consulta y un aviso. Cuando una sala y bodega '
          + 'acuerdan resolver una diferencia EN FÍSICO —bodega manda el producto, o la sala lo '
          + 'devuelve— no queda ningún movimiento en el sistema: lo único que cierra el renglón '
          + 'es que alguien apriete «llegó». El plazo de tres días ya se escribía y NADIE lo '
          + 'leía: la pantalla se lo muestra a quien abre el pedido, que es justo la persona que '
          + 'ya sabe. Avisa al lado que DEBE el movimiento —no a los dos, el que espera ya está '
          + 'esperando— y a supervisión, que es quien puede destrabarlo. Una vez al día a las '
          + '09:00 SV: el plazo es de días, revisarlo cada hora serían 24 lecturas para la misma '
          + 'respuesta, y un aviso a las 17:00 llega cuando ya no hay nada que mover. No repite '
          + 'el mismo renglón dentro de 20 horas.',
  },
  {
    job: 'drain-cliente-erp-queue', slug: 'push-cliente-erp', cadencia: '3,13,23,33,43,53 * * * *',
    corridasDia: 144, sistema: 0,
    motivo: 'Vacía la cola de fichas de cliente. Sólo toca el sistema si hay algo en cola: vacía, contesta «la cola está vacía» '
          + 'sin iniciar sesión (medido el 2026-11-10 a las 21:33 SV). Hasta ese día costaba 2 por '
          + 'corrida (288/día) porque la ficha 20434 tenía un cambio de `notes`, que sólo existe en '
          + 'el portal, y volvía a la cola en cada pasada; `cola_espejo_portal_erp()` ya lo deja '
          + 'afuera. Con algo en cola: login + lectura + envío + relectura por ficha, hasta 5.',
  },
  {
    job: 'empujar-precios-erp', slug: 'precios-catalogo', cadencia: '5,15,25,35,45,55 * * * *',
    corridasDia: 144, sistema: 0,
    motivo: 'La red de los precios cambiados en el portal (2026-12-07): escribe en el sistema lo que el '
          + 'envío inmediato no pudo. El propio cron no llama si la cola está vacía (`WHERE EXISTS` en el '
          + 'comando) ni con el circuito cortado (`erp_conectado`), así que con la cola vacía cuesta 0. '
          + 'Con cola: login + lectura + envío + relectura por producto, hasta 25 por pasada.',
  },
  {
    job: 'lotes-traslados', slug: null, cadencia: '11,41 12-23,0-5 * * *',
    corridasDia: 36, sistema: 0,
    motivo: 'Traslados por lote (paso 4, 2026-12-08): sólo SQL, lee pedidos, traslados entre sucursales y el '
          + 'reparto de las compras; no habla con el sistema de origen.',
  },
  {
    job: 'precio-sigue-al-lote', slug: 'precios-catalogo', cadencia: '2,17,32,47 12-23,0-5 * * *',
    corridasDia: 72, sistema: 0,
    motivo: 'El precio sigue al lote (2026-12-08): sube la viñeta retenida cuando se acaba la existencia '
          + 'más barata. El cron sólo llama si `precios_por_lote_pendientes()` trae algo y el circuito '
          + 'está conectado, así que sin nada que subir no toca el sistema (0). Con algo: login + envío + relectura '
          + 'por producto, sólo los días que se acaba un lote barato: por eso `sistema: 0` es el costo normal.',
  },
  {
    job: 'alta-cliente-erp-10min', slug: 'alta-cliente-erp', cadencia: '7,17,27,37,47,57 * * * *',
    corridasDia: 144, sistema: 0,
    motivo: 'Da de alta en la caja los clientes nacidos en el portal que el alta inmediata no pudo '
          + 'dejar (2026-11-15). Sin nada pendiente no toca el sistema: contesta sin iniciar sesión; lo que necesita a una '
          + 'persona (`revisar`) no se reintenta, y lo pendiente espera 10 min, 20, 40… hasta 6 h. '
          + 'Con algo pendiente: login + 2-3 búsquedas + alta + relectura por ficha, hasta 5.',
  },
  {
    job: 'sync-dte-inv-all-1min', via: 'tick-minuto', slug: 'sync-dte-sales', cadencia: '* 12-23,0-5 * * *',
    corridasDia: 1033, sistema: 18,
    motivo: 'Ventas e inventario de las seis salas cada minuto: el usuario quiere el inventario lo más '
          + 'al día posible (2026-11-11), así que la cadencia no se toca. Medido el 2026-11-11 sobre 6 h '
          + '(198 corridas): 13 llamadas, 14 descargas y ~3,7 ingresos por corrida = ~18. Hasta el '
          + '2026-11-10 eran ~27, 13 de ellas ingresos: desde ese día la sesión vive entre corridas '
          + '(`pedirJson`, ~72% reusadas). Declarado el 2026-11-11 por pedido del usuario: era la deuda '
          + 'que tapaba el consumo real (el tope decía ~4.400 con ~24.000 reales). Desde el 2026-11-10 la hora '
          + '23 SV corre cada 5 min más la de las 23:59 (0 ventas y 0 cambios de inventario a esa '
          + 'hora en 60 días): 1.033 corridas en vez de 1.080. El freno vive en el comando, porque '
          + 'el horario de la fila lo lee `cron_tick_minuto()`.',
  },
  {
    job: 'refresh-inv-mv-2min', via: 'tick-minuto', slug: 'sync-dte-sales', cadencia: '*/2 12-23,0-5 * * *',
    corridasDia: 540, sistema: 0,
    motivo: 'No toca el sistema de la caja: `refreshMvOnly` refresca la vista materializada del '
          + 'inventario en la base y contesta antes de cualquier ingreso o descarga.',
  },
  {
    job: 'dte-resync-mes-hora', slug: 'sync-dte-sales', cadencia: '7 12-23,0-5 * * *',
    corridasDia: 18, sistema: 8,
    motivo: 'Relee el mes en curso (del 1 a ayer) de las seis salas cada hora: es lo que trae las '
          + 'invalidaciones y correcciones de días anteriores, que el sync de cada minuto no ve porque '
          + 'pide sólo «hoy». Verificado el 2026-11-11: ~30 facturas corregidas en 30 días, 11 de ellas '
          + 'invalidadas en Hacienda. Medido ese día: 6 descargas + ~1,5 ingresos por corrida = 8.'
  },
  {
    job: 'sync-products-10min', slug: 'sync-products', cadencia: '6-59/10 * * * *',
    corridasDia: 144, sistema: 2,
    motivo: 'Medido: 2 por corrida, login + catálogo = 288/día (declarado el 2026-11-11). Hasta el 2026-11-10 eran 13: una muestra temporal de fichas '
          + 'sumaba 11 por corrida (~1.580/día) y se retiró con la muestra completa.',
  },
  {
    job: 'sync-purchases-10min', slug: 'sync-erp-purchases', cadencia: '1-59/10 12-23,0-5 * * *',
    corridasDia: 108, sistema: null,
    motivo: 'SIN DECLARAR (medido: ~15 por corrida incremental, ~22 la pasada completa de cada '
          + 'hora; declararlo sube el tope, que sólo baja). Desde el 2026-11-10: una sesión para '
          + 'las siete listas de la corrida (antes un login por sucursal, ~720/día) y duerme de '
          + '00:00 a 06:00 SV como los demás syncs (0 compras nuevas de noche en 30 días; '
          + '`check-sync-health-alerts` descuenta esa ventana).',
  },
  {
    job: 'check-sales-alerts-5min', slug: 'check-sales-alerts', cadencia: '2-59/5 12-23,0-5 * * *',
    corridasDia: 216, sistema: 0, motivo: 'Mira la base, no el sistema.',
  },
  {
    job: 'check-sync-health-alerts-20min', slug: 'check-sync-health-alerts', cadencia: '3-59/20 12-23,0-5 * * *',
    corridasDia: 54, sistema: 0, motivo: 'Mira la base, no el sistema.',
  },
  {
    // 7:00–21:59 SV: la corrida de las 22:30 cubre lo que queda, y correr las
    // dos a la vez pondría dos envíos sobre la misma sesión del sistema.
    job: 'reenviar-ccf-10min', slug: 'regularizar-dte', cadencia: '8-59/10 13-23,0-3 * * *',
    corridasDia: 90, sistema: 0,
    motivo: 'Sin un CCF sin sello de más de 5 min no toca el sistema: no inicia sesión, es una consulta a la base. Con uno, ~5 peticiones al sistema por CCF, y es el caso que se quiere.',
  },
  {
    job: 'dte-correos-de-la-noche', slug: 'dte-para-cliente', cadencia: '5-55/10 13-23 * * *',
    corridasDia: 66, sistema: 0,
    motivo: 'Los correos del documento pedidos de noche esperan la hora hábil (2026-12-10). Sin pedidos vencidos no toca el sistema: no inicia sesión, es una consulta a la base. Con uno, ~5 peticiones al sistema por documento, y el correo.',
  },
  // ── Los diarios, semanales y mensuales ─────────────────────────────────────
  // Su volumen es irrelevante para el presupuesto (una corrida por día o menos),
  // pero están declarados igual: lo que el gate cuida en ellos es que SIGAN
  // EXISTIENDO y que no fallen en silencio.
  // SQL puro (`slug: null`): no llama a ninguna función ni sale a ningún lado.
  // Está declarado igual para que el cruce contra producción avise si alguien lo
  // apaga — y apagarlo sería justamente perder el recordatorio.
  { job: 'avisar-cambios-que-no-se-quedaron',    slug: null,                          cadencia: '20 12-23,0-5 * * *', corridasDia: 18, sistema: 0, motivo: 'Compara el portal contra lo aprobado y avisa. No toca el sistema de origen.' },
  { job: 'avisar-pedidos-sin-recibir',           slug: null,                          cadencia: '8-59/30 12-23,0-5 * * *', corridasDia: 36, sistema: 0, motivo: 'Pedidos que llegaron a la sala y no se recibieron: a la sala a las 2 h, a supervisión a las 6 h, una sola vez por umbral (avisos_emitidos). Pura base: no toca el sistema de origen. Borrador 12 de Pedidos (2026-10-08).' },
  { job: 'leer-carne-dependiente-mensual',       slug: 'leer-carne-dependiente',      cadencia: '15 15 1 * *', corridasDia: 0.033, sistema: 0, motivo: 'El día 1 de cada mes (9:15 SV) relee la ficha del Consejo (sitio del gobierno, no el ERP ni Hacienda) de cada carné digital de dependiente: ~34 PDFs, uno cada 1.5 s, y se corta con el primer 403/429. Mensual porque la persona reacredita cada dos años con la MISMA dirección.' },
  { job: 'avisar-pago-seguro-vida',              slug: null,                          cadencia: '0 13 1 11 *', corridasDia: 0.003, sistema: 0, motivo: 'Una vez al año (1 de noviembre, 7:00 SV): avisa que toca pagar el seguro de vida colectivo. SQL puro, freno en el metadata del aviso (fuente + año).' },
  { job: 'sincronizar-fichas-clientes-2130-sv', slug: 'sincronizar-fichas-clientes', cadencia: '30 3 * * *', corridasDia: 1, sistema: null, motivo: 'Corrida nocturna de fichas.' },
  { job: 'regularizar-dte-2230-sv',             slug: 'regularizar-dte',             cadencia: '30 4 * * *', corridasDia: 1, sistema: null, motivo: 'Envío nocturno a Hacienda.' },
  { job: 'cortes-caja-repaso-diario',           slug: 'sync-cortes-caja',            cadencia: '40 5 * * *', corridasDia: 1, sistema: null, motivo: 'Repaso del día, con movimientos forzados.' },
  { job: 'sync-numero-control-daily',           slug: 'sync-numero-control',         cadencia: '0 7 * * *',  corridasDia: 1, sistema: null, motivo: 'Repaso diario.' },
  { job: 'sync-numero-control-inyecciones',     slug: 'sync-numero-control',         cadencia: '4-59/10 12-23,0-5 * * *', corridasDia: 108, sistema: 1, motivo: 'El número de control de las ventas con inyección de los últimos 3 días, para que la caja de otra sala las encuentre por el ticket a los pocos minutos (2026-11-10). Una petición por venta nueva con inyección: ~73 por día (6.571 en 90 días) repartidas en 108 corridas, o sea ≤1 por corrida; sin pendientes no sale a ningún lado. Lo paga la baja de `cortes-caja-5min`.' },
  { job: 'check-purchases-reconciliation-daily', slug: 'check-purchases-reconciliation', cadencia: '20 7 * * *', corridasDia: 1, sistema: null, motivo: 'Cuadre diario de compras.' },
  { job: 'check-sales-reconciliation-daily',    slug: 'check-sales-reconciliation',  cadencia: '30 7 * * *', corridasDia: 1, sistema: null, motivo: 'Cuadre diario de ventas.' },
  { job: 'reconsolidar-marcas-sin-internet',    slug: 'consolidate-timesheets',      cadencia: '0 9 * * *',  corridasDia: 1, sistema: 0, motivo: 'Sólo base. Vuelve a consolidar los días que recibieron marcas de la cola sin internet después del cierre (2026-12-15); sin marcas así, no llama.' },
  { job: 'consolidate-timesheets-daily',        slug: 'consolidate-timesheets',      cadencia: '0 8 * * *',  corridasDia: 1, sistema: 0, motivo: 'Sólo base. Encendido el 2026-12-14 (decisión del usuario): la asistencia arranca el 1-ene y la función no consolida días anteriores.' },
  { job: 'sync-purchase-emails-daily',          slug: 'sync-purchase-emails',        cadencia: '2-59/10 * * * *', corridasDia: 144, sistema: 0, motivo: 'Lee correo, no el sistema. Cada 10 min desde 2026-11-05 (pedido del usuario): Bodega carga las compras el mismo día. El nombre «daily» quedó por compatibilidad.' },
  { job: 'apply-scheduled-employee-events-daily', slug: 'apply-scheduled-employee-events', cadencia: '0 11 * * *', corridasDia: 1, sistema: 0, motivo: 'Sólo base.' },
  { job: 'check-doc-expiry-daily',              slug: 'check-doc-expiry',            cadencia: '0 13 * * *', corridasDia: 1, sistema: 0, motivo: 'Sólo base.' },
  { job: 'check-employee-doc-expiry-daily',     slug: 'check-employee-doc-expiry',   cadencia: '30 13 * * *', corridasDia: 1, sistema: 0, motivo: 'Sólo base.' },
  { job: 'notify-new-products-daily',           slug: 'notify-new-products-daily',   cadencia: '0 14 * * 1-6', corridasDia: 1, sistema: 0, motivo: 'Sólo base.' },
  { job: 'ccf-repaso-22h-sv',                   slug: 'check-sales-alerts',          cadencia: '0 4 * * *',  corridasDia: 1, sistema: 0, motivo: 'Sólo base.' },
  { job: 'heal-dte-sync',                       slug: 'heal-dte-sync',               cadencia: '13 */2 * * *', corridasDia: 12, sistema: null, motivo: 'SIN MEDIR. Repara huecos del sync.' },
  { job: 'backup-critical-tables-weekly',       slug: 'backup-critical-tables',      cadencia: '0 8 * * 0',  corridasDia: 0, sistema: 0, motivo: 'Semanal. Ya estuvo 17 días muerto sin que nadie lo viera.' },
  // Eran DOS sobre la misma función. El de las 06:00 UTC (sábado a medianoche
  // en El Salvador) copiaba, y éste de las 16:00 encontraba todo hecho y salía
  // sin tocar nada: ninguna corrección hecha el sábado se propagaba. Y como
  // `notify_missing_roster` corre a las 15:00 UTC y pregunta si faltan
  // horarios, con la copia de medianoche ya hecha esa alarma no podía sonar
  // NUNCA. El de las 06:00 se apagó el 2026-08-27; queda éste, después de la
  // alarma, que es el orden que el diseño quería.
  { job: 'auto-copy-weekly-roster',             slug: 'auto-copy-weekly-roster',     cadencia: '0 16 * * 6', corridasDia: 0, sistema: 0, motivo: 'Semanal.' },
  { job: 'purchases-fastbackfill-semanal',      slug: 'sync-erp-purchases',          cadencia: '0 9 * * 0',  corridasDia: 0, sistema: null, motivo: 'SIN MEDIR. Semanal.' },
  // Cada 10 min, pero con la cola vacía es una lectura de índice; con un
  // cambio de factor recalcula ese producto en las seis salas (~9 s). Todo en
  // la base: no le pide nada al sistema de origen.
  // Una vez al día: avisa SÓLO los factores que no cuadran y nadie avisó todavía.
  { job: 'avisar-factores-sospechosos',         slug: null,                          cadencia: '15 13 * * *', corridasDia: 1, sistema: 0, motivo: 'Sólo base: factores que no cuadran, una vez.' },
  { job: 'procesar-cambios-de-factor',          slug: null,                          cadencia: '5-59/10 * * * *', corridasDia: 144, sistema: 0, motivo: 'Sólo base: cola del cambio de factor.' },
  { job: 'auto-calculate-minmax-monthly',       slug: 'auto-calculate-minmax',       cadencia: '0 9 1 * *',  corridasDia: 0, sistema: 0, motivo: 'Mensual, sólo base.' },
  { job: 'corte-z-mensual',                     slug: 'sync-corte-z',                cadencia: '0 9 1 * *',  corridasDia: 0, sistema: null, motivo: 'SIN MEDIR. Mensual.' },
  { job: 'dte-resync-month-popular', slug: 'backfill-dte-sales', cadencia: '0 5 1 * *', corridasDia: 0, sistema: null, motivo: 'SIN MEDIR. Mensual, una sala.' },
  { job: 'dte-resync-month-salud1',  slug: 'backfill-dte-sales', cadencia: '0 5 1 * *', corridasDia: 0, sistema: null, motivo: 'SIN MEDIR. Mensual, una sala.' },
  { job: 'dte-resync-month-salud2',  slug: 'backfill-dte-sales', cadencia: '0 5 1 * *', corridasDia: 0, sistema: null, motivo: 'SIN MEDIR. Mensual, una sala.' },
  { job: 'dte-resync-month-salud3',  slug: 'backfill-dte-sales', cadencia: '0 5 1 * *', corridasDia: 0, sistema: null, motivo: 'SIN MEDIR. Mensual, una sala.' },
  { job: 'dte-resync-month-salud4',  slug: 'backfill-dte-sales', cadencia: '0 5 1 * *', corridasDia: 0, sistema: null, motivo: 'SIN MEDIR. Mensual, una sala.' },
  { job: 'dte-resync-month-salud5',  slug: 'backfill-dte-sales', cadencia: '0 5 1 * *', corridasDia: 0, sistema: null, motivo: 'SIN MEDIR. Mensual, una sala.' },
  // La distribuidora (Torogoz), en producción desde el 2026-10-01.
  {
    job: 'dist-vencer-reservas', slug: null, cadencia: '3-59/15 * * * *',
    corridasDia: 96, sistema: 0,
    motivo: 'Suelta las reservas de una venta en ruta que pasaron sus 30 minutos y le avisa al vendedor '
          + '(borrador 0012). SQL puro sobre dist_reservas, casi siempre vacía: no toca el sistema de origen '
          + 'ni Hacienda. Su push va a la función de notificaciones propia y sólo cuando venció algo. '
          + 'Cada 15 min desde el 2026-10-21 (era cada minuto): quien lee dist_reservas ya filtra '
          + '`vence_at > now()`, así que lo vencido queda libre a tiempo; el cron sólo limpia y avisa.',
  },
  {
    job: 'dist-aviso-cartera-atrasada', slug: null, cadencia: '0 13 * * *',
    corridasDia: 1, sistema: 0,
    motivo: 'Aviso diario (7:00 SV) de la cartera vencida de cada vendedor y el resumen a quien administra '
          + '(borrador 0023). SQL puro; un push por destinatario sólo si hay algo vencido.',
  },
];

/* Los crons que NO invocan una edge function quedan fuera a propósito: no le
 * piden nada al sistema de origen, y vigilarlos es trabajo de otro gate. */

// ── Utilidades ───────────────────────────────────────────────────────────────
const rojo  = (s) => `\x1b[31m${s}\x1b[0m`;
const verde = (s) => `\x1b[32m${s}\x1b[0m`;
const gris  = (s) => `\x1b[90m${s}\x1b[0m`;

function archivosTs(dir) {
  const out = [];
  (function walk(d) {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|js|jsx)$/.test(p)) out.push(p);
    }
  })(dir);
  return out;
}

/* `fetch(` sin plazo.
 *
 * Una edge function vive 150 s (400 en el plan actual). Un `fetch` sin
 * `AbortSignal.timeout` que quede colgado se lleva TODO ese presupuesto y la
 * corrida muere sin hacer su trabajo — y como el cron no espera la respuesta,
 * muere en silencio. Se cuenta por llamada, con el paréntesis balanceado para
 * no confundir el `signal` de la llamada de al lado. */
function fetchsSinPlazo() {
  const hallazgos = [];
  for (const f of archivosTs('supabase/functions').filter(f => f.endsWith('.ts'))) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/\bfetch\s*\(/g)) {
      let i = m.index + m[0].length, prof = 1;
      while (i < s.length && prof > 0) {
        const c = s[i];
        if (c === '(') prof++; else if (c === ')') prof--;
        i++;
      }
      const llamada = s.slice(m.index, i);
      if (!/AbortSignal\s*\.\s*timeout/.test(llamada))
        hallazgos.push(`${f}:${s.slice(0, m.index).split('\n').length}`);
    }
  }
  return hallazgos;
}

/* Sondeos desde el navegador.
 *
 * El otro lado de la carga: no lo que el portal le pide al sistema de origen,
 * sino lo que le pide a su propia base **una vez por cada pantalla abierta**.
 * Un `setInterval` de 10 s en una vista que alguien deja abierta toda la mañana
 * son ~3.600 consultas por pestaña, y no aparecen en ningún cron.
 *
 * Se cuentan sólo los que tocan la red: un intervalo que hace avanzar un reloj
 * en pantalla no le cuesta nada a nadie. El período se imprime para poder
 * juzgarlos, pero lo que el gate vigila es que no aparezcan más. */
function sondeosDelNavegador() {
  const hallazgos = [];
  for (const f of archivosTs('src')) {
    const s = readFileSync(f, 'utf8');
    for (const m of s.matchAll(/setInterval\s*\(/g)) {
      let i = m.index + m[0].length, prof = 1;
      while (i < s.length && prof > 0) {
        const c = s[i];
        if (c === '(') prof++; else if (c === ')') prof--;
        i++;
      }
      const llamada = s.slice(m.index, i);
      if (!/supabase|fetch\(|fetch[A-Z]|refetch|recargar|cargar[A-Z]|load[A-Z]|invoke\(/.test(llamada)) continue;
      const ms = llamada.match(/,\s*([0-9_*\s]+)\)\s*$/);
      hallazgos.push({
        sitio: `${f}:${s.slice(0, m.index).split('\n').length}`,
        cada: ms ? ms[1].trim() : 'no literal',
      });
    }
  }
  return hallazgos;
}

/* Qué funciones hablan con el sistema de origen. Sale del código —su host o los
 * módulos compartidos que lo envuelven—, no de una lista a mano: una lista a
 * mano se desincroniza el día que alguien escribe una función nueva. */
function funcionesQueTocanElSistema() {
  const out = new Set();
  for (const f of archivosTs('supabase/functions')) {
    const slug = f.split('/')[2];
    const s = readFileSync(f, 'utf8');
    if (/clientesdte3\.oss\.com\.sv|_shared\/erp-/.test(s)) out.add(slug);
  }
  return out;
}

/* Una clave que falta vale INFINITO, no `undefined`.
 *
 * Se llenó sola en la primera corrida con un chequeo nuevo: `Math.min(8,
 * undefined)` es NaN, el baseline quedó con `null` y a la corrida siguiente
 * TODO era mayor que `null`, o sea rojo permanente por un chequeo que estaba
 * bien. Un tope que no existe todavía tiene que dejar pasar y anotarse, no
 * bloquear. */
const TOPES = ['peticionesDia', 'fetchSinPlazo', 'cronsSinMedir', 'sondeosNavegador', 'escriturasInutilesHora'];
const guardado = existsSync(BASELINE_FILE) ? JSON.parse(readFileSync(BASELINE_FILE, 'utf8')) : {};
const baseline = Object.fromEntries(TOPES.map(k =>
  [k, Number.isFinite(guardado[k]) ? guardado[k] : Infinity]));

const fallos = [];
const avisos = [];
const medido = {};
let estadoNuevo = null;

// ══ SECCIÓN A · Local, sin red ═══════════════════════════════════════════════
console.log('\n  \x1b[1mA · Lo que se puede ver sin salir a la red\x1b[0m\n');

// A1 · El presupuesto declarado
const conNumero = CRONS.filter(c => c.sistema !== null);
const sinMedir  = CRONS.filter(c => c.sistema === null);
const peticionesDia = conNumero.reduce((n, c) => n + c.corridasDia * c.sistema, 0);
medido.peticionesDia = peticionesDia;
medido.cronsSinMedir = sinMedir.length;

const topeP = baseline.peticionesDia;
console.log(`  peticiones al sistema por día (declaradas): ${peticionesDia.toLocaleString('es')} (tope ${Number(topeP).toLocaleString('es')})`);
for (const c of [...conNumero].filter(c => c.sistema > 0).sort((a, b) => b.corridasDia * b.sistema - a.corridasDia * a.sistema))
  console.log(gris(`      ${String(c.corridasDia * c.sistema).padStart(6)}  ${c.job} — ${c.corridasDia} corridas × ${c.sistema}`));
if (peticionesDia > topeP)
  fallos.push(`el presupuesto de peticiones subió: ${peticionesDia} contra ${topeP}. `
            + 'Si es una cadencia nueva o un costo nuevo, hay que decidirlo, no absorberlo.');

console.log(`\n  crons sin medir su costo: ${sinMedir.length} (tope ${baseline.cronsSinMedir})`);
for (const c of sinMedir) console.log(gris(`      ${c.job} → ${c.slug}`));
if (sinMedir.length > baseline.cronsSinMedir)
  fallos.push(`hay ${sinMedir.length} crons sin medir y el tope es ${baseline.cronsSinMedir}. `
            + 'Un cron nuevo se mide antes de entrar, no después.');

// A2 · `fetch` sin plazo
const sinPlazo = fetchsSinPlazo();
medido.fetchSinPlazo = sinPlazo.length;
console.log(`\n  fetch sin AbortSignal.timeout: ${sinPlazo.length} (tope ${baseline.fetchSinPlazo})`);
for (const h of sinPlazo.slice(0, 8)) console.log(gris(`      ${h}`));
if (sinPlazo.length > 8) console.log(gris(`      … y ${sinPlazo.length - 8} más`));
if (sinPlazo.length > baseline.fetchSinPlazo)
  fallos.push(`hay ${sinPlazo.length} fetch sin plazo y el tope es ${baseline.fetchSinPlazo}. `
            + 'Uno colgado se lleva la corrida entera, y en un cron eso muere en silencio.');

// A4 · Sondeos desde el navegador
const sondeos = sondeosDelNavegador();
medido.sondeosNavegador = sondeos.length;
console.log(`\n  sondeos con red desde el navegador: ${sondeos.length} (tope ${baseline.sondeosNavegador})`);
for (const h of [...sondeos].sort((a, b) => String(a.cada).length - String(b.cada).length))
  console.log(gris(`      cada ${String(h.cada).padStart(9)}  ${h.sitio}`));
if (sondeos.length > baseline.sondeosNavegador)
  fallos.push(`hay ${sondeos.length} sondeos con red en el navegador y el tope es ${baseline.sondeosNavegador}. `
            + 'Cada uno corre una vez por pestaña abierta: no aparece en ningún cron y se multiplica por gente.');

// A3 · Todo cron declarado apunta a una función que existe, y el manifiesto
// sabe cuáles hablan con el sistema.
const enDisco = new Set(readdirSync('supabase/functions', { withFileTypes: true })
  .filter(d => d.isDirectory() && !d.name.startsWith('_')).map(d => d.name));
const tocan = funcionesQueTocanElSistema();
for (const c of CRONS) {
  // `slug: null` es «no llama a ninguna función»: un cron de SQL puro. Se
  // declara igual —para que el cruce contra producción avise si se apaga— y no
  // se le exige un archivo en disco que por definición no tiene.
  if (c.slug && !enDisco.has(c.slug))
    fallos.push(`el cron ${c.job} apunta a «${c.slug}», que no existe en supabase/functions/. `
              + 'Un slug mal escrito no da error: el cron dispara al vacío para siempre.');
  // `sistema: 0` sobre una función que SÍ sabe hablar con el sistema es casi
  // siempre cierto —lo toca sólo cuando hay trabajo— pero es justo el número
  // que uno pondría por descuido. Se exige que el motivo se haga cargo.
  if (c.sistema === 0 && tocan.has(c.slug) && !/sistema/i.test(c.motivo))
    avisos.push(`${c.job} declara que no toca el sistema, pero ${c.slug} sí lo hace en el código, `
              + 'y el motivo no lo explica.');
}

// ══ SECCIÓN B · Contra producción ════════════════════════════════════════════
if (!SOLO_LOCAL) {
  console.log('\n  \x1b[1mB · Lo que sólo sabe producción\x1b[0m\n');
  let canal;
  try {
    canal = abrirCanal('eficiencia-gate');
    /* Los nombres salen del manifiesto de este archivo, no de afuera: se
     * interpolan porque `consultar` no toma parámetros. El `'x'` de relleno
     * evita un `IN ()` vacío, que no es SQL válido. */
    const sinFuncion = [...CRONS.filter(c => !c.slug).map(c => c.job), 'x']
      .map(j => `'${String(j).replace(/'/g, "''")}'`).join(', ');
    /* UNA sola pasada por el registro de corridas, agregada por cron.
     *
     * Esto era tres subconsultas correlacionadas —corridas, fallidas y el
     * último fallo—, o sea tres recorridos de cron.job_run_details POR CADA
     * cron. Esa tabla no tiene más índice que su PK sobre runid (es de
     * supabase_admin: no podemos agregarle uno), así que cada recorrido es un
     * barrido completo. Con 90 crons eran ~200 barridos de 64 MB: medido el
     * 2026-09-04, **10 GB leídos y hasta 11 s por llamada**, con 61 llamadas
     * que sumaron 595 GB.
     *
     * Y el daño no se queda en el gate: una lectura de 11 s ocupa una ranura
     * del pool de PostgREST todo ese tiempo, así que correr esta sección unas
     * pocas veces seguidas llena el pool y **el portal entero empieza a
     * devolver 504** — que es exactamente lo que pasó ese día. Ver la sección
     * «Cuando el portal no responde» de CLAUDE.md.
     *
     * Agregado por jobid es un barrido y nada más: 64 MB. El último fallo sale
     * de la misma pasada, tomando el primero de un array ordenado en vez de
     * volver a entrar a buscarlo. */
    const crons = canal.consultar(`
      WITH corridas AS (
        SELECT d.jobid,
               count(*) AS corridas,
               count(*) FILTER (WHERE d.status <> 'succeeded') AS fallidas,
               (array_agg(left(d.return_message, 90) ORDER BY d.start_time DESC)
                  FILTER (WHERE d.status <> 'succeeded'))[1] AS ultimo_fallo
          FROM cron.job_run_details d
         WHERE d.start_time > now() - interval '24 hours'
         GROUP BY d.jobid
      )
      SELECT j.jobname, j.schedule, j.active,
             substring(j.command from 'functions/v1/([a-z0-9-]+)') AS slug,
             coalesce(c.corridas, 0) AS corridas,
             coalesce(c.fallidas, 0) AS fallidas,
             c.ultimo_fallo
        FROM cron.job j
        LEFT JOIN corridas c ON c.jobid = j.jobid
       -- Los que llaman a una edge function, MÁS los declarados que no llaman a
       -- ninguna. Sin la segunda mitad, un cron de SQL puro —un aviso, una
       -- purga— se podía declarar en el manifiesto y el cruce contra producción
       -- lo daba por apagado siempre, porque ni siquiera lo traía.
       WHERE j.command ILIKE '%functions/v1/%'
          OR j.jobname IN (${sinFuncion})`);

    /* «Contestó bien» es 2xx, NO exactamente 200.
     *
     * Con `IS DISTINCT FROM 200` este chequeo se ponía rojo cuando el sistema
     * funcionaba: `trasladar-pedido-erp` responde **202** con
     * `{"ok":true,"aceptado":true,"background":true}` — es el modo de fondo que
     * se diseñó a propósito para que un traslado grande no muera contra el
     * plazo de 150s de una edge function. O sea que despachar un pedido grande
     * bastaba para reprobar el gate. Y un gate que se pone rojo cuando todo
     * anda es un gate que se termina ignorando, que es justo lo que el
     * CLAUDE.md advierte de la sección de tiempos.
     *
     * Se sigue trayendo el desglose por código para que un 202 que aparezca
     * donde nadie lo espera se pueda ver igual: acotar el fallo no es lo mismo
     * que dejar de mirar. */
    const salientes = canal.consultar(`
      -- no_ok cuenta sólo lo que RECIBIÓ una respuesta con código malo. El
      -- "status_code IS NULL" estaba adentro y hacía que una llamada colgada
      -- disparara DOS chequeos por el mismo evento: el suyo y éste. Peor, el
      -- mensaje de éste dice "un 401 acá significa que una función volvió a
      -- quedar con verify_jwt" — o sea que un tropiezo de DNS se leía como un
      -- fallo de autenticación que nunca existió, y mandaba a revisar el lugar
      -- equivocado. Las que no respondieron ya las cuenta "colgadas".
      -- (Sin backticks a propósito: esto vive dentro de un template literal de
      -- JavaScript y un backtick lo cierra en silencio.)
      SELECT count(*) FILTER (WHERE status_code IS NOT NULL
                                AND status_code NOT BETWEEN 200 AND 299) AS no_ok,
             count(*) FILTER (WHERE status_code BETWEEN 201 AND 299) AS otros_2xx,
             count(*) FILTER (WHERE timed_out) AS colgadas,
             count(*) AS total,
             min(created)::text AS desde,
             (SELECT string_agg(x.linea, ' · ' ORDER BY x.n DESC) FROM (
                SELECT coalesce(status_code::text, 'sin respuesta') || '×' || count(*) AS linea,
                       count(*) AS n
                  FROM net._http_response
                 WHERE created > now() - interval '24 hours'
                   AND (status_code NOT BETWEEN 200 AND 299 OR status_code IS NULL)
                 GROUP BY status_code) x)                            AS desglose_malos
        FROM net._http_response WHERE created > now() - interval '24 hours'`);

    const porNombre = new Map(crons.map(c => [c.jobname, c]));
    const declarados = new Set(CRONS.map(c => c.job));
    // Cuántas corridas de cron fallaron en la ventana. Lo usa B3 para no acusar
    // a los crons de algo que no hicieron — ver el comentario de allá.
    let corridasFallidas = 0;

    // B1 · Un cron que nadie declaró
    for (const c of crons) {
      if (!c.active) continue;
      if (!declarados.has(c.jobname))
        fallos.push(`el cron ${c.jobname} (${c.schedule} → ${c.slug}) está activo y NO está en el manifiesto. `
                  + 'Su costo no lo está mirando nadie.');
    }

    // B2 · Cadencia y existencia de lo declarado
    for (const d of CRONS) {
      const p = porNombre.get(d.job);
      /* ── Los que corre el despachador (`via: 'tick-minuto'`) ─────────────
       *
       * Desde el 2026-11-10 (docs/PLAN-MEMORIA-DE-LA-BASE-2026-11-10.md, fase
       * 2a) siete crons que sólo encolan un net.http_post los corre UN proceso
       * por minuto: `cron_tick_minuto()` lee el comando y el horario de SU fila
       * de cron.job y lo ejecuta sólo si esa fila está APAGADA. Así las dos
       * situaciones son seguras —activa: la corre pg_cron; apagada: la corre el
       * despachador— y la única rota es apagada SIN despachador vivo, que es
       * exactamente «nadie la corre». Sus llamadas se siguen midiendo por
       * función en B3 (net._http_response), y su cadencia, contra la fila. */
      if (d.via) {
        const despachador = porNombre.get(d.via);
        if (!p) {
          fallos.push(`el cron ${d.job} (lo corre ${d.via}) no existe en producción: el despachador no tiene qué leer.`);
          continue;
        }
        if (!p.active && !(despachador && despachador.active)) {
          fallos.push(`el cron ${d.job} está APAGADO y su despachador ${d.via} no está activo: nadie lo corre.`);
          continue;
        }
        if (p.schedule !== d.cadencia)
          fallos.push(`el cron ${d.job} cambió de cadencia: declarada «${d.cadencia}», en producción «${p.schedule}». `
                    + 'Si el cambio es a propósito, el manifiesto y su motivo se actualizan en el mismo commit.');
        // Apagada, su fila no acumula corridas propias: la tasa y el «no corrió
        // ni una vez» se juzgan sobre el despachador, que tiene su propia fila
        // en el manifiesto.
        if (!p.active) continue;
      }
      if (d.apagado) {
        if (p && p.active) {
          fallos.push(`el cron ${d.job} está marcado apagado a propósito (desde ${d.apagado.desde}) y está ACTIVO en producción. `
                    + 'Si se encendió a propósito, se quita la marca `apagado` del manifiesto en el mismo commit.');
        } else {
          avisos.push(`${d.job}: apagado a propósito desde ${d.apagado.desde} — ${d.apagado.motivo}`);
        }
        continue;
      }
      if (!p || !p.active) {
        fallos.push(`el cron ${d.job} está declarado y NO está activo en producción. `
                  + 'Una protección que se apagó sola no avisa: hay que decidir si vuelve o se borra del manifiesto.');
        continue;
      }
      if (!d.via && p.schedule !== d.cadencia)
        fallos.push(`el cron ${d.job} cambió de cadencia: declarada «${d.cadencia}», en producción «${p.schedule}». `
                  + 'Si el cambio es a propósito, el manifiesto y su motivo se actualizan en el mismo commit.');
      /* ── Fallar por una tasa, no por un tropiezo ────────────────────────
       *
       * La primera corrida de este gate se puso roja por 4 corridas fallidas, y
       * las 4 eran `job startup timeout` en dos minutos de la tarde anterior,
       * repartidas entre crons distintos: el planificador no pudo arrancar el
       * trabajo, nada que ver con el trabajo en sí. Sobre 2.863 corridas eso es
       * 0,07%.
       *
       * Un gate que se pone rojo por eso es un gate que alguien va a empezar a
       * saltear —y entonces deja de proteger justo cuando importe—. Lo que sí
       * tiene que ser rojo es lo SOSTENIDO: una función que quedó con el JWT
       * puesto falla el 100% de las veces, no el 0,07%. */
      const tasa = Number(p.corridas) ? Number(p.fallidas) / Number(p.corridas) : 0;
      // Sólo suma lo SOSTENIDO. Un `job startup timeout` suelto no llegó a hacer
      // ninguna llamada saliente, así que no puede ser evidencia sobre ellas —
      // ver `cuentaComoCronRoto`. Antes contaba crudo y ponía en rojo a B3 por
      // los mismos tropiezos que esta sección imprime como aviso.
      corridasFallidas += cuentaComoCronRoto({ fallidas: p.fallidas, corridas: p.corridas });
      if (Number(p.fallidas) > 0 && tasa > 0.05)
        fallos.push(`el cron ${d.job} falló en ${p.fallidas} de ${p.corridas} corridas `
                  + `(${(tasa * 100).toFixed(1)}%): ${p.ultimo_fallo ?? 'sin mensaje'}`);
      else if (Number(p.fallidas) > 0)
        avisos.push(`${d.job}: ${p.fallidas} de ${p.corridas} corridas fallidas `
                  + `(${(tasa * 100).toFixed(2)}%, por debajo del 5% que pone esto en rojo) — ${p.ultimo_fallo ?? 'sin mensaje'}`);
      // Un cron que debería haber corrido y no corrió ni una vez.
      if (d.corridasDia >= 24 && Number(p.corridas) === 0)
        fallos.push(`el cron ${d.job} no corrió NI UNA VEZ en 24 h y debería correr ~${d.corridasDia}. `
                  + 'El silencio no es éxito.');
    }

    /* ── B0 · Amplificación de escritura ────────────────────────────────
     *
     * La sección que no necesita manifiesto: la base misma dice cuántas veces
     * se reescribió cada fila. `n_tup_upd` contra `n_tup_ins` y el porcentaje
     * HOT son suficientes para ver una tabla que se está reescribiendo sola.
     *
     * Se escribió el 2026-08-20 y encontró tres cosas en su primera corrida:
     * `impresion_dispositivos` con **101.984 escrituras sobre 6 filas** (el
     * latido de las cajas, ~1,1 por segundo), `purchase_receipt_items` con
     * 4.911 para 121 inserciones y **0% HOT**, y `purchase_receipts` con 1.384
     * para 10. Las tres llevaban meses así y ninguna dio nunca un error.
     *
     * El 0% HOT es la parte que más duele y la que menos se ve: una escritura
     * no-HOT rehace también las entradas de índice, así que cuesta varias veces
     * lo que parece.
     *
     * El tope es el total de escrituras inútiles —las que no vinieron con una
     * inserción— y sólo baja. Las tablas de sesión y de latido quedan fuera de
     * la lista negra pero DENTRO del total: son legítimas escribiendo seguido,
     * pero no por eso pueden crecer sin que nadie mire. */
    /* Se mide una TASA, no un total.
     *
     * `n_tup_upd` es acumulativo desde que arrancó el servidor, así que un tope
     * absoluto fallaría en la corrida siguiente por el solo paso del tiempo —el
     * error clásico de vigilar un contador—. La ventana sale de la base:
     * `pg_postmaster_start_time()`. Comprobado el 2026-08-20: 102.766
     * escrituras sobre 21,8 h dan 1,31 por segundo, y la medición directa
     * contra el reloj había dado ~1,1. Sirve.
     *
     * Efecto secundario que conviene saber: como el contador arrastra lo de
     * antes, después de un arreglo la tasa BAJA de a poco en vez de saltar. Lo
     * que se ve enseguida es la medición directa (dos lecturas separadas por un
     * minuto); esto es la vista larga. */
    // Las filas salen también de `reltuples`: un reinicio de Postgres deja
    // `n_live_tup` en lo escrito desde entonces. El 2026-12-24 `customer_activity`
    // decía 54 filas con 26,998, y su techo salía 500 veces más chico.
    // Sin `LIMIT`: el total se arma tabla por tabla y entre dos lecturas, así
    // que una tabla que entra o sale del top no puede mover el número. Con el
    // esquema en la clave, porque `auth.users` también aparece acá.
    const churn = canal.consultar(`
      SELECT schemaname || '.' || relname AS tabla, n_tup_ins AS ins, n_tup_upd AS upd,
             coalesce(round(100.0 * n_tup_hot_upd / nullif(n_tup_upd,0)), 100) AS pct_hot,
             greatest(n_live_tup, (SELECT c.reltuples FROM pg_class c WHERE c.oid = relid))::bigint AS filas,
             round(extract(epoch FROM (now() - pg_postmaster_start_time()))/3600) AS horas
        FROM pg_stat_user_tables
       WHERE n_tup_upd > 500 AND n_tup_upd > n_tup_ins * 3
       ORDER BY n_tup_upd DESC`);
    /* La tasa se mide entre DOS LECTURAS de este gate, no dividiendo el
     * acumulado por el tiempo encendido.
     *
     * La primera versión hacía eso último y quedó roja el mismo día que se
     * arreglaron tres tablas: el contador arrastra todo lo anterior al arreglo,
     * así que la tasa baja de a poco y mientras tanto cualquier actividad normal
     * la empuja arriba del tope. O sea que el instrumento acusaba una regresión
     * que no existía — y un gate que se pone rojo por su propia aritmética es
     * peor que no tenerlo.
     *
     * Entre dos lecturas, en cambio, se ve exactamente lo que pasó en el medio.
     * `_estado` no es un tope: es la lectura anterior, y se refresca en cada
     * corrida. Si el contador bajó, el servidor reinició y no hay nada que
     * comparar: se vuelve a anotar y se dice. */
    const VENTANA_MINIMA_H = 6;
    const crudo = churn.reduce((n, t) => n + Math.max(0, Number(t.upd) - Number(t.ins)), 0);
    // La misma cuenta, POR TABLA. Guardar sólo el total dejaba al gate sin poder
    // decir de quién era una subida: el 2026-09-23 marcó 2,104/h y el desglose
    // que imprimía era el acumulado de siete días, no la ventana juzgada.
    const porTabla = Object.fromEntries(churn.map(t =>
      [t.tabla, Math.max(0, Number(t.upd) - Number(t.ins))]));
    const filasDe = Object.fromEntries(churn.map(t => [t.tabla, Number(t.filas)]));
    const prev = existsSync(ESTADO_FILE)
      ? JSON.parse(readFileSync(ESTADO_FILE, 'utf8'))
      : null;
    const horasDesde = prev?.medidoEn
      ? (Date.now() - Date.parse(prev.medidoEn)) / 3_600_000
      : 0;
    let inutilesHora = null;
    let ventanaPorTabla = null;
    if (!prev || crudo < Number(prev.crudo ?? 0)) {
      console.log(`\n  escrituras sin inserción: ${gris('primera lectura (o el servidor reinició) — se anota y se compara en la próxima')}`);
    } else if (!prev.porTabla) {
      // La lectura anterior es del formato viejo (sólo el total): sin el
      // desglose no se puede separar lo declarado de lo vigilado. Se trata como
      // primera lectura y se juzga en la próxima — nunca como verde.
      console.log(`\n  escrituras sin inserción: ${gris('la lectura anterior no trae el desglose por tabla — se anota la nueva y se juzga en la próxima')}`);
    } else if (horasDesde < VENTANA_MINIMA_H) {
      /* SEIS HORAS, y el número no es una corazonada — es el tamaño que hace
       * falta para que un golpe diario no mande.
       *
       * La ventana empezó en 2 minutos, pasó a 6 y después a 15, cada vez
       * porque la tasa saltaba: la misma base dio 619/h sobre seis minutos y
       * 1.330/h sobre dos. Quince tampoco alcanzaba, y el 2026-09-02 se midió
       * POR QUÉ en vez de volver a estimarlo.
       *
       * `refresh-product-sales-rollup-daily` corre a las 06:30 UTC, dura 3.2
       * segundos y reescribe `product_sales_rollup` entera: 2.550 de las 9.972
       * escrituras sin inserción de un día completo — el 26% — en TRES
       * SEGUNDOS. Una ventana de 15 minutos que lo contenga lee 10.200/h de esa
       * sola tabla; cualquier otra lee 0. El tope es 1.240. O sea que el
       * veredicto no lo decidía la base: lo decidía si la corrida anterior del
       * gate cayó antes o después de las 06:30.
       *
       * Ya había dejado dos rojos falsos anotados (2.752/h y 2.262/h, los dos
       * verdes al remedir), que es exactamente cómo un gate se termina
       * salteando con `--no-verify`.
       *
       * Con seis horas ese mismo golpe aporta 425/h como mucho. No lo alisa del
       * todo —para eso harían falta 24— pero lo deja por debajo del ruido, y a
       * cambio el gate sigue pudiendo juzgar dentro de un día de trabajo.
       *
       * Que difiera el veredicto NO es que dé verde sin medir: la lectura
       * anterior no se pisa (ver abajo), así que la ventana CRECE hasta que
       * alcanza. La corrección de fondo —declarar el churn INTENCIONAL con su
       * motivo y sacarlo del tope— está hecha desde el 2026-09-23: ver
       * `CHURN_INTENCIONAL`. Lo que queda pendiente es BAJAR el tope a lo que
       * mide el resto, y eso exige una ventana larga medida con el desglose
       * nuevo — un número así no se inventa en una sesión. */
      console.log(`\n  escrituras sin inserción: ${gris(`pasaron ${Math.round(horasDesde * 60)} min desde la lectura anterior — hacen falta ${VENTANA_MINIMA_H * 60} para que la tasa signifique algo`)}`);
    } else {
      /* Por tabla y en la ventana. Lo DECLARADO (`CHURN_INTENCIONAL`) no entra
       * al tope: se juzga contra su propio techo estructural. Así el tope mide
       * lo que dice medir —una tabla que se reescribe sola— y no el latido de
       * las cajas o el recálculo de la madrugada, que eran el 68% del total y
       * decidían el veredicto según a qué hora había corrido el gate. */
      ventanaPorTabla = Object.entries(porTabla).map(([tabla, n]) => {
        const delta = Math.max(0, n - Number(prev.porTabla[tabla] ?? 0));
        return { tabla, delta, porHora: delta / horasDesde, filas: filasDe[tabla] ?? 0,
                 declarada: CHURN_INTENCIONAL.find(d => d.tabla === tabla) ?? null };
      }).sort((a, b) => b.delta - a.delta);
      const vigilado = ventanaPorTabla.filter(t => !t.declarada)
        .reduce((n, t) => n + t.delta, 0);
      inutilesHora = Math.round(vigilado / horasDesde);
      medido.escriturasInutilesHora = inutilesHora;
      const declaradoHora = Math.round(ventanaPorTabla.filter(t => t.declarada)
        .reduce((n, t) => n + t.delta, 0) / horasDesde);
      console.log(`\n  escrituras sin inserción por hora: ${inutilesHora.toLocaleString('es')} `
                + `(tope ${Number(baseline.escriturasInutilesHora).toLocaleString('es')}) `
                + gris(`· medido contra la lectura de hace ${horasDesde.toFixed(1)} h · `
                     + `aparte, ${declaradoHora.toLocaleString('es')}/h de churn declarado`));
      for (const t of ventanaPorTabla.filter(t => t.declarada)) {
        const techo = techoDeclarado(t.declarada, t.filas, horasDesde);
        if (t.delta > techo)
          fallos.push(`${t.tabla} escribió ${t.delta.toLocaleString('es')} veces en ${horasDesde.toFixed(1)} h `
                    + `contra un techo de ${techo.toLocaleString('es')} (${t.declarada.techoTexto}). `
                    + `Está declarada como intencional, pero declarar no es un permiso para crecer: ${t.declarada.motivo}`);
      }
    }
    /* La lectura anterior se pisa SÓLO si esta corrida logró juzgar.
     *
     * Refrescarla siempre tenía una consecuencia que no se ve leyendo el código:
     * como el pre-commit corre este gate en todo commit que toca una migración,
     * dos commits seguidos dejan una ventana de un par de minutos — o sea por
     * debajo del cuarto de hora que la tasa necesita— y el gate pasa de largo
     * la sección de escrituras. **Da verde por no haber podido medir**, que es
     * justamente lo que este repo tiene escrito que un gate no puede hacer.
     *
     * Conservándola, la ventana CRECE hasta que alcanza para juzgar y recién
     * ahí se reinicia. El gate converge en vez de volver a empezar. */
    // `!prev.porTabla`: una lectura del formato viejo no sirve para juzgar
    // nunca, así que conservarla dejaría al gate esperando para siempre.
    if (inutilesHora !== null || !prev || !prev.porTabla || crudo < Number(prev.crudo ?? 0))
      estadoNuevo = { crudo, porTabla, medidoEn: new Date().toISOString() };
    else
      console.log(gris('      (no se pisa la lectura anterior: la ventana sigue creciendo '
                     + 'hasta que alcance para juzgar)'));
    const horas = Math.max(Number(churn[0]?.horas ?? 1), 1);
    // El desglose por tabla va con la vista LARGA —el acumulado desde que
    // arrancó el servidor— porque sirve para reconocer al culpable, no para
    // juzgar. Quien juzga es la tasa entre lecturas de arriba.
    //
    // Cuando hubo ventana, el desglose es EL DE LA VENTANA: es el que explica
    // el número juzgado. El acumulado desde el arranque mezclaba siete días y
    // seguía acusando a una tabla ya arreglada.
    if (ventanaPorTabla) {
      console.log(gris(`      (desglose de la ventana de ${horasDesde.toFixed(1)} h)`));
      for (const t of ventanaPorTabla.slice(0, 8))
        console.log(gris(`      ${String(Math.round(t.porHora)).padStart(6)}/h sobre ${String(t.filas).padStart(6)} filas  `
                  + `${t.tabla}${t.declarada ? `  · declarada, techo ${techoDeclarado(t.declarada, t.filas, horasDesde).toLocaleString('es')} en la ventana` : ''}`));
    } else {
      console.log(gris('      (desglose desde que arrancó el servidor, para ubicar de dónde sale)'));
      for (const t of churn.slice(0, 6))
        console.log(gris(`      ${String(Math.round(t.upd / horas)).padStart(6)}/h sobre ${String(t.filas).padStart(6)} filas `
                  + `· ${String(t.ins).padStart(5)} inserciones · ${String(t.pct_hot).padStart(3)}% HOT  ${t.tabla}`));
    }
    if (inutilesHora !== null && inutilesHora > baseline.escriturasInutilesHora)
      fallos.push(`las escrituras sin inserción subieron a ${inutilesHora}/h contra ${baseline.escriturasInutilesHora}/h. `
                + 'Una tabla que se reescribe sola no da error nunca: gasta WAL, ensucia los índices y '
                + 'hace trabajar al autovacuum por nada. Y el 0% HOT es la parte cara: esa escritura '
                + 'rehace también las entradas de índice.');

    // B3 · Las llamadas salientes
    const s = salientes[0] ?? {};
    console.log(`  llamadas salientes en la ventana que guarda la base: ${Number(s.total ?? 0).toLocaleString('es')} `
              + gris(`(desde ${s.desde ?? '?'})`));
    console.log(`      fuera de 2xx: ${s.no_ok ?? '?'}`
              + (Number(s.otros_2xx ?? 0) > 0 ? gris(`  ·  2xx que no son 200: ${s.otros_2xx} (aceptado: el modo de fondo responde 202)`) : '')
              + `  ·  colgadas por plazo: ${s.colgadas ?? '?'}`);
    if (s.desglose_malos) console.log(gris(`      ${s.desglose_malos}`));
    const veredicto = clasificarSalientes({
      noOk: Number(s.no_ok ?? 0), total: Number(s.total ?? 0),
      corridasFallidas, desglose: s.desglose_malos,
    });
    if (veredicto.nivel === 'rojo')  fallos.push(veredicto.mensaje);
    if (veredicto.nivel === 'aviso') avisos.push(veredicto.mensaje);
    // ── Colgadas: por TASA, no por tropiezo ─────────────────────────────────
    // Acá había tolerancia cero, y el 2026-08-24 puso el gate en rojo por UNA
    // llamada de 1.931 (0,052%). Mirada de cerca era un fallo de DNS —55.001 ms
    // enteros resolviendo el nombre, 0 en handshake y 0 en la petición—, o sea
    // que la llamada nunca llegó a ninguna función. No es un defecto del portal:
    // es la red.
    //
    // Y el propio gate ya tiene escrito el criterio correcto para los crons: «se
    // mide por TASA, no por tropiezo — un `job startup timeout` suelto es un
    // aviso, el 5% es rojo». Esto es lo mismo un piso más abajo, y quedaba
    // inconsistente.
    //
    // ⚠️ El umbral NO se sube para que calle. Está en 1% —veinte veces el
    // tropiezo medido y cinco veces más estricto que la regla de los crons— y el
    // conteo se imprime SIEMPRE, así que una sola colgada se sigue viendo aunque
    // no bloquee. Si sube de ahí, es que algo se rompió de verdad.
    //
    // Lo que NO se relaja es el «fuera de 2xx»: un 401 significa que una función
    // volvió a quedar con `verify_jwt` y el cron falla ANTES de ejecutar una
    // línea. Eso es sistemático desde el primer caso, nunca ruido.
    const TASA_COLGADAS_MAX = 1;
    const pctColgadas = Number(s.total ?? 0) > 0
      ? (100 * Number(s.colgadas ?? 0)) / Number(s.total) : 0;
    if (Number(s.colgadas ?? 0) > 0)
      console.log(gris(`      colgadas: ${pctColgadas.toFixed(3)}% de ${s.total} `
                     + `(tope ${TASA_COLGADAS_MAX}%) — un fallo de DNS no llega a la función`));
    if (pctColgadas > TASA_COLGADAS_MAX)
      fallos.push(`${s.colgadas} de ${s.total} llamadas salientes se colgaron hasta el plazo `
                + `(${pctColgadas.toFixed(2)}%, tope ${TASA_COLGADAS_MAX}%). `
                + 'A esta tasa ya no es la red: mirar si una función quedó sin responder.');

    // Cuánto se disparó de verdad, contra lo declarado.
    /* Los disparos REALES incluyen los que la condición horaria del propio cron
     * descarta sin llamar a nadie —`cortes-caja-30s` dispara 2.864 veces y sólo
     * ~1.920 caen dentro de su ventana de 7 a 22—, así que los dos números no
     * tienen por qué coincidir. Se imprimen juntos igual: la diferencia entre
     * ellos ES la ventana, y verla de vez en cuando evita creer que un cron
     * corre menos de lo que corre. */
    console.log('\n  disparos reales en 24 h contra las corridas declaradas (útiles):');
    for (const d of [...CRONS].sort((a, b) => b.corridasDia - a.corridasDia).slice(0, 6)) {
      const p = porNombre.get(d.job);
      if (p) console.log(gris(`      ${String(p.corridas).padStart(5)} reales · ${String(d.corridasDia).padStart(5)} declaradas  ${d.job}`));
    }
  } catch (e) {
    fallos.push(`no se pudo consultar producción: ${e.message}${e.detalleCli ? `\n${e.detalleCli}` : ''}`);
  } finally {
    canal?.cerrar();
  }
}

// ══ Cierre ═══════════════════════════════════════════════════════════════════
/* El estado se guarda SIEMPRE, aunque no se regenere el baseline: sin la
 * lectura anterior no hay tasa que medir la próxima vez. Los topes, en cambio,
 * sólo se tocan con `--update-baseline`. */
if (estadoNuevo && !SOLO_LOCAL)
  writeFileSync(ESTADO_FILE, JSON.stringify(estadoNuevo, null, 2) + '\n');

if (REGENERAR) {
  const nuevo = {
    // Una clave que esta corrida no midió (p. ej. `--hook`, que no sale a la
    // red) conserva su tope: regenerar no puede ser una forma de borrarlo.
    ...Object.fromEntries(TOPES.map(k => [k,
      Number.isFinite(medido[k])
        // La tasa de escrituras se mide en una ventana corta y es ruidosa: una
        // ráfaga normal la sube. Su tope se pone al DOBLE de lo medido, con el
        // mismo criterio que los tiempos de `gate:perf` — vigila que algo no
        // vuelva a costar miles, no que baje de 619 a 600. Los demás son
        // conteos exactos y van tal cual.
        ? Math.min(k === 'escriturasInutilesHora' ? medido[k] * 2 : medido[k], baseline[k])
        : baseline[k]])),
    nota: 'Sólo BAJA. Un número que sube es una decisión, y una decisión se escribe en el manifiesto '
        + 'con su motivo — no se absorbe regenerando este archivo.',
    actualizado: new Date().toISOString().slice(0, 10),
  };
  writeFileSync(BASELINE_FILE, JSON.stringify(nuevo, null, 2) + '\n');
  console.log(`\n  baseline actualizado: ${JSON.stringify({ ...nuevo, nota: undefined })}`);
}

if (avisos.length) {
  console.log('\n  \x1b[33m⚠ Para mirar\x1b[0m');
  for (const a of avisos) console.log(`      · ${a}`);
}

if (fallos.length) {
  console.log(`\n${rojo('  ✗ gate:eficiencia en rojo')}\n`);
  for (const f of fallos) console.log(`      · ${f}`);
  console.log('');
  process.exit(1);
}
console.log(`\n${verde('  ✓ gate:eficiencia en verde')}\n`);

