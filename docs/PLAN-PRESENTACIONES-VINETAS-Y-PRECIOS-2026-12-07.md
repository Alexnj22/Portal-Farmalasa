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

## Mediciones que decidieron el modelo (2026-12-07)

- Ventas de 30 días: **25,142 de 35,970 productos vendidos (70%) con lote «GENERICO»**.
  En las sucursales, 1,740 de 3,272 productos con existencia tienen lote
  GENERICO; 1,644 de ellos están marcados «lleva lote».
- Compras: el 99.99% de los renglones trae lote y costo. **El lote se pierde
  después de la compra**, no antes.
- Viñetas: desde mayo de 2026, 609 productos cambiaron de viñeta (503 subieron).
- Costo: 2,025 de 3,524 productos comprados en 12 meses entraron con más de un costo.

## Lo que dicen la ley, los estándares y otros sistemas

- Ley de Medicamentos: el precio máximo de venta va impreso en el empaque; la
  SRS publica el listado oficial. Cobrar menos siempre es legal; más, nunca.
- GS1: cambiar el precio impreso exige un código de barras (GTIN) nuevo. No
  todos los laboratorios lo cumplen; cuando lo cumplen, el código identifica la
  viñeta. GS1 DataMatrix trae producto, lote y vencimiento en el mismo código.
- Sistemas de farmacia: lote y vencimiento para FEFO, retiros y libros; precio
  por producto; costo promedio por producto y sucursal (SAP comercio minorista)
  o costo real por lote cuando el negocio lo necesita.
- Código Tributario: exige registro de control de inventarios (movimiento,
  valoración y descripción); métodos de valuación admitidos incluyen PEPS y
  costo promedio. El método oficial lo decide el contador; el portal calcula
  los dos.

## El modelo: el portal define el proceso

Como el portal hace la recepción, los traslados y, en la 3.0, la venta, puede
exigir lo que el ERP no exigía.

**Piezas**
1. **Producto**: identidad y datos regulatorios (registro SRS, principio activo,
   receta).
2. **Presentación**: tipo del catálogo limpio + unidades de la base. La base no
   se edita: se cambia con el asistente.
3. **Código**: varios por presentación. Si un código es de una viñeta (GTIN
   nuevo por precio impreso), queda ligado a esa viñeta.
4. **Lote**: nace en cada entrada a bodega. Lleva lote del laboratorio (o el
   número de la entrada si no trae), vencimiento, costo real, viñeta impresa,
   proveedor y compra. **Toda unidad en existencia pertenece a un lote**.
5. **Kardex**: cada movimiento (entrada, traslado, venta, devolución, ajuste,
   vencido, descarte) se anota por lote y ubicación. Es la trazabilidad y el
   registro de control de inventarios.

**Proceso**
- **Recepción (bodega)**: los auxiliares verifican y anotan lote, vencimiento,
  viñeta y cantidad (desde la app, con escaneo); el jefe de logística revisa y
  carga la compra (en el ERP mientras siga conectado).
- **Traslado**: bodega despacha por FEFO; el portal sugiere el lote y el
  auxiliar lo confirma escaneando. La sucursal recibe por lote.
- **Venta**:
  - DataMatrix leído → lote exacto.
  - Bajo receta / libro → el cajero confirma el lote (lista FEFO de la sucursal).
  - Resto → el portal asigna FEFO; los conteos corrigen la diferencia.
- **Precio vigente** por presentación y sucursal: Regular = la viñeta MÁS BAJA
  entre los lotes con existencia ahí; listas por %. Cuando se acaban los lotes
  de esa viñeta, sube sola. Si el código escaneado es de una viñeta, se cobra
  esa. Mientras el ERP tenga un solo precio por producto, se usa la más baja de
  toda la red.
- **Costo**: real por lote (margen exacto de cada venta) y promedio ponderado.
- **Vencimientos y retiros**: por lote: dónde está, quién lo compró.

**Lo que el portal NO permite**
- Existencia sin lote; «GENERICO».
- Lote de un producto que lleva lote sin vencimiento.
- Viñeta nueva sin una entrada que la traiga.
- Precio por encima de la viñeta vigente.
- Duplicar una presentación para una viñeta.
- Cambiar las unidades de una presentación existente o borrarla.

**Ofertas del laboratorio**: si llegan como empaque distinto con su propio
código, son una presentación aparte; si no, son un lote con viñeta más baja.

## Transición desde hoy

Lo GENERICO se convierte en un «lote inicial» por producto y ubicación, con el
costo promedio y la viñeta vigente, y el vencimiento «por confirmar»; el
próximo conteo lo confirma. Mientras la caja sea la del ERP, las ventas entran
al kardex con asignación FEFO hecha por el portal.

## Orden

1. Copia de presentaciones con su propia clave y catálogo de tipos limpio.
2. Lotes y kardex en el portal, con el lote inicial.
3. Recepción por lote en bodega (auxiliares + jefe de logística).
4. Traslados por lote.
5. Precio vigente por viñeta y su escritura en el ERP.
6. Venta con lote (FEFO, confirmación en receta, DataMatrix).
7. Asistente para cambiar cómo se vende; vencimientos y retiros.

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

## Paso 1 hecho (2026-12-08)

- 22 tipos del portal; los 232 del sistema de origen mapeados.
- Copia de las 4,411 fichas activas (`producto_presentaciones`, 6,426
  presentaciones visibles). Con la copia buena aparecieron 93 productos más con
  repetidas («LATA X 850 G» + «LATA»): 89 ocultas, 0 fallos. Para la jefa de
  logística se suman 2404, 2406, 2994 y 2009 (códigos distintos).
- Lo que mide la copia: **693 productos con dos o más viñetas de la misma
  presentación; en 640 las viñetas no tienen código propio** (el cajero elige a
  ojo). 240 presentaciones visibles sin código de barras.

## Paso 2 hecho: lotes, existencia por lote y kardex (2026-12-08)

- `lotes` (producto + lote, único): origen `laboratorio` / `inicial` (lo que el
  ERP llama GENERICO) / `interno` (entradas sin lote impreso, nace en el paso 3).
  Viñeta del empaque con su presentación y unidades, costo por unidad,
  proveedor y la carga de compra de donde salió. `vineta_confirmada` y
  `costo_confirmado` sólo son verdad si vienen de la carga de la compra; si no,
  se llenan con la presentación base visible y quedan por confirmar.
- `lote_existencias` (lote, sucursal, vencidos): copia de `inventory` cada 5
  minutos (`lotes_al_dia`, cron `lotes-al-dia`), sólo lo que cambió; lo que
  desaparece queda en 0, nunca se borra. Primera carga: 6,799 lotes (1,740
  iniciales), 15,614 existencias, 74,171 unidades = las de `inventory`.
- `lote_kardex` (por día, lote, sucursal y tipo): `lotes_cierre_del_dia` a las
  00:20 SV. El primer cierre pone todo como `inicial`; después: apertura +
  compras (`purchase_receipt_items`) − ventas (`sales_invoice_items`, válidas) y
  lo que no explican queda en `traslado_o_ajuste`, porque los traslados del ERP
  no traen lote.
- Hallazgo: las compras que bodega carga con el lote real (`compra_registro`)
  entran al ERP como GENERICO (`purchase_receipt_items.lote`). Es la principal
  fuente de la existencia sin lote; se corrige en el paso 3 (recepción por lote).
- Medido en la primera carga: 1,983 lotes con viñeta confirmada por la compra;
  **562 productos tienen hoy en existencia lotes con viñetas distintas**.

## Paso 3 hecho: recepción por lote (2026-12-08)

- Cargar compra: viñeta por lote al partir un renglón (vacía = la del renglón);
  el lote nace al guardar la compra (`compra_registro_crea_lotes`); entrada sin
  lote = lote interno `E<registro>`, sólo en el portal.
- Reparto del GENERICO (`lotes_repartir_generico`, dentro de `lotes_al_dia`):
  el ERP sólo da el total; se reparte por cadena entre las entradas que lo
  forman (lotes internos y lotes impresos que el ERP recibió como GENERICO).
  Sale primero lo que vence antes y, a igual vencimiento, lo que entró primero;
  un vencimiento distinto separa como un lote. Lo que sobra queda en INICIAL.
  Es un cálculo (`existencia_calculada`), no un conteo. Primera pasada: 250
  productos, 287 entradas, 11,549 de 13,122 unidades repartidas; 1,573 siguen
  en INICIAL.
- Aviso de viñetas que conviven al cargar (`avisoDeVinetas`, portal y app).
- El conteo cíclico del día 15 corrige: le pone su lote real a lo contado en
  GENERICO y ajusta lo que sobra o falta (decisión del usuario, opción B).
- El precio sigue al lote (adelanto del paso 5 mientras exista el ERP): una
  viñeta más cara no sube el precio mientras quede existencia más barata, salvo
  que el producto tenga otra presentación del mismo tamaño (así se manejan hoy
  dos viñetas). Cron `precio-sigue-al-lote`.
- Quién recibe (usuario, 2026-12-08): los auxiliares revisan las cajas y el
  jefe de logística carga; **sigue cargando sólo el jefe**, sin pantalla para
  los auxiliares. Medido en los 30 días previos: 2,194 renglones de 261 compras,
  todos con vencimiento; sólo 38 sin lote impreso (nacen como lote interno).
- Lo que queda sin lote es lo que el ERP recibe como GENERICO (sólo acepta el
  lote de un regulado): el portal lo reparte por cálculo y el conteo lo
  corrige. Desaparece en la 3.0, cuando el portal sea quien recibe.

## Paso 4 hecho: traslados por lote (2026-12-08)

- Decisiones del usuario: el portal asigna solo el lote de lo que viaja sin
  lote (sale el que vence primero en el origen); la sucursal sigue recibiendo
  por cantidades y el conteo corrige.
- `lote_traslados` (cron `lotes-traslados`, cada 30 min, ~3 s): cada traslado
  partido por lote, desde pedidos (Bodega → sucursal), traslados entre
  sucursales y el reparto de la carga de compras. Los regulados ya viajaban con
  su lote real (`real`); lo que viaja como GENERICO recibe el lote que vence
  primero (`fefo`); lo que no alcanza ningún lote del portal queda `sin_lote`
  (mercadería de antes de la primera compra cargada).
- El reparto del GENERICO pasa a ser POR SUCURSAL
  (`lote_existencias_calculadas`): lo que entró de cada lote a cada sucursal es
  el tope. Primera pasada: 44,273 renglones de traslado; el reparto suma lo
  mismo que GENERICO (38,518 u.), sin negativos.
- Para qué: el paso 6 (vender con lote) necesita saber qué lotes hay en cada
  sucursal también de los no regulados.


## Paso 5: precio vigente por sucursal (2026-12-10)

- Ya existía la parte de la época del ERP (paso 3): un precio por presentación
  en toda la red que sube sólo cuando se acaba lo barato (`precio-sigue-al-lote`).
- Nuevo para la caja propia: `precios_vigentes_json(sucursal, productos?)`. Por
  presentación visible: Regular = la viñeta más baja entre los lotes con
  existencia en esa sucursal (sin bloqueados ni vencidos; un lote sin viñeta
  confirmada cuenta con el Regular del catálogo); la viñeta aplica a la
  presentación del mismo tamaño y topa a las demás en proporción. Listas con la
  regla (producto gana a laboratorio) y `precio_con_descuento`, gemelo SQL de
  `precioConDescuento` (coincide con el catálogo en 5,107 de 5,108 precios con
  regla). Ninguna lista queda arriba del Regular.
- Marca `cobra_de_mas`: catálogo arriba de la viñeta vigente. Medido al
  aplicarla: Bodega 187 · Salud 1 158 · Salud 2 155 · Salud 3 148 · Salud 4 142 ·
  La Popular 118 · Salud 5 98 presentaciones. Falta revisarlas: pueden ser
  subidas a mano con existencia barata o viñetas mal anotadas en la compra.
- Lo que falta del paso 5: el código de barras ligado a una viñeta y la
  pantalla (va en la rama 3.0, con el diseño nuevo).
