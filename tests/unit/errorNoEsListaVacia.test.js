// Una lista que FALLÓ al cargar no está vacía (2026-12-22). Salía el aviso rojo
// y, debajo, «Sin productos por confirmar» en verde: quien mira la lista cree
// que no hay nada pendiente.
//
// La prueba lee el código: en toda pieza que muestra un error, cada texto de
// «no hay nada» tiene que preguntar antes por ese error.
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const RAIZ = path.resolve(__dirname, '../..');
const MUESTRA_ERROR = /\{\s*\w*[eE]rror\w*\s*(\?|&&)|<ErrorConSalvi\b/;

// Aquí el texto de «vacío» no puede salir con un error, y por qué.
const EXCEPCIONES = {
  'apps/mobile/app/horarios/turnos.js': 'su `error` es el de una sugerencia del formulario, no una lectura',
  'apps/mobile/app/nomina/aguinaldo.js': 'el error que muestra es el del monto esperado; la lista tiene su propio aviso',
  'apps/mobile/app/producto/[id].js': 'si falla, el producto no llega y no se pinta nada de su detalle',
  'apps/mobile/app/preventa.js': '«Sin sucursal» es de la persona, no de una lista',
  'apps/mobile/app/torogoz/cobros.js': 'si falla, `datos` sigue en null y el vacío exige `datos`',
  'apps/mobile/app/torogoz/documentos.js': 'si falla, `docs` sigue en null y el vacío exige `docs`',
  'apps/mobile/app/torogoz/cartera/[id].js': 'si falla, `estado` sigue en null y el vacío va dentro de `estado`',
  'apps/mobile/componentes/clientes/Seguimiento.js': 'si falla, `datos` sigue en null y el vacío exige `datos`',
  'apps/mobile/componentes/encuestas/Formulario.js': 'los errores son de cada respuesta; las preguntas ya llegaron',
  'apps/mobile/componentes/torogoz/caja/CierreDelDia.js': 'si falla, `d` queda en null y el vacío va dentro de `d`',
  'apps/mobile/componentes/torogoz/caja/Liquidacion.js': 'si falla, `liq` queda en null y el vacío va dentro de `liq`',
};

// Una fila o tabla que sólo se pinta con datos (`{datos ? (`) no puede mentir.
const SOLO_CON_DATOS = /\{[^{}]*[\w)\]] (\?|&&) *(\(|<)/;

// Estas también lo están, pero la condición no se lee en el JSX.
const TARJETAS_PROTEGIDAS = {
  'apps/mobile/app/bitacoras-cierre.js': 'van en la rama donde `resumen` existe; sin él sale el aviso',
};
const TABLAS_PROTEGIDAS = {
  'src/views/ConteoInventarioView.jsx': 'su `empty` ya pregunta por `errorLista`',
  'src/views/CotizacionesView.jsx': 'el error visible es el de guardar; la lista recibe `noCargo`',
  'src/views/VentasView.jsx': 'la lista pregunta por `errorRows` en su `empty`; las otras son el detalle de una fila',
  'src/views/bitacoras/TabRegistroLote.jsx': 'va en la rama sin error',
  'src/views/bitacoras/TablaDeLaRed.jsx': 'pinta una fila por sucursal aunque falle: nunca queda vacía',
  'src/views/contabilidad/CofNocheSinEnvio.jsx': 'la sección entera no sale sin datos',
  'src/views/distribucion/TabCamiones.jsx': 'es el contenido de un camión que ya llegó',
  'src/views/distribucion/TabLiquidacion.jsx': 'va dentro de `liq`, que sin lectura es null',
  'src/views/clientes/SinNumeroDeFicha.jsx': 'sólo sale con filas por revisar',
  'src/views/inventario/TabParados.jsx': 'una es el esqueleto y la otra va por grupo, que ya tiene filas',
  'src/views/inventario/TabVencimientos.jsx': 'una es el esqueleto y la otra sólo sale con filas',
  'src/views/productos/EditorDePrecios.jsx': 'va dentro de `datos`, que sin lectura es null',
};

const archivos = (dir, ext) => fs.readdirSync(path.join(RAIZ, dir), { withFileTypes: true }).flatMap((e) => {
  const r = `${dir}/${e.name}`;
  if (e.isDirectory()) return e.name === 'node_modules' ? [] : archivos(r, ext);
  return ext.test(e.name) ? [r] : [];
});

/** Lo que decide si se pinta lo que está en `fin`: el texto desde el `return`,
 *  sin los bloques `{…}` que ya se cerraron (son hermanos, no lo condicionan). */
export function condicionDe(texto, fin) {
  let hondo = 0; let sal = '';
  for (let i = fin - 1; i >= 0; i--) {
    const c = texto[i];
    if (c === '}') { hondo++; continue; }
    if (c === '{') { if (hondo) { hondo--; continue; } sal = c + sal; continue; }
    if (hondo) continue;
    sal = c + sal;
    if (sal.startsWith('return (') || sal.startsWith('return <')) break;
  }
  return sal;
}

/** El cuerpo de la función de primer nivel donde está `pos`. */
function pieza(texto, pos) {
  const ini = [...texto.slice(0, pos).matchAll(/^(export default |export )?(async )?(function |const [A-Z]\w* = )/gm)].at(-1)?.index ?? 0;
  const fin = texto.indexOf('\n}', pos);
  return texto.slice(ini, fin < 0 ? undefined : fin);
}

export function vaciosSinError(texto, marca, protege = null) {
  return [...texto.matchAll(marca)].filter((m) => {
    if (!MUESTRA_ERROR.test(pieza(texto, m.index))) return false;
    if (protege?.test(condicionDe(texto, m.index))) return false;
    const propio = texto.slice(m.index, m.index + 160);
    return !/[eE]rror/.test(condicionDe(texto, m.index)) && !/^[^>]*[eE]rror/.test(propio);
  }).map((m) => texto.slice(0, m.index).split('\n').length);
}

describe('un error de carga no se anuncia como lista vacía', () => {
  it('app del personal: ninguna pantalla', () => {
    const malos = [...archivos('apps/mobile/app', /\.js$/), ...archivos('apps/mobile/componentes', /\.js$/)]
      .filter((f) => !EXCEPCIONES[f])
      .flatMap((f) => vaciosSinError(fs.readFileSync(path.join(RAIZ, f), 'utf8'), /<Vacio\b/g).map((n) => `${f}:${n}`));
    expect(malos).toEqual([]);
  });

  it('portal: Cargar compra y el registro por lote', () => {
    const malos = ['src/views/purchases/CargarCompraView.jsx', 'src/views/purchases/CargarCompraPestanas.jsx', 'src/views/bitacoras/TabRegistroLote.jsx']
      .flatMap((f) => vaciosSinError(fs.readFileSync(path.join(RAIZ, f), 'utf8'), /\bempty=\{|\{!\w+\.length && |\{filas !== null && visibles\.length === 0/g).map((n) => `${f}:${n}`));
    expect(malos).toEqual([]);
  });

  // «Sin sello 0 · todo sellado» en verde, con la lectura caída.
  it('app del personal: las tarjetas de resumen reciben `fallo`', () => {
    const malos = [...archivos('apps/mobile/app', /\.js$/), ...archivos('apps/mobile/componentes', /\.js$/)]
      .filter((f) => !f.includes('/inventarioInicial/') && !TARJETAS_PROTEGIDAS[f])
      .flatMap((f) => vaciosSinError(fs.readFileSync(path.join(RAIZ, f), 'utf8'), /<FilaDeKpis\b(?! fallo=)/g, SOLO_CON_DATOS).map((n) => `${f}:${n}`));
    expect(malos).toEqual([]);
  });

  it('portal: toda tabla de una pieza que muestra su error lo recibe', () => {
    const malos = [...archivos('src/views', /\.jsx$/), ...archivos('src/components', /\.jsx$/)]
      .filter((f) => !f.includes('catalogoDiseno') && !f.includes('/common/') && !TABLAS_PROTEGIDAS[f])
      .flatMap((f) => {
        const texto = fs.readFileSync(path.join(RAIZ, f), 'utf8');
        return [...texto.matchAll(/<DataTable\b/g)].filter((m) => {
          if (!MUESTRA_ERROR.test(pieza(texto, m.index))) return false;
          const abre = texto.slice(m.index, texto.indexOf('\n                {', m.index) + 1 || m.index + 900).slice(0, 900);
          return !/\berror=\{|empty=\{[^\n]*([eE]rror|vacioDe)|propsTabla/.test(abre) && !/[eE]rror/.test(condicionDe(texto, m.index)) && !SOLO_CON_DATOS.test(condicionDe(texto, m.index));
        }).map((m) => `${f}:${texto.slice(0, m.index).split('\n').length}`);
      });
    expect(malos).toEqual([]);
  });

  it('las excepciones siguen existiendo', () => {
    expect(Object.keys({ ...EXCEPCIONES, ...TARJETAS_PROTEGIDAS, ...TABLAS_PROTEGIDAS }).filter((f) => !fs.existsSync(path.join(RAIZ, f)))).toEqual([]);
  });

  it('caza la tarjeta suelta y deja pasar la que sólo sale con datos', () => {
    const suelta = 'export default function X() {\n  return (\n    <View>{error ? <Aviso /> : null}\n<FilaDeKpis><Kpi valor={n} /></FilaDeKpis></View>\n  );\n}';
    expect(vaciosSinError(suelta, /<FilaDeKpis\b(?! fallo=)/g, SOLO_CON_DATOS)).toEqual([4]);
    expect(vaciosSinError(suelta.replace('<FilaDeKpis><Kpi', '{datos ? (<FilaDeKpis><Kpi'), /<FilaDeKpis\b(?! fallo=)/g, SOLO_CON_DATOS)).toEqual([]);
  });

  it('caza el defecto cuando está', () => {
    const malo = 'export default function X() {\n  return (\n    <View>{error ? <Aviso /> : null}{!filas.length ? <Vacio titulo="Sin nada" /> : null}</View>\n  );\n}';
    expect(vaciosSinError(malo, /<Vacio\b/g)).toEqual([3]);
    expect(vaciosSinError(malo.replace('!filas.length ?', '!filas.length && !error ?'), /<Vacio\b/g)).toEqual([]);
  });
});
