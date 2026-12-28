import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { FileText } from 'lucide-react';
import GlassViewLayout from '../components/GlassViewLayout';
import { DataTable, DataRow, DataCell } from '../components/common/DataTable';
import { listarReportesPrivados, tituloDeReporte } from '@nucleo/data/reportesPrivados';

/** Los reportes de administración. Cuáles salen lo decide la base; tocar uno lo abre. */
export default function ReportesPrivadosView() {
    const navigate = useNavigate();
    const [lectura, setLectura] = useState({ data: null, error: null });

    useEffect(() => {
        let vivo = true;
        listarReportesPrivados()
            .catch((error) => ({ data: null, error }))
            .then((r) => { if (vivo) setLectura(r); });
        return () => { vivo = false; };
    }, []);

    return (
        <GlassViewLayout icon={FileText} title="Reportes de administración">
            <div className="p-4 md:p-6">
                <DataTable
                    columns={[{ key: 'reporte', label: 'Reporte' }]}
                    movil={{ usarAccionDeFila: true, identidad: 'reporte' }}
                    loading={!lectura.data}
                    error={lectura.error}
                    empty={{ icon: FileText, message: 'Sin reportes' }}
                >
                    {(lectura.data || []).map((r, i) => (
                        <DataRow key={r.clave} index={i} onClick={() => navigate(`/reporte/${r.clave}`)}>
                            <DataCell>
                                <span className="text-body-sm font-black text-content">{tituloDeReporte(r)}</span>
                            </DataCell>
                        </DataRow>
                    ))}
                </DataTable>
            </div>
        </GlassViewLayout>
    );
}
