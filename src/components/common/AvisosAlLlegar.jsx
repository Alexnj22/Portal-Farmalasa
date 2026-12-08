import React, { useEffect, useState } from 'react';
import { Flame, Megaphone } from 'lucide-react';
import ModalShell from './ModalShell';
import Button from './Button';
import Badge from './Badge';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { avisosParaConfirmar, destinoDelComunicado, imagenDelComunicado } from '@nucleo/utils/misComunicados';
import { fechaTexto } from '@nucleo/utils/fecha';
import { useToastStore } from '@nucleo/store/toastStore';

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
    const marcar = useStaffStore((s) => s.markAnnouncementAsRead);
    const [lista, setLista] = useState(null);
    const [i, setI] = useState(0);
    const [ocupado, setOcupado] = useState(false);
    // Los que ya pasaron por la pantalla en esta sesión (aunque la marca haya
    // fallado): no se repiten hasta la próxima vez que entre.
    const [vistos] = useState(() => new Set());

    useEffect(() => {
        if (lista || !user?.id || !roles?.length) return undefined;
        const pendientes = avisosParaConfirmar(comunicados, user, roles).filter((a) => !vistos.has(a.id));
        if (!pendientes.length) return undefined;
        // La lista se fija al abrir: al marcar uno, el store lo saca y el índice se correría.
        const t = setTimeout(() => { setLista(pendientes); setI(0); }, 600);
        return () => clearTimeout(t);
    }, [comunicados, roles, user, lista, vistos]);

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

    const urgente = a.priority === 'URGENT';
    const imagen = imagenDelComunicado(a);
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
            <div data-surface="modal" data-tono={urgente ? 'danger' : undefined} className="flex flex-col max-h-[90dvh]">
                <div className="px-7 pt-7 pb-4 flex flex-col gap-1">
                    <p className="text-caption font-black uppercase tracking-widest text-content-3">
                        {lista.length === 1 ? 'Tienes un aviso' : `Tienes ${lista.length} avisos · ${i + 1} de ${lista.length}`}
                    </p>
                    <div className="flex flex-wrap items-center gap-2 mt-2">
                        {urgente
                            ? <Badge variant="danger" tone="solid" icon={Flame}>Urgente</Badge>
                            : <Badge variant="info" icon={Megaphone}>Aviso</Badge>}
                        <Badge variant="chart-4">{destinoDelComunicado(a)}</Badge>
                        {a.date && <span className="text-label text-content-3">{fechaTexto(a.date, { day: '2-digit', month: 'short', year: 'numeric' })}</span>}
                    </div>
                    <h3 className="text-title font-black leading-tight tracking-tight text-content mt-3">{a.title}</h3>
                </div>
                <div className="px-7 overflow-y-auto flex flex-col gap-4">
                    {imagen && <img src={imagen} alt={a.title} className="w-full max-h-72 object-contain rounded-2xl" />}
                    <p className="text-body leading-relaxed text-content-2 whitespace-pre-wrap">{a.message}</p>
                </div>
                <div className="px-7 pt-5 pb-7">
                    <Button onClick={entendido} disabled={ocupado} className="w-full">
                        {i + 1 < lista.length ? 'Entendido · siguiente' : 'Entendido'}
                    </Button>
                </div>
            </div>
        </ModalShell>
    );
}
