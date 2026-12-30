import React, { useMemo, useState, useEffect, useCallback, useSyncExternalStore, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Users, Search, MapPin, Phone, MessageCircle, AlertCircle, ShieldAlert, CalendarClock,
  Cake, Medal, CornerDownRight, UserPlus, Download, GraduationCap,
  Pencil, Trash2, RefreshCw, ShieldCheck, UserMinus, CalendarDays, AlertTriangle, ChevronRight, KeyRound, IdCard, ClipboardCheck,
} from 'lucide-react';

import GlassViewLayout from '../../components/GlassViewLayout';
import FilterBar from '../../components/common/FilterBar';
import ViewTabBar from '../../components/common/ViewTabBar';
import Notice from '../../components/common/Notice';
import Badge from '../../components/common/Badge';
import CarnesSinEstrenar from '../../components/personal/CarnesSinEstrenar';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import OjoDeTarjeta from '../../components/common/OjoDeTarjeta';
import ConfirmModal from '../../components/common/ConfirmModal';
// El formulario del practicante sólo existe si alguien aprieta «Nuevo
// practicante», y trae su propio validador, sus catálogos y su red. Estático
// viajaba en el paquete de una pantalla que se abre para MIRAR — es la regla de
// «librerías pesadas sólo por await import()» aplicada a un formulario: al
// absorber lo que hacía el listado, esta vista pasó de 37 a 54 kB y cruzó su
// techo. Diferido vuelve a entrar.
// El seguro de vida colectivo: póliza, pago anual y quién está solvente.
const SeguroDeVidaColectivo = lazy(() => import('./SeguroDeVidaColectivo'));
const VendedoresHistoricos = lazy(() => import('./VendedoresHistoricos'));
import { EmptyState } from '../../components/common/StateViews';
import Button from '../../components/common/Button';

import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useAuth } from '@nucleo/context/AuthContext';
import { useHistoricos } from '@nucleo/hooks/useHistoricos';
import { clickable } from '@nucleo/utils/clickable';
import { estadoResuelto, hayQuePreguntar, pedirEstado, suscribirse, versionDeEstados } from '@nucleo/data/estadosDePersonas';
import { getRoleTheme } from '@nucleo/utils/scheduleHelpers';
import { respondeA as aQuienResponde } from '@nucleo/utils/roles';
import { repartirSala } from '@nucleo/utils/mandoDeSala';
import { alertasDePersona, antiguedadDePersona } from '@nucleo/utils/alertasDePersona';
import { soloPersonalEnPlanilla, soloNoEmpleados, esFichaQueNoEsEmpleado } from '@nucleo/utils/tipoDeFicha';
import { TIPO_FICHA_PRACTICANTE, PASANTIA_VACIA, pasantiaDe, fichaConPasantia, finDeLaPractica } from '@nucleo/utils/practicanteFormulario';
import { fetchHorasDePracticantes } from '@nucleo/data/practicantes';
import { fetchCredenciales, fetchUltimasBajas } from '@nucleo/data/employees';
import { ultimaBajaPorPersona } from '@nucleo/utils/bajaLegal';
import { MOTIVO_CORTO } from '@nucleo/utils/motivoCorto';
import { contratosVencidos } from '@nucleo/utils/reingresoYRecontratacion';
import { TERMINATION_REASONS } from '@nucleo/data/constants';
import { formatDate } from '@nucleo/utils/helpers';
import { hoySV } from '@nucleo/utils/fecha';
import { exportarDirectorio } from '@nucleo/utils/directorioCsv';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { usePestanaEnUrl } from '../../plataforma/usePestanaEnUrl';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { smartFilter } from '@nucleo/utils/searchUtils';
import { SIN_ASIGNAR } from '../../components/common/catalogos/constantes';
import { fetchPoliza, fetchPagoDelAnio } from '@nucleo/data/seguroDeVida';
import { periodoVigente, estadoEnElSeguro } from '@nucleo/utils/seguroDeVida';
import IconoEnCaja from '../../components/common/IconoEnCaja';
import { ordenDeSala, ordenarSucursales } from '@nucleo/constants/erp';

/*
 * Equipos por sucursal — BOCETO (2026-08-26).
 *
 * Propuesta de reemplazo para la mitad «mirar» de `/personal`, que hoy es una
 * tabla paginada. Vive en su propia dirección a propósito: mientras se decide,
 * `/personal` no cambia ni una línea.
 *
 * ── Por qué agrupar ────────────────────────────────────────────────────────
 * Son 46 personas en 8 sucursales, de 5 a 8 por sala. La tabla YA ordena por
 * sucursal (`getBranchWeight`) pero no lo dice: el grupo hay que adivinarlo
 * leyendo una columna que se repite. Y pagina de a 25, así que la mitad de la
 * empresa vive en la página 2 sin ningún motivo. Agrupada, entra entera.
 *
 * ── Por qué no cuesta una consulta ─────────────────────────────────────────
 * Todo lo que la tarjeta muestra ya viaja en el boot (`systemSlice`, bloque de
 * empleados): `history` son los eventos, `role`/`secondary_role` los cargos,
 * `documents` el expediente, y `roles` trae `parent_role_id`. Cero fetch nuevo.
 *
 * ── Lo que este boceto NO puede mostrar todavía ────────────────────────────
 * Medido en producción el 2026-08-26: `employee_events` tiene CUATRO filas en
 * toda la tabla —3 traslados y 1 ascenso—. Ni una vacación, ni un permiso, ni
 * una incapacidad, ni vigente ni histórica. O sea que `getEffectiveStatus`
 * devuelve «Activo» para las 46 fichas.
 *
 * Por eso la franja de estado se pinta SÓLO cuando hay algo que decir. Una
 * píldora «Activo» repetida 46 veces no informa: enseña a no mirarla, y el día
 * que aparezca la primera vacación va a pasar desapercibida entre las otras 45.
 */

// ── Las cinco vistas que ofrece la píldora ────────────────────────────────
//
// Los valores son SLUGS y viajan en la dirección (`?tab=practicantes`): un
// rótulo como `?tab=Externos+y+sistema` es feo de compartir, se rompe al
// escribirlo a mano, y deja de funcionar el día que alguien corrige el texto.
// Es «un rótulo no es una clave» aplicado a una pestaña.
const VISTAS = [
  { value: 'todos',        label: 'Todos' },
  { value: 'activos',      label: 'Activos' },
  { value: 'ausentes',     label: 'Ausentes' },
  { value: 'bajas',        label: 'De baja' },
  { value: 'practicantes', label: 'Practicantes' },
  { value: 'externos',     label: 'Externos y sistema' },
];

// ── Lo que hoy vive escondido tras `hover` ─────────────────────────────────
// En la tabla los enlaces de teléfono son `opacity-0 group-hover:opacity-100`,
// o sea invisibles en el teléfono, que es donde a alguien le hace falta llamar
// a un compañero de otra sala. En la tarjeta van visibles.
const soloDigitos = (tel) => String(tel || '').replace(/\D/g, '');

// ── Alertas: una línea, no cuatro insignias compitiendo ────────────────────
// La fila de hoy pone pendientes, cumpleaños, aniversario y vencimiento TODAS
// al lado del nombre, y las cuatro pelean por el mismo renglón. Acá el nombre
// se queda solo y las alertas bajan a su propia línea.
// Las alertas viven en el núcleo (`utils/alertasDePersona`, también las usa la
// app); acá se les pega el componente del ícono.
const ICONOS_DE_ALERTA = { AlertCircle, ShieldAlert, CalendarClock, Cake, Medal };
const alertasDe = (emp) => alertasDePersona(emp).map((a) => ({ ...a, icon: ICONOS_DE_ALERTA[a.icono] }));

const cargosDe = (emp) => [emp.role, emp.secondary_role || emp.secondaryRole].filter(Boolean);

// Quien ya no trabaja acá. Estaba escrita tres veces con la misma lista.
const BAJAS = ['INACTIVO', 'Inactivo', 'LIQUIDADO', 'Liquidado'];
const esDeBaja = (emp) => BAJAS.includes(emp?.status);

// ── ¿Trabaja en esta sala? ────────────────────────────────────────────────
// La principal o cualquiera de las que cubre (`employee_branches`, que el
// arranque deja en `assigned_branch_ids`). Mirando sólo `branch_id`, filtrar
// por Salud 3 escondía a quien la recorre todas las semanas. Es sólo para el
// FILTRO: la sección sigue siendo la sala principal y el alcance no cambia.
const cubreLaSala = (emp, salaId) =>
  String(emp.branchId ?? emp.branch_id ?? '') === String(salaId) ||
  (emp.assigned_branch_ids || []).some(id => String(id) === String(salaId));

// ── El estado, con la MISMA fuente que el aro ─────────────────────────────
//
// Sin `staff_detail` el arranque trae sólo el historial PROPIO, así que
// `estadoDePersona` sobre cualquier otra ficha decía «está» siempre. El aro de
// la foto ya lo sabía y le preguntaba a la base (`get_estados_de_personas`);
// la píldora, las pestañas y el pulso de la sala no. O sea: aro ámbar al lado
// de una tarjeta muda y de una lista «Ausentes» vacía.
//
// Esto le pide al mismo caché, en una sola tanda, a todas las personas del
// alcance —no sólo a las que se dibujan: la pestaña «Ausentes» tiene que
// poder encontrar a quien todavía no se pintó—, y devuelve un lector que
// aplica la misma regla que `AvatarConEstado` (`estadoResuelto`).
function useEstadoDe(personas) {
  const historialCompleto = useStaff(s => s.historialCompleto);
  const version = useSyncExternalStore(suscribirse, versionDeEstados, () => 0);
  useEffect(() => {
    (personas || []).forEach(p => { if (hayQuePreguntar(p, historialCompleto)) pedirEstado(p.id); });
  }, [personas, historialCompleto]);
  // `version` en las dependencias es lo que hace que la lista se vuelva a
  // filtrar cuando contesta la base: el lector es otro, y los `useMemo` que
  // dependen de él se recalculan.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useCallback((emp) => estadoResuelto(emp, historialCompleto), [historialCompleto, version]);
}

// ── Orden de las secciones ────────────────────────────────────────────────
// El mismo criterio que ya usa la tabla, para que cambiar de vista no cambie
// el orden de las salas y haya que volver a buscarlas.

// ── La tarjeta ────────────────────────────────────────────────────────────
// `data-surface="card"` y no un `<div>` con borde y radio a mano: dibujarla a
// mano deja el radio FIJO cuando `--card-radius` cambia por tema, y falla la
// categoría `tarjeta-a-mano` de `gate:design`.
function TarjetaPersona({ emp, estadoDe, sucursal, roles, nombreDeSucursal, destacada = false, conSuperior = false, lugar, abrir, editar, recontratar, puedeEditar, baja = null }) {
  const estado = useMemo(() => estadoDe(emp), [estadoDe, emp]);
  // `!!estado` ya no alcanza: durante la cuenta regresiva hay estado y la
  // persona está en la sala. Ver `estaAusenteHoy`.
  const ausente = !!estado && !estado.faltan && estado.clave !== 'SUPPORT';
  const alertas = useMemo(() => alertasDe(emp), [emp]);
  const antiguedad = useMemo(() => antiguedadDePersona(emp), [emp]);
  const cargos = cargosDe(emp);
  const tel = soloDigitos(emp.phone);
  const inactiva = esDeBaja(emp);

  // ── Las áreas que cubre, cuando son más de la suya ─────────────────────
  // Hay puestos que existen porque recorren —mantenimiento repara en las
  // ocho—. Decirlo es lo contrario de «se sobreentiende que las cubre todas»:
  // ese default es indistinguible de «nadie lo llenó», y el día que alguien
  // cubra sólo tres, nadie lo nota.
  const cobertura = useMemo(() => {
    const ids = emp.assigned_branch_ids || [];
    if (ids.length < 2) return null;
    const nombres = ids.map(id => nombreDeSucursal?.get(Number(id))).filter(Boolean);
    return { cuantas: ids.length, detalle: nombres.join(', ') };
  }, [emp.assigned_branch_ids, nombreDeSucursal]);

  // A quién responde — sale del árbol de `roles`, no de adivinar por el
  // nombre del cargo. Sólo en la jefatura y en los adscritos: en el equipo el
  // superior ES el encabezado de la sección, y repetirlo en cada tarjeta sería
  // ruido. En los adscritos es al revés — es el dato que explica por qué están
  // aparte.
  const respondeA = useMemo(() => {
    if (!destacada && !conSuperior) return null;
    return aQuienResponde(roles, emp.role_id);
  }, [destacada, conSuperior, roles, emp.role_id]);

  return (
    <div
      data-surface="card"
      /* `data-lugar` no cambia un pixel y convierte la pregunta en una
         respuesta: desde afuera, «¿esta tarjeta es la jefatura o un adscrito?»
         se contesta con el tamaño o con la presencia de la línea «Responde
         a…», y las dos sondas fallan —la de tamaño es CSS, y la línea la
         llevan los dos—. En tiempo de render sí se sabe. Es lo mismo que
         `data-destino` hizo por las fichas y `data-vacio` por los vacíos. */
      data-lugar={lugar}
      /* Mismo recurso, otra pregunta: «¿esta tarjeta muestra a alguien que no
         está?». Desde afuera se contestaría por el gris de la foto o por el
         relleno del chip, y las dos son CSS —jsdom no calcula ninguna—. Acá se
         sabe en tiempo de render. */
      data-ausente={ausente ? '' : undefined}
      /* `clickable` aunque la tarjeta contenga dos `<a>`: la nota del helper
         («si ya hay un enlace adentro, el teclado llega por ahí») habla de dos
         afordancias para la MISMA acción. Acá son tres acciones distintas —
         abrir el expediente, escribir por WhatsApp, llamar—, así que sin esto
         la principal sería la única sin camino de teclado. */
      {...clickable(() => abrir(emp), { label: `Abrir el perfil de ${emp.name || 'la persona'}` })}
      /* Sin `hover:-translate-y-*` propio: `data-surface="card"` ya levanta con
         `--lift-card`, y el segundo se SUMA al primero (DESIGN.md §5). */
      className={`group relative flex gap-3 p-3.5 transition-all duration-[var(--dur-base)]
        active:scale-[0.99] ${destacada ? 'md:col-span-2' : ''}`}
    >
      {/* La foto y su aro. La marca vive en `AvatarConEstado` —y no acá— porque
          el usuario pidió que valga «en todos lados que salga la foto», y son
          48 pantallas: repetirla sería garantizar que once se queden atrás. */}
      <AvatarConEstado emp={emp} px={destacada ? 64 : 48} className="rounded-xl" antiguedad={antiguedad} />

      <div className="min-w-0 flex-1 space-y-1.5">
        {/* Dos renglones y no `truncate`: en Personal el nombre completo ES el
            dato, y cortado a la mitad («Luis Romero Hernán…») no se lee. */}
        <p className={`line-clamp-2 break-words font-black leading-snug tracking-tight
          ${ausente ? 'text-content-2' : 'text-content'}
          ${destacada ? 'text-body' : 'text-body-sm'}`} title={emp.name}>
          {emp.name || shortEmployeeName(emp)}
        </p>

        {/* Va ARRIBA de los cargos: «¿está?» se pregunta antes que «¿qué
            hace?». Y `tone="solid"` lo saca de la conversación de las otras
            píldoras — sólidas no hay ninguna más en la tarjeta. */}
        {estado && (
          <Badge variant={estado.variante} tone="solid" size="md" icon={estado.icon} uppercase={false}>
            {estado.texto}{estado.hasta ? ` · vuelve el ${estado.hasta}` : ''}
          </Badge>
        )}

        {/* De baja: POR QUÉ y DESDE CUÁNDO. «Inactivo» a secas no distingue una
            renuncia de un despido, y es lo primero que se pregunta al buscarla. */}
        {inactiva && baja && (
          <Badge variant="danger" size="sm" icon={UserMinus} uppercase={false} data-baja={baja.motivo || ''}
            className="max-w-full whitespace-normal py-1 leading-snug" title={TERMINATION_REASONS[baja.motivo]?.label}>
            {MOTIVO_CORTO[baja.motivo] || 'Baja'}{baja.fecha ? ` · ${formatDate(baja.fecha)}` : ''}
          </Badge>
        )}
        {/* Lo que quedó sin cerrar de la baja (finiquito, devolución…). */}
        {inactiva && baja?.cierrePendiente?.length > 0 && (
          <Badge variant="warning" size="sm" icon={ClipboardCheck} uppercase={false}
            title={baja.cierrePendiente.map(p => p.texto).join(' · ')}>
            Cierre: {baja.cierrePendiente.length} pendiente{baja.cierrePendiente.length === 1 ? '' : 's'}
          </Badge>
        )}

        <div className={`flex flex-wrap items-center gap-1 ${ausente ? 'opacity-65' : ''}`}>
          {cargos.map((c, i) => (
            <Badge key={i} variant={getRoleTheme(c).variante} size="sm">{c}</Badge>
          ))}
          {!cargos.length && (inactiva && baja?.cargoId
            ? <Badge variant="neutral" size="sm" uppercase={false}>Era {(roles || []).find(r => String(r.id) === String(baja.cargoId))?.name || 'sin cargo'}</Badge>
            : <Badge variant="neutral" size="sm">Sin cargo</Badge>)}
        </div>

        {cobertura && (
          <Badge variant="chart-9" size="sm" icon={MapPin} uppercase={false} title={cobertura.detalle}>
            Cubre {cobertura.cuantas} áreas
          </Badge>
        )}

        {respondeA && (
          <p className="flex items-center gap-1 text-micro font-black uppercase tracking-widest text-content-3">
            <CornerDownRight size={11} strokeWidth={2.5} className="shrink-0" />
            <span className="min-w-0">Responde a {respondeA}</span>
          </p>
        )}

        {!!alertas.length && (
          <div className="flex flex-wrap items-center gap-1">
            {alertas.map(a => (
              <Badge key={a.key} variant={a.variante} size="sm" icon={a.icon} uppercase={false} title={a.title}>
                {a.texto}
              </Badge>
            ))}
          </div>
        )}

        {/* ── La fila de abajo: dónde trabaja, y qué se puede hacer ──────────
            Las acciones van VISIBLES y no detrás de `hover`. Es la misma
            decisión que con el teléfono: en el teléfono no hay puntero que las
            revele, así que una acción escondida en hover es una acción que en
            la mitad de las pantallas no existe.

            `inactiva` en vez de `dado de baja`: la edición rápida está apagada
            para quien ya no trabaja acá —igual que en el listado— porque
            reincorporar es otra cosa y tiene su propio botón. */}
        {/* Sin el nombre de la sucursal: la tarjeta vive DENTRO de la sección
            que ya lo dice en su encabezado, y repetirlo en cada una era un
            renglón entero de ruido (2026-10-15). Si cubre otras salas, eso lo
            dice «Cubre N áreas». */}
        {(!sucursal || tel.length >= 8) && (
          <div className="flex items-center gap-2 pt-0.5">
            {!sucursal && (
              <span className="truncate text-micro font-black uppercase tracking-widest text-content-3">
                {SIN_ASIGNAR}
              </span>
            )}
            {tel.length >= 8 && (
              <span className="flex items-center gap-1.5">
                {/* `stopPropagation`: la tarjeta entera abre la ficha, así que sin
                    esto llamar por teléfono además navegaría. */}
                <a href={`https://wa.me/${tel}`} target="_blank" rel="noreferrer"
                   onClick={e => e.stopPropagation()} title={`WhatsApp a ${emp.name || ''}`}
                   className="blanco-tactil relative rounded-full bg-success/10 p-1.5 text-success
                     transition-all hover:scale-110 active:scale-[0.97]">
                  <MessageCircle size={12} strokeWidth={3} />
                </a>
                <a href={`tel:${tel}`} onClick={e => e.stopPropagation()} title={`Llamar a ${emp.name || ''}`}
                   className="blanco-tactil relative rounded-full bg-brand/10 p-1.5 text-brand-text
                     transition-all hover:scale-110 active:scale-[0.97]">
                  <Phone size={12} strokeWidth={3} />
                </a>
              </span>
            )}
          </div>
        )}
      </div>

      {/* Las acciones en su propia columna, a la derecha: el ojo arriba y la
          edición abajo. En un renglón aparte agregaban 44px vacíos a cada
          tarjeta en el teléfono, donde el lápiz quedaba solo en una fila. */}
      <div className="flex shrink-0 flex-col items-end justify-between gap-2">
        <OjoDeTarjeta className="mt-0.5" />
        <span className="flex items-center gap-1.5">
          {inactiva && puedeEditar && recontratar && (
            <Button tone="success" size="sm" icon={RefreshCw} iconOnly title="Recontratar"
              onClick={e => { e.stopPropagation(); recontratar(emp); }} />
          )}
          {editar && (
            <Button tone="warning" soft size="sm" icon={Pencil} iconOnly title="Edición rápida"
              disabled={!puedeEditar || inactiva}
              onClick={e => { e.stopPropagation(); editar(emp); }} />
          )}
        </span>
      </div>
    </div>
  );
}

// ── El practicante ────────────────────────────────────────────────────────
//
// Tabla aparte de `employees` a propósito (migración 20260709): un practicante
// hace horas sociales, no está en planilla y no tiene DUI, ISSS, expediente ni
// nómina. Por eso NO se reusa `TarjetaPersona`: sus alertas —«faltan 4 datos»—
// se dispararían todas, sobre campos que en esta tabla no existen. Sería
// inventarle un problema a alguien por no ser un empleado.
const PRACTICANTE_ESTADO = {
  ACTIVO:     { icon: ShieldCheck, label: 'Activo',     variante: 'success' },
  FINALIZADO: { icon: CalendarDays, label: 'Finalizado', variante: 'neutral' },
  CANCELADO:  { icon: Trash2,      label: 'Cancelado',  variante: 'danger' },
};

const fechaCortaDMA = (d) => {
  if (!d) return '—';
  const [y, m, dd] = String(d).split('-');
  return `${dd}/${m}/${y}`;
};

function TarjetaPracticante({ p, ficha, horas, sucursal, onEdit, onDarAcceso, onDelete, puedeEditar }) {
  // Un estado que la tabla no conoce se dice TAL CUAL y en neutro. Caer a
  // «Activo» afirmaba algo que nadie escribió sobre alguien que quizá ya
  // terminó sus horas.
  const est = PRACTICANTE_ESTADO[p.estado]
    || { icon: null, label: p.estado || 'Sin estado', variante: 'neutral' };
  const nombre = `${p.first_names || ''} ${p.last_names || ''}`.trim();

  return (
    <div data-surface="card" data-lugar="practicante"
      className="group relative flex gap-3 p-3.5 transition-all duration-[var(--dur-base)]">
      {ficha ? (
        <AvatarConEstado emp={ficha} px={48} className="rounded-xl" />
      ) : (
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl
          border border-chart-3/30 bg-chart-3/10 text-chart-3-text">
          <GraduationCap size={20} strokeWidth={2} />
        </span>
      )}

      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="truncate font-black tracking-tight text-content text-body-sm" title={nombre}>
          {nombre}
        </p>
        <div className="flex flex-wrap items-center gap-1">
          <Badge variant="chart-3" size="sm" icon={GraduationCap}>Practicante</Badge>
          <Badge variant={est.variante} size="sm" icon={est.icon} uppercase={false}>{est.label}</Badge>
        </div>
        <p className="truncate text-micro font-bold text-content-2" title={p.institucion_educativa}>
          {p.institucion_educativa || 'Sin institución'}
        </p>
        <p className="text-micro font-bold text-content-3" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {fechaCortaDMA(p.fecha_inicio)} → {fechaCortaDMA(p.fecha_fin)}
        </p>
        {/* Cuánto lleva, de sus marcajes (2026-11-03). Sin ficha no marca, así
            que no se pinta un «0 h» que parecería que no vino. */}
        {ficha && <AvanceDeHoras horas={horas} p={p} />}

        <div className="flex items-center gap-2 pt-0.5">
          {!sucursal && (
            <span className="truncate text-micro font-black uppercase tracking-widest text-content-3">
              {SIN_ASIGNAR}
            </span>
          )}
          <span className="ml-auto flex items-center gap-1.5">
            {/* Sin ficha = registrado antes del 2026-11-03: no tiene usuario ni
                contraseña. «Dar acceso» abre la ficha con lo que ya se sabe y
                el alta normal le crea la cuenta. */}
            {!ficha && (
              <Button tone="chart-3" soft size="sm" icon={KeyRound}
                disabled={!puedeEditar} onClick={() => onDarAcceso(p)}>Dar acceso</Button>
            )}
            <Button tone="warning" soft size="sm" icon={Pencil} iconOnly title="Editar practicante"
              disabled={!puedeEditar} onClick={() => onEdit(p)} />
            <Button variant="destructive" size="sm" icon={Trash2} iconOnly title="Eliminar practicante"
              disabled={!puedeEditar} onClick={() => onDelete(p)} />
          </span>
        </div>
      </div>
    </div>
  );
}

// Las horas de la práctica contra su meta. La barra es el DATO (proporción),
// así que no se estira al blanco de dedo: `data-medida="dato"`.
function AvanceDeHoras({ horas, p }) {
  const lleva = Number(horas?.horas || 0);
  const objetivo = Number(p?.horas_requeridas || 0);
  // Cuándo termina si cumple su horario (2026-11-03: «así dice cuándo finalizan»).
  const fin = p?.estado === 'ACTIVO' && p?.horario ? finDeLaPractica({
    horario: p.horario, fechaInicio: p.fecha_inicio, fechaFin: p.fecha_fin,
    horasRequeridas: p.horas_requeridas, horasCumplidas: lleva,
  }) : null;
  const pct = objetivo > 0 ? Math.min(100, Math.round((lleva / objetivo) * 100)) : null;
  const sinSalida = Number(horas?.dias_sin_salida || 0);
  const fmt = (n) => (Math.round(n * 10) / 10).toLocaleString('es-SV');
  return (
    <div className="space-y-1">
      <p className="text-micro font-bold text-content-2" style={{ fontVariantNumeric: 'tabular-nums' }}>
        {fmt(lleva)} h{objetivo > 0 ? ` de ${fmt(objetivo)} h` : ''}
        {horas?.dias ? ` · ${horas.dias} día${horas.dias === 1 ? '' : 's'}` : ' · sin marcaciones'}
      </p>
      {pct !== null && (
        <div data-medida="dato" className="h-1.5 w-full overflow-hidden rounded-full bg-surface-card-hover"
          role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Avance de horas">
          <div className={`h-full rounded-full ${pct >= 100 ? 'bg-success' : 'bg-chart-3-solid'}`} style={{ width: `${pct}%` }} />
        </div>
      )}
      {p?.estado === 'ACTIVO' && !p?.horario && (
        <p className="text-micro font-bold text-content-3">Sin horario. No se sabe cuándo termina.</p>
      )}
      {fin?.fecha && (
        <p className={`text-micro font-bold ${fin.alcanza === false ? 'text-warning-text' : 'text-content-2'}`}>
          {fin.faltan > 0 ? `Termina el ${fechaCortaDMA(fin.fecha)}` : 'Ya cumplió sus horas'}
          {fin.alcanza === false ? `, después del ${fechaCortaDMA(p.fecha_fin)} del convenio` : ''}
          {` · ${(Math.round(fin.horasSemana * 10) / 10).toLocaleString('es-SV')} h/sem`}
        </p>
      )}
      {sinSalida > 0 && (
        <p className="text-micro font-bold text-warning-text">
          {sinSalida} día{sinSalida === 1 ? '' : 's'} sin marcar salida (no suman)
        </p>
      )}
    </div>
  );
}

// ── El puesto que falta ───────────────────────────────────────────────────
// Pedido del usuario: «si no hay subjefe, que aparezca el espacio pendiente».
// Un hueco dibujado dice algo que una ausencia no dice — la sala de al lado sí
// lo tiene, y esta no. Sólo se pinta para un cargo que existe ocupado en otra
// parte de la empresa; ver el motivo en `mandoDeSala.js`.
function PuestoVacante({ cargo }) {
  return (
    <div data-surface="card"
      className="flex items-center gap-3 border-dashed p-3.5 opacity-70 md:col-span-2">
      <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl
        border border-dashed border-border-card text-content-3">
        <UserPlus size={22} strokeWidth={2} />
      </div>
      <div className="min-w-0">
        <p className="text-body font-black tracking-tight text-content-2">Cargo sin cubrir</p>
        <Badge variant="neutral" size="sm" className="mt-1">{cargo}</Badge>
      </div>
    </div>
  );
}

// ── El pulso de la sala ───────────────────────────────────────────────────
// Los `StatCard` de `/personal` cuentan la EMPRESA entera. Cuántos hay hoy en
// Salud 2 —y cuántos de ellos están ausentes— no se puede saber en ninguna
// pantalla del portal. Es lo que este renglón contesta.
function PulsoDeSala({ personas, bajas = 0, estadoDe }) {
  const conteo = useMemo(() => {
    const m = new Map();
    personas.forEach(p => {
      const e = estadoDe(p);
      // Quien tiene la cuenta regresiva corriendo TODAVÍA está: cuenta como
      // activo. Si no, el pulso de la sala restaría gente presente.
      const k = e && !e.faltan ? e.texto : 'Activos';
      m.set(k, (m.get(k) || 0) + 1);
    });
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [personas, estadoDe]);

  // Quien ya no trabaja acá no es parte de la sala: no suma a «N personas».
  // Se nombra aparte para que el número no se contradiga con las tarjetas.
  return (
    <p className="text-caption font-bold text-content-2">
      {personas.length} persona{personas.length === 1 ? '' : 's'}
      {conteo.map(([k, n]) => (
        <span key={k} className="text-content-3"> · {n} {k.toLowerCase()}</span>
      ))}
      {bajas > 0 && <span className="text-content-3"> · {bajas} de baja</span>}
    </p>
  );
}

// ── El seguro de vida, en una franja y no en un botón ─────────────────────
// Vivía como tercera acción rotulada de la barra de filtros, que por eso medía
// 930px. No es una acción sobre la lista: es un tema de toda la empresa con su
// propio estado («¿se pagó este año?, ¿cuántos están al día?»), y ese estado es
// justo lo que un botón no puede decir. Lee dos tablas chicas; `version` la
// relee al cerrar el modal, donde se registra el pago.
function FranjaDelSeguro({ personas, onAbrir, version }) {
  const [resumen, setResumen] = useState(null);   // null = cargando
  useEffect(() => {
    let vivo = true;
    fetchPoliza()
      .then(async (poliza) => {
        const anio = periodoVigente(new Date(), poliza?.mes_de_pago || 11);
        const pago = await fetchPagoDelAnio(anio);
        if (vivo) setResumen({ anio, pago });
      })
      // Un fallo no tapa la franja: sigue abriendo el modal, que dice el error.
      .catch(() => { if (vivo) setResumen({ fallo: true }); });
    return () => { vivo = false; };
  }, [version]);

  const alDia = resumen?.pago
    ? personas.filter(e => estadoEnElSeguro(e.id, resumen.pago).clave === 'solvente').length
    : 0;
  const estado = !resumen ? null
    : resumen.fallo ? { texto: 'No se pudo leer', variante: 'neutral' }
    : !resumen.pago ? { texto: `Pago ${resumen.anio} pendiente`, variante: 'warning' }
    : alDia === personas.length ? { texto: 'Todos solventes', variante: 'success' }
    : { texto: `${personas.length - alDia} sin cubrir`, variante: 'warning' };

  return (
    <div data-surface="card" data-franja="seguro"
      {...clickable(onAbrir, { label: 'Abrir el seguro de vida colectivo' })}
      className="group flex min-h-[var(--tap-min)] items-center gap-3 px-3.5 py-2.5
        transition-all duration-[var(--dur-base)] active:scale-[0.99]">
      <IconoEnCaja tono="chart-9">
        <ShieldCheck size={18} strokeWidth={2.5} />
      </IconoEnCaja>
      <div className="min-w-0 flex-1">
        <p className="truncate text-label font-black text-content">Seguro de vida colectivo</p>
        {/* El estado va DEBAJO del título y no al lado: al lado, en el teléfono,
            el título quedaba en «Seguro de v…». La pastilla ya dice lo que
            importa; el renglón chico sólo agrega el conteo. */}
        <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-micro font-medium text-content-3">
          {estado && <Badge variant={estado.variante} size="sm" uppercase={false}>{estado.texto}</Badge>}
          <span className="truncate">
            {!resumen ? 'Cargando…'
              : resumen.fallo ? 'Póliza y pago anual'
              : resumen.pago ? `${alDia} de ${personas.length} solventes`
              : `${personas.length} personas en planilla`}
          </span>
        </p>
      </div>
      <ChevronRight size={16} strokeWidth={2.5}
        className="shrink-0 text-content-3 transition-transform group-hover:translate-x-0.5" />
    </div>
  );
}

function SeccionSucursal({ seccion, estadoDe, roles, nombreDeSucursal, abrir, editar, recontratar, puedeEditar, bajaDe }) {
  const { sucursal, sinSede, activas, bajas, jefe, segundos, vacantesDeSegundo, equipo, adscritos } = seccion;

  // `every` sobre una lista vacía es `true`, y una sección sin personas no
  // existe (se arma agrupando lo que hay) — pero el guard queda escrito para que
  // el aviso no cambie de significado si algún día se pinta una sala vacía.
  // Se mira sobre quien TRABAJA: la baja borra la sede a propósito, así que
  // una sección sin sede hecha sólo de bajas no es un pendiente.
  const soloCuentasDelSistema = activas.length > 0 && activas.every(esFichaQueNoEsEmpleado);

  return (
    <section className="space-y-3">
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-divider pb-2">
        <h2 className="flex items-center gap-2 text-body font-black tracking-tight text-content">
          <MapPin size={15} strokeWidth={2.5} className="shrink-0 text-content-3" />
          {sinSede ? 'Sin sucursal asignada' : sucursal}
        </h2>
        <PulsoDeSala personas={activas} bajas={bajas.length} estadoDe={estadoDe} />
        {/* Un hueco se DICE. Que una sala no tenga jefatura no es un renglón
            vacío que nadie mira: es un hallazgo, y acá es donde se ve. */}
        {!jefe && !sinSede && activas.length > 0 && (
          <Badge variant="warning" size="sm" icon={AlertCircle} uppercase={false}>
            Sin jefe
          </Badge>
        )}
      </header>

      {/* Sin sede es un PENDIENTE para una persona y el estado NORMAL para una
          cuenta del sistema. Con un solo aviso, el grupo salía siempre en
          amarillo pidiendo elegirle una sede a la cuenta de pruebas y al
          Administrador del Sistema —que no trabajan en ninguna sala—, o sea un
          hallazgo permanente que nadie puede cerrar. Un aviso así se aprende a
          ignorar, y el día que ahí caiga una persona real no lo va a distinguir
          nadie. */}
      {sinSede && activas.length > 0 && (
        soloCuentasDelSistema ? (
          <Notice variant="neutral">
            Son cuentas del portal, no personas. No llevan sucursal. La de pruebas lleva una sólo mientras se prueba algo.
          </Notice>
        ) : (
          <Notice variant="warning" icon={AlertCircle}>
            Estas personas no tienen sucursal. No salen en ningún equipo ni en el conteo de ninguna sucursal. Elígeles una.
          </Notice>
        )
      )}

      {/* La jefatura y su segundo, en su propia fila y siempre arriba. */}
      {(jefe || !!vacantesDeSegundo.length) && (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
          {jefe && (
            <TarjetaPersona key={jefe.id} emp={jefe} estadoDe={estadoDe} sucursal={sucursal} roles={roles} nombreDeSucursal={nombreDeSucursal} destacada lugar="jefatura" abrir={abrir} editar={editar} recontratar={recontratar} puedeEditar={puedeEditar} />
          )}
          {segundos.map(emp => (
            <TarjetaPersona key={emp.id} emp={emp} estadoDe={estadoDe} sucursal={sucursal} roles={roles} nombreDeSucursal={nombreDeSucursal} destacada lugar="segundo" abrir={abrir} editar={editar} recontratar={recontratar} puedeEditar={puedeEditar} />
          ))}
          {vacantesDeSegundo.map(cargo => (
            <PuestoVacante key={cargo.id} cargo={cargo.name} />
          ))}
        </div>
      )}

      {!!equipo.length && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {equipo.map(emp => (
            <TarjetaPersona key={emp.id} emp={emp} estadoDe={estadoDe} sucursal={sucursal} roles={roles} nombreDeSucursal={nombreDeSucursal} lugar="equipo" abrir={abrir} editar={editar} recontratar={recontratar} puedeEditar={puedeEditar} />
          ))}
        </div>
      )}

      {/* Trabaja acá y responde a otro. Va aparte para no decir que la
          jefatura de sala lo dirige, que es lo que haría meterlo en el equipo. */}
      {!!adscritos.length && (
        <>
          <p className="pt-1 text-micro font-black uppercase tracking-widest text-content-3">
            También en esta sucursal
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {adscritos.map(emp => (
              <TarjetaPersona key={emp.id} emp={emp} estadoDe={estadoDe} sucursal={sucursal} roles={roles} nombreDeSucursal={nombreDeSucursal} conSuperior lugar="adscrito" abrir={abrir} editar={editar} recontratar={recontratar} puedeEditar={puedeEditar} />
            ))}
          </div>
        </>
      )}

      {/* Quien ya no trabaja acá —sólo sale en la vista «De baja», que es
          donde se lo busca para reincorporarlo—. Va al final y aparte: dentro
          del reparto podía quedar como JEFATURA de la sala y contaba en su
          pulso. */}
      {!!bajas.length && (
        <>
          <p className="pt-1 text-micro font-black uppercase tracking-widest text-content-3">
            Ya no trabajan aquí
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {bajas.map(emp => (
              <TarjetaPersona key={emp.id} emp={emp} estadoDe={estadoDe} sucursal={sucursal} roles={roles} nombreDeSucursal={nombreDeSucursal} lugar="baja" abrir={abrir} editar={editar} recontratar={recontratar} puedeEditar={puedeEditar} baja={bajaDe?.(emp)} />
            ))}
          </div>
        </>
      )}
    </section>
  );
}

// ── Bajas con el cierre pendiente (2026-11-14) ──────────────────────────────
// El cierre de una baja (finiquito, devolución de lo entregado, aviso al ISSS
// y la AFP, constancia, carta) no frena el registro: se puede completar
// después. Pero «después» no tenía dónde verse, y lo pendiente quedaba
// guardado sin que nadie lo volviera a mirar. «Completar» abre la ficha con la
// corrección de la baja ya abierta (`?corregir=<evento>`).
const DIA_MS = 86400000;
const diasDesde = (fecha) => {
  if (!fecha) return null;
  const n = Math.round((Date.parse(`${hoySV()}T12:00:00Z`) - Date.parse(`${String(fecha).slice(0, 10)}T12:00:00Z`)) / DIA_MS);
  return Number.isFinite(n) ? n : null;
};

function CierresPendientes({ filas, canEdit, onCompletar }) {
  const [abierto, setAbierto] = useState(false);
  if (!filas.length) return null;
  const visibles = abierto ? filas : filas.slice(0, 3);
  return (
    <div data-surface="card" data-tono="warning" className="space-y-3 p-4">
      <div className="flex items-center gap-3">
        <IconoEnCaja tono="warning"><ClipboardCheck size={18} /></IconoEnCaja>
        <div className="min-w-0 flex-1">
          <p className="text-body font-black text-content">
            {filas.length === 1 ? '1 baja con el cierre pendiente' : `${filas.length} bajas con el cierre pendiente`}
          </p>
          <p className="text-caption text-content-3">Lo que falta para cerrar la salida de cada persona.</p>
        </div>
      </div>
      <ul className="divide-y divide-border-card">
        {visibles.map(({ emp, baja }) => {
          const dias = diasDesde(baja.fecha);
          return (
            <li key={emp.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                <AvatarConEstado emp={emp} px={36} mostrarChip={false} />
                <div className="min-w-0">
                  <p className="truncate text-body-sm font-bold text-content">{shortEmployeeName(emp)}</p>
                  <p className="text-caption text-content-3">
                    {MOTIVO_CORTO[baja.motivo] || 'Baja'}
                    {dias != null ? ` · ${dias === 0 ? 'hoy' : dias === 1 ? 'hace 1 día' : `hace ${dias} días`}` : ''}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 sm:max-w-[55%] sm:justify-end">
                {baja.cierrePendiente.map(p => (
                  <Badge key={p.clave} variant="warning" size="sm" uppercase={false}>{p.texto}</Badge>
                ))}
              </div>
              {canEdit && (
                <Button variant="secondary" size="sm" icon={Pencil} onClick={() => onCompletar(emp, baja)}>Completar</Button>
              )}
            </li>
          );
        })}
      </ul>
      {filas.length > 3 && (
        <Button variant="ghost" size="sm" icon={ChevronRight} onClick={() => setAbierto(v => !v)}>
          {abierto ? 'Ver menos' : `Ver las ${filas.length}`}
        </Button>
      )}
    </div>
  );
}

// ── Contratos vencidos (2026-11-20) ─────────────────────────────────────────
// Quien sigue activo con su contrato a plazo ya vencido. Nada lo mostraba: un
// interinato venció y la persona siguió activa días después, sin prórroga ni
// contrato nuevo. Cada fila ofrece las tres salidas posibles: prorrogar (si
// siguió trabajando sin días de por medio), contrato nuevo (si hubo días sin
// contrato) o dar de baja por fin del plazo.
function ContratosVencidos({ filas, canEdit, onProrrogar, onContratoNuevo, onBaja }) {
  const [abierto, setAbierto] = useState(false);
  if (!filas.length) return null;
  const visibles = abierto ? filas : filas.slice(0, 3);
  return (
    <div data-surface="card" data-tono="danger" className="space-y-3 p-4">
      <div className="flex items-center gap-3">
        <IconoEnCaja tono="danger"><CalendarClock size={18} /></IconoEnCaja>
        <div className="min-w-0 flex-1">
          <p className="text-body font-black text-content">
            {filas.length === 1 ? '1 contrato vencido' : `${filas.length} contratos vencidos`}
          </p>
          <p className="text-caption text-content-3">Siguen activos con el contrato vencido. Prorroga, haz un contrato nuevo o da de baja.</p>
        </div>
      </div>
      <ul className="divide-y divide-border-card">
        {visibles.map(({ emp, fin, diasVencido }) => (
          <li key={emp.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <AvatarConEstado emp={emp} px={36} mostrarChip={false} />
              <div className="min-w-0">
                <p className="truncate text-body-sm font-bold text-content">{shortEmployeeName(emp)}</p>
                <p className="text-caption text-content-3">
                  {`Venció el ${formatDate(fin)} · ${diasVencido === 1 ? 'hace 1 día' : `hace ${diasVencido} días`}`}
                </p>
              </div>
            </div>
            {canEdit && (
              <div className="flex flex-wrap items-center gap-1.5">
                <Button variant="secondary" size="sm" icon={CalendarClock} onClick={() => onProrrogar(emp)}>Prorrogar</Button>
                <Button tone="success" soft size="sm" icon={RefreshCw} onClick={() => onContratoNuevo(emp)}>Contrato nuevo</Button>
                <Button variant="ghost" size="sm" icon={UserMinus} onClick={() => onBaja(emp)}>Dar de baja</Button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {filas.length > 3 && (
        <Button variant="ghost" size="sm" icon={ChevronRight} onClick={() => setAbierto(v => !v)}>
          {abierto ? 'Ver menos' : `Ver los ${filas.length}`}
        </Button>
      )}
    </div>
  );
}

export default function EquiposView({ searchTerm, setSearchTerm, selectedBranch, setSelectedBranch, openModal }) {
  const navigate = useNavigate();
  const employees = useStaff(s => s.employees);
  const branches = useStaff(s => s.branches);
  const roles = useStaff(s => s.roles);
  const employeesStatus = useStaff(s => s.employeesStatus);
  const practicantes = useStaff(s => s.practicantes);
  const practicantesLoading = useStaff(s => s.practicantesLoading);
  const practicantesError = useStaff(s => s.practicantesError);
  const fetchPracticantes = useStaff(s => s.fetchPracticantes);
  const deletePracticante = useStaff(s => s.deletePracticante);
  const { user, getScope, hasPermission } = useAuth();
  const canEdit = hasPermission('staff_list', 'can_edit');
  // El histórico elegido vive aparte: `selectedBranch` lo comparten otras vistas
  // y nunca lleva ese número.
  const [elegido, setElegido] = useState('');
  const { opciones: historicos, historica } = useHistoricos(elegido, getScope('staff_list') === 'ALL');
  // El CSV se lleva el padrón fuera del portal — permiso aparte de consultarlo
  // en pantalla (canon 2026-08-03).
  const canDownload = hasPermission('staff_list_descargar');
  // Qué columnas del directorio se pueden llenar. El DUI llega por
  // `get_employee_identidad` (llave `staff_detail`): sin la llave viene vacío,
  // y una columna vacía en un CSV que se comparte por correo se lee como «acá nadie
  // tiene DUI». La columna que no se puede llenar no va — ver `directorioCsv`.
  const llavesDelDirectorio = {
    identidad: hasPermission('staff_detail', 'can_view'),
  };

  const busqueda = (searchTerm || '').trim();

  // Cuál de las cinco vistas está abierta ES una pestaña —«Practicantes» ni
  // siquiera lista los mismos registros— y una pestaña vive en la DIRECCIÓN.
  // En `useState` se perdía con cualquier recarga, y acá la recarga llega sola:
  // la sesión de sala se cierra a los 5 minutos y el service worker recarga al
  // publicar. Quien estaba en Practicantes volvía a Todos sin que nada fallara.
  const [vista, setVista] = usePestanaEnUrl(VISTAS, 'todos');
  const esPracticantes = vista === 'practicantes';
  const esExternos = vista === 'externos';

  const [verSeguro, setVerSeguro] = useState(false);
  // Quién entra en la póliza: la misma lista que usa el modal del seguro.
  const enPlanilla = useMemo(
    () => soloPersonalEnPlanilla((employees || []).filter(e => e.status === 'ACTIVO')),
    [employees]);
  const [practicanteABorrar, setPracticanteABorrar] = useState(null);
  const [borrando, setBorrando] = useState(false);

  useEffect(() => { fetchPracticantes(); }, [fetchPracticantes]);

  // Las horas que lleva cada practicante. Sólo en su pestaña: es una lectura
  // de asistencia que el resto de la vista no usa. Si falla, la tarjeta dice
  // «sin marcajes» — y por eso el error se avisa en consola y no se traga.
  const [horasDePracticantes, setHorasDePracticantes] = useState({});
  useEffect(() => {
    if (!esPracticantes) return;
    let vivo = true;
    fetchHorasDePracticantes().then(({ data, error }) => {
      if (error) { console.warn('get_horas_de_practicantes:', error.message); return; }
      if (vivo) setHorasDePracticantes(Object.fromEntries((data || []).map(h => [h.practicante_id, h])));
    });
    return () => { vivo = false; };
  }, [esPracticantes, practicantes]);

  const nombreDeSucursal = useMemo(() => {
    const m = new Map();
    (branches || []).forEach(b => m.set(Number(b.id), b.name));
    return m;
  }, [branches]);

  // ── Dos listas, y la diferencia importa ────────────────────────────────
  //
  // `plantilla` es todo lo que hay con vida en el alcance, fichas técnicas y de
  // servicio incluidas. NO se dibuja: contesta «¿alguien ocupa este cargo?».
  // `visibles` es lo que sí se pinta. Medirlo todo sobre la lista visible haría
  // que Administración anunciara «Contador Externo: puesto sin cubrir» sobre un
  // puesto ocupado que sólo no se muestra.
  const plantilla = useMemo(() => {
    const base = getScope('staff_list') !== 'ALL'
      ? (employees || []).filter(e => String(e.branch_id || e.branchId) === String(user?.branchId))
      : (employees || []);
    return base.filter(e => !esDeBaja(e));
  }, [employees, getScope, user?.branchId]);

  // Mismo alcance que el listado: quien sólo ve su sala, sólo ve su sala.
  const enAlcance = useMemo(() => (getScope('staff_list') !== 'ALL'
    ? (employees || []).filter(e => String(e.branch_id || e.branchId) === String(user?.branchId))
    : (employees || [])), [employees, getScope, user?.branchId]);

  const estadoDe = useEstadoDe(enAlcance);

  // La baja borra la sede y el cargo de la ficha; lo que tenía está en el
  // evento. Se pide sólo si en el alcance hay alguien de baja.
  const hayBajas = useMemo(() => enAlcance.some(esDeBaja), [enAlcance]);
  const [bajasPorPersona, setBajasPorPersona] = useState(() => new Map());
  useEffect(() => {
    if (!hayBajas) return undefined;
    let vivo = true;
    fetchUltimasBajas().then(filas => { if (vivo) setBajasPorPersona(ultimaBajaPorPersona(filas)); });
    return () => { vivo = false; };
  }, [hayBajas, employees]);
  const bajaDe = useCallback(emp => (esDeBaja(emp) ? bajasPorPersona.get(String(emp.id)) || null : null), [bajasPorPersona]);
  const cierresPendientes = useMemo(() => enAlcance.filter(esDeBaja)
    .map(emp => ({ emp, baja: bajaDe(emp) }))
    .filter(x => x.baja?.cierrePendiente?.length)
    .sort((a, b) => String(a.baja.fecha).localeCompare(String(b.baja.fecha))), [enAlcance, bajaDe]);
  // Los contratos vencidos de quien sigue activo, con el mismo alcance que la lista.
  const vencidos = useMemo(() => contratosVencidos(soloPersonalEnPlanilla(enAlcance.filter(e => !esDeBaja(e)))
    .filter(e => !selectedBranch || selectedBranch === 'ALL' || cubreLaSala(e, selectedBranch))),
  [enAlcance, selectedBranch]);
  // La sala en la que se la muestra: la suya, o —si está de baja— la última que tuvo.
  const salaDe = useCallback(emp => (esDeBaja(emp)
    ? (bajaDe(emp)?.sucursalId || 0)
    : (Number(emp.branchId || emp.branch_id) || 0)), [bajaDe]);

  const visibles = useMemo(() => {
    const base = enAlcance;
    // Las cuentas externas y del sistema no son personal y no arman equipo.
    // Siguen alcanzables en `/personal?tab=externos`.
    // «Externos y sistema» es la ÚNICA vista que muestra fichas que no son
    // personal contratado. Las otras parten de la planilla, así que ninguna las
    // cuenta ni las exporta.
    // El practicante tampoco: tiene su propia pestaña (2026-11-03).
    const conTipo = esExternos
      ? soloNoEmpleados(base).filter(e => (e.tipo_ficha ?? e.tipoFicha) !== TIPO_FICHA_PRACTICANTE)
      : soloPersonalEnPlanilla(base);

    const personas = conTipo
      // Un solo predicado, y sale de `estadoDePersona`: devuelve algo cuando la
      // persona NO está —de vacaciones, incapacitada, o dada de baja—, y `null`
      // cuando está. Escribir «activos» como «no inactivo Y sin ausencia» era
      // decir dos veces lo mismo y abrir la puerta a que las dos listas se
      // separaran.
      // «No está hoy» es «hay estado y no es la cuenta regresiva» — la misma
      // pregunta que `estaAusenteHoy`, con el estado que también ve el aro.
      // Quien ya no trabaja acá sólo sale en «De baja» (2026-11-14, lo pidió
      // el usuario): en «Todos» y «Ausentes» llenaba cada sala de renuncias y
      // despidos que nadie estaba buscando.
      .filter(e => esExternos || (vista === 'bajas') === esDeBaja(e))
      .filter(e => {
        if (vista !== 'activos' && vista !== 'ausentes') return true;
        const est = estadoDe(e);
        const ausente = !!est && !est.faltan && est.clave !== 'SUPPORT';
        return vista === 'ausentes' ? ausente : !ausente;
      })
      .filter(e => !selectedBranch || selectedBranch === 'ALL' || cubreLaSala(e, selectedBranch)
        || (esDeBaja(e) && String(salaDe(e)) === String(selectedBranch)));
    if (!busqueda) return personas;
    return smartFilter(busqueda, personas, e => [
      e?.name, e?.role, e?.secondary_role,
      nombreDeSucursal.get(salaDe(e)),
      bajaDe(e) ? TERMINATION_REASONS[bajaDe(e).motivo]?.label : null,
    ]).results;
  }, [enAlcance, estadoDe, busqueda, selectedBranch, vista, esExternos, nombreDeSucursal, salaDe, bajaDe]);

  // ── El reparto ────────────────────────────────────────────────────────
  // Las tres reglas —y por qué el primer boceto las tenía mal— viven en
  // `utils/mandoDeSala.js`. Acá sólo se agrupa por sala y se ordena.
  //
  // `visibles` completo se le pasa a cada sala a propósito: para saber si un
  // puesto intermedio está VACANTE hay que mirar la empresa entera, no la sala.
  const secciones = useMemo(() => {
    const porSucursal = new Map();
    visibles.forEach(e => {
      const id = salaDe(e);
      if (!porSucursal.has(id)) porSucursal.set(id, []);
      porSucursal.get(id).push(e);
    });

    return [...porSucursal.entries()]
      .map(([id, personas]) => {
        // Al reparto entra sólo quien trabaja acá. Con las bajas adentro, una
        // supervisora liquidada podía salir como la JEFATURA de la sala.
        const activas = personas.filter(e => !esDeBaja(e));
        return {
          id,
          // `id === 0` no es una sucursal: es una ficha sin sede. Se dice, no
          // se disfraza de sala — ver el aviso de la sección.
          sinSede: id === 0,
          sucursal: nombreDeSucursal.get(id) || SIN_ASIGNAR,
          ...repartirSala({ personas: activas, todos: plantilla, roles, sucursalId: id || null }),
          personas,
          activas,
          bajas: personas.filter(esDeBaja),
        };
      })
      .sort((a, b) => {
        // La ficha sin sede va al final: es un pendiente, no una sala.
        if (a.sinSede !== b.sinSede) return a.sinSede ? 1 : -1;
        return ordenDeSala(a.sucursal) - ordenDeSala(b.sucursal);
      });
  }, [visibles, plantilla, roles, nombreDeSucursal, salaDe]);

  // Acá vivía un aviso que listaba los puestos intermedios sin cubrir
  // —«Supervisor del Departamento Médico (7 personas) · Asistente de Logística
  // (5)»— para explicar por qué esa gente cuelga de la jefatura de sala. Lo
  // sacó el usuario el 2026-08-26: «¿por qué dice eso? no es necesario».
  //
  // Y es correcto: eso explicaba el MECANISMO del reparto, no un hecho del
  // negocio. Quien mira la pantalla quiere ver su equipo, no por qué el
  // algoritmo puso a cada uno donde lo puso. El hueco que sí importa —el
  // segundo puesto de la sala— ya se ve como tarjeta, en su sección.
  // Practicantes: mismo alcance, misma sucursal y misma búsqueda que la gente,
  // pero en su propio carril — la tabla está separada a propósito y sus campos
  // no calzan con los de un empleado.
  const practicantesVisibles = useMemo(() => {
    if (!esPracticantes) return [];
    const base = getScope('staff_list') !== 'ALL'
      ? (practicantes || []).filter(p => String(p.branch_id) === String(user?.branchId))
      : (practicantes || []);
    const porSala = base.filter(p => !selectedBranch || selectedBranch === 'ALL' ||
      String(p.branch_id) === String(selectedBranch));
    if (!busqueda) return porSala;
    return smartFilter(busqueda, porSala, p => [
      `${p.first_names || ''} ${p.last_names || ''}`.trim(),
      p.institucion_educativa, p.tutor_nombre,
      nombreDeSucursal.get(Number(p.branch_id)),
    ]).results;
  }, [esPracticantes, practicantes, getScope, user?.branchId, selectedBranch, busqueda, nombreDeSucursal]);

  const practicantesPorSala = useMemo(() => {
    const m = new Map();
    practicantesVisibles.forEach(p => {
      const id = Number(p.branch_id) || 0;
      if (!m.has(id)) m.set(id, []);
      m.get(id).push(p);
    });
    return [...m.entries()]
      .map(([id, lista]) => ({ id, sucursal: nombreDeSucursal.get(id) || SIN_ASIGNAR, lista }))
      .sort((a, b) => ordenDeSala(a.sucursal) - ordenDeSala(b.sucursal));
  }, [practicantesVisibles, nombreDeSucursal]);

  const abrir = (emp) => navigate(`/personal/empleado/${emp.id}`);

  // ── El freno del arranque, que viajó con la mudanza ──────────────────────
  //
  // Tras un boot fresco, `employees` arranca con el snapshot SANITIZADO de
  // `localStorage` —`persistEmployees` le quita DUI, ISSS, AFP, banco y el
  // código de carné a propósito, para no dejarlos en texto plano en el disco de
  // una computadora compartida— mientras el fetch real todavía no responde. Si
  // alguien abre «Editar» en esa ventana de milisegundos, esos campos se ven
  // vacíos, y si guarda sin notarlo se sobrescriben con NULL en la base.
  //
  // Vivía en el listado, y borrar el listado se lo habría llevado. Es un freno
  // que no se puede perder por una mudanza de pantalla.
  const editarRapido = useCallback((emp) => {
    if (employeesStatus !== 'ready') {
      useToastStore.getState().showToast(
        'Cargando datos completos…',
        'Todavía se están cargando los datos del empleado. Espera un momento y vuelve a intentarlo.',
        'info');
      return;
    }
    openModal?.('editEmployee', emp);
  }, [openModal, employeesStatus]);

  const recontratar = useCallback((emp) => openModal?.('rehireEmployee', emp), [openModal]);

  // ── El practicante se da de alta con la ficha de empleado (2026-11-03) ──
  // Así sube y lee el DUI igual, lleva foto y dirección, y sale con usuario y
  // contraseña de primer uso. `tipo_ficha` lo deja fuera de planilla y del
  // kiosco; la pasantía va en la pestaña «Práctica».
  const idCargoPracticante = useMemo(
    () => (roles || []).find(r => r.name === 'Practicante')?.id ?? '', [roles]);
  const baseDePracticante = useCallback(() => ({
    tipo_ficha: TIPO_FICHA_PRACTICANTE,
    role_id: idCargoPracticante ? String(idCargoPracticante) : '',
    contract_type: null,
    weekly_contracted_hours: null,
  }), [idCargoPracticante]);

  const nuevoPracticante = useCallback(() => {
    openModal?.('newEmployee', { ...baseDePracticante(), pasantia: { ...PASANTIA_VACIA } });
  }, [openModal, baseDePracticante]);

  // El registrado antes de que existiera la ficha: la ficha nace con lo que ya
  // se sabe de él, y al guardar se ENLAZA su fila (no se crea otra).
  const darAccesoAPracticante = useCallback((p) => {
    openModal?.('newEmployee', {
      ...baseDePracticante(),
      first_names: p.first_names || '', last_names: p.last_names || '',
      birth_date: p.birth_date || '', dui: p.dui || '',
      alt_identity_document: p.alt_identity_document || '', phone: p.phone || '',
      branch_id: p.branch_id != null ? String(p.branch_id) : '',
      hire_date: p.fecha_inicio || undefined,
      pasantia: pasantiaDe(p), pasantia_id: p.id, pasantia_convenio_url: p.convenio_url || null,
    });
  }, [openModal, baseDePracticante]);

  // ── La hoja de carnés ──────────────────────────────────────────────────
  // Los activos que ya tienen ficha: sin ficha no hay código que imprimir. El
  // código del carné es el `kiosk_pin`, que no viaja en la lista de personal —
  // se pide aparte (`get_employee_credenciales`), como en la ficha.
  const [imprimiendoCarnes, setImprimiendoCarnes] = useState(false);
  const imprimirCarnes = useCallback(async () => {
    const { showToast } = useToastStore.getState();
    const conFicha = (practicantes || [])
      .filter(p => p.estado === 'ACTIVO' && p.employee_id)
      .map(p => ({ p, ficha: (employees || []).find(e => String(e.id) === String(p.employee_id)) }))
      .filter(x => x.ficha);
    const sinAcceso = (practicantes || []).filter(p => p.estado === 'ACTIVO' && !p.employee_id).length;
    if (!conFicha.length) {
      showToast('Nadie para imprimir', sinAcceso
        ? 'Los practicantes activos todavía no tienen acceso. Dales acceso primero para que tengan código.'
        : 'No hay practicantes activos.', 'info');
      return;
    }
    setImprimiendoCarnes(true);
    try {
      const cred = await fetchCredenciales(conFicha.map(x => x.ficha.id), { lanzar: true });
      const { descargarHojaDeCarnes } = await import('../../plataforma/documentoDeBienvenida');
      const r = await descargarHojaDeCarnes(conFicha.map(({ p, ficha }) => ({
        nombre: shortEmployeeName(ficha),
        cargo: (roles || []).find(r => String(r.id) === String(ficha.role_id ?? ficha.roleId))?.name || 'Practicante',
        sucursalId: p.branch_id,
        sala: nombreDeSucursal.get(Number(p.branch_id)) || '',
        tipoDeSede: (branches || []).find(b => String(b.id) === String(p.branch_id))?.type || '',
        cargoId: ficha.role_id ?? ficha.roleId ?? null,
        fechaDeInicio: p.fecha_inicio,
        valorDelCarne: cred.get(ficha.id)?.kiosk_pin || null,
        foto: ficha.photo || null,
      })), { archivo: 'carnes-practicantes.pdf' });
      if (!r.ok) { showToast('No se pudo armar la hoja', r.motivo || 'Intenta de nuevo.', 'error'); return; }
      const { registrarEgreso } = await import('@nucleo/data/egreso');
      registrarEgreso('staff_list', { formato: 'pdf', filas: r.impresos, detalle: { motivo: 'hoja de carnés de practicantes' } });
      const faltan = (r.sinCodigo?.length || 0) + sinAcceso;
      showToast('Hoja de carnés descargada',
        `${r.impresos} carné${r.impresos === 1 ? '' : 's'}.` + (faltan ? ` ${faltan} sin código todavía. Dales acceso primero.` : ''),
        'success', 10000);
    } catch (e) {
      showToast('No se pudo armar la hoja', mensajeAmigable(e), 'error');
    } finally {
      setImprimiendoCarnes(false);
    }
  }, [practicantes, employees, roles, branches, nombreDeSucursal]);

  const editarPracticante = useCallback((p) => {
    const ficha = p.employee_id ? (employees || []).find(e => String(e.id) === String(p.employee_id)) : null;
    if (!ficha) { darAccesoAPracticante(p); return; }
    editarRapido(fichaConPasantia(ficha, practicantes, p));
  }, [employees, practicantes, darAccesoAPracticante, editarRapido]);

  const borrarPracticante = useCallback(async () => {
    if (!practicanteABorrar) return;
    setBorrando(true);
    try {
      await deletePracticante(practicanteABorrar.id);
      useToastStore.getState().showToast('Eliminado',
        `${practicanteABorrar.first_names} ${practicanteABorrar.last_names}`, 'success');
      setPracticanteABorrar(null);
    } catch (err) {
      useToastStore.getState().showToast('Error', mensajeAmigable(err), 'error');
    } finally {
      setBorrando(false);
    }
  }, [deletePracticante, practicanteABorrar]);

  const cargando = esPracticantes
    ? (practicantesLoading && !practicantes.length)
    : (employeesStatus !== 'ready' && !employees.length);

  const hayAlgo = esPracticantes ? practicantesPorSala.length > 0 : secciones.length > 0;
  // Un fallo de red NO es «Sin practicantes»: se dice como error y con
  // reintento, y el vacío no se pinta encima.
  const errorDePracticantes = esPracticantes && !!practicantesError && !practicantesLoading;
  const hayFiltros = !!busqueda || (selectedBranch && selectedBranch !== 'ALL') || vista !== 'todos';
  const limpiar = useCallback(() => {
    setSearchTerm('');
    setSelectedBranch?.('ALL');
    setVista('todos');
  }, [setSearchTerm, setSelectedBranch, setVista]);

  const opcionesDeSucursal = useMemo(() => ([
    { value: 'ALL', label: 'Todas las sucursales' },
    ...ordenarSucursales([...(branches || []).map(b => ({ value: String(b.id), label: b.name })), ...historicos], (o) => o.label),
  ]), [branches, historicos]);
  const elegirSucursal = (val) => {
    const esHistorico = historicos.some(h => h.value === val);
    setElegido(esHistorico ? val : '');
    if (!esHistorico) setSelectedBranch?.(val);
  };

  // Las acciones de la vista, en la píldora del cuerpo (§17).
  const acciones = [
    { key: 'empleado', icon: UserPlus, label: 'Nuevo empleado', variant: 'primary',
      disabled: !canEdit, onClick: () => openModal?.('newEmployee') },
    // `rotulo`: bajo el pulgar la columna mide 60px y «PRACTICANTE» pide 76,8 —
    // es la única palabra del portal que no entra por sí sola. Se dice
    // «PASANTE», que es la misma persona en una palabra que sí entra; el nombre
    // completo sigue en el `aria-label` y en la píldora de escritorio.
    // `soloIcono` en escritorio (2026-10-15): con tres acciones rotuladas en
    // mayúsculas la barra medía 930px y era más botonera que filtro. La
    // principal conserva su texto; ésta se reconoce por el birrete y su
    // `label` sigue de título y en la hoja del teléfono.
    { key: 'practicante', icon: GraduationCap, label: 'Nuevo practicante', rotulo: 'Pasante',
      tone: 'chart-3', soloIcono: true, disabled: !canEdit,
      onClick: () => nuevoPracticante() },
    // El seguro de vida ya no va acá: no es una acción sobre la lista sino un
    // tema de toda la empresa con su propio estado, y vive en su franja arriba
    // de las salas (`FranjaDelSeguro`), en escritorio y en el teléfono.
    // En «Externos y sistema» no se ofrece: lo único que exporta esta vista es
    // el directorio de PERSONAL, y ahí no hay ninguno.
    // La hoja de carnés de los practicantes activos (2026-11-03): 9 por carta.
    ...(esPracticantes ? [{ key: 'carnes', icon: IdCard, label: 'Imprimir carnés', soloIcono: true,
      disabled: !canEdit || imprimiendoCarnes, onClick: () => imprimirCarnes() }] : []),
    ...(canDownload && !esExternos && !esPracticantes ? [{ key: 'exportar', icon: Download,
      label: 'Exportar', soloIcono: true,
      onClick: () => exportarDirectorio(visibles, nombreDeSucursal, llavesDelDirectorio) }] : []),
  ];

  if (historica) return (
    <GlassViewLayout
      icon={Users}
      title="Gestión de personal"
      filtersContent={<ViewTabBar searchValue={searchTerm} onSearchChange={setSearchTerm} placeholder="Buscar por nombre..." />}
    >
      <div className="space-y-6 p-4 md:p-6 lg:p-8">
        <div className="flex justify-end">
          <FilterBar onClear={() => setElegido('')} activeCount={1}>
            <FilterBar.Section active onClear={() => setElegido('')} label="sucursal">
              <FilterBar.Sucursal value={elegido} onChange={elegirSucursal} options={opcionesDeSucursal} />
            </FilterBar.Section>
          </FilterBar>
        </div>
        <Suspense fallback={null}><VendedoresHistoricos historico={historica} busqueda={busqueda} /></Suspense>
      </div>
    </GlassViewLayout>
  );

  return (
    <GlassViewLayout
      icon={Users}
      title="Gestión de personal"
      filtersContent={
        <ViewTabBar
          searchValue={searchTerm}
          onSearchChange={setSearchTerm}
          placeholder="Buscar por nombre, cargo o sucursal..."
        />
      }
    >
      <div className="animate-in fade-in space-y-6 p-4 duration-[var(--dur-lento)] md:p-6 lg:p-8">

        {/* La franja del seguro comparte el renglón con la píldora: ese ancho
            a la izquierda estaba vacío. Con `flex-wrap`, si no entran juntas,
            la franja baja a su propio renglón en vez de apretar los filtros. */}
        <div className="flex flex-wrap items-center justify-end gap-3">
          {(vista === 'todos' || vista === 'activos') && (
            <div className="min-w-[260px] max-w-xl flex-1 basis-[320px]">
              <FranjaDelSeguro personas={enPlanilla} onAbrir={() => setVerSeguro(true)} version={verSeguro} />
            </div>
          )}
          <FilterBar
            onClear={limpiar}
            activeCount={[selectedBranch && selectedBranch !== 'ALL', vista !== 'todos'].filter(Boolean).length}
            acciones={acciones}
          >
            {/* La ranura es del ALCANCE, no del catálogo: con alcance de una
                sala, elegir otra devolvería una vista vacía sin explicar por
                qué, y un filtro que no puede encontrar nada es peor que no
                estar. Mismo criterio que el listado. */}
            {getScope('staff_list') === 'ALL' && (
              <FilterBar.Section active={selectedBranch && selectedBranch !== 'ALL'} label="sucursal">
                <FilterBar.Sucursal
                  value={selectedBranch || 'ALL'}
                  onChange={elegirSucursal}
                  options={opcionesDeSucursal}
                />
              </FilterBar.Section>
            )}

            <FilterBar.Section active={vista !== 'todos'} onClear={() => setVista('todos')} label="vista">
              <FilterBar.Opciones
                label="Vista"
                icon={Users}
                value={vista}
                onChange={val => setVista(val || 'todos')}
                options={VISTAS}
                ancho="170px"
              />
            </FilterBar.Section>
          </FilterBar>
        </div>

        {!cargando && !esExternos && !esPracticantes && (vista === 'todos' || vista === 'activos') && (
          <ContratosVencidos filas={vencidos} canEdit={canEdit}
            onProrrogar={emp => navigate(`/personal/empleado/${emp.id}?accion=prorroga`)}
            onContratoNuevo={recontratar}
            onBaja={emp => navigate(`/personal/empleado/${emp.id}?accion=baja`)} />
        )}

        {!cargando && canEdit && (vista === 'todos' || vista === 'activos') && (
          <CarnesSinEstrenar personas={visibles} onAbrir={abrir} />
        )}

        {!cargando && (vista === 'todos' || vista === 'bajas') && (
          <CierresPendientes filas={cierresPendientes} canEdit={canEdit}
            onCompletar={(emp, baja) => navigate(`/personal/empleado/${emp.id}?corregir=${encodeURIComponent(baja.id)}`)} />
        )}

        {cargando && (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} data-surface="card" className="h-28 animate-pulse opacity-60" />
            ))}
          </div>
        )}

        {errorDePracticantes && (
          <Notice variant="danger" icon={AlertTriangle}>
            No se pudo cargar la lista de practicantes. {mensajeAmigable(practicantesError)}{' '}
            <Button variant="secondary" size="sm" icon={RefreshCw} onClick={() => fetchPracticantes()}>
              Reintentar
            </Button>
          </Notice>
        )}

        {!cargando && !hayAlgo && !errorDePracticantes && (
          <EmptyState
            icon={esPracticantes ? GraduationCap : Search}
            title={esPracticantes ? 'Sin practicantes' : esExternos ? 'Sin cuentas externas' : vista === 'bajas' ? 'Nadie de baja' : 'Sin personal'}
            subtitle={busqueda
              ? 'Prueba con otro nombre o cargo.'
              : 'Ajusta el filtro de sucursal o cambia de vista.'}
            action={hayFiltros
              ? <Button variant="secondary" size="sm" onClick={limpiar}>Limpiar filtros</Button>
              : undefined}
          />
        )}

        {/* Practicantes: agrupados por sala como todo lo demás, pero sin
            jefatura — hacen horas sociales y no cuelgan de nadie del
            organigrama. Por eso la sección es una lista y no un reparto. */}
        {!cargando && esPracticantes && practicantesPorSala.map(g => (
          <section key={g.id} className="space-y-3">
            <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-divider pb-2">
              <h2 className="flex items-center gap-2 text-body font-black tracking-tight text-content">
                <MapPin size={15} strokeWidth={2.5} className="shrink-0 text-content-3" />
                {g.sucursal}
              </h2>
              <p className="text-caption font-bold text-content-2">
                {g.lista.length} practicante{g.lista.length === 1 ? '' : 's'}
              </p>
            </header>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {g.lista.map(p => (
                <TarjetaPracticante
                  key={p.id} p={p} sucursal={g.sucursal} puedeEditar={canEdit}
                  ficha={p.employee_id ? (employees || []).find(e => String(e.id) === String(p.employee_id)) || null : null}
                  horas={horasDePracticantes[p.id]}
                  onEdit={editarPracticante}
                  onDarAcceso={darAccesoAPracticante}
                  onDelete={setPracticanteABorrar}
                />
              ))}
            </div>
          </section>
        ))}

        {!cargando && !esPracticantes && secciones.map(s => (
          <SeccionSucursal
            key={s.id} seccion={s} estadoDe={estadoDe} roles={roles} nombreDeSucursal={nombreDeSucursal}
            abrir={abrir} editar={editarRapido} recontratar={recontratar} puedeEditar={canEdit} bajaDe={bajaDe}
          />
        ))}

      </div>

      {verSeguro && (
        <Suspense fallback={null}>
          <SeguroDeVidaColectivo open={verSeguro} onClose={() => setVerSeguro(false)}
            canEdit={canEdit || hasPermission('staff_detail', 'can_edit')} />
        </Suspense>
      )}

      <ConfirmModal
        isOpen={!!practicanteABorrar}
        onClose={() => setPracticanteABorrar(null)}
        onConfirm={borrarPracticante}
        title="Eliminar registro"
        message={`¿Eliminar el registro de "${practicanteABorrar?.first_names} ${practicanteABorrar?.last_names}"? Esta acción no se puede deshacer.`}
        confirmText="Eliminar"
        cancelText="Cancelar"
        isProcessing={borrando}
        isDestructive
      />
    </GlassViewLayout>
  );
}
