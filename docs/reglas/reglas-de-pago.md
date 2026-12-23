# Reglas de pago de las horas

Decididas por el usuario el 2026-11-23. Base legal: Código de Trabajo (CT,
`docs/legal/normativa/laboral/codigo_de_trabajo_2025-08.txt`) y Reglamento
Interno de Trabajo (RIT, `docs/legal/empresa/reglamento_interno_de_trabajo.txt`).

El código vive en tres sitios y cada regla lleva su artículo al lado:

| pieza | archivo |
|---|---|
| consolidar el día (tramos, tope, descanso trabajado) | `supabase/functions/_shared/tiempoTrabajado.ts` (`consolidarDia`) y `consolidate-timesheets/index.ts` |
| qué paga cada día y qué semanas quedan en duda | `src/utils/reglasDePago.js` |
| la planilla | `src/store/slices/payrollSlice.js` (`generatePayroll`) |
| lo que decide Talento Humano | Auditoría de tiempos → panel «Por decidir» (`src/components/asistencia/PorDecidirPanel.jsx`); en la base, `decidir_horas_extra` y `decidir_descanso_semanal` |

## La jornada y el tope del día

- **RIT Art. 16 / CT Art. 161**: jornada ordinaria de 8 h diurnas o 7 nocturnas
  (más de 4 h nocturnas vuelven nocturna la jornada). El tope de horas regulares
  de un día son las horas PAGADAS del horario (`turno_del_dia.minutos_pagados`,
  con la pausa descontada), nunca más de 8 / 7. Sin horario (descanso trabajado
  o sin horario publicado) el tope es la jornada legal.
- **RIT Art. 61**: la lactancia es tiempo trabajado y pagado. No parte la
  jornada, aunque vaya pegada a la entrada, a la salida o a la pausa.
- La jornada partida (7–12 y 16–19) es una jornada con una pausa larga: se suman
  los tramos trabajados, nunca primera entrada → última salida.

## 1. Horas de más — CT Arts. 169 y 170

- Art. 169: recargo del 100 % sobre el salario básico por hora (× 2). De noche,
  el 25 % del Art. 168 se calcula sobre la hora extra: **× 2,5**, pagado en dos
  renglones como en la boleta de la empresa: «horas noct. extraordinarias
  (50 %)» × 0,5 y «horas extra nocturnas» × 2. Hasta el 2026-11-23 era × 2,25
  en un solo renglón (le faltaba 0,25 por hora).
- Art. 170: sólo ocasionales.
- **Talento Humano decide en CADA caso** si van a PAGO o al BANCO de horas
  (`timesheets.extra_decision`). Mientras no decide, la planilla no las paga ni
  las banca y no se puede aprobar (`payroll_entries.extras_por_decidir_horas`).
  Hasta el 2026-11-23 iban al banco solas.
- **Sólo se paga la extra autorizada (RIT Art. 22; usuario, 2026-12-23).**
  Autorizan, y queda escrito en `timesheets.extra_autorizada_por`: el horario
  publicado de más de 8 h (`HORARIO`), el turno extra aprobado (`TURNO_EXTRA`),
  el código de un jefe en el marcador, sólo del lado del turno que autorizó
  (`CODIGO`), y Talento Humano después, con motivo y hasta las horas que
  autorizó (`TALENTO_HUMANO`, `autorizar_horas_extra`). Reparte `repartirExtra`.
  Lo demás va a `extra_sin_autorizar_horas`: se ve en «Por decidir», no se paga
  y no frena el cierre. Nadie autoriza ni decide las suyas.
- Si una reconsolidación cambia las horas de más de un día, la decisión vuelve a
  «por decidir»: era sobre otras horas.

## 2. Descanso, asueto y nocturno

- **Día de descanso trabajado — CT Art. 175 / RIT Art. 30**: salario básico más
  un mínimo de 50 % por las horas trabajadas (× 1,5), y un día de descanso
  compensatorio remunerado en la misma semana o la siguiente (**CT Art. 176**;
  `payroll_entries.descansos_compensatorios` los cuenta). La consolidación lo
  marca en `timesheets.is_rest_day_worked` cuando la persona tenía horario
  publicado, ese día no trabajaba y marcó.
- **Asueto trabajado — CT Art. 192**: salario ordinario más 100 % (× 2).
- **Fiesta patronal — CT Art. 190**: es asueto sólo en las sucursales de
  `holidays.branch_ids` (se cambian en Horarios → Feriados). Quién la tiene un
  día lo contesta `asuetos_de_sucursales(fecha)`: todas si es nacional, las suyas
  si es patronal, y error si no se pudo leer. `asueto_nacional(fecha)` sigue
  contestando sólo los nacionales. Cuenta la sucursal donde la persona trabajó
  ese día: la de cobertura, si cubre (decisión del usuario, 2026-12-23). En las
  pantallas la misma regla vive en `src/utils/asuetos.js`.
- **Nocturno — CT Art. 168**: un mínimo de 25 % desde las 19:00.
- **Quitar un feriado, o cambiarle algo más que el nombre, es de Talento Humano**
  (usuario, 2026-12-23): con motivo, por `quitar_feriado` / `cambiar_feriado`, y
  nunca si ya hay horas calculadas o una quincena aprobada con ese día. Uno que
  se repite y ya se usó no se puede quitar; la mejora pendiente es poder dejar de
  usarlo desde un año. El 10 de mayo y el 17 de junio no están en el Art. 190:
  los dan el D. L. 339 de 2016 (público y privado) y el D. L. 208 de 2012.
- **Extra o nocturno en descanso o asueto — CT Arts. 175 y 192, inciso 2**: el
  recargo se calcula sobre el salario extraordinario de ese día (× 1,5 o × 2).
- Interpretación escrita (para revisar con el contador): el sueldo es mensual y
  ya incluye el pago del descanso y del asueto (CT Arts. 174 y 190). Trabajarlos
  agrega encima el salario de esas horas con su recargo. En la planilla van en
  dos renglones (2026-11-23): el asueto en `holiday_surcharge` («Recargo de
  asuetos») y el descanso en `recargo_descanso_trabajado` («Recargo por
  descanso trabajado · N días compensatorios»). Los dos son no sujetos y suman
  lo mismo que el renglón único de antes.

## 3. Tardanza — RIT Arts. 23, 25 y 26; CT Art. 171

- Se suman los minutos tarde de la SEMANA (lunes a domingo), con **10 minutos de
  tolerancia semanal** (RIT Art. 26).
- Si pasa de 10, o la semana no se completó sin causa justificada (ausencia sin
  tipo; RIT Art. 25, CT Art. 171), la planilla PROPONE «pierde el pago del
  descanso semanal». Talento Humano lo confirma o lo justifica
  (`descanso_semanal_decisiones`) antes de que cuente: sólo lo confirmado resta
  un día. La semana se juzga en la quincena donde cae su domingo.
- **Nunca se descuentan minutos ni horas de tardanza.**
- Las amonestaciones (**RIT Art. 82**) no son automáticas y no las genera el
  portal.

## 4. El cierre de la quincena — freno y aviso (2026-11-23)

«Talento Humano debe confirmar todo eso antes de cada 15 o fin de mes.»

- **Freno**: mientras quede algo por resolver en la quincena, no se cierra:
  horas de más sin decidir, semanas con el descanso en duda, **marcaciones
  incompletas**, y desde el 2026-12-23 las **marcas con alerta sin revisar**
  (`marcacion_con_alerta`, gemela de `isPendingPunch`: sin código, sin horario,
  sin internet, salida que se puso sola, salida antes de la hora) y las
  **correcciones de marcación sin resolver**, también las que esperan al jefe.
  Llegar tarde se ve, pero no frena. La lista es `asistencia_por_resolver`. La cuenta es UNA, en la base: `pendientes_de_quincena(desde,
  hasta, personas)`. La consultan Auditoría de tiempos (portal) y la Quincena
  de la app antes de cerrar o de aprobar a una persona, y el trigger de
  sentencia `timesheets_freno_de_cierre` rechaza cualquier UPDATE que apruebe
  días con pendientes (o una marcación incompleta tal cual). La regla del
  descanso es la de `semanasConDescansoEnDuda`: si se cambia una, se cambia la
  otra.
- **Aviso**: el cron `avisar-cierre-quincena-8am-sv` (08:00 SV, todos los días)
  llama a `avisar_cierre_de_quincena()`, que sólo avisa 3 días antes del 15 y
  del último día del mes, y otra vez el mismo día del cierre, si queda algo.
  Le llega a quien edita la auditoría de tiempos. Sin pendientes, no avisa.

## 5. La boleta de pago, renglón por renglón (2026-11-23)

Comparada con la boleta de la empresa (estructura y tasas; los datos de la
persona no se copian):

| renglón | regla | portal |
|---|---|---|
| sueldo diario / por hora | mensual / 30; diario / 8 con 4 decimales | coincide (la boleta del portal mostraba la hora con 2: corregido) |
| salario ordinario | días (admite 0,5) × diario | coincide |
| nocturnas ordinarias | sólo el recargo, × 0,25 | coincide |
| nocturnas extraordinarias | × 0,5, renglón aparte | corregido: la planilla no lo llenaba |
| extra diurna / extra nocturna | × 2 cada una (la nocturna suma 2,5 con la anterior) | corregido: era × 2,25 |
| recargo de asuetos | monto aparte, encima del salario ordinario | coincide (aquí cae también el descanso trabajado) |
| bonificaciones | monto con su concepto (el bono por venta) | corregido: faltaba el concepto (`bonificaciones_detalle`) |
| bono vacacional | 30 % sobre el salario de las vacaciones | coincide |
| viáticos | monto con su concepto | coincide |
| ISSS / AFP / renta | sólo sobre el salario ordinario; renta con la tabla quincenal | coincide; redondeo a centavos mitad hacia arriba (corregido) |
| orden de descuento, otros, adelanto | descuentos | coincide |
| líquido | (A − C) + B | coincide |

Para el contador (no se cambió): la boleta trata las extras, los recargos, el
bono vacacional y los viáticos como «no sujetos a retención». El portal lo
replica tal cual. Que las horas extra y los recargos no coticen ISSS/AFP ni
paguen renta es un criterio de la empresa que conviene confirmar.

## Lo que cambia después de aprobar (2026-12-23)

- **Aprobado y la planilla en borrador**: si el cálculo da distinto, el día se
  vuelve a abrir. Si da igual, no se toca.
- **Ya pagado** (`planilla_dias_pagados`): la fila no se toca nunca. La
  diferencia va a `planilla_ajustes` y entra en la quincena siguiente
  (`registrar_ajuste_de_dia`). También el último día de la quincena, que se paga
  completo y se calcula en la madrugada siguiente.
- **A favor** se suma solo. **En contra** no se descuenta solo: Talento Humano lo
  decide en Nómina con motivo, y queda su nombre.
- Si se corrige una llegada tarde, el descanso que se había perdido vuelve a
  «Por decidir».

## Días sin equipo para marcar y quienes no marcan (2026-12-23)

- Tenía turno, no marcó y en su sucursal no había equipo: el día queda por
  decidir (`sin_marcador`) y frena el cierre. «Trabajó» cuenta las horas de su
  turno; «Faltó» es una ausencia sin justificar. Una marca o un permiso ganan.
- Quien no marca asistencia (`quienes_no_marcan(fecha)`) no tiene filas en
  `timesheets`: ni ausencias, ni pendientes. Su sueldo se paga completo.
