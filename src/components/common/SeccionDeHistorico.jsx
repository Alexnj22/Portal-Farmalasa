import FilterBar from './FilterBar';

/** El selector que suma los históricos de sólo consulta. Sólo sale si la base da alguno. */
export default function SeccionDeHistorico({ valor, onChange, opciones, placeholder }) {
    return (
        <FilterBar.Section active={!!valor} onClear={() => onChange('')} label="sucursal">
            <FilterBar.Sucursal ancho="200px" value={valor} onChange={onChange} options={opciones} placeholder={placeholder} />
        </FilterBar.Section>
    );
}
