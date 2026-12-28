import { Users } from 'lucide-react';
import { leerVendedoresHistoricos } from '@nucleo/data/historico';
import { vendedoresDelHistorico } from '@nucleo/utils/historico';
import { fechaNumerica, hoySV } from '@nucleo/utils/fecha';
import { useLectura } from '@nucleo/hooks/useLectura';
import LecturaFallida from '../../components/common/LecturaFallida';
import Notice from '../../components/common/Notice';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';

const DESDE_EL_PRINCIPIO = '2000-01-01';
const COLS = [{ key: 'nombre', label: 'Vendedor' }, { key: 'primera', label: 'Primera venta' }, { key: 'ultima', label: 'Última venta' }];

/** Quiénes vendieron en el histórico de sólo consulta. No son fichas de empleados. */
export default function VendedoresHistoricos({ historico, busqueda }) {
    const lectura = useLectura(() => leerVendedoresHistoricos(historico.id, DESDE_EL_PRINCIPIO, hoySV()), [historico.id]);
    const { data, error, cargando } = lectura;
    const lista = vendedoresDelHistorico(data, busqueda);
    return (
        <div className="space-y-4">
            <Notice variant="info">Histórico de sólo consulta: los nombres con que vendieron. No son fichas de empleados.</Notice>
            {error && !cargando && <LecturaFallida lectura={lectura}>No se pudo cargar la lista de vendedores.</LecturaFallida>}
            <DataTable columns={COLS} loading={cargando} error={error} movil={{ identidad: 'nombre' }}
                empty={{ icon: Users, message: busqueda ? 'Nadie con ese nombre' : 'Sin vendedores' }}>
                {lista.map((v, i) => (
                    <DataRow key={v.id} index={i}>
                        <DataCell><span className="font-semibold text-content">{v.nombre}</span></DataCell>
                        <DataCell><span className="tabular-nums text-content-2">{fechaNumerica(v.primera)}</span></DataCell>
                        <DataCell><span className="tabular-nums text-content-2">{fechaNumerica(v.ultima)}</span></DataCell>
                    </DataRow>
                ))}
            </DataTable>
        </div>
    );
}
