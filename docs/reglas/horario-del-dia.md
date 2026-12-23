# Un día de horario se resuelve en un solo sitio

> Movido desde `CLAUDE.md` el 2026-11-06 sin cambiar el contenido. Allá queda la regla corta; acá, el detalle, las mediciones y la historia. Las cifras de este archivo son de la fecha en que se escribieron: la verdad vigente vive en el archivo o la tabla que cada párrafo nombra.

## REGLA: un día de horario se resuelve en UN solo sitio (2026-08-27)

`src/utils/turnoDelDia.js` y su gemelo `public.turno_del_dia(jsonb, jsonb)`. Si
estás por escribir `dayData.shiftId ? … : …` o
`dayData.customStart || shift.start_time`, **ya existe**.

Un día de `employee_rosters.schedule_data` puede traer un turno del catálogo, o
horas propias, o las dos. Estaba respondido **cuatro veces con cuatro reglas
distintas**, y ninguna consecuencia se leía como un defecto de horarios:

| quién leía | catálogo | horas propias | `isOff` ausente |
|---|---|---|---|
| `consolidate-timesheets` (planilla) | sí | sí | trabaja |
| las 44 h de la pantalla | sí | sí | trabaja |
| `getTodayScheduleConfig` (kiosco) | sí | **NO** | trabaja |
| `empleados_en_turno()` (avisos de sala) | **NO** | sí | **LIBRE** |

El editor **deja guardar un día con horas propias y sin turno** —la pantalla lo
pinta «Manual» y lo cuenta en las 44 h—, así que para el kiosco esa persona
estaba libre: pedía autorización de supervisor para marcar y la asistencia la
daba ausente. Y la función de SQL invertía el default con
`coalesce((isOff)::boolean, true) = false`: **el día sin la clave contaba como
libre**, al revés de JavaScript, que es quien escribió el dato. Es exactamente lo
que ya costó `get_traslados_por_recibir`.

**Y son SEIS las formas de decir «no trabaja»**, no una: `isOff`, `isOffDay`,
**`shiftId: 'LIBRE'`** (la escriben incapacidad, vacaciones y el regreso
anticipado, y sólo la planilla la conocía), la clave del día ausente, sin horas,
y entrada igual a salida.

Los 55 casos de `tests/unit/turnoDelDia.test.js` valen para los dos gemelos, y se
enfrentaron uno contra otro sobre los 16 que importan — **0 distintas**. Cambiar
uno exige cambiar el otro y volver a enfrentarlos.

**Dos rastros lo habían anotado sin cerrarlo:** el manifiesto de planes decía
«DEVUELVE 0 FILAS incluso [en la sala con más gente] — posible defecto aparte,
verificar», y una migración de agosto, «la cascada NUNCA encontró a nadie en
turno, ni una vez». Una nota que dice «verificar» y nadie verifica es una nota
que ya avisó.

**Las constantes del reglamento también viven ahí**, con su artículo: 44 h la
semana diurna y 39 la nocturna, 8 h la jornada y 7 la nocturna (Art. 16), un
descanso por semana (Art. 19), ocho horas entre jornadas (Art. 21). Estaban
escritas a mano en seis sitios, con dos umbrales distintos y un badge que
rotulaba «+8H» sobre un umbral de 9.

**Guardar una celda NO toca el estado de publicación.** `guardar_dia_de_horario`
escribe un día con `||` sobre el `jsonb`. Antes mandaba `status: 'DRAFT'` y el
roster entero: corregir una semana publicada la devolvía a borrador, el botón
quedaba `disabled`, y como `consolidate-timesheets` sólo lee los `PUBLISHED`,
**esas horas no llegaban a planilla** mientras la pantalla decía «Publicado».

El detalle —la copia del sábado, el cron duplicado que dejaba muda a su propia
alarma, y por qué el catálogo del módulo NO son los turnos del reglamento— en
`docs/HORARIOS-LA-SEMANA-EL-DIA-Y-LA-COPIA-AUTOMATICA-2026-08-24.md`.
## REGLA: el horario de apertura sale de los turnos (2026-12-23)

Usuario: «el horario de apertura tómalo del horario de los empleados». Una sola
puerta: `horario_de_sala(sucursal, fecha)`; nadie lee `weekly_hours` para saber si
una farmacia abre un día concreto. Gana el primero que conteste:

1. **Día especial** (`sucursal_horario_especial`), cargado a mano.
2. **Turnos publicados** (`horario_por_turnos`): primera entrada y última salida de
   quienes trabajan ese día en esa sucursal, con `turno_del_dia`. Quién está dónde:
   cobertura del día > apoyo vigente > su sucursal.
3. **Feriado**: el horario de domingo.
4. **Horario habitual** (`branches.weekly_hours`).

Los turnos NO contestan, y se sigue con 3 o 4, cuando: falta publicar a alguien de
la sucursal (salvo vacaciones o incapacidad), nadie trabaja ese día, un turno cruza
la medianoche, o el horario saldría más corto que el habitual porque una ausencia
dejó a alguien en `LIBRE`. Tampoco cuando el día es una **copia automática** del
sábado: feriado con turnos de día normal, o las mismas horas de un feriado o día
especial de las 4 semanas anteriores. Bodega y Administración usan el habitual.

Un día corto que no es feriado ni está cargado como especial (24 y 31 de
diciembre) no se distingue de un cambio real: la copia de la semana siguiente sí
cambiaría la apertura. Por eso esos días se cargan como especiales.

`horario_de_farmacias(desde, días)` da todas las farmacias en una consulta.

## REGLA: la lactancia sale de la maternidad (2026-11-23)

RIT Cap. X. La maternidad dura 16 semanas (112 días), 10 de ellas después del
parto, y se prolonga si el parto llega después de la fecha probable (Art. 59);
se acredita con la fecha probable del parto (Art. 60). Durante los **6 meses
posteriores al parto** hay hasta **1 hora diaria de lactancia**, que se puede
partir en dos pausas, **no puede usarse en la hora de almuerzo** y cuenta como
hora trabajada y remunerada (Art. 61).

- **No se marca a mano: se DERIVA.** Talento Humano anota en la incapacidad por
  maternidad (`employee_events`, `metadata.disabilityType = 'MATERNIDAD'`) la
  `fechaPartoProbable` al registrarla y la `fechaPartoReal` cuando se conoce. La
  lactancia va del día siguiente al fin de la maternidad hasta parto + 6 meses
  − 1 día (con el real si existe, si no el probable). Talento Humano la puede
  dar por terminada antes desde el perfil: `lactanciaTerminadaEl` (último día).
- **Un solo juez, con gemelo**: `public.lactancia_periodo(date, jsonb)` y
  `public.lactancia_hasta(uuid, date)` / `lactancia_vigente(uuid, date)` en la
  base; `src/utils/lactancia.js` en el código. Los casos (`CASOS_DE_LACTANCIA`)
  valen para los dos y se enfrentaron uno contra otro (14 de 14). Cambiar uno
  exige volver a enfrentarlos.
- **«No en la hora de almuerzo» = no se CRUZA con el almuerzo.** Pegada antes o
  después del almuerzo sí se permite. Lo único que frena es el solapamiento
  (`reparosDelDia`), también para la segunda pausa.
- **Partida en dos**: el día guarda `lactationStart` + `lactation2Start`, 30 y
  30 minutos (`lactationMinutes` / `lactation2Minutes`). El día de una sola
  pausa conserva la forma de antes (sin las claves nuevas).
- **Cuenta como trabajada**: `minutosPagados` no la descuenta, y la planilla
  (`_shared/tiempoTrabajado.ts`) tampoco parte la jornada por ella.
- **El editor de horarios** no la propone a quien no la tiene vigente. El 1.0
  conserva su casilla y sólo avisa si se marca a alguien sin lactancia
  registrada ese día, o si se le quita a quien la tiene. Ese aviso calla cuando
  quien edita no ve el historial completo: no puede afirmar que NO la tiene.
