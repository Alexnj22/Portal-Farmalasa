import { describe, it, expect } from 'vitest';
import { bloquesDe, textoDe, textoPlanoDe, problemaDe, tipoDeDocumento, comoSeLee } from '@nucleo/utils/contenidoDeAviso';
import { filasDeCsv, hojaRecortada, columnaDe, bloqueDeParrafo, bloquesDeParrafos, TOPES_DE_VISTA } from '@nucleo/utils/vistaDeDocumento';

const memo = { ruta: '7/a.docx', nombre: 'Memo 12.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', tamano: 2048, clase: 'memorando', vista: '7/b.json' };

describe('aviso con documento', () => {
    it('[documento N] va donde está, con sólo las claves de la base', () => {
        const b = bloquesDe('Hola\n\n[documento 1]\n\nChao', [], [{ ...memo, extra: 'x' }]);
        expect(b.map((x) => x.tipo)).toEqual(['parrafo', 'documento', 'parrafo']);
        expect(Object.keys(b[1]).sort()).toEqual(['clase', 'mime', 'nombre', 'ruta', 'tamano', 'tipo', 'vista']);
    });
    it('ida y vuelta por el editor', () => {
        const b = bloquesDe('[documento 1]', [], [memo]);
        const { texto, documentos } = textoDe(b);
        expect(texto).toBe('[documento 1]');
        expect(bloquesDe(texto, [], documentos)).toEqual(b);
    });
    it('texto plano y tope', () => {
        expect(textoPlanoDe(bloquesDe('[documento 1]', [], [memo]))).toBe('[Memorándum: Memo 12.docx]');
        const seis = Array.from({ length: 6 }, (_, i) => ({ ...memo, ruta: `7/${i}.docx` }));
        expect(problemaDe(bloquesDe(seis.map((_, i) => `[documento ${i + 1}]`).join('\n'), [], seis))).toMatch(/5 documentos/);
    });
    it('tipo por extensión y cómo se lee', () => {
        expect(tipoDeDocumento('A.PDF').lee).toBe('pdf');
        expect(tipoDeDocumento('foto.png')).toBeNull();
        expect(comoSeLee(memo)).toBe('vista');
        expect(comoSeLee({ ...memo, vista: undefined })).toBe('descargar');
        expect(comoSeLee({ mime: 'application/msword' })).toBe('descargar');
    });
});

describe('vista de documento', () => {
    it('CSV con comillas y punto y coma', () => {
        expect(filasDeCsv('a;b\n"x;1";"di ""hola"""\n')).toEqual([['a', 'b'], ['x;1', 'di "hola"']]);
    });
    it('hoja: recorta vacíos y avisa el tope', () => {
        expect(hojaRecortada('H', [['a', '', ''], ['', '', ''], [1.5, 2, '']])).toEqual({ nombre: 'H', filas: [['a', ''], ['', ''], ['1.5', '2']] });
        const muchas = Array.from({ length: TOPES_DE_VISTA.filas + 3 }, (_, i) => [i]);
        expect(hojaRecortada('H', muchas).recortada).toBe(TOPES_DE_VISTA.filas + 3);
    });
    it('columna de una referencia', () => { expect(columnaDe('A1')).toBe(0); expect(columnaDe('AB12')).toBe(27); });
    it('párrafos de Word: títulos, listas y negritas', () => {
        const ps = [
            bloqueDeParrafo({ partes: [{ texto: 'MEMORÁNDUM' }], estilo: 'Heading1' }),
            bloqueDeParrafo({ partes: [{ texto: 'Para: ', negrita: true }, { texto: 'todos' }] }),
            bloqueDeParrafo({ partes: [{ texto: 'uno' }], enLista: true }),
            bloqueDeParrafo({ partes: [{ texto: 'dos' }], enLista: true }),
            bloqueDeParrafo({ partes: [{ texto: '  ' }] }),
        ];
        expect(bloquesDeParrafos(ps)).toEqual([
            { tipo: 'titulo', partes: [{ texto: 'MEMORÁNDUM' }] },
            { tipo: 'parrafo', partes: [{ texto: 'Para: ', negrita: true }, { texto: 'todos' }] },
            { tipo: 'lista', items: [[{ texto: 'uno' }], [{ texto: 'dos' }]] },
        ]);
    });
});
