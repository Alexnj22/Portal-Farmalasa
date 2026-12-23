import { describe, expect, it } from 'vitest';
import { buscarEstante, estanteParaGuardar, estantesDeLaZona, estantesPorZona, etiquetaDeEstante, faltaEnEstante, imprimirEtiquetas, nombreSiguiente, numeroDeEstante, porImprimir, anotarImpresos } from '@nucleo/utils/estantes';
import { limpiarValorDeBarras } from '@nucleo/utils/ticketPuro';
import { seccionesParaElPrograma } from '@nucleo/utils/ticketPrint';
import { armarCaptura, yaContado } from '@nucleo/utils/capturaPorZonas';

const zonas = [{ id: 1, nombre: 'Vitrina' }, { id: 2, nombre: 'Bodega' }];
const estantes = [{ id: 4, codigo: 'EST-4', zona: 'vitrina ', nombre: 'E1' }, { id: 5, codigo: 'EST-5', zona: 'Bodega', nombre: 'E1' }, { id: 6, codigo: 'EST-6', zona: 'Pasillo', nombre: 'P1' }];

describe('estantes', () => {
  it('lo que imprime la caja es lo que se reconoce al leer', () => {
    expect(numeroDeEstante(limpiarValorDeBarras(etiquetaDeEstante(estantes[0]).codigos[0].valor))).toBe(4);
    expect(['EST-4', 'est4', "EST'4", ' EST-4 '].map(numeroDeEstante)).toEqual([4, 4, 4, 4]);
    expect(['7401000', 'ESTOMAGO 4', 'EST-', 'EST-4B', '', null].map(numeroDeEstante)).toEqual([null, null, null, null, null, null]);
  });
  it('un estante de otra zona del conteo no se usa aquí', () => {
    expect(buscarEstante(4, estantes, zonas[0], zonas).estante.id).toBe(4);
    expect(buscarEstante(5, estantes, zonas[0], zonas).error).toBe('Ese estante es de Bodega. Estás contando Vitrina.');
    expect(buscarEstante(99, estantes, zonas[0], zonas).error).toMatch(/no es de esta sucursal/);
    expect(estantesDeLaZona(estantes, zonas[0], zonas).map((e) => e.id)).toEqual([4, 6]);
  });
  it('avisa el repetido, también el que no se usa', () => {
    expect(faltaEnEstante({ zona: 'Vitrina', nombre: ' e1' }, estantes)).toMatchObject({ campo: 'nombre' });
    expect(faltaEnEstante({ zona: 'Vitrina', nombre: 'E1' }, estantes, 4)).toBe(null);
    expect(faltaEnEstante({ zona: 'Vitrina', nombre: 'e1' }, [{ ...estantes[0], activa: false }]).texto).toMatch(/Actívalo/);
    expect(faltaEnEstante({ zona: ' ', nombre: 'E1' }).campo).toBe('zona');
  });
  it('guardar conserva el orden y si se usa', () => {
    expect(estanteParaGuardar({ id: 4, zona: 'V', nombre: 'E1', orden: 3, activa: false, productos: 9 }, { nombre: ' E2 ' })).toEqual({ id: 4, zona: 'V', nombre: 'E2', orden: 3, activa: false });
    expect([nombreSiguiente('Estante 9'), nombreSiguiente('E09'), nombreSiguiente('Mostrador')]).toEqual(['Estante 10', 'E10', '']);
    expect(estantesPorZona([...estantes, { id: 7, zona: 'Vitrina', nombre: 'E2' }]).map((z) => z.estantes.length)).toEqual([2, 1, 1]);
  });
  it('las etiquetas paran en la primera que falla', async () => {
    let n = 0;
    const r = await imprimirEtiquetas(estantes, 'Salud 1', async () => ((n += 1) === 2 ? { ok: false, detalle: 'Sin caja' } : { ok: true }));
    expect(r).toEqual({ enviadas: 1, ids: [4], faltan: 2, error: 'Sin caja' });
    expect(porImprimir(estantes, r.ids).map((e) => e.id)).toEqual([5, 6]);
    expect(porImprimir(estantes, [4, 5, 6])).toHaveLength(3);
    const muchos = Array.from({ length: 35 }, (_, i) => ({ id: i, codigo: `EST-${i}`, zona: 'V', nombre: `E${i}` }));
    expect(await imprimirEtiquetas(muchos, '', async () => ({ ok: true }))).toMatchObject({ enviadas: 30, faltan: 5, error: null });
    const s = seccionesParaElPrograma(etiquetaDeEstante(estantes[0], 'Salud 1'));
    expect(s.cuerpo).toContain('E1');
    expect(s.cuerpo).toContain('EST4');
    expect(s.pie).toContain('Salud 1');
  });
  it('lo contado lleva su estante, y corregir no lo cambia', () => {
    const f = { presentacion: 'CAJA', cantidad: '3', precio: '' };
    const base = { producto: { id: 5, nombre: 'X' }, zona: zonas[0], simple: true };
    const linea = armarCaptura(f, { ...base, estante: estantes[0] });
    expect(linea.ubicacion_id).toBe(4);
    expect(armarCaptura(f, { ...base, estante: estantes[0], corregir: { id: 'a', ubicacion_id: 6 } }).ubicacion_id).toBe(6);
    expect(yaContado([linea], armarCaptura(f, { ...base, estante: estantes[2] }))).toHaveLength(0);
    expect(yaContado([linea], armarCaptura(f, base))).toHaveLength(1);
  });
});

it('las etiquetas avanzan por tandas, también en la segunda vuelta', async () => {
  const zona = Array.from({ length: 31 }, (_, i) => ({ id: i, codigo: `EST-${i}`, zona: 'V', nombre: `E${i}` }));
  let impresos = [];
  const tocar = async () => {
    const lista = porImprimir(zona, impresos);
    const { ids } = await imprimirEtiquetas(lista, '', async () => ({ ok: true }));
    impresos = anotarImpresos(impresos, lista, ids);
    return [lista.length, ids[0], ids.length];
  };
  expect(await tocar()).toEqual([31, 0, 30]);
  expect(await tocar()).toEqual([1, 30, 1]);
  expect(await tocar()).toEqual([31, 0, 30]);
  expect(await tocar()).toEqual([1, 30, 1]);
  // Reimprimir una suelta no cambia lo que falta.
  expect(porImprimir(zona, anotarImpresos([0, 1], [zona[0]], [0]))).toHaveLength(29);
});
