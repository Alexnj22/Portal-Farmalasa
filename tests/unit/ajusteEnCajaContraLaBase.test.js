// Lo que contestaron de verdad las funciones de la base (entorno de pruebas,
// 2026-12-23) para cada producto, contra lo que ofrece la pantalla.
// producto|sentido|estado|líneas|reintentar revisado|reintentar sin revisar|cerrar|revertir
// Líneas: unidades, `h` hecho con lo movido (`?` = sin anotar), `i` no se sabe.
import { describe, expect, it } from 'vitest';
import { accionesDe } from '@nucleo/utils/ajusteEnCaja';

const NO = 'NO_SE_PUEDE_REINTENTAR|NO_SE_PUEDE_REINTENTAR';
const FOTOS = {
    'terminado con problemas': `2|AJUSTE|HECHO|1h1,-2h-2|${NO}|NADA_POR_APLICAR|si
4|AJUSTE|ERROR|3h3,-2|ok|ok|ok|si
63|AJUSTE|INCIERTO|4h4,-2i|ok|REVISA_ANTES_DE_REINTENTAR|ok|no
64|AJUSTE|ERROR|5,-2|ok|ok|ok|nada
73|AJUSTE|HECHO|7h?,-2h?|${NO}|NADA_POR_APLICAR|no
77|AJUSTE|DESCARTADO|9,-2|${NO}|NADA_POR_APLICAR|nada
66|AJUSTE|DESCARTADO|6h6,-2i|${NO}|NADA_POR_APLICAR|no`,
    'por autorizar': `2|AJUSTE|POR_AUTORIZAR|1,-2|${NO}|ok|nada
77|AJUSTE|POR_AUTORIZAR|9,-2|${NO}|ok|nada`,
    'en cola': `2|AJUSTE|PENDIENTE|1,-2|${NO}|ok|SE_ESTA_APLICANDO
77|AJUSTE|DESCARTADO|9,-2|${NO}|NADA_POR_APLICAR|SE_ESTA_APLICANDO`,
    'reversos en cola': `4|AJUSTE|ERROR|3h3,-2|YA_SE_REVIRTIO|YA_SE_REVIRTIO|ok|SE_ESTA_APLICANDO
4|REVERSO|PENDIENTE|-3|${NO}|ok|SE_ESTA_APLICANDO
63|AJUSTE|HECHO|4h4,-2h-2|${NO}|NADA_POR_APLICAR|SE_ESTA_APLICANDO
64|AJUSTE|ERROR|5,-2|ok|ok|ok|SE_ESTA_APLICANDO`,
    'reversos terminados': `2|AJUSTE|HECHO|1h1,-2h-2|${NO}|NADA_POR_APLICAR|nada
2|REVERSO|HECHO|-1h-1,2h2|${NO}|NADA_POR_APLICAR|nada
3|AJUSTE|HECHO|2h2,-2h-2|${NO}|NADA_POR_APLICAR|si
4|AJUSTE|ERROR|3h3,-2|YA_SE_REVIRTIO|YA_SE_REVIRTIO|ok|nada
4|REVERSO|ERROR|-3|ok|ok|ok|nada
66|AJUSTE|DESCARTADO|6h6,-2i|${NO}|NADA_POR_APLICAR|no`,
};
const linea = (s) => {
    const [, u, hecho, movido, duda] = s.match(/^(-?\d+)(h(\?|-?\d+))?(i)?$/);
    return { unidades: Number(u), ...(hecho && { hecho: true }), ...(movido && movido !== '?' && { movido: Number(movido) }), ...(duda && { incierto: true }) };
};
const leer = (foto) => foto.split('\n').map((f) => {
    const [pid, sentido, estado, lineas, rei, , cer, rev] = f.split('|');
    return { m: { erp_product_id: Number(pid), sentido, estado, is_vencidos: false, lineas: lineas.split(',').map(linea) }, base: { reintentar: rei === 'ok', cerrar: cer === 'ok', revertir: rev === 'si' } };
});

describe('la pantalla ofrece justo lo que la base acepta', () => {
    it.each(Object.entries(FOTOS))('%s', (_, foto) => {
        const filas = leer(foto); const movs = filas.map((x) => x.m);
        for (const { m, base } of filas) {
            const { reintentar, cerrar, revertir } = accionesDe(m, movs, []);
            expect({ producto: m.erp_product_id, sentido: m.sentido, reintentar, cerrar, revertir }).toEqual({ producto: m.erp_product_id, sentido: m.sentido, ...base });
        }
    });
});
