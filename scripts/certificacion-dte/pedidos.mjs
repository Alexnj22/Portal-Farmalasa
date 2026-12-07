// Los pedidos de las pruebas de certificación (scripts/certificacion-dte.mjs).
// Aparte para que `tests/unit/certificacionDte.test.js` los arme con el motor y
// los valide contra los esquemas oficiales ANTES de gastar una prueba.

// ── Datos de prueba ─────────────────────────────────────────────────────────
// Productos de farmacia con precio de venta (con IVA). Para el crédito fiscal
// y el sujeto excluido se usa el precio sin IVA.
export const PRODUCTOS = [
  ['PRB-001', 'ACETAMINOFEN 500 MG TABLETA', 0.15],
  ['PRB-002', 'IBUPROFENO 400 MG TABLETA', 0.20],
  ['PRB-003', 'AMOXICILINA 500 MG CAPSULA', 0.45],
  ['PRB-004', 'LORATADINA 10 MG TABLETA', 0.25],
  ['PRB-005', 'SUERO ORAL 500 ML', 1.35],
  ['PRB-006', 'ALCOHOL GEL 250 ML', 2.75],
  ['PRB-007', 'VITAMINA C 1 G EFERVESCENTE', 0.60],
  ['PRB-008', 'JARABE PARA LA TOS 120 ML', 4.95],
  ['PRB-009', 'GASA ESTERIL 10 X 10', 0.35],
  ['PRB-010', 'OMEPRAZOL 20 MG CAPSULA', 0.30],
  ['PRB-011', 'CREMA ANTIBIOTICA 15 G', 3.80],
  ['PRB-012', 'TERMOMETRO DIGITAL', 6.50],
];
export const DIRECCION = { departamento: '04', municipio: '36', distrito: '07', complemento: 'Barrio El Centro, Chalatenango' };
// Consumidor con DUI (dígito verificador válido).
export const CONSUMIDOR = {
  tipoDocumento: '13', numDocumento: '01234567-8', nrc: null, nombre: 'CLIENTE DE PRUEBA',
  codActividad: null, descActividad: null, direccion: DIRECCION, telefono: '22220000', correo: 'pruebas@farmasalud.lat',
};
// En el ambiente de pruebas el crédito fiscal se emite a la propia farmacia:
// es un contribuyente inscrito de verdad, con NIT, NRC y actividad válidos.
export const CONTRIBUYENTE = {
  tipoDocumento: '36', numDocumento: '04012106851010', nrc: '2132375', nombre: 'JOSE RUTILIO ALEMAN VASQUEZ',
  codActividad: '46484', descActividad: 'Venta de productos farmaceuticos y medicinales',
  direccion: DIRECCION, telefono: '23010013', correo: 'pruebas@farmasalud.lat',
};
export const SUJETO_EXCLUIDO = { ...CONSUMIDOR, nombre: 'PROVEEDOR INFORMAL DE PRUEBA' };

let semilla = 7;
const azar = (n) => { semilla = (semilla * 1103515245 + 12345) % 2147483648; return semilla % n; };
const r2 = (x) => Math.round(x * 100) / 100;

export function renglones(conIva, n = 1 + azar(4)) {
  const usados = new Set();
  const out = [];
  while (out.length < n) {
    const p = PRODUCTOS[azar(PRODUCTOS.length)];
    if (usados.has(p[0])) continue;
    usados.add(p[0]);
    const cantidad = 1 + azar(6);
    const precio = conIva ? p[2] : r2(p[2] / 1.13);
    const descuento = azar(5) === 0 ? r2(cantidad * precio * 0.1) : 0;
    out.push({ codigo: p[0], descripcion: p[1], cantidad, precio, precioIncluyeIva: conIva, descuento });
  }
  return out;
}

export const pedido = {
  '01': (i) => ({ accion: 'emitir', tipo: '01', receptor: i % 3 === 0 ? CONSUMIDOR : null, renglones: renglones(true), condicion: 1 }),
  '03': () => ({ accion: 'emitir', tipo: '03', receptor: CONTRIBUYENTE, renglones: renglones(false), condicion: 1 }),
  '05': (_i, ccf) => ({
    accion: 'emitir', tipo: '05', receptor: CONTRIBUYENTE, relacionado_id: ccf.id, condicion: 1,
    // Devuelve una unidad del primer producto del crédito fiscal, con el mismo
    // descuento por unidad: sin él la nota devolvería más de lo que se cobró.
    renglones: [{
      codigo: ccf.primero.codigo, descripcion: ccf.primero.descripcion, precio: ccf.primero.precio,
      precioIncluyeIva: false, cantidad: 1, descuento: r2((ccf.primero.descuento ?? 0) / (ccf.primero.cantidad ?? 1)),
    }],
  }),
  '14': () => ({ accion: 'emitir', tipo: '14', receptor: SUJETO_EXCLUIDO, renglones: renglones(false, 1 + azar(2)), condicion: 1 }),
};
