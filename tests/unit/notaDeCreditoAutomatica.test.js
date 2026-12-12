import { describe, expect, it } from 'vitest';
import { estadoDeNota, numeroDeNota, pendienteDeNota, sugeridosDeNota, unidadesTexto, revisionDeNota, opcionesDeRenglon, avisoDeSalida, deDondeSale } from '@nucleo/utils/cargaDeCompra';

// Las frases de la nota de crédito automática (2026-12-10), las mismas en el
// portal y en la app. El caso es la 5058 de Cofarsal.
describe('nota de crédito automática', () => {
    it('el número corto de la nota', () => {
        expect(numeroDeNota('DTE-05-M001P001-000000000005058')).toBe('5058');
    });
    it('parcial hasta que estén todos', () => {
        expect(estadoDeNota({ estado: 'procesada', resueltos: 10, total: 13 })).toBe('Parcial: 10 de 13 productos resueltos');
        expect(estadoDeNota({ estado: 'procesada', resueltos: 13, total: 13 })).toBe('Completa · 13 de 13');
        expect(estadoDeNota({ estado: 'saliendo', resueltos: 3, total: 13 })).toBe('Saliendo…');
        expect(estadoDeNota({ estado: 'fallida', resueltos: 0, total: 0 })).toBe('No se pudo procesar');
    });
    it('qué le falta a un producto pendiente', () => {
        expect(pendienteDeNota({ motivo: 'El lote no coincide.' })).toBe('El lote no coincide.');
        expect(pendienteDeNota({ erroneo_id: 30, erroneo_estado: 'con_nota' })).toBe('Ligado a la nota: falta darle salida.');
        expect(pendienteDeNota({ erroneo_id: 30, erroneo_estado: 'sin_verificar' })).toBe('Falta comprobar si salió.');
        expect(pendienteDeNota({ erroneo_id: 30, erroneo_estado: 'por_mover' })).toBe('Ligado a la nota: falta pasarlo a vencidos.');
    });
    it('los sugeridos salen de los candidatos (Sterimar con el lote cruzado)', () => {
        const r = { sugeridos: [33], candidatos: [{ id: 33, lote: 'FE6239', unidades: 3 }, { id: 99, lote: 'X', unidades: 1 }] };
        expect(sugeridosDeNota(r).map((c) => c.id)).toEqual([33]);
        expect(sugeridosDeNota({})).toEqual([]);
    });
    it('unidades en singular y plural', () => {
        expect(unidadesTexto(1)).toBe('1 unidad');
        expect(unidadesTexto(100)).toBe('100 unidades');
    });
});

describe('revisionDeNota', () => {
    const cand = (id, lote, unidades, extra = {}) => ({ id, lote, unidades, factor: 10, factura: 'DTE-03-M001P001-000000000023266', estado: 'en_vencidos', ...extra });
    const renglones = [
        { item: 1, como: 'auto', erroneo_id: 27, cant: 3, lote: 'A1', monto: 10, descripcion: 'Lactulax', candidatos: [cand(27, 'A1', 30)] },
        { item: 11, como: 'sugerido', sugeridos: [33], cant: 2, lote: 'X9', monto: 5.5, descripcion: 'Sterimar', candidatos: [cand(33, 'X8', 20), cand(40, 'Z1', 50)] },
        { item: 9, como: 'vencidos', cant: 1, unidades: 12, lote: 'D1', monto: 4, compra_numero: 'DTE-03-M001P001-000000000023266', descripcion: 'Dextrosa', candidatos: [] },
        { item: 13, como: 'en_bodega', cant: 1, unidades: 6, lote: 'Q', monto: 0.5, descripcion: 'Otro', candidatos: [] },
    ];

    it('lo exacto cuadra y lo demás pide que se elija', () => {
        const v = revisionDeNota(renglones);
        expect(v.filas.map((f) => f.estado)).toEqual(['cuadra', 'elige', 'elige', 'elige']);
        expect(v.listos).toBe(1);
        expect(v.puedeProcesar).toBe(false);
        expect(v.suma).toBe(20);
        expect(v.unidadesQueSalen).toBe(30);
        expect(v.filas[0].cruce).toBe('Factura 23266 · lote A1 · 30 unidades');
    });

    it('sólo ofrece lo sugerido, desde vencidos cuando está ahí, y siempre faltante', () => {
        const v = revisionDeNota(renglones);
        expect(v.filas[1].opciones.map((o) => o.clave)).toEqual(['e:33', 'faltante']);
        expect(v.filas[2].opciones.map((o) => o.clave)).toEqual(['vencidos', 'faltante']);
        expect(v.filas[3].opciones.map((o) => o.clave)).toEqual(['faltante']);
    });

    it('con todo definido se puede procesar y manda las decisiones', () => {
        const v = revisionDeNota(renglones, { 11: 'e:33', 9: 'vencidos', 13: 'faltante' });
        expect(v.puedeProcesar).toBe(true);
        expect(v.unidadesQueSalen).toBe(30 + 20 + 12);
        expect(v.decisiones).toEqual([
            { item: 11, accion: 'erroneo', erroneo_id: 33 },
            { item: 9, accion: 'vencidos', erroneo_id: null },
            { item: 13, accion: 'faltante', erroneo_id: null },
        ]);
    });

    it('una nota ya procesada muestra lo que salió y lo que espera', () => {
        const v = revisionDeNota([
            { ...renglones[0], erroneo_estado: 'salio', resuelto: true },
            { ...renglones[1], como: 'manual', erroneo_id: 33, erroneo_estado: 'con_nota' },
            { ...renglones[3], como: 'faltante', resuelto: true },
        ]);
        expect(v.filas.map((f) => f.estado)).toEqual(['salio', 'espera', 'faltante']);
        expect(v.puedeProcesar).toBe(true);
        expect(v.decisiones).toEqual([]);
    });
});

describe('nota de un producto que sigue en Bodega (6821)', () => {
    const r = [{ item: 1, como: 'en_bodega', cant: 1, unidades: 1, lote: '250526BR1213', monto: 3.1, descripcion: 'HILO DENTAL COLGATE TOTAL 25 MT', candidatos: [] }];
    it('no lo llama faltante y compara sin IVA', () => {
        const v = revisionDeNota(r);
        expect(v.filas[0].opciones.map((o) => o.texto)).toEqual(['Ya salió o no sale: sólo registrar la nota']);
        expect(v.cuadra({ monto_total: 3.5, total_iva: 0.4 })).toBe(true);
        expect(v.cuadra({ monto_total: 3.5, total_iva: 0 })).toBe(false);
    });
});

describe('lo que Bodega ya le entregó al proveedor (2026-12-11)', () => {
    const entrega = { id: 7, lote: 'L1', unidades: 12, entregado_at: '2026-10-12T15:00:00Z', descripcion: 'X' };
    it('ya entregado: no saca nada y cuenta como listo', () => {
        const v = revisionDeNota([{ item: 1, como: 'entregado', entrega_id: 7, entregas: [entrega], cant: 1, unidades: 12, monto: 5 }]);
        expect(v.filas[0].estado).toBe('entregado');
        expect(v.filas[0].cruce).toBe('Se entregó el 12/10 · 12 unidades');
        expect(v.unidadesQueSalen).toBe(0);
        expect(v.puedeProcesar).toBe(true);
    });
    it('sin cuadre exacto se elige la entrega, y elegirla tampoco saca nada', () => {
        const r = { item: 2, como: 'entrega_revisar', entregas: [entrega], candidatos: [], cant: 2, unidades: 24, monto: 10 };
        const sin = revisionDeNota([r]);
        expect(sin.filas[0].opciones[0]).toMatchObject({ clave: 'n:7', accion: 'entrega', erroneoId: 7, unidades: 0 });
        const con = revisionDeNota([r], { 2: 'n:7' });
        expect(con.decisiones).toEqual([{ item: 2, accion: 'entrega', erroneo_id: 7 }]);
        expect(con.unidadesQueSalen).toBe(0);
    });
});

describe('la percepción en el total de la nota', () => {
    const fila = (monto) => ({ item: 1, como: 'auto', monto });
    it('la nota 5080 de COFARSAL cuadra: los $14.60 son la percepción', () => {
        const v = revisionDeNota([fila(1456.83)]);
        const nota = { monto_total: 1660.82, total_iva: 189.39 };
        expect(v.cuadra(nota)).toBe(true);
        expect(v.percepcion(nota)).toBe(14.6);
    });
    it('sin percepción cuadra igual, y la percepción es 0', () => {
        const v = revisionDeNota([fila(19.23)]);
        expect(v.cuadra({ monto_total: 21.73, total_iva: 2.50 })).toBe(true);
        expect(v.percepcion({ monto_total: 21.73, total_iva: 2.50 })).toBe(0);
    });
    it('una diferencia que no es el 1% sigue sin cuadrar', () => {
        const v = revisionDeNota([fila(1456.83)]);
        expect(v.cuadra({ monto_total: 1700, total_iva: 189.39 })).toBe(false);
        expect(v.cuadra({ monto_total: 1640, total_iva: 189.39 })).toBe(false);
    });
    it('bajo $100 no hay percepción', () => {
        const v = revisionDeNota([fila(50)]);
        expect(v.cuadra({ monto_total: 57, total_iva: 6.5 })).toBe(false);
    });
});

describe('la nota saca lo que acredita', () => {
    const electrolit = {
        item: 2, como: 'revisar', cant: 2, lote: 'H25G419',
        candidatos: [{ id: 77, lote: '', estado: 'en_vencidos', factor: 1, factura: 'DTE-03-M001P001-000000000023309', unidades: 14,
            descripcion: 'PISA|ELECTROLIT PEDIATRICO SABOR UVA 500 ML*\\rLote: H25G419 Cant.: 14. Fecha Exp.: 01/08/2027' }],
    };
    it('con 14 en vencidos y 2 en la nota, la opción saca 2', () => {
        const [op] = opcionesDeRenglon(electrolit);
        expect(op.unidades).toBe(2);
        expect(op.texto).toBe('Sacar 2 de 14 · lote H25G419');
        expect(op.detalle).toContain('quedan 12 en vencidos');
        const v = revisionDeNota([electrolit], { 2: 'e:77' });
        expect(v.unidadesQueSalen).toBe(2);
    });
    it('ya partido, dice cuántas salen y cuántas quedan', () => {
        const v = revisionDeNota([{ ...electrolit, como: 'manual', erroneo_id: 99, partido_de: 77, quedan: 12 }]);
        expect(v.filas[0].unidades).toBe(2);
        expect(v.filas[0].cruce).toBe('Factura 23309 · lote H25G419 · 2 unidades de 14 · quedan 12 unidades en vencidos');
    });
    it('si cuadra exacto, la opción es la de siempre', () => {
        const [op] = opcionesDeRenglon({ ...electrolit, cant: 14 });
        expect(op.unidades).toBe(14);
        expect(op.texto).toBe('Sacar 14 unidades · lote H25G419');
    });
});

describe('lo que dice cada botón de la nota 5079', () => {
    const lactulax = (item) => ({ item, como: 'revisar', cant: 2, lote: '044226',
        candidatos: [{ id: 50, lote: '044226', estado: 'en_vencidos', factor: 1, factura: 'DTE-03-M001P001-000000000023267', unidades: 4 }] });
    it('dos productos contra las mismas 4: cada uno saca 2 y el segundo ve lo que queda', () => {
        const sola = revisionDeNota([lactulax(5), lactulax(6)]);
        expect(sola.filas[0].opciones[0].texto).toBe('Sacar 2 de 4 · lote 044226');
        const v = revisionDeNota([lactulax(5), lactulax(6)], { 5: 'e:50' });
        expect(v.filas[1].opciones[0].texto).toBe('Sacar 2 unidades · lote 044226');
        const ambos = revisionDeNota([lactulax(5), lactulax(6)], { 5: 'e:50', 6: 'e:50' });
        expect(ambos.unidadesQueSalen).toBe(4);
    });
    it('ya ligados, cada uno dice 2 y no las 4 del registro que comparten', () => {
        const v = revisionDeNota([{ ...lactulax(6), como: 'manual', erroneo_id: 50, erroneo_estado: 'salio' }]);
        expect(v.filas[0].unidades).toBe(2);
        expect(v.filas[0].cruce).toContain('2 unidades');
    });
    it('hay menos de lo que dice la nota: lo dice', () => {
        const [op, solo] = opcionesDeRenglon({ item: 7, como: 'revisar', cant: 3, lote: '6187',
            candidatos: [{ id: 60, lote: '6187', estado: 'en_vencidos', factor: 1, unidades: 2 }] });
        expect(op.texto).toBe('Sacar 3: 2 de vencidos y 1 del estante · lote 6187');
        expect(op.accion).toBe('erroneo_completar');
        expect(op.unidades).toBe(3);
        expect(solo.texto).toBe('Sacar sólo las 2 de vencidos (la nota dice 3) · lote 6187');
    });
    it('el aviso de espera dice qué hacer y sin la descripción cruda', () => {
        expect(avisoDeSalida('La compra no se pudo comprobar en el estante: pasarlo a vencidos a mano.'))
            .toBe('No consta en vencidos: sácalo del estante, o pásalo a vencidos y vuelve a abrir la nota.');
        expect(avisoDeSalida('GENOMMA LAB|NEXT X 10 TABLETAS*\\rLote: 25L097 Cant.: 2. Fecha Exp.: 01/11/2027 ya no tiene la presentación (1).'))
            .toBe('NEXT X 10 TABLETAS* ya no tiene la presentación (1).');
    });
});

describe('de dónde sale lo que falta', () => {
    const dextrodel = { item: 7, como: 'revisar', cant: 3, lote: '6187',
        candidatos: [{ id: 50, lote: '6187', estado: 'en_vencidos', factor: 1, unidades: 2 }] };
    const otik = { item: 1, como: 'auto', cant: 2, lote: '06673', erroneo_id: 80, erroneo_estado: 'con_nota',
        erroneo_en_vencidos: false, erroneo_del_estante: false,
        candidatos: [{ id: 80, lote: '06673', estado: 'por_mover', factor: 1, unidades: 2 }] };
    it('los 3 ya están en vencidos: salen 3 de vencidos y nada del estante', () => {
        const ex = { 50: { vencidos: 3, libre: 1, estante: 11 } };
        const v = revisionDeNota([dextrodel], { 7: 'c:50' }, ex);
        expect(v.filas[0].opciones[0].texto).toBe('Sacar 3 unidades · lote 6187');
        expect(v.filas[0].opciones[0].detalle).toBe('en vencidos ya hay 3');
        expect(deDondeSale(v)).toBe('3 unidades de Bodega de vencidos');
        expect(v.decisiones).toEqual([{ item: 7, accion: 'erroneo_completar', erroneo_id: 50, desde: 'vencidos' }]);
    });
    it('si el que falta sigue en el estante, lo dice y sale de ahí', () => {
        const v = revisionDeNota([dextrodel], { 7: 'c:50' }, { 50: { vencidos: 2, libre: 0, estante: 11 } });
        expect(v.filas[0].opciones[0].detalle).toBe('en el estante hay 11');
        expect(deDondeSale(v)).toBe('2 unidades de Bodega de vencidos y 1 del estante');
    });
    it('si no está en ningún lado, no ofrece sacar 3', () => {
        const v = revisionDeNota([dextrodel], {}, { 50: { vencidos: 2, libre: 0, estante: 0 } });
        expect(v.filas[0].opciones.map((o) => o.accion)).toEqual(['erroneo', 'faltante']);
    });
    it('ligado y ya pasado a mano a vencidos: sale solo, y se puede quitar', () => {
        const ex = { 80: { vencidos: 4, libre: 4, estante: 13 } };
        const v = revisionDeNota([otik], {}, ex);
        expect(v.filas[0].estado).toBe('definido');
        expect(v.unidadesDelEstante).toBe(0);
        expect(v.decisiones).toEqual([{ item: 1, accion: 'ubicar', erroneo_id: 80, desde: 'vencidos' }]);
        expect(revisionDeNota([otik], { 1: null }, ex).filas[0].estado).toBe('espera');
    });
    it('ligado y en el estante: no sale sin que alguien lo elija', () => {
        const ex = { 80: { vencidos: 0, libre: 0, estante: 13 } };
        const sin = revisionDeNota([otik], {}, ex);
        expect(sin.filas[0].estado).toBe('espera');
        expect(sin.unidadesQueSalen).toBe(0);
        expect(deDondeSale(revisionDeNota([otik], { 1: 's:80' }, ex))).toBe('2 unidades del estante de Bodega');
    });
    it('ya en vencidos, o ya procesada: no ofrece nada', () => {
        expect(revisionDeNota([{ ...otik, erroneo_en_vencidos: true }], {}, { 80: { libre: 2, vencidos: 2, estante: 0 } }).filas[0].opciones).toEqual([]);
        expect(revisionDeNota([otik]).filas[0].opciones).toEqual([]);
    });
    it('salió una parte y falta la que completa: sigue pendiente y se puede terminar', () => {
        const r = { ...dextrodel, como: 'manual', erroneo_id: 50, erroneo_extra_id: 99, completa: 1,
            erroneo_estado: 'salio', extra_estado: 'con_nota', extra_en_vencidos: false, extra_del_estante: false };
        expect(revisionDeNota([r]).filas[0]).toMatchObject({ estado: 'espera', unidades: 3 });
        const v = revisionDeNota([r], { 7: 's:99' }, { 99: { vencidos: 0, libre: 0, estante: 11 } });
        expect(v.decisiones).toEqual([{ item: 7, accion: 'ubicar', erroneo_id: 99, desde: 'estante' }]);
        expect(v.unidadesQueSalen).toBe(1);
    });
    it('las que sobran ya volvieron al estante (Electrolit)', () => {
        const [op] = opcionesDeRenglon({ item: 2, como: 'revisar', cant: 2,
            candidatos: [{ id: 77, lote: 'H', estado: 'en_vencidos', factor: 1, unidades: 14 }] }, {}, { 77: { vencidos: 2, libre: 0, estante: 24, volvieron: 12 } });
        expect(op.detalle).toContain('las otras 12 ya volvieron al estante');
    });
});
