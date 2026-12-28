import React, { useCallback, useMemo, useState, lazy, Suspense } from 'react';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { seDecideEnLaTarjeta, trasladoPorResolver as trasladoPorResolverRegla } from '@nucleo/utils/accionesDeAviso';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useDecidirSolicitud } from '@nucleo/hooks/useDecidirSolicitud';
import useCortesDeAvisos, { corteResolubleDelAviso } from '@nucleo/hooks/useCortesDeAvisos';
import useResolverCorte from '../cortes/useResolverCorte';
import { seConfirmaDeUnClic } from '@nucleo/utils/cortesDiagnostico';
import { esAvisoDeMinMax, cargarFilaDeAviso, paraDecidir } from '@nucleo/data/solicitudDeAviso';
import { reimprimirImpresion } from '@nucleo/data/impresion';

/* Decidir DESDE el aviso — la campana y el historial, con las mismas reglas.
 *
 * Vivía entero dentro de `NotificationBell`. El 2026-09-04 la vista
 * `/notificaciones` empezó a dibujar la misma tarjeta y el usuario notó lo que
 * faltaba: «que se vean igual en cuanto a diseño y utilidad». El diseño lo
 * resuelve `TarjetaDeAviso`; la UTILIDAD —aprobar, rechazar, confirmar un corte,
 * revisar un traslado— es esto, y copiarlo habría sido copiar las reglas de
 * quién puede decidir qué.
 *
 * Devuelve dos cosas: `acciones`, que va tal cual a la tarjeta, y `dialogos`,
 * que el llamador tiene que rendir **fuera** de la lista — el diálogo de rechazo
 * y el detalle del corte se dibujan por encima de todo y tienen que sobrevivir a
 * que el panel que los abrió se cierre.
 *
 * @param avisos       la lista que se está mostrando (para leer sus cortes)
 * @param activo       si vale la pena leer los cortes ahora (el panel abierto)
 * @param alAbrirDialogo  se llama antes de abrir cualquier diálogo. La campana
 *                        la usa para cerrarse: encimados quedan dos superficies
 *                        peleando por el mismo toque. La vista no pasa nada.
 */
const ModalSolicitud = lazy(() =>
    import('../../views/solicitudes/TarjetaSolicitud').then(m => ({ default: m.ModalSolicitud })));
const CorteDetalleModal = lazy(() => import('../cortes/CorteDetalleModal'));

export function useAccionesDeAviso({ avisos = [], activo = true, alAbrirDialogo = null, origen = 'campana' } = {}) {
    const { hasPermission } = useAuth();
    const branches   = useStaff(s => s.branches);
    const employees  = useStaff(s => s.employees);
    const markNotificationRead   = useStaff(s => s.markNotificationRead);
    const marcarAvisoResuelto    = useStaff(s => s.marcarAvisoDeSolicitudResuelto);

    const empleadosPorId = useMemo(() => {
        const m = new Map();
        (employees || []).forEach(e => m.set(String(e.id), e));
        return m;
    }, [employees]);

    const cerrarLoQueEsteAbierto = useCallback(() => { alAbrirDialogo?.(); }, [alAbrirDialogo]);

    /* Quién puede decidir qué: la regla vive en el núcleo
     * (`utils/accionesDeAviso.js`) porque la usa también la app del teléfono. */
    const puedeDecidir = useCallback((n) => seDecideEnLaTarjeta(n, hasPermission), [hasPermission]);
    const trasladoPorResolver = useCallback((n) => trasladoPorResolverRegla(n, hasPermission), [hasPermission]);

    const [decidiendoId, setDecidiendoId] = useState(null);
    const [rechazo, setRechazo] = useState(null);   // { req, accion }
    const cerrarRechazo = useCallback(() => setRechazo(null), []);
    const { decidir, ocupado: decidiendo } = useDecidirSolicitud({ onAplicado: cerrarRechazo });

    /* ── El corte de caja ────────────────────────────────────────────────────
     * El corte NO sale del aviso: el aviso trae su id y el corte se relee. Una
     * fila de `notifications` es la foto del momento en que se capturó, así que
     * ofrecer «Confirmar» sobre ella dejaría el botón vivo después de que otra
     * persona lo resolvió. */
    const nombreSala = useMemo(() => {
        const m = {};
        for (const b of branches || []) m[b.id] = b.name;
        return m;
    }, [branches]);
    const { porId: cortesPorId, recargar: recargarCortes } = useCortesDeAvisos(avisos, activo);
    const { resolver: resolverElCorte, ocupadoId: corteOcupado,
            dialogoDeEntrega } = useResolverCorte({ nombreSala, origen });
    const puedeResolverCortes = hasPermission('cortes_caja', 'can_edit');
    const [corteAbierto, setCorteAbierto] = useState(null);   // { corte, modo }
    const [montarDetalleCorte, setMontarDetalleCorte] = useState(false);

    /* El corte del aviso, sólo si de verdad hay algo que resolver: el cierre del
       día (Z) no se confirma, y uno ya resuelto tampoco. */
    const corteDe = useCallback((n) => corteResolubleDelAviso(n, cortesPorId, puedeResolverCortes),
        [cortesPorId, puedeResolverCortes]);

    const abrirCorte = useCallback((n, corte, modo) => {
        // `quitar: false`: marcar leído acá es el arranque de una ACCIÓN, no
        // que alguien haya leído el aviso. Si sacara la tarjeta, se llevaría el
        // sello «APROBADA / RECHAZADA» que aparece al terminar.
        if (!n.read_at) markNotificationRead(n.id, { quitar: false });
        cerrarLoQueEsteAbierto();
        setMontarDetalleCorte(true);
        setCorteAbierto({ corte, modo });
    }, [markNotificationRead, cerrarLoQueEsteAbierto]);

    const onConfirmarCorte = useCallback(async (n, corte) => {
        if (corteOcupado) return;
        if (!seConfirmaDeUnClic(corte)) { abrirCorte(n, corte, 'confirmar'); return; }
        // `quitar: false`: marcar leído acá es el arranque de una ACCIÓN, no
        // que alguien haya leído el aviso. Si sacara la tarjeta, se llevaría el
        // sello «APROBADA / RECHAZADA» que aparece al terminar.
        if (!n.read_at) markNotificationRead(n.id, { quitar: false });
        if (await resolverElCorte(corte, 'CONFIRMADO')) recargarCortes();
    }, [corteOcupado, abrirCorte, markNotificationRead, resolverElCorte, recargarCortes]);

    const onDescartarCorte = useCallback((n, corte) => abrirCorte(n, corte, 'descartar'), [abrirCorte]);

    /* La solicitud no viaja en el aviso: el aviso trae su id. Se pide al apretar
       y no al pintar la lista — prefetchear doce solicitudes para que quizá se
       decida una es pagar doce viajes por adelantado. */
    const traerSolicitud = async (n) => {
        try {
            const fila = await cargarFilaDeAviso(n);
            if (!fila) {
                useToastStore.getState().showToast('Ya no está',
                    'Esta solicitud ya no está disponible.', 'error');
                return null;
            }
            return paraDecidir(fila, esAvisoDeMinMax(n));
        } catch (err) {
            useToastStore.getState().showToast('No se pudo',
                mensajeAmigable(err, 'No se pudo abrir la solicitud.'), 'error');
            return null;
        }
    };

    /* Y antes de aplicar, se mira el estado REAL. El aviso es una fila aparte de
       la solicitud: otra pestaña —u otra persona— pudo resolverla y esto seguiría
       ofreciendo los dos botones. La base lo frena igual (el UPDATE va
       condicionado a PENDING), pero rebotar sin decir por qué se lee como que el
       botón no hace nada. */
    const yaResuelta = (n, req) => {
        if (req.status === 'PENDING') return false;
        useToastStore.getState().showToast('Ya estaba resuelta',
            'Alguien más la decidió mientras tanto.', 'info');
        marcarAvisoResuelto(n.metadata.request_id, req.status);
        return true;
    };

    /* Sin `try { … } finally { setDecidiendoId(null) }`, y no es cuestión de
     * gusto: medido con eslint el 2026-08-14, un `try/finally` acá hacía que el
     * compilador de React ABANDONARA el componente entero. Y tampoco hace falta:
     * ni `traerSolicitud` ni `decidir` lanzan. */
    const onAprobar = useCallback(async (n) => {
        if (decidiendoId) return;
        // `quitar: false`: marcar leído acá es el arranque de una ACCIÓN, no
        // que alguien haya leído el aviso. Si sacara la tarjeta, se llevaría el
        // sello «APROBADA / RECHAZADA» que aparece al terminar.
        if (!n.read_at) markNotificationRead(n.id, { quitar: false });
        setDecidiendoId(n.id);
        const req = await traerSolicitud(n);
        // Sin `aceptadas`: desde el aviso se aprueba COMPLETO. Dejar líneas
        // afuera es una edición y vive en el diálogo, que es donde se ven los
        // renglones y se puede recortar la cantidad.
        if (req && !yaResuelta(n, req)) {
            await decidir({ req, modo: 'approve', nota: '', aceptadas: null });
        }
        setDecidiendoId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [decidiendoId, markNotificationRead, decidir]);

    const onRechazar = useCallback(async (n) => {
        if (decidiendoId) return;
        // `quitar: false`: marcar leído acá es el arranque de una ACCIÓN, no
        // que alguien haya leído el aviso. Si sacara la tarjeta, se llevaría el
        // sello «APROBADA / RECHAZADA» que aparece al terminar.
        if (!n.read_at) markNotificationRead(n.id, { quitar: false });
        setDecidiendoId(n.id);
        const req = await traerSolicitud(n);
        if (req && !yaResuelta(n, req)) {
            cerrarLoQueEsteAbierto();
            setRechazo({ req, accion: 'reject' });
        }
        setDecidiendoId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [decidiendoId, markNotificationRead, cerrarLoQueEsteAbierto]);

    /* El traslado abre el MISMO diálogo, sin decisión desplegada. Sigue sin pasar
       por `decidir`: aprobarlo con `approveRequest` lo marcaría APROBADO sin
       mover un solo producto. */
    const onResolverTraslado = useCallback(async (n) => {
        if (decidiendoId) return;
        // `quitar: false`: marcar leído acá es el arranque de una ACCIÓN, no
        // que alguien haya leído el aviso. Si sacara la tarjeta, se llevaría el
        // sello «APROBADA / RECHAZADA» que aparece al terminar.
        if (!n.read_at) markNotificationRead(n.id, { quitar: false });
        setDecidiendoId(n.id);
        const req = await traerSolicitud(n);
        if (req && !yaResuelta(n, req)) {
            cerrarLoQueEsteAbierto();
            setRechazo({ req, accion: null });
        }
        setDecidiendoId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [decidiendoId, markNotificationRead, cerrarLoQueEsteAbierto]);

    /* El ticket que no salió (`IMPRESION_VENCIDA`): se vuelve a mandar desde el
       aviso. La base lo deja salir UNA vez por ticket; acá sólo se recuerda
       cuáles ya se mandaron para que el botón lo diga en vez de ofrecerlo. */
    const [reimpresos, setReimpresos] = useState(() => new Set());
    const [reimprimiendoId, setReimprimiendoId] = useState(null);
    const reimprimible = useCallback((n) => n?.type === 'IMPRESION_VENCIDA'
        && Number.isFinite(Number(n?.metadata?.impresion_id)), []);
    const onReimprimir = useCallback(async (n) => {
        if (reimprimiendoId || !reimprimible(n)) return;
        if (!n.read_at) markNotificationRead(n.id, { quitar: false });
        setReimprimiendoId(n.id);
        const { error } = await reimprimirImpresion(Number(n.metadata.impresion_id));
        setReimprimiendoId(null);
        if (error) {
            useToastStore.getState().showToast('No se pudo reimprimir',
                mensajeAmigable(error, 'No se pudo volver a mandar el ticket.'), 'error');
            return;
        }
        setReimpresos(prev => new Set(prev).add(n.id));
        useToastStore.getState().showToast('Se mandó otra vez',
            'Sale en la caja en unos segundos.', 'success');
    }, [reimprimiendoId, reimprimible, markNotificationRead]);

    const acciones = useMemo(() => ({
        puedeDecidir, trasladoPorResolver, corteDe,
        decidiendoId, decidiendo, corteOcupado,
        onAprobar, onRechazar, onResolverTraslado, onConfirmarCorte, onDescartarCorte,
        reimprimible, reimpresos, reimprimiendoId, onReimprimir,
    }), [puedeDecidir, trasladoPorResolver, corteDe, decidiendoId, decidiendo, corteOcupado,
        onAprobar, onRechazar, onResolverTraslado, onConfirmarCorte, onDescartarCorte,
        reimprimible, reimpresos, reimprimiendoId, onReimprimir]);

    /* Los diálogos van FUERA de la lista, y no es un detalle de estilo: el de
       rechazo cierra el panel al abrirse, y montado dentro de él se desmontaría
       con él — el modal que lee el estado que lo abre se vacía al cerrarlo. */
    const dialogos = (
        <>
            {rechazo && (
                <Suspense fallback={null}>
                    <ModalSolicitud
                        key={rechazo.req.id}
                        req={rechazo.req}
                        canApprove
                        employeesById={empleadosPorId}
                        accionInicial={rechazo.accion}
                        ocupado={decidiendo}
                        onCerrar={() => !decidiendo && setRechazo(null)}
                        onDecidir={decidir}
                        /* El traslado lo aplica una Edge Function y su aviso tiene
                           fila propia: el disparador de la base lo marca resuelto,
                           pero eso llega por realtime y el panel todavía ofrecería
                           el botón. Se apaga acá. */
                        onResuelto={(estado) => marcarAvisoResuelto(rechazo.req.id, estado)}
                    />
                </Suspense>
            )}

            {/* Se queda montado con `corte` en nulo —igual que en el módulo y en
                el Inicio—: es lo que le deja hacer su salida en vez de
                desaparecer de golpe. */}
            {montarDetalleCorte && (
                <Suspense fallback={null}>
                    <CorteDetalleModal
                        corte={corteAbierto?.corte ?? null}
                        nombreSala={nombreSala}
                        modoInicial={corteAbierto?.modo ?? null}
                        origen={origen}
                        onClose={() => setCorteAbierto(null)}
                        onResuelto={recargarCortes}
                    />
                </Suspense>
            )}

            {/* La entrega de la caja al confirmar — ver `useResolverCorte`. */}
            {dialogoDeEntrega}
        </>
    );

    return { acciones, dialogos, empleadosPorId, recargarCortes };
}

export default useAccionesDeAviso;
