# Lanzamiento 3.0 (1 ene 2027): ensayo, base y vuelta atrás

Funciones, punto (8) del plan 3.0. Escrito el 2026-12-11; se completa en el
ensayo del 26 al 31 de diciembre. Integración lo une a `docs/PLAN-3.0.md`.

Este documento cubre tres cosas:
1. qué se corre antes;
2. qué cambia en la base y cómo se prueba;
3. qué se revierte y cómo, si el 1 de enero algo falla.

Con el ERP conectado en enero (se factura y se transmite por él), casi todo lo
del portal se puede deshacer sin perder ventas. La caja del origen sigue ahí
hasta febrero.

---

## 1. Antes: el ensayo (26–31 dic)

### 1.1 Gates completos

Se corren en el árbol que va a salir (la rama de la 3.0 unida a `main`), con
red, y **todo en verde**. Un gate que no pudo medir no cuenta como verde.

| Gate | Comando | Ojo con |
|---|---|---|
| versión | `npm run gate:version` | |
| auditoría | `npm run gate:auditoria` (completo, con red) | áreas desbloqueadas sin sellar |
| migraciones | `npm run gate:migrations` y `npm run gate:migrations -- --remote` | toda migración del mes con su archivo |
| datos | `npm run gate:data` | techo de 1000 filas |
| alcance | `npm run gate:alcance` (completo) | funciones nuevas en `alcance-manifest.json` |
| seguridad | `npm run gate:seguridad` (completo) | |
| eficiencia | `npm run gate:eficiencia` (completo) | crons nuevos de diciembre |
| rendimiento | `npm run gate:perf` (completo) | secciones D, E y F |
| tipos | `npm run tipos:base` y `npm run gate:tipos -- --remoto` | |
| cortes | `npm run gate:cortes` | efectivo sin esperado |
| receta | `npm run gate:receta` | |
| diseño | `npm run gate:design` y `npm run gate:doc` | |
| móvil | `npm run gate:movil` | |
| borradores | `npm run gate:borradores` | |
| funciones | `npm run gate:edge` | |
| paquete | `npm run build` y luego `npm run gate:bundle` | librerías pesadas |
| app | `gate:app-nativa`, `gate:gemelos`, `gate:app-secciones`, `gate:app-colores` | |
| novedades | `npm run gate:novedades` | Novedades de la 3.0 |
| unitarias | `npx vitest run` | |
| barrido | `tests/e2e/barrido-total-movil.spec.js` y `dialogos-movil.spec.js` | |

### 1.2 Pruebas que sólo da el cobro encendido

Todo esto se construyó con el cobro desde el portal APAGADO. Hasta ahora sólo
se vio en pruebas, donde la caja del origen no responde. Se prueba de punta a
punta en el piloto (Salud 3 y la 28, con el usuario presente):

| Qué | Cómo se ve que funciona | Commit |
|---|---|---|
| Venta rápida | Vender → «Cobrar $X» (F2): abre el cobro en el acto y la factura llega. Con la caja cerrada no aparece. | 1d71172cc, 0c376ae37 |
| Copago Mapfre automático | Al cobrar, la forma del asegurado. En ≤3 min el ingreso MAPFRE queda en Mi caja sobre SU factura. | f490e11e5 |
| Diócesis (tope $30) | La factura sale completa a crédito, con el mixto armado solo. En Cuentas por cobrar queda sólo lo que cubre. | 94971220a (al unirse) |
| Reimprimir | Ventas → detalle → Reimprimir: el ticket dice el efectivo y el cambio reales. | (Integración, 10-dic) |
| Primera venta real de Mapfre con copago | El total es lo que paga Mapfre más el renglón del copago. | pendiente: aún no hay ninguna |

### 1.3 Foto de la base del 31 de diciembre

Es lo que permite volver atrás una función sin adivinar cómo era. Se saca el
31 a la noche, después del último cambio, y se guarda en
`docs/lanzamiento/foto-31-dic/`, fuera de `supabase/migrations`:

```sql
-- Definición de toda función de public, una fila por función.
SELECT p.oid::regprocedure AS firma, pg_get_functiondef(p.oid) AS definicion
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public' AND p.prokind = 'f'
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e');
-- Crons y su estado.
SELECT jobname, schedule, active, command FROM cron.job ORDER BY jobname;
-- Interruptores del lanzamiento.
SELECT * FROM cobro_kiosco_sucursales ORDER BY branch_id;
SELECT * FROM security_config ORDER BY key;
```

Además, un tag de git en lo que está publicado el 31:
`git tag pre-3-0 origin/produccion && git push origin pre-3-0`.

---

## 2. La base: borradores probados en pruebas

### 2.1 Regla

Todo cambio de base que salga con la 3.0 se prueba primero en el branch de
pruebas con `execute_sql`, nunca con `apply_migration`. Después se aplica a
producción con `apply_migration`, con `SET lock_timeout = '5s'` y su archivo
en el mismo commit. Al terminar, `node scripts/entorno-pruebas/comparar_con_produccion.mjs`
y el md5 de cada función tocada en los dos lados.

### 2.2 Lista (se completa en el ensayo)

| Borrador | Dónde vive | Probado en pruebas | Aplicado | Cómo se revierte |
|---|---|---|---|---|
| Jefe/a de Sucursal | `16_jefe_de_sucursal.sql` | ☐ | ☐ | permisos del cargo anteriores (foto 1.3) |
| «Kiosco de caja» → «caja» | (Integración) | ☐ | ☐ | rótulo anterior; antes, revisar si el rótulo ES el dato |
| Cuentas por pagar, Vencido neto | si el usuario lo aprueba | ☐ | ☐ | definición anterior (foto 1.3) |

Ya aplicado en diciembre, sin pasos pendientes:
- `convenio_copago`, `mapfre_facturas_gestion`, `mapfre_facturas_preventa`;
- `convenio_cubre_monto`.

Todos agregan columnas que admiten vacío y funciones que, sin el dato nuevo,
se portan como antes. No hay nada que deshacer en la base para volver atrás.

---

## 3. Quitar el acceso al ERP (1 ene)

Decisión del usuario (2026-12-11): desde el 1 de enero nadie del personal
entra al ERP. **Lo hace el usuario**, desde la administración del ERP.

1. Exportar la lista de usuarios del ERP antes de tocar nada. Sirve también
   para reactivarlos si hay que volver atrás. El portal no tiene esa lista.
   Lo más cercano son los códigos de vendedor de las facturas: 82 distintos en
   60 días, y no son cuentas.
2. Dar de baja (o cambiar la clave de) cada usuario de persona.
3. **NO tocar las cuentas que usa el portal para escribir en el ERP.** Si se
   dan de baja, se cae la caja, las compras, los clientes y la copia de
   precios. Son las que guardan estos secretos de las funciones (sólo el
   nombre del secreto; el usuario sabe qué cuenta hay en cada uno):

   | Secreto | Lo usan |
   |---|---|
   | `ERP_CORTES_CREDS` | caja: preventa, cobro, cortes, créditos (7 funciones) |
   | `ERP_FACTURACION_CREDS` | anulaciones y cambios de factura (2) |
   | `ERP_PURCHASES_CREDS` | compras, y clientes si falta el de clientes (8) |
   | `ERP_PRODUCTS_CREDS` | productos y precios (2) |
   | `ERP_PROMOS_CREDS` | promociones (1) |
   | `ERP_CLIENTES_CREDS` | fichas de clientes. **No está cargado**: hoy usa el de compras. |

4. Al día siguiente, revisar que las funciones del portal sigan escribiendo:
   `npm run gate:eficiencia` (tasa de fallas por cron) y el registro de la
   caja de cada sucursal.

---

## 4. Vuelta atrás

### 4.1 Quién decide y cuándo

Decide el usuario. Lo que obliga a considerarla:
- el portal no responde en horario de sala por más de 15 minutos y
  `npm run portal:lento` no da una causa que se arregle ahí mismo;
- una venta cobrada no llega a la caja del origen, o llega dos veces;
- el efectivo del cierre no cuadra por algo del portal y no de la sala;
- la app del personal no abre en un teléfono de sala.

Una falla de una sola pantalla no tumba el lanzamiento: se apaga esa
pantalla o se corrige con `npm run publicar -- --urgente "qué se rompió"`.

### 4.2 Qué se revierte, de lo más rápido a lo más lento

| Pieza | Cómo se vuelve atrás | Cuánto tarda | Se pierde algo |
|---|---|---|---|
| **Cobro desde el portal** (y con él la venta rápida, el copago automático y el mixto de la Diócesis) | `UPDATE cobro_kiosco_sucursales SET encendido = false WHERE branch_id = <sala>;` (o todas). Las preventas van a la cola y se finalizan en la caja del origen como en diciembre. | segundos | nada: lo cobrado ya está en el origen |
| **Un cron nuevo** que se porta mal | `UPDATE cron.job SET active = false WHERE jobname = '<cron>';` | segundos | nada; se vuelve a activar igual |
| **Un control de seguridad** nuevo | su fila de `security_config` de `exigir` a `avisar` | segundos | nada |
| **El portal web** | Vercel: volver al despliegue del tag `pre-3-0` (Instant Rollback). Si no, `git push origin pre-3-0:produccion --force-with-lease` lo hace el usuario: `produccion` sólo se mueve con `publicar` y forzarla es decisión suya. | 1–5 min | nada: los datos viven en la base, que sirve a las dos versiones |
| **Una función de borde** | `git checkout pre-3-0 -- supabase/functions/<fn>` y redesplegarla con el `verify_jwt` vivo (leerlo antes con `list_edge_functions`). | minutos | nada |
| **Una función de la base** | su definición de la foto 1.3, con `apply_migration` y su archivo. Nunca reescribirla de memoria. | minutos | nada |
| **Salvi** (prompts nuevos) | redesplegar `saly-ai`, `saly-ayuda` y `resumen-diario-salas` desde `pre-3-0` | minutos | nada |
| **La app del personal** | por aire: publicar de nuevo la actualización anterior (`app:actualizar --app=personal` desde `pre-3-0`). Un binario de tienda no se puede bajar: por eso la base sigue sirviendo a la 2.x. | minutos (aire) / días (tienda) | nada |
| **Acceso al ERP** | el usuario reactiva los usuarios de la lista exportada (3.1). | lo que tarde él | nada |

### 4.3 Lo que NO tiene vuelta atrás, y por eso se cuida antes

- **Un cierre del día (Z)** emitido no se deshace. Sus frenos (corte sin
  resolver, efectivo sin contar, preventa sin finalizar) no se tocan en el
  lanzamiento.
- **Un abono en el origen** no se deshace. El cobro relee el origen antes y
  después de abonar.
- **Lo transmitido a Hacienda** sólo se corrige por invalidación. En enero
  transmite el origen, no el portal.
- **Una migración que borra una columna**: no sale ninguna con la 3.0. Si
  aparece una, va con su copia de datos antes y aprobación del usuario.

### 4.4 Después de volver atrás

1. Avisar a las salas por Novedades o por el jefe de sucursal: qué pantalla
   cambió y qué hacer ahora.
2. `npm run gate:cortes` del día: que no haya efectivo cobrado fuera de un
   esperado.
3. Escribir en la bitácora del plan qué falló, a qué hora y qué se revirtió.

---

## 5. Pendientes que dependen del usuario

- Fecha del piloto del cobro (Salud 3 y la 28), con él presente.
- Si «Logística» con alta de productos y precios es sólo el cargo 12, o
  también el 14 y el 15 (hoy sólo el 12 los tiene).
- Tope mensual por persona en la Diócesis (hoy es sólo por factura).
- (2) anular y volver a facturar: ¿precio original o el de hoy?
