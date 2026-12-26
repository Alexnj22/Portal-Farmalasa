import React, { useState } from 'react';
import { Check, Trash2 } from 'lucide-react';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import Button from '../../components/common/Button';
import ConfirmModal from '../../components/common/ConfirmModal';
import Notice from '../../components/common/Notice';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { confirmarRepetido } from '@nucleo/data/conteoEnVivo';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { fechaHora12 } from '@nucleo/utils/hora';
import { formatQty } from '@nucleo/utils/formatNumber';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';

// Lo que contaron dos personas sin decir si era otro estante (pasa al contar sin
// internet). Quien dirige lo confirma o quita uno antes de cerrar. Gemela de
// `conteos/Repetidos` de la app. `tipo`: 'i' inventario
// inicial, 'n' los demás. `quitar(id)` anula una de las partes: `{ error }`.
export default function ContadoDosVeces({ tipo, id, repetidos, quitar, puede = true, onCambio }) {
    const personas = useStaffStore((s) => s.employees);
    const showToast = useToastStore((s) => s.showToast);
    const [ocupado, setOcupado] = useState(null);
    const [porQuitar, setPorQuitar] = useState(null);   // { id, texto }: es lo que contó otra persona, se pregunta
    const hacer = async (que, fn, bien) => {
        setOcupado(que);
        const r = await fn();
        setOcupado(null);
        if (r.error) { showToast('No se pudo guardar', r.error, 'error'); return; }
        showToast(bien, '', 'success');
        onCambio?.();
    };
    if (!repetidos.length) return null;
    return (
        <section data-surface="card" className="p-4 space-y-3" aria-label="Contado por varias personas">
            <TituloDeSeccion nivel="seccion">{`Contado por varias personas (${repetidos.length})`}</TituloDeSeccion>
            <Notice variant="warning">{puede ? 'Si son estantes distintos, confírmalo. Si es el mismo, quita los repetidos.' : 'Lo revisa quien dirige el conteo.'}</Notice>
            <ul>
                {repetidos.map((g) => (
                    <li key={g.clave} className="flex flex-wrap items-center gap-x-6 gap-y-2 py-3 border-t border-divider first:border-t-0">
                        <span className="min-w-0 flex-1 basis-56">
                            <span className="block text-body-sm font-semibold text-content">{g.producto}</span>
                            <span className="block text-caption text-content-3">{[g.presentacion, g.lote ? `Lote ${g.lote}` : null].filter(Boolean).join(' · ')}</span>
                        </span>
                        <ul className="space-y-1">
                            {g.partes.map((p) => {
                                const e = (personas ?? []).find((x) => x.id === p.quien);
                                const de = e ? shortEmployeeName(e) : p.nombre ? shortEmployeeName(p.nombre) : 'Otra persona';
                                return (
                                    <li key={p.id} className="flex items-center gap-2">
                                        <AvatarConEstado emp={e ?? { id: p.quien, name: p.nombre ?? '', photo: p.photo_url }} px={28} mostrarChip={false} pendientes={false} />
                                        <span className="w-44 min-w-0">
                                            <span className="block text-label text-content truncate">{de}</span>
                                            <span className="block text-caption text-content-3 truncate">{[p.zona, fechaHora12(p.cuando)].filter(Boolean).join(' · ')}</span>
                                        </span>
                                        <span className="w-14 text-right text-body font-semibold text-content tabular-nums">{formatQty(p.cantidad)}</span>
                                        {puede && <Button size="sm" variant="ghost" iconOnly icon={Trash2} aria-label={`Quitar lo de ${de}`} title="Quitar" loading={ocupado === p.id} disabled={!!ocupado}
                                            onClick={() => setPorQuitar({ id: p.id, texto: `${formatQty(p.cantidad)} de ${g.producto}, contado por ${de}.` })} />}
                                    </li>
                                );
                            })}
                        </ul>
                        {puede && <Button size="sm" variant="secondary" icon={Check} loading={ocupado === g.clave} disabled={!!ocupado} onClick={() => hacer(g.clave, () => confirmarRepetido(tipo, id, g.dudosas), 'Confirmado')}>Son estantes distintos</Button>}
                    </li>
                ))}
            </ul>
            <ConfirmModal isOpen={!!porQuitar} title="¿Quitarlo?" message={porQuitar?.texto} confirmText="Quitar" onClose={() => setPorQuitar(null)}
                onConfirm={() => { const { id: cual } = porQuitar; setPorQuitar(null); hacer(cual, () => quitar(cual), 'Quitado'); }} />
        </section>
    );
}
