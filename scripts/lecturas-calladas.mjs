// Dos búsquedas de gate:data (2026-12-26): las lecturas que al fallar se ven
// igual que «no hay nada». Se arman con el árbol del código, no con texto.
//
//   lectura-callada  (src/data, src/store) la lectura devuelve lista vacía, cero
//                    o nada anotado cuando falla: la pantalla no puede avisar.
//                    `null` no cuenta: es una señal, y si la pantalla la vuelve
//                    lista vacía la caza la otra.
//   error-perdido    (pantallas, web y app) la lectura entrega su error, o
//                    `null`, y la pantalla lo tira: `const { data } = await
//                    fetchX()`, `(await fetchX()) || []`.
//
// Son candidatos: algunos sólo dejan un filtro vacío. El tope sólo baja.
import ts from 'typescript';

const LECTURA = /^_?(fetch|get|leer|cargar|buscar|traer|listar|lista|contar|resolver|load|consultar|preview)([A-Z]|$)/;
const VACIO = /^(\[\]|\{\}|0|''|""|new(Map|Set)\(\)|(VACI|SIN_|EMPTY|NADA)\w*)$/;
const DICE_QUE_FALLO = /error|fallo|motivo|ok:false|pude|razon|noSe|incomplet/i;

const abrir = (archivo, texto) => ts.createSourceFile(archivo, texto, ts.ScriptTarget.Latest, true, /x$/.test(archivo) || archivo.startsWith('apps/') ? ts.ScriptKind.JSX : ts.ScriptKind.JS);
const recorrer = (n, f) => { f(n); ts.forEachChild(n, (c) => recorrer(c, f)); };
const esFuncion = (n) => ts.isFunctionDeclaration(n) || ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isMethodDeclaration(n);
const lineaDe = (sf, n) => sf.getLineAndCharacterOfPosition(n.getStart()).line + 1;
const pelar = (e) => { let x = e; while (x && ts.isParenthesizedExpression(x)) x = x.expression; return x; };

function esVacio(expr) {
  const e = pelar(expr);
  if (!e) return false;
  const t = e.getText().replace(/\s+/g, '');
  if (VACIO.test(t)) return true;
  return ts.isObjectLiteralExpression(e) && e.properties.length > 0 && !DICE_QUE_FALLO.test(t)
    && e.properties.every((p) => ts.isPropertyAssignment(p) && esVacio(p.initializer));
}

function nombreDe(n) {
  if (n.name) return n.name.getText();
  const p = n.parent;
  return ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) ? p.name.getText() : null;
}

// El store que guarda el error en su clave sí lo entrega: la pantalla lo lee de ahí.
const guardaElError = (n) => /\bset\(\{[^}]*\w*[eE]rror:\s*(?!null\b)\w/.test(n.getText());

function fallaCallada(fn) {
  const cuerpo = fn.body.getText();
  let callada = false;
  recorrer(fn.body, (m) => {
    if (ts.isIfStatement(m) && /\b\w*[eE]rr(or)?\b|\bfallo\b|={2,3} null/.test(m.expression.getText())) {
      if (guardaElError(m.thenStatement)) return;
      recorrer(m.thenStatement, (x) => { if (ts.isReturnStatement(x) && esVacio(x.expression)) callada = true; });
    } else if (ts.isCatchClause(m)) {
      if (guardaElError(m.block)) return;
      let sale = false;
      recorrer(m.block, (x) => {
        if (ts.isReturnStatement(x)) { sale = true; if (esVacio(x.expression)) callada = true; } else if (ts.isThrowStatement(x)) sale = true;
      });
      const resto = m.block.getText().replace(/console\.\w+\([^;]*\);?/g, '');
      if (!sale && !/set\(|rror/.test(resto)) callada = true;
    } else if (ts.isConditionalExpression(m) && ts.isReturnStatement(m.parent) && /^!?\(?\w*(err|error)\b|\.error$/i.test(m.condition.getText())) {
      if (esVacio(m.whenTrue) || esVacio(m.whenFalse)) callada = true;
    } else if (ts.isCallExpression(m) && ts.isPropertyAccessExpression(m.expression) && m.expression.name.text === 'catch') {
      const c = m.arguments[0];
      if (c && esFuncion(c) && !ts.isBlock(c.body) && esVacio(c.body)) callada = true;
    }
  });
  return callada || (/\bdata\b/.test(cuerpo) && !/rror|throw|return (await )?(q|supabase|fetchAllRows)|catch/.test(cuerpo));
}

/** Lecturas de la capa de datos que al fallar devuelven vacío. */
export function lecturasCalladas(archivo, texto) {
  const sf = abrir(archivo, texto); const salida = [];
  const hondo = archivo.startsWith('src/store/') ? 1 : 0;   // las del store viven dentro de create…Slice
  recorrer(sf, (n) => {
    if (!esFuncion(n) || !n.body) return;
    const nombre = nombreDe(n);
    if (!nombre || !LECTURA.test(nombre)) return;
    let dentro = 0;
    for (let p = n.parent; p; p = p.parent) if (esFuncion(p)) dentro += 1;
    if (dentro > hondo) return;
    const t = n.body.getText();
    if (!/\bawait\b|\.then\(/.test(t) || /\.(insert|update|upsert|delete)\(/.test(t)) return;
    if (!/\.select\(|\.rpc\(|fetchAllRows|functions\.invoke|\b(fetch|leer)[A-Z]\w*\(/.test(t)) return;
    if (fallaCallada(n)) salida.push({ linea: lineaDe(sf, n), detalle: `${nombre}: si falla devuelve vacío y la pantalla no puede avisar — entregar también el error` });
  });
  return salida;
}

const LISTA_VACIA = /^(\[\]|\{\}|0|VACI\w*)$/;

/** Llamadas de una pantalla que tiran el error de una lectura de src/data. */
export function erroresPerdidos(archivo, texto) {
  const sf = abrir(archivo, texto); const salida = []; const deDatos = new Set();
  for (const s of sf.statements) {
    const nombres = ts.isImportDeclaration(s) && /data\//.test(s.moduleSpecifier.text) && s.importClause?.namedBindings?.elements;
    if (nombres) nombres.forEach((e) => deDatos.add(e.name.text));
  }
  if (!deDatos.size) return salida;
  recorrer(sf, (n) => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression)) return;
    const nombre = n.expression.text;
    if (!deDatos.has(nombre) || !LECTURA.test(nombre)) return;
    let patron = null; let mal = false; const p = n.parent;
    if (ts.isAwaitExpression(p)) {
      let q = p.parent; while (ts.isParenthesizedExpression(q)) q = q.parent;
      if (ts.isVariableDeclaration(q) && ts.isObjectBindingPattern(q.name)) patron = q.name;
      else if (ts.isBinaryExpression(q) && /^(\|\||\?\?)$/.test(q.operatorToken.getText())) mal = LISTA_VACIA.test(q.right.getText());
    } else if (ts.isPropertyAccessExpression(p) && p.name.text === 'then') {
      const c = p.parent.arguments?.[0]; const a = c?.parameters?.[0]?.name;
      if (a && ts.isObjectBindingPattern(a)) patron = a;
      else if (a && ts.isIdentifier(a)) {
        const v = a.text; const b = c.body.getText();
        mal = (new RegExp(`\\b${v}\\s*(\\|\\||\\?\\?)\\s*(\\[\\]|\\{\\}|VACI\\w*|0)`).test(b) && !new RegExp(`\\b${v}\\s*={2,3}\\s*null|!${v}\\b`).test(b))
          || (new RegExp(`\\b${v}\\??\\.data\\b`).test(b) && !/rror/.test(b));
      }
    }
    if (patron) {
      const claves = patron.elements.map((x) => (x.propertyName || x.name).getText());
      mal = claves.includes('data') && !claves.some((k) => /error|fallo/.test(k));
    }
    if (mal) salida.push({ linea: lineaDe(sf, n), detalle: `${nombre}: el fallo se tira y se ve como «no hay nada» — mirar el error y avisar` });
  });
  return salida;
}
