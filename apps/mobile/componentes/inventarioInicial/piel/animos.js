// Los ánimos del dibujo nuevo, sólo para este módulo: los de `src/utils/saly.js`
// siguen siendo los cuatro que conocen las demás pantallas.
// Los ocho ánimos de Saly (usuario, 2026-11-22: M4 · Marca confirmada).
export const ANIMOS_DE_SALY = {
    alegria:      { label: 'alegría',      frase: 'siente alegría' },
    atencion:     { label: 'atención',     frase: 'presta atención' },
    alerta:       { label: 'alerta',       frase: 'te avisa algo' },
    preocupacion: { label: 'preocupación', frase: 'siente preocupación' },
    pensando:     { label: 'pensando',     frase: 'está pensando' },
    celebracion:  { label: 'celebración',  frase: 'celebra contigo' },
    sorpresa:     { label: 'sorpresa',     frase: 'siente sorpresa' },
    tristeza:     { label: 'tristeza',     frase: 'siente tristeza' },
};

/**
 * EL lugar donde un estado de la pantalla se vuelve un ánimo. Quien usa a
 * Saly dice qué PASA (`bien`, `aviso`, `cargando`…), nunca qué cara poner:
 * así la cara cuenta siempre lo mismo que los números, en todo el portal.
 *
 *   bien · vacio      → alegria       (todo en orden, nada pendiente)
 *   logro             → celebracion   (una meta, un cierre perfecto)
 *   aviso             → alerta        (algo para mirar ya)
 *   problema · error  → preocupacion  (un faltante, algo que falló)
 *   cargando          → pensando
 *   nuevo             → sorpresa
 *   perdida           → tristeza
 *   lo demás          → atencion
 */
export function animoSegunEstado(estado) {
    switch (estado) {
        case 'bien':
        case 'vacio': return 'alegria';
        case 'logro': return 'celebracion';
        case 'aviso': return 'alerta';
        case 'problema':
        case 'error': return 'preocupacion';
        case 'cargando': return 'pensando';
        case 'nuevo': return 'sorpresa';
        case 'perdida': return 'tristeza';
        default: return 'atencion';
    }
}

/** Lo que no es uno de los ocho, es atención. */
export const animoValido = (animo) => (ANIMOS_DE_SALY[animo] ? animo : 'atencion');

export const TAMANOS_SALY = [32, 48, 72, 96];
