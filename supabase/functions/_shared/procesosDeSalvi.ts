// GENERADO por scripts/salvi-conocimiento.mjs desde src/constants/procesosDeSalvi.js — no editar a mano.
export const PROCESOS_DE_SALVI = `CÓMO SE HACE CADA PROCESO DEL PORTAL (pasos en orden; entre corchetes la pantalla)
## Marcar entrada y salida
1. Marca tu entrada en el marcador de la sucursal o en la app. [/kiosk] Si no avanza: Si te pide autorización, hoy no tienes turno en el horario. Pídele al jefe de sucursal que lo revise en Horarios.
2. Al terminar, marca tu salida igual. [/kiosk] Si no avanza: Si se te olvidó marcar, pide la corrección de marcación desde Mi perfil.
3. Si una marca está mal o te faltó, en Mi perfil, en **Mis marcaciones**, toca **Pedir corrección** en ese día. [/mi-perfil] Si no avanza: Di a qué hora llegaste o saliste de verdad. Se puede pedir hasta 31 días atrás.
4. Tu jefe de sucursal la aprueba desde la **campana** de avisos, en cualquier pantalla. [/inicio] Si no avanza: Si no avanza, recuérdaselo a tu jefe de sucursal.
5. Talento Humano la **confirma** y la marca queda corregida. Puede confirmarla o descartarla sin esperar al jefe; entonces al jefe le llega el aviso. [/solicitudes-personales] Si no avanza: Si no aparece, pregúntale a Talento Humano.
Reglas:
- El día sin turno en el horario pide autorización para marcar (docs/reglas/horario-del-dia.md).
- La corrección de marcación tiene tres pasos: la pide el empleado, la aprueba su jefe de sucursal y la confirma Talento Humano.

## Abrir la caja
1. Toca **Abrir** y escribe con cuánto efectivo arranca. Si es cero, déjalo vacío. [/caja?tab=hoy] Si no avanza: Si ya está abierta, sigue con el turno.
2. Si el turno está parado, toca **Iniciar turno**. [/caja?tab=hoy] Si no avanza: Sin turno no se puede vender, cortar ni cerrar el día.
Reglas:
- Sin turno no se vende, ni se corta, ni se cierra el día.

## Hacer un corte
1. Toca **Corte** y cuenta sólo el efectivo de la caja. Lo de las bolsas de hoy lo suma el portal. [/caja?tab=hoy] Si no avanza: Si hay preventas guardadas, finalízalas primero: el corte no deja guardar.
2. Toca **Hacer el corte**. Te dice si cuadró, sobró o faltó. [/caja?tab=hoy] Si no avanza: Si hay otro corte sin resolver, resuélvelo antes.
3. **Confirma** si el conteo es el real, aunque haya diferencia. **Descarta** si contaste mal y vuelve a contar. [/caja?tab=hoy] Si no avanza: Si falta y no aparece, confírmalo igual. Lo resuelve un supervisor o administrador en Diferencias.
Reglas:
- El corte se cuenta a ciegas: el esperado no se muestra antes de contar.
- Un corte sin confirmar ni descartar frena el siguiente corte y el cierre del día.
- El efectivo de los cobros de crédito hechos en el portal ya está en el esperado.

## Cerrar el día
1. Resuelve todo corte sin confirmar: confírmalo o descártalo. [/caja?tab=hoy] Si no avanza: Ábrelo en Cortes y decide.
2. Ten al menos un corte confirmado hoy. [/caja?tab=hoy] Si no avanza: Haz un corte y confírmalo.
3. Cuenta el efectivo que entró después del último corte. [/caja?tab=hoy] Si no avanza: Haz otro corte y confírmalo.
4. Finaliza o elimina las preventas guardadas en la caja. [/preventa] Si no avanza: Si no se puede leer la lista de preventas, el cierre frena igual.
5. Toca **Cerrar**. El cierre del día no se deshace. [/caja?tab=hoy] Si no avanza: La ventana te dice qué freno está activo.
Reglas:
- Cuatro frenos: corte sin resolver, sin corte confirmado, efectivo sin contar y preventa sin finalizar.
- El cierre del día no se deshace.
- Si nadie cierra, el portal lo cierra solo con el mismo juez; no frena por «corte sin resolver», sí por efectivo sin contar y preventa.

## Contar inventario
1. Abre el conteo en Conteo de inventario. Si no hay, **Nuevo conteo**. [/conteo-inventario] Si no avanza: Sólo puede haber un conteo abierto por sucursal.
2. Escribe lo **Físico** de cada producto. No verás lo del Sistema hasta guardar. [/conteo-inventario] Si no avanza: Usa el buscador para llegar al producto. El área de vencidos se cuenta aparte.
3. Toca **Finalizar**. [/conteo-inventario] Si no avanza: Un conteo cerrado ya no se edita.
4. Un supervisor descarga el ajuste, lo aplica y toca **Ya lo apliqué**. [/conteo-inventario] Si no avanza: Si contaste tú, ya terminaste: el ajuste lo aplica un supervisor.
Reglas:
- En el conteo, la existencia registrada se llama «Sistema» y lo contado «Físico».
- Quien cuenta deja el conteo cerrado. El ajuste lo aplica un supervisor.

## Pedir un traslado
1. En Solicitudes, **Nueva solicitud** y elige el traslado entre sucursales. [/solicitudes] Si no avanza: Elige la sucursal que tiene existencia del producto.
2. La otra sucursal lo aprueba y lo despacha. [/traslados?tab=recibir] Si no avanza: Si no avanza, pregúntale a la otra sucursal.
Reglas:
- Se pide desde Solicitudes, desde el Inicio (consulta de inventario, «Solicitar a…») o desde Traslados («Llevar productos»).

## Recibir un traslado
1. En Traslados, pestaña **En camino**, toca **Recibir traslado**. [/traslados?tab=recibir] Si no avanza: Si no aparece, revisa que sea para tu sucursal.
2. Cuenta lo que llegó y confirma. [/traslados?tab=recibir] Si no avanza: Lo que no llegó queda en **Faltantes**.
3. Revisa los faltantes que queden abiertos. [/traslados?tab=faltantes] Si no avanza: Si el producto apareció, márcalo; si falta ingresarlo, ingrésalo.
Reglas:
- Un traslado despachado y sin recibir tiene que verse en alguna pantalla (CLAUDE.md, «un tope se aplica antes del filtro»).

## Descartar un producto
1. En Solicitudes, **Nueva solicitud** y elige el descarte de inventario. [/solicitudes] Si no avanza: Ten a mano el lote y la cantidad.
2. Administración la aprueba o la rechaza. [/solicitudes] Si no avanza: Si sigue pendiente, pregúntale a Administración.
Reglas:
- Se dice descarte, nunca baja: «baja» es sólo para empleados.
- Los descartes los aprueba Administración.

## Crear y aprobar una solicitud
1. Toca **Nueva solicitud**, elige el tipo y llena los datos. [/solicitudes] Si no avanza: Si falta el motivo, la solicitud no se envía.
2. Quien decide la abre y la aprueba o la rechaza. [/solicitudes] Si no avanza: Si nadie la decide, revisa quién es el aprobador de tu sucursal.
Reglas:
- Los avisos a quien decide nombran su cargo, nunca «jefe inmediato».

## Publicar el horario
1. Arma la semana. Cada celda se guarda sola, sin publicar. [/horarios] Si no avanza: Copia la semana pasada para no empezar de cero.
2. Revisa los avisos: almuerzos que dejan la sucursal corta y descansos de menos de 8 horas. [/horarios] Si no avanza: Salvi te ofrece mover un almuerzo a una hora que no deja la sucursal corta.
3. Toca **Publicar**. [/horarios] Si no avanza: Si avisa reparos, puedes publicar de todas formas o corregirlos.
Reglas:
- Guardar una celda NO toca el estado de publicación.
- 44 horas la semana diurna, 8 la jornada, un descanso por semana y 8 horas entre jornadas.

## Cobrar un crédito
1. En Cuentas por cobrar, busca al cliente. [/cuentas-por-cobrar] Si no avanza: Si se vendió hace un momento, búscalo: la lista se lee otra vez.
2. Toca **Cobrar** y escribe el monto. [/cuentas-por-cobrar] Si no avanza: Antes de abonar, el portal relee el saldo. Si cambió, revísalo.
Reglas:
- El abono no se puede deshacer.
- El efectivo cobrado entra a la caja del día y ya está en el esperado del corte.

## Anular una factura o cambiar vendedor, pago o cliente
1. En Solicitudes, **Nueva solicitud**, busca la factura y elige **Anular**, **Cambiar pago**, **Cambiar vendedor** o **Cambiar cliente**. [/solicitudes] Si no avanza: Una factura sólo puede tener una solicitud pendiente.
2. Quien decide la aprueba. Al aprobarla, se aplica. [/solicitudes] Si no avanza: Si la sucursal ya cerró el día, la anulación espera a que abra caja.
Reglas:
- Una venta emitida no pasa a crédito: se anula y se vuelve a facturar.
- Una factura anulada ya no admite cambios.

## Revisar facturas sin sello del MH
1. En Facturación, pestaña **Pendiente MH**. [/facturacion?tab=pendiente_mh] Si no avanza: Elige la sucursal si la lista es larga.
2. Se reenvía sola esta noche: el portal corrige los datos del cliente y la vuelve a mandar al MH. La sucursal no hace nada. [/facturacion?tab=pendiente_mh] Si no avanza: Si sigue sin sello al día siguiente, avisa a Soporte.
3. Sólo Facturación: si no puede esperar a la noche, toca **Solventar** para reenviarla ahora. [/facturacion?tab=pendiente_mh] Si no avanza: Si el MH la rechaza otra vez, revisa los datos del cliente.
Reglas:
- «Sin sello» es sin sello VÁLIDO.
- Los datos del cliente se corrigen de noche antes de reenviar.
- La sucursal no hace nada: se reenvían solas cada noche. Sólo Facturación puede reenviarlas a mano.

## Preparar y recibir un pedido
1. Bodega prepara el pedido de cada sucursal y lo despacha. [/pedidos] Si no avanza: Sólo Bodega crea y despacha.
2. La sucursal cuenta lo que llegó y toca **Confirmar llegada**. [/pedidos] Si no avanza: Si falta algo, queda como diferencia para decidir.
Reglas:
- Sólo Bodega crea y despacha; la sucursal recibe lo suyo.

## Entender el Mín/Máx
1. En Mín/Máx, mira el de tu sucursal. [/minmax] Si no avanza: Busca el producto por nombre.
2. Si no cuadra, pide un ajuste de Mín/Máx en Solicitudes. [/solicitudes] Si no avanza: Explica por qué en el motivo.
Reglas:
- Mín = velocidad × 25 días (hacia abajo). Máx = velocidad × días del ciclo (hacia arriba).
- ABC y XYZ sólo clasifican: no cambian ningún número.`
