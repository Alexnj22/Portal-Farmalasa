import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// La caja de búsqueda es del sistema y conserva lo escrito al pasar de la
// pantalla al histórico. Si cada uno guarda su texto, la caja dice una cosa y la
// lista otra: el texto vive en la pantalla y los dos lo reciben.
const leer = (p) => readFileSync(`apps/mobile/${p}`, 'utf8');
const PANTALLAS = [
  ['app/ventas.js', 'componentes/ventas/Historico.js'],
  ['app/compras.js', 'componentes/compras/Historico.js'],
  ['app/minmax-sala.js', 'componentes/minmax/Historico.js'],
  ['app/personal.js', 'componentes/personas/VendedoresHistoricos.js'],
];

describe('la búsqueda escrita sigue al cambiar entre la pantalla y el histórico', () => {
  it.each(PANTALLAS)('%s', (pantalla, historico) => {
    expect(leer(pantalla).match(/\[texto, setTexto\] = useState/g)).toHaveLength(1);
    const h = leer(historico);
    expect(h).not.toMatch(/\[texto, setTexto\] = useState/);
    expect(h).toMatch(/export default function \w+\(\{[^}]*\btexto, setTexto\b[^}]*\}\)/);
  });
});
