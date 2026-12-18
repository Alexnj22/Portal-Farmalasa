import React, { useEffect, useState } from 'react';
import ModalShell from './ModalShell';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { avisosParaConfirmar } from '@nucleo/utils/misComunicados';
import { useToastStore } from '@nucleo/store/toastStore';
import TarjetaDeAvisoFijo from './TarjetaDeAvisoFijo';

// ── Los avisos se confirman al llegar (2026-12-08) ───────────────────────────
//
// Pedido del usuario: «en el portal web se debe abrir en pantalla completa al
// llegar, sin poder cerrar hasta darle leído». La app ya lo hacía al entrar
// (`apps/mobile/app/leer-avisos.js`); el portal sólo prendía la campana, y un
// aviso urgente podía pasar el día sin que nadie lo abriera.
//
// Sale al entrar y también cuando llega uno nuevo con la sesión abierta (el
// canal en vivo de avisos lo agrega al store). Uno por pantalla, urgentes
// primero. Sin Escape, sin clic afuera y sin ✕: se sale con «Entendido», que
// lo marca leído con la MISMA escritura de Mis avisos. Si la marca falla (sin
// señal) se avisa y se sigue: vuelve a salir la próxima vez, mejor que dejar a
// alguien encerrado sin poder trabajar.
export default function AvisosAlLlegar() {
    const { user } = useAuth();
    const comunicados = useStaffStore((s) => s.announcements);
    const roles = useStaffStore((s) => s.roles);
    // Se decide con lo que trajo el arranque, no con la copia guardada del día
    // anterior: un aviso que dejó de ser fijo (o se archivó) salía igual.
    const listo = useStaffStore((s) => s.bootStatus === 'ready');
    const marcar = useStaffStore((s) => s.markAnnouncementAsRead);
    const [lista, setLista] = useState(null);
    const [i, setI] = useState(0);
    const [ocupado, setOcupado] = useState(false);
    // Los que ya pasaron por la pantalla en esta sesión (aunque la marca haya
    // fallado): no se repiten hasta la próxima vez que entre.
    const [vistos] = useState(() => new Set());

    useEffect(() => {
        if (lista || !listo || !user?.id || !roles?.length) return undefined;
        const pendientes = avisosParaConfirmar(comunicados, user, roles).filter((a) => !vistos.has(a.id));
        if (!pendientes.length) return undefined;
        // La lista se fija al abrir: al marcar uno, el store lo saca y el índice se correría.
        const t = setTimeout(() => { setLista(pendientes); setI(0); }, 600);
        return () => clearTimeout(t);
    }, [comunicados, roles, user, lista, vistos, listo]);

    const a = lista?.[i];
    if (!a) return null;

    const entendido = async () => {
        setOcupado(true);
        let ok = false;
        try { ok = await marcar(a.id, user.id); } catch { ok = false; }
        setOcupado(false);
        vistos.add(a.id);
        if (!ok) {
            useToastStore.getState().showToast('No se pudo guardar',
                'Sin conexión: este aviso volverá a salir la próxima vez que entres.', 'warning', 8000);
        }
        if (i + 1 < lista.length) setI(i + 1);
        else { setLista(null); setI(0); }
    };

    const nada = () => {};

    return (
        <ModalShell
            hojaEnTactil={false}
            open
            onClose={nada}
            closeOnEsc={false}
            closeOnBackdrop={false}
            maxWidthClass="max-w-2xl"
            zClass="z-toast"
            ariaLabel={a.title}
        >
            <TarjetaDeAvisoFijo aviso={a} ocupado={ocupado} onEntendido={entendido}
                cuenta={lista.length === 1 ? 'Tienes un aviso' : `Tienes ${lista.length} avisos · ${i + 1} de ${lista.length}`}
                textoDelBoton={i + 1 < lista.length ? 'Entendido · siguiente' : 'Entendido'} />
        </ModalShell>
    );
}
