// Qué trae la página de abonos de un crédito, sin nada del cliente (2026-12-21).
// La usa `mirar-panel-credito`. Sólo la forma: si viene la tabla, cuántas filas
// y los nombres de los campos. Ni textos, ni montos, ni valores.

export interface FormaDelPanel {
  pide_clave: boolean; tabla: boolean; cierra: boolean; filas: number | null;
  menciona_credito: boolean; pagina_completa: boolean; largo: number; campos: string[];
}

export function formaDelPanel(html: string, credito: string): FormaDelPanel {
  const abre = /<tbody[^>]*id=['"]appas['"][^>]*>/i.test(html);
  const cuerpo = /<tbody[^>]*id=['"]appas['"][^>]*>([\s\S]*?)<\/tbody>/i.exec(html);
  const campos = new Set<string>();
  for (const [, etiqueta, resto] of html.matchAll(/<(input|select|textarea|button|form|table|tbody)\b([^>]*)>/gi)) {
    const nombre = /\b(?:id|name)=['"]([^'"]*)['"]/i.exec(resto)?.[1] ?? "";
    // Un nombre de campo es una palabra corta; un número (el de un abono, el de
    // un cliente) se tapa, y lo que no parezca nombre no sale.
    if (/^[A-Za-z_][\w-]{0,30}$/.test(nombre)) campos.add(`${etiqueta.toLowerCase()}#${nombre.replace(/\d+/g, "N")}`);
  }
  return {
    pide_clave: /<input[^>]*type=['"]?password/i.test(html),
    tabla: abre, cierra: !!cuerpo,
    filas: cuerpo ? (cuerpo[1].match(/<tr\b/gi) ?? []).length : null,
    menciona_credito: new RegExp(`value=['"]?${credito}['"\\s>]`).test(html),
    pagina_completa: /<\/(html|form|div)>\s*(<script[\s\S]*<\/script>\s*)?$/i.test(html.trim()),
    largo: html.length, campos: [...campos].slice(0, 60),
  };
}
