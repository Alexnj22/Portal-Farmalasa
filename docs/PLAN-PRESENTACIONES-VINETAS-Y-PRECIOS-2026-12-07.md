# Plan — presentaciones, viñetas, lotes y precios (2026-12-07)

Sigue a `PLAN-FICHA-DE-PRODUCTO-2026-12-07.md`. Objetivo: que el portal, como
suite única, lleve el control completo de cómo se vende cada producto, a qué
precio y con qué costo, sin depender de cómo lo guardaba el ERP.

## Lo que se midió (productos activos, 2026-12-07)

| Hallazgo | Cantidad |
|---|---|
| Productos / presentaciones activas | 4,408 / 6,848 |
| Nombre «x 30 tabletas» con una sola presentación 1x1 (la caja es la base) | ~1,292 |
| Dos presentaciones con mismo tipo, unidades, costo y los 7 precios | 366 productos |
| Iguales pero con distinto Regular y mismo costo = viñetas distintas | ~540 productos |
| Tipos del catálogo con la cantidad en el nombre («CAJA X 30») | 187 de 232 |
| Tipos repetidos en el catálogo (CAJA ×4, UNIDAD ×4, FRASCO ×3) | sí |

**El ERP guarda la existencia en la unidad BASE** (factor 1); las demás
presentaciones son múltiplos (`aplicar-movimiento-inventario`: «un descarte de
1 unidad sacaba CIEN»). Cambiar qué presentación es la base sin convertir la
existencia la deja dividida o multiplicada por el factor.

**Hay costo y existencia por lote, no viñeta por lote**: el 99.99% de
`purchase_receipt_items` trae lote y costo; `inventory` trae existencia por
sucursal y lote. Lo que nadie anota es el precio impreso (viñeta) de cada lote.
Inferirlo de las ventas no sirve: el precio vendido ya trae el descuento de la
lista (Público, Mayoreo…) y los lotes vienen unidos («A_B»).

## Hecho el 2026-12-07

- Ocultadas las presentaciones repetidas (mismo tipo por nombre, unidades,
  costo, 7 precios y descripción), con `ocultar-presentaciones-repetidas`:
  relee la ficha en vivo, nunca borra, firma `PRESENTACION_REPETIDA_OCULTA` en
  `audit_logs`. Las que tienen códigos de barra distintos se dejaron para
  revisión.

## El modelo

1. **Catálogo de tipos del portal**, corto y sin cantidades: Caja, Blíster,
   Unidad, Frasco, Sobre, Tubo, Bote, Lata, Ampolla, Paquete… La cantidad va en
   unidades. Cada tipo del portal mapea a UN id del ERP mientras siga conectado.
2. **Un producto = una unidad base + presentaciones** (tipo + unidades). No
   puede haber dos activas con el mismo tipo, unidades y Regular.
3. **Viñetas**: una presentación puede tener varias viñetas (precio impreso),
   cada una con sus precios y su código. «Oferta» del laboratorio es una viñeta
   marcada así. En el ERP siguen siendo presentaciones aparte.
4. **Lote = costo + viñeta + vence + existencia por sucursal.** El costo sale de
   la compra; la viñeta se anota al recibir (Recepción pide «precio impreso»
   cuando el producto tiene más de una viñeta o cuando no coincide con la
   vigente). Con eso: cuántas quedan con la viñeta Y, su costo y su margen.
   Cuando una viñeta se queda sin lotes con existencia, se oculta sola.
5. **Cambiar cómo se vende** (1x1 → 1x30 o al revés): asistente que muestra la
   existencia por sucursal y lote convertida, ajusta todas a la vez, crea las
   presentaciones nuevas, oculta las viejas y anota el cambio de base (para que
   venta histórica, Mín/Máx y pedidos se lean en la unidad nueva).

## Límites de precio (uno solo, en la base)

- **Techo = la viñeta del lote**: nunca se cobra por encima del precio impreso.
- **Piso = costo del lote** (aviso bajo costo, como hoy en precios).
- Las listas (Público, Preferente, Mayoreo, Mayoreo Plus) salen del Regular con
  los % de la ficha y quedan siempre entre piso y techo.
- Promociones (2x1, combo, regalo, precio por cantidad) se validan contra el
  mismo piso: una promoción que deja la unidad bajo costo pide confirmación de
  quien la crea y queda anotada.

## Cómo se conecta con lo que ya existe

| Pieza existente | Qué recibe |
|---|---|
| Ficha de producto (2.0) | tipos del catálogo nuevo, viñetas agrupadas, regla de repetidas |
| Precios / Cambiar precios | precios por viñeta; piso y techo |
| Recepción de compras | anota viñeta por lote |
| Inventario por lote | existencia por viñeta |
| Promociones (`promociones`, `promocion_reglas`) | validación contra piso; muestra viñeta y margen |
| Caja | al escanear, el código lleva a la viñeta correcta; badge «Oferta» |
| Mín/Máx y pedidos | leen la unidad base después del asistente |

## Orden

1. Catálogo de tipos del portal y su mapeo al ERP (sin tocar productos).
2. Viñetas en la ficha + regla de repetidas al guardar.
3. Viñeta por lote en Recepción + «quedan N con viñeta Y».
4. Límites de precio en la base, usados por precios, promociones y caja.
5. Asistente para cambiar cómo se vende (probar con un producto elegido).

## Resultado de la limpieza (2026-12-07)

- 366 productos candidatos (por la copia); releídos en vivo: **337 presentaciones
  ocultas en 337 productos, 0 fallos**. Firmadas en `audit_logs`.
- Códigos con «.00» al final (mismo código mal escrito) y «0» como código se
  trataron como iguales; se quedó la que tiene el código bien escrito.
- **28 se dejaron para la jefa de logística**: dos presentaciones idénticas con
  códigos de barra distintos (a veces le falta el primer dígito: `7410031490337`
  y `410031490337`). Lista: ids 61, 342, 472, 1194, 1609, 1610, 1613, 1807,
  1878, 2231, 2318, 2424, 2431, 2486, 2767, 2841, 2847, 3182, 3327, 3357, 3383,
  3391, 3568, 3570, 3701, 3745, 3963, 4089.

### Hallazgo abierto: la copia del catálogo no distingue dos presentaciones del mismo tipo

`sync-products` guarda `product_precios` con clave `producto + id de tipo`. Si
un producto tiene dos presentaciones con el mismo id de tipo, la copia guarda
una sola (gana la última). Además, después de la limpieza la copia todavía
muestra 84 productos con presentaciones repetidas que en vivo ya no lo están.
La copia necesita la clave propia de cada presentación (`id_prp`) antes de
construir las viñetas: sin ella no se puede tener dos viñetas del mismo tipo.
