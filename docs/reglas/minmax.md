# MIN·MAX: ABC/XYZ son sólo clasificación

> Movido desde `CLAUDE.md` el 2026-11-06 sin cambiar el contenido. Allá queda la decisión en tres líneas; acá, el detalle, las mediciones y la historia. Las cifras de este archivo son de la fecha en que se escribieron: la verdad vigente vive en el archivo o la tabla que cada párrafo nombra.

## MIN·MAX: ABC/XYZ son SOLO clasificación (decisión, no bug)

Confirmado el 2026-07-29 (F4.3 de
`docs/planes-cerrados/PLAN-MINMAX-Y-CANDADO-2026-07-29.md`): en
`stock_config`, `reorder_x_days = reorder_y_days = reorder_z_days = 25`,
`buffer_x/y/z_days = 0`, y `lead_time_days` es NULL en las 18,364 filas de
`product_stock_params`. Entonces la fórmula real es, para **todo** producto:

```
MIN = floor(velocidad × 25)      MAX = ceil(velocidad × cycle_days)
```

ABC y XYZ **no intervienen en ningún número**. Es intencional: sirven para
filtrar, para el badge y para la matriz, nada más. **No cambiar la fórmula ni la
config** — si una auditoría futura lo levanta como bug, esto es la respuesta.

Dos consecuencias que conviene tener presentes:

1. Como el `reorder` es plano, cualquier cambio en `cycle_days` o en
   `reorder_*_days` reescribe el MIN/MAX de **todo el catálogo a la vez**. Es uno
   de los motivos por los que existe el candado de mantenimiento por módulo.
2. `xyz_x_cv_max` / `xyz_y_cv_max` (150/400) son restos muertos de la era
   pre-percentiles: hoy manda `xyz_x_percentile`/`xyz_y_percentile`. Ya no se
   editan desde `ConfigPanel` (verificado: no hay ni una referencia a `cv_max` en
   `src/`), así que no hay riesgo de que alguien toque un número que no hace nada.

Detalle del mismo cálculo, anotado para que no sorprenda: `velocity` usa unidades
**winsorizadas** al percentil `outlier_percentile`, pero `velocity_30d` usa las
crudas. Y desde F2.3 el denominador de `velocity` ya no es `analysis_days` fijo:
es `data_days`, o sea los días desde la **primera venta histórica** del producto
en esa sucursal (tope `analysis_days`, piso 30 días). Eso solo cambia algo para
los productos realmente nuevos — medido en Salud 1: 45 de 1,765.
> **Corrección 2026-12-07:** la config ya no es la de arriba. Desde el
> 2026-10-02 `reorder_x/y/z_days = 15` y `cycle_days = 25`, o sea
> `MIN = floor(v × 15)` y `MAX = ceil(v × 25)`. La verdad vive en `stock_config`.

## Revisar sólo lo necesario (2026-12-07)

Medido sobre el recálculo del 1-dic-2026: 2,309 pares se aplicaron solos y
1,228 quedaron a revisión, pero sólo 563 necesitaban a una persona:

| motivo | pares | qué hace ahora `calculate_stock_params` |
|---|---|---|
| el MÁX no llegaba al 40% del paquete de la regla de despacho (Bodega nunca lo manda) | 330 | si vendió en 90 días, sube al mínimo despachable `ceil(0.4 × paquete)` y se aplica solo; si no vende, revisión |
| el MÁX cambia pero el pedido sale con los mismos paquetes | 150 | se aplica solo |
| solicitud aprobada por la sucursal | 83 | se respeta mientras la venta del periodo no se mueva más de 40% (y 5 unidades) contra `minmax_change_requests.current_sales_6m`; si se movió, revisión |
| baja frenada por un solo día en cero | 102 | el freno exige sala vacía ahora o más del 20% de los días en cero |

Además:

- **Días con existencia.** La velocidad divide entre los días con existencia
  (`inventory_daily`), con piso de 30 días y tope 1.5× la velocidad de siempre.
  Sólo para productos que ya existían al empezar la foto y que tuvieron
  existencia algún día. Medido: 768 pares suben, +$3,552 en el costo de llenar
  el máximo y ≈$9,000 de venta recuperada cada 97 días.
- **Promociones.** Durante una campaña del producto en esa sucursal
  (`promocion_renglon`, `descuentos_espejo`), o hasta 30 días después, el
  auto-aplicar nunca sube el número. Quitar los días de promoción del cálculo
  se midió y NO se hizo: la ventana de 180 días ya diluye las campañas (90
  pares, −1% del costo del máximo).
- **`drafted`** devuelve lo que de verdad quedó pendiente; antes contaba todo lo
  escrito y la notificación decía «10,360 requieren revisión».
- En la pantalla, una solicitud aprobada ya no sale «En conflicto» sólo porque
  el cálculo dé otro número: lo es cuando la base dejó un borrador
  (`estadoAjuste`, `src/utils/revisionDeSala.js`).

Migración: `20261207223726_minmax_revisar_solo_lo_necesario.sql`.
