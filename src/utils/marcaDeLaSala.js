/**
 * El logo de una sucursal y el de la empresa.
 *
 * De qué marca es una sucursal y cómo se la nombra lo decide
 * `nombreDeFarmacia.js` (confirmado el 2026-12-29). El CARNÉ lleva la de la
 * sucursal de la persona (`marcaDelCarne`); los demás documentos, el logo de la
 * EMPRESA, `LOGO_DE_LA_EMPRESA`.
 */
import { EMPRESA } from '../constants/empresa';
import { marcaDeFarmacia, nombreDeFarmacia } from './nombreDeFarmacia';

/**
 * El logo de la EMPRESA — «Farmacias La Popular y La Salud».
 *
 * En el carné iba para todos (usuario, 2026-08-31). Desde el 2026-12-30 cada
 * carné lleva la farmacia de la persona —*«cada uno con su nombre»*— y éste
 * queda para quien no trabaja en una farmacia (`marcaDelCarne`).
 *
 * ── Este archivo está APROBADO, y la vuelta que dio importa ────────────────
 *
 * Se armó a pedido del usuario juntando el icono aprobado con el nombre de la
 * empresa. Después llegó su regla —*«no se crean logos, ni se generan logos de
 * la nada»*— y se borró: yo lo había compuesto, así que caía de lleno.
 *
 * Y estaba mal borrarlo. Él lo había pedido y lo había visto: *«pero ese logo
 * sí te lo validé, yo te lo pedí»*. **Lo que hace aprobado a un logo es que la
 * empresa lo apruebe**, no que lo haya dibujado un diseñador — y la regla
 * existe para que nadie invente marca por su cuenta, no para tirar la que sí se
 * revisó.
 *
 * O sea que la regla se aplicó bien al procedimiento y mal al caso. Sigue
 * valiendo entera: lo que NO se puede es componer uno nuevo y usarlo sin que
 * nadie lo mire. Éste se miró.
 *
 * Lo único que arrastra y conviene saber: **la tipografía no es la de la
 * marca** —no vino con los archivos originales— así que es la más cercana
 * disponible. Si algún día llega la de verdad, se rehace y se reemplaza el
 * archivo; el código no cambia.
 *
 * ── La posición de «FARMACIAS» la eligió el usuario (2026-09-01) ───────────
 *
 * Hasta hoy iba alineada a la izquierda. Se la pasó **centrada sobre el
 * nombre**, moviendo los píxeles ya aprobados —el icono y «LA POPULAR Y LA
 * SALUD» no se tocaron— y de las dos formas de centrar eligió la ÓPTICA:
 *
 * | | corrimiento | centro de FARMACIAS |
 * |---|---:|---:|
 * | por tinta | +406 px | 928 |
 * | **óptico ← el que se usa** | **+378 px** | **900** |
 *
 * El nombre está centrado en 928. Centrar la caja de letras exacta deja la
 * palabra leyéndose corrida a la derecha, porque el tracking de ~56 px entre
 * letras también existe DESPUÉS de la S aunque no se vea; los 28 px de menos
 * son medio espacio de letra y es lo que la pone donde el ojo la espera.
 *
 * **Las tres posiciones están guardadas en `marca/`** —`-alineado-izquierda`,
 * `-centrado-tinta`, `-centrado-optico`— y no en `public/`, que se publica
 * entero. Cambiar de opción es copiar el archivo elegido sobre
 * `public/logo-farmacias.png`: **el código no cambia y este valor tampoco.**
 * Todo lo que muestra el logo de la empresa pasa por acá, así que el archivo es
 * el único lugar donde hay que tocarlo.
 */
export const LOGO_DE_LA_EMPRESA = '/logo-farmacias.png';

/**
 * La marca que lleva el carné de alguien, por la sucursal donde trabaja.
 *
 * `logo` es el archivo aprobado, o `null` si esa farmacia no tiene: entonces va
 * sólo su nombre. `nombre` es también lo que se escribe donde no cabe un logo o
 * cuando el archivo no cargó.
 *
 * @param {string} sala    `branches.name`
 * @param {string} [tipo]  `branches.type`: sólo FARMACIA lleva marca de farmacia
 * @returns {{ logo: string | null, nombre: string }}
 */
export function marcaDelCarne(sala, tipo = '') {
    if (!String(sala ?? '').trim() || (tipo && tipo !== 'FARMACIA')) return { logo: LOGO_DE_LA_EMPRESA, nombre: EMPRESA.razonSocial };
    const marca = marcaDeFarmacia(sala);
    if (marca === 'popular') return { logo: '/logo-la-popular.png', nombre: 'Farmacia La Popular' };
    if (marca === 'salud') return { logo: '/logo-la-salud.png', nombre: 'Farmacia La Salud' };
    return { logo: null, nombre: nombreDeFarmacia(sala) };
}

/**
 * El logo como data URL, **con sus medidas**.
 *
 * ── Por qué devuelve el tamaño y no sólo la imagen ─────────────────────────
 *
 * Porque quien lo dibuja tiene que respetar su proporción, y ésa cambia según
 * cuál sea. Los de sala son ~3.55:1 y el de la empresa entera es **7.34:1**:
 * con el alto y el ancho escritos a mano para uno, el otro sale aplastado — y
 * un logo aplastado no da error, se imprime igual.
 *
 * Midiéndolo del propio archivo, cambiar el logo por otro no lo deforma. Es la
 * otra mitad de la regla de no componer logos: tampoco se les cambia la forma.
 *
 * Devuelve `null` si no se pudo traer: el carné tiene que salir igual, con el
 * icono aprobado y el nombre de la empresa en texto. Un documento que no se
 * genera porque no cargó una imagen es peor que uno con menos marca.
 *
 * @returns {Promise<{dataUrl: string, ancho: number, alto: number} | null>}
 */
export async function logoComoDataUrl(ruta) {
    if (typeof document === 'undefined') return null;
    try {
        const r = await fetch(ruta);
        if (!r.ok) return null;
        const blob = await r.blob();
        const dataUrl = await new Promise((res, rej) => {
            const fr = new FileReader();
            fr.onload = () => res(fr.result);
            fr.onerror = rej;
            fr.readAsDataURL(blob);
        });
        const { ancho, alto } = await new Promise((res, rej) => {
            const im = new Image();
            im.onload = () => res({ ancho: im.naturalWidth, alto: im.naturalHeight });
            im.onerror = rej;
            im.src = dataUrl;
        });
        if (!ancho || !alto) return null;
        return { dataUrl, ancho, alto };
    } catch {
        return null;
    }
}

/**
 * Los cuatro cargos del ÁREA ADMINISTRATIVA, por id.
 *
 * `Gerente General` (2), `Administrador` (3), `Jefe/a de Talento Humano` (11) y
 * `Supervisor/a de Ventas` (13). Son los mismos cuatro que el usuario llama
 * «admin» — ya está anotado en memoria, y ya costó una vez confundirlos con el
 * rol llamado `Administrador`.
 *
 * **Por id y no por nombre, y acá se ve por qué:** existe también
 * `Supervisor del Departamento Medico y Enfermería` (22), que casa con
 * cualquier regla que busque «supervis» y NO es del área administrativa. Un
 * rótulo no es una clave.
 */
export const CARGOS_DEL_AREA_ADMINISTRATIVA = new Set([2, 3, 11, 13]);

/**
 * Cómo se llama la sede de alguien en un carné.
 *
 * ── Por qué no alcanza con el nombre de la sucursal ────────────────────────
 *
 * El carné decía «Sala · Administracion» para quien trabaja en casa matriz, y
 * el usuario lo levantó: *«en el caso de Edemir, que no tiene un área en
 * específico, ¿no debería salir como casa matriz?»*.
 *
 * **«Sala» es de las farmacias**: un técnico de mantenimiento no tiene sala,
 * tiene sede. Y **«Administracion» es el nombre interno de una sucursal en la
 * tabla**, no como se llama ese lugar cuando se lo nombra afuera — el
 * reglamento interno lo llama **casa matriz** (Art. 6).
 *
 * ── Y dentro de la casa matriz, el CARGO decide ────────────────────────────
 *
 * Segunda corrección del usuario, el mismo día: *«para admin (gerente,
 * administrador, supervisor, talento humano) que salga Administración; si es
 * externo, saldrá externo»*.
 *
 * O sea que la misma sede se nombra de dos maneras según quién la lleve, y
 * tiene sentido: alguien de Talento Humano **pertenece** a Administración —es su
 * área, y así se presenta—, mientras que un técnico de mantenimiento no es de
 * ningún área: su base es la casa matriz y trabaja en las ocho sedes. Poner
 * «Administración» en su carné diría que es del área administrativa, que no lo
 * es.
 *
 * ── Todo se decide por CLAVES, nunca por rótulos ───────────────────────────
 *
 * El tipo sale de `branches.type` y el cargo de `roles.id`. Mirar los nombres
 * sería cruzar por texto: renombrar la sucursal a «Oficinas» devolvería el
 * «Sala · Oficinas», y buscar «supervis» en el cargo agarraría al
 * `Supervisor del Departamento Medico y Enfermería`, que no es del área.
 *
 * @param {string} nombre   `branches.name`
 * @param {string} tipo     `branches.type` — FARMACIA · BODEGA · ADMINISTRATIVA · EXTERNA
 * @param {number|string} [cargoId]  `roles.id` de la persona
 */
export function comoSeLlamaLaSede(nombre, tipo, cargoId = null) {
    // Quien no es de la empresa se nombra por lo que es, no por dónde está.
    if (tipo === 'EXTERNA') return 'Externo';
    if (tipo === 'BODEGA') return nombre || 'Bodega';
    if (tipo === 'ADMINISTRATIVA') {
        return CARGOS_DEL_AREA_ADMINISTRATIVA.has(Number(cargoId))
            ? 'Administración'
            : 'Casa Matriz';
    }
    // Sin tipo se cae del lado de la farmacia, que son seis de las ocho sedes y
    // el único caso donde «Sala ·» es cierto.
    return nombre ? `Sala · ${nombre}` : '';
}
