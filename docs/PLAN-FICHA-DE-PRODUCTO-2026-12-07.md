# Ficha de producto completa en el portal — plan (2026-12-07)

Pedido del usuario: «como creo un producto, como agrego presentaciones, códigos
de barra, etc.? … verifica lo que tiene el ERP, y mejorémoslo por 1000, siempre
dejando conexión hasta la 3.0 … el portal debe estar completo y finalizado con
todo para ser una suite». Se construye en la **2.0** (`sesion/portal-2-0`); lo de
servidor y base va en `main` (es compartido con producción).

## Decisiones del usuario (2026-12-07)

- **Quién:** los mismos que cambian precios (jefe de logística y los cuatro
  cargos de administración), directo, sin aprobación. Capacidad nueva
  `productos_editar_datos`, sembrada a los mismos cargos que
  `productos_editar_precios`.
- **Códigos de barra:** el portal acepta **varios** por producto y por
  presentación. Al ERP va sólo el principal, mientras dure la conexión.
- **Categoría:** **la del portal** (`tipo_medicamento` + `product_categories`).
  La del ERP (14 opciones: Medicamentos, Bebidas…) está en desuso: no se
  muestra. El ERP la exige al crear, así que al crear se manda la del producto
  modelo o «MEDICAMENTOS»; al editar se reenvía la que tenga.
- **Premium** no se usa (ni en caja ni en la 2.0).

## Lo que tiene el ERP (leído el 2026-12-07, `agregar_producto.php` / `editar_producto.php`)

Ficha: código de barras, nombre, marca, proveedor (139), categoría (14),
laboratorio (383), exento de IVA, perecedero, activo, venta decimal, regulado
(lote), antibiótico, % de precios automáticos (`desc0…6`), composición («Uso»,
4 líneas), foto. Presentaciones: tipo (238 en el catálogo), descripción,
unidades (factor), costo, código de barras, 7 precios; se ocultan
(`process=deactive|active`), se borran (`borrar_presentacion`) y se agregan a
un producto existente (`process=add_pre`). Crear: `agregar_producto.php`
`process=insert` con todas las presentaciones en `lista`. Editar: `process=edited`
manda la ficha COMPLETA (no hay edición parcial).

El catálogo que se copia cada 10 min (`descargar_productos_json.php`) **no trae**
marca, composición, exento, decimal, proveedor ni el código de cada
presentación: esos sólo están en la ficha.

## Lo que tiene el portal hoy

Crear: sólo desde Cargar compra (`cargar-compra-erp` `producto_nuevo`), con
producto modelo, una sola presentación 1X1 y antibióticos bloqueados. Editar:
foto, categoría del portal, principios activos, devolutivo, visible en app,
insumo, precios. Nada edita nombre, código, laboratorio, marca, proveedor,
banderas ni presentaciones. Un solo código por producto (`products.codigo_barras`).

## Lo que se construye

### Fase 1 — servidor (`main`)

1. `_shared/erp-ficha.ts`: `editarFicha(cookie, id, cambiar)` genérico con la
   relectura y huella de `erp-regulado.ts` (sólo puede cambiar lo pedido);
   `agregarPresentacion`, `ocultarPresentacion`, `crearProductoCompleto`
   (varias presentaciones). Nunca `borrar_presentacion`: se oculta.
2. Función `ficha-producto`: `ver` (ficha viva + datos del portal),
   `revisar` (duplicados por nombre y por cualquier código, validaciones,
   sin escribir), `guardar` (cambios de datos y banderas), `crear`,
   `presentacion_agregar`, `presentacion_ocultar`, `codigos`. Permiso
   `productos_editar_datos`; interruptor `erp_conectado('catalogo')`.
3. Base: `producto_codigos` (product_id, id_presentacion?, codigo único,
   principal, origen); `productos_por_codigo` y los buscadores leen también de
   ahí. Columnas espejo en `products`: marca, composicion, exento,
   venta_decimal, proveedor_erp (para la 3.0). Copia inicial leyendo las
   fichas (como la de los %).

### Fase 2 — pantalla (2.0)

«Nuevo producto» en Productos y «Editar» en el panel del producto abren la
misma **ficha completa** (página, no modal; borrador automático):

- **Identidad:** nombre (con aviso de parecidos al escribir), marca,
  laboratorio, proveedor, categoría del portal, foto.
- **Qué es:** principio activo (buscador SRS), composición/uso, bajo receta
  (antibiótico), lleva lote (regulado), vence (perecedero), exento de IVA, se
  vende por fracción, activo.
- **Presentaciones:** tabla editable — tipo (catálogo), descripción, unidades,
  costo, códigos (varios, con lector), Regular; agregar, ocultar.
- **Precios:** el editor de % sobre el Regular, el mismo de hoy.
- **Revisar y guardar:** lo que cambia, antes y después; duplicados; lo que
  falta. Un solo «Guardar».

### Fase 3 — 3.0

Con `erp_conectado('catalogo') = false` la ficha escribe sólo en el portal y
la copia de cada 10 min se apaga (ya previsto para precios).
