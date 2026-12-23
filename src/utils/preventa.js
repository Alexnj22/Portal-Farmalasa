// La PREVENTA de una reserva — la venta armada en el portal y dejada lista
// para que la caja la cobre (2026-10-21).
//
// La preventa es del PORTAL (`public.preventas`): qué se vende, a quién, quién
// la vendió y qué falta pagar. El sistema donde hoy se factura es un DESTINO,
// y su número viaja como referencia externa (`externo_id`). El día que la
// facturación pase entera al portal, esta misma venta se factura acá y sólo
// cambia el adaptador —`supabase/functions/_shared/preventaCaja.ts`—, que es
// lo único que sabe cómo habla la caja de hoy.
//
// Por eso esto vive en el núcleo y no dentro de la edge function: lo usan la
// función que la envía (Deno la importa tal cual) y la pantalla que decide si
// muestra el botón. Escrito dos veces, el día que cambie una regla —quién
// firma como vendedor, cuándo va el cliente genérico— una copia se queda vieja.
//
// Sin imports a propósito: la corre también Deno, en el servidor.

/** Los cargos de administración no tienen código de vendedor propio: firman con éste. */
export const CODIGO_VENDEDOR_ADMIN = '1000';
/** Gerente General (2), Administrador (3), Talento Humano (11), Supervisor/a de Ventas (13). */
export const CARGOS_SIN_CODIGO = [2, 3, 11, 13];

/**
 * El cliente que va en la venta cuando no se puede mandar el real: CLIENTE
 * FRECUENTE (consumidor final). Su id es el del sistema de la caja.
 */
export const CLIENTE_GENERICO = '-2';

/** Estados de reserva desde los que se arma una preventa. */
export const ESTADOS_CON_PREVENTA = ['pendiente', 'lista'];

/** Estados de una preventa que todavía cuentan: con una de éstas no se arma otra. */
export const PREVENTA_VIVA = ['enviando', 'viva', 'sin_enlace'];

/** El código de vendedor de quien la envía: el de su ficha, salvo los cargos de administración. */
export function codigoDeVendedor(emp) {
    if (!emp) return null;
    if (CARGOS_SIN_CODIGO.includes(Number(emp.role_id))) return CODIGO_VENDEDOR_ADMIN;
    const c = String(emp.code ?? '').trim();
    return /^\d+$/.test(c) ? c : null;
}

/** Lo que el sistema de la caja lee bien: letras sin tilde, dígitos y signos simples. */
export const esTextoSeguro = (s) => /^[A-Za-z0-9 .,\-()]*$/.test(String(s ?? ''));

/** Un texto pasado a ASCII (sin tildes ni Ñ), en mayúsculas, para una nota. */
export function enAscii(s) {
    return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^A-Za-z0-9 .,\-()/#$]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
}

/**
 * A quién se le vende. El cliente real (su número en la caja) si se puede;
 * si no, el genérico, con el motivo.
 *
 * Un nombre con Ñ o tilde va con su número desde el 2026-11-17. Antes iba como
 * genérico porque con él la respuesta rápida de la lista de preventas sale
 * vacía (medido el 2026-10-21); la caja sí la muestra, y el portal ahora la lee
 * de la página cuando eso pasa (`listaDeLaCaja` en _shared/preventaCaja.ts).
 */
export function clienteDeLaVenta(c) {
    const erp = String(c?.erp_id ?? '').trim();
    if (!/^\d+$/.test(erp)) return { id: CLIENTE_GENERICO, generico: true, motivo: 'sin_ficha_en_caja' };
    return { id: erp, generico: false, motivo: null };
}

const centavos = (v) => Math.round(Number(v || 0) * 100) / 100;

/** El tipo de pago y su código en la caja (`con_pago` de la pantalla de venta). */
export const PAGOS_DE_CAJA = { contado: '0', credito: '1', tarjeta: '2', cheque: '3', transferencia: '5' };

/**
 * Arma la venta de una preventa a partir de lo que devuelve `preventa_preparar`.
 *
 * `datos`: `{ codigo, documento, falta_pagar, pagado, cliente: { erp_id, name },
 *   vendedor: { code, role_id }, renglones: [{ reserva_id, producto_id, nombre,
 *   cantidad, factor, precio_unitario, precio_normal, lista_precio }] }`.
 *
 * Devuelve la venta del portal: a quién, quién la vende, los renglones al precio
 * de la reserva, lo que falta pagar y la nota que acompaña a la venta. No dice
 * nada de cómo la recibe la caja: eso lo traduce el adaptador.
 */
export function armarVenta(datos) {
    const renglones = (datos?.renglones ?? []).map((r) => ({
        reserva_id: Number(r.reserva_id),
        producto_id: Number(r.producto_id),
        nombre: String(r.nombre ?? ''),
        cantidad: Number(r.cantidad),
        factor: Number(r.factor) || 1,
        precio: centavos(r.precio_unitario),
        precio_normal: r.precio_normal == null ? null : centavos(r.precio_normal),
        lista_precio: r.lista_precio ?? null,
        // Para corregir o repetir con el mismo precio autorizado y la misma viñeta.
        ...(r.lista_autorizada ? { lista_autorizada: String(r.lista_autorizada) } : {}),
        ...(r.id_presentacion != null ? { id_presentacion: Number(r.id_presentacion) } : {}),
        subtotal: centavos(Number(r.precio_unitario) * Number(r.cantidad)),
        ...(r.cobro_con_monto ? { cobro_con_monto: true } : {}),
    }));
    if (!renglones.length) throw new Error('La preventa no tiene productos.');
    for (const r of renglones) {
        if (!(r.producto_id > 0)) throw new Error(`«${r.nombre}» no tiene código de producto.`);
        if (!(r.cantidad > 0)) throw new Error(`«${r.nombre}» no tiene cantidad.`);
        if (!(r.precio > 0)) throw new Error(`«${r.nombre}» no tiene precio.`);
    }
    const vendedor = codigoDeVendedor(datos?.vendedor);
    if (!vendedor) throw new Error('Tus datos no tienen código de vendedor.');
    const cliente = clienteDeLaVenta(datos?.cliente);
    // Descuento por puntos (vista Preventa, 2026-11-16): $0.01 por punto, como
    // lo aplica la caja. La base ya comprobó saldo y mínimo a pagar.
    const puntos = Math.max(0, Math.trunc(Number(datos?.puntos) || 0));
    // Copago de un convenio (Mapfre, 2026-12-11): lo que paga el asegurado.
    // Lo calculó la base; mientras la caja sea la del origen viaja como el
    // mismo renglón de descuento, sin tocar los puntos de nadie.
    const copago = datos?.copago ? centavos(datos.copago.monto) : 0;
    const descuentoPuntos = puntos > 0 ? centavos(datos?.descuento_puntos ?? puntos * 0.01) : copago;
    const total = centavos(renglones.reduce((t, r) => t + r.subtotal, 0) - descuentoPuntos);
    const faltaPagar = datos?.falta_pagar == null ? total : centavos(datos.falta_pagar);
    const pagado = centavos(datos?.pagado);
    return {
        codigo: String(datos?.codigo ?? ''),
        documento: datos?.documento === 'credito_fiscal' ? 'credito_fiscal' : 'consumidor_final',
        // Cómo paga (vista Preventa, 2026-11-16). Una reserva lo dice la base
        // (`preventa_preparar`): crédito si su anticipo no fue todo en efectivo
        // —la tarjeta ya se cobró y la caja la contaría dos veces, R-000203—;
        // si no, contado.
        pago: PAGOS_DE_CAJA[datos?.pago] != null ? datos.pago : 'contado',
        puntos, descuento_puntos: descuentoPuntos,
        ...(copago > 0 ? { copago: { pct: Number(datos.copago.pct), monto: copago } } : {}),
        // Convenio con tope (Diócesis, 2026-12-11): la factura va completa a
        // crédito; lo que cubre y lo que paga la persona sólo se recuerdan.
        ...(datos?.convenio ? { convenio: { cubre: centavos(datos.convenio.cubre), paga_persona: centavos(datos.convenio.paga_persona) } } : {}),
        ...((copago > 0 || datos?.convenio) && datos?.asegurado
            ? { asegurado: { id: Number(datos.asegurado.id), name: String(datos.asegurado.name ?? '') } } : {}),
        cliente, vendedor, renglones, total, falta_pagar: faltaPagar, pagado,
        nota: notaDeLaVenta({
            codigo: datos?.codigo, cliente, nombre: datos?.cliente?.name, pagado, faltaPagar, documento: datos?.documento,
            tipo: datos?.tipo, extra: datos?.nota,
        }),
    };
}

// El monto de la nota NO es texto de pantalla: va al papel de la caja, en ASCII
// y sin separador de miles. Por eso no `formatMoney`, que además es del
// navegador y este archivo lo corre también Deno.
const montoAscii = (v) => '$' + (Math.round(Number(v || 0) * 100) / 100).toFixed(2);

/**
 * La nota que acompaña a la venta en la caja: el código de la reserva siempre;
 * el nombre del cliente cuando va como genérico; lo ya pagado (para no cobrarlo
 * dos veces) y si pide crédito fiscal. Sólo ASCII y corta.
 */
export function notaDeLaVenta({ codigo, cliente, nombre, pagado, faltaPagar, documento, tipo, extra }) {
    // La preventa directa (vista Preventa, 2026-11-16) dice PREVENTA y su código V-…
    const partes = [`${tipo === 'directa' ? 'PREVENTA' : 'RESERVA'} ${enAscii(codigo)}`];
    if (cliente?.generico && nombre) {
        const p = enAscii(nombre).split(' ');
        partes.push(p.length > 2 ? `${p[0]} ${p[2]}` : p.join(' '));
    }
    if (pagado > 0.004) partes.push(`PAGADO ${montoAscii(pagado)} FALTA ${montoAscii(faltaPagar)}`);
    if (documento === 'credito_fiscal') partes.push('CCF');
    // La nota libre no puede decir lo que dice el portal: «PAGADO $50 FALTA $0»
    // escrito a mano confundiría a quien cobra.
    const libre = enAscii(extra).replace(/\b(PAGAD[OA]S?|FALTA[N]?|CANCELAD[OA])\b/g, ' ').replace(/\s+/g, ' ').trim();
    if (libre) partes.push(libre);
    return partes.join(' - ').slice(0, 90);
}

/** ¿La fila de la reserva admite enviar una preventa? (La base lo vuelve a decidir.) */
export function puedeEnviarPreventa(r) {
    if (!r || !ESTADOS_CON_PREVENTA.includes(r.estado)) return false;
    if (r.bajo_receta && r.origen === 'app' && r.receta_estado !== 'aprobada') return false;
    // Ya facturada (2026-11-21, R-000177): la venta salió; otra preventa
    // vendería el producto dos veces. Lo que queda es cerrarla con «Retirar».
    if (r.preventa_estado === 'facturada') return false;
    return !PREVENTA_VIVA.includes(r.preventa_estado);
}

// Lo que todavía viene en camino: igual que el freno del servidor
// (`preventa_preparar`, 20261219163840). «Rechazado», «sin existencia» o un
// «parcial» sin nada por llegar NO viene: la sucursal lo resuelve (Resolver o
// Apartar con su existencia) y desde ahí sí puede ir a caja (2026-12-19,
// nota de Revisión: frenarlas aquí las dejaba sin salida, porque apartar no
// cambia el estado del traslado).
const TRASLADO_EN_CAMINO = ['pedido', 'enviado', 'bodega'];
const vieneEnCamino = (f) => TRASLADO_EN_CAMINO.includes(f.traslado_estado) || (Number(f.traslado_por_llegar) || 0) > 0;

/**
 * ¿Falta el traslado para mandarla a caja? (2026-12-19). Las preventas de
 * reserva que fallaron una y otra vez eran reservas con el traslado sin
 * recibir o incompleto: la caja no puede facturar lo que no llegó. Devuelve la
 * frase para decirlo, o null si no falta nada.
 * @param {object} r  una reserva o un pedido con `renglones`
 */
export function faltaDelTraslado(r) {
    const filas = (r?.renglones ?? [r]).filter((x) => x && puedeEnviarPreventa(x));
    const x = filas.find(vieneEnCamino);
    if (!x) return null;
    const llegaron = Math.max(0, Number(x.traslado_llegaron) || 0);
    // En unidades, como `traslado_llegaron`: un 2x1 espera 2 por cada una.
    const espera = (Number(x.cantidad) || 0) * (Number(x.lleva) || 1);
    return `Falta recibir el traslado: llegaron ${llegaron} de ${espera}.`;
}

/**
 * Qué pasa con la reserva cuando la caja factura su preventa: la frase del
 * aviso tras «Enviar a caja», en el portal y en la app. Con anticipo, la base
 * lo aplica sola al facturarse (2026-11-21, R-000177: quedó «Lista» con la
 * venta hecha porque nadie apretó «Retirar»).
 */
export function cierreAlFacturar(res, renglones = []) {
    if (!res?.externo_id) return 'Al facturarla, ciérrala con «Retirar».';
    return renglones.some((x) => Number(x?.anticipo) > 0.004)
        ? 'Al facturarla, se aplica el anticipo y la reserva se cierra sola.'
        : 'Al facturarla, la reserva se cierra sola.';
}

/**
 * El médico y el beneficiario de una venta que se corrige (2026-12-23). La
 * pantalla no los muestra al corregir ni al cobrar, así que no los manda: si no
 * vienen, valen los que tenía. El beneficiario sólo si siguen el mismo convenio
 * y la misma persona, porque es de ella.
 */
export function recetaAlCorregir(previa, body) {
    const mismaPersona = Number(body?.asegurado_id) > 0 && Number(previa?.customer_id) === Number(body.customer_id)
        && Number(previa?.venta?.asegurado?.id) === Number(body.asegurado_id);
    return {
        medico_id: Number(body?.medico_id) > 0 ? Number(body.medico_id) : previa?.medico_id ?? null,
        beneficiario_id: Number(body?.beneficiario_id) > 0 ? Number(body.beneficiario_id) : mismaPersona ? previa?.beneficiario_id ?? null : null,
    };
}

/** Lo que la sala lee de la preventa de una reserva, en una línea. */
export function textoDePreventa(r) {
    if (!r?.preventa_estado || r.preventa_estado === 'fallida' || r.preventa_estado === 'descartada') return '';
    const ref = r.preventa_ref ? ` #${r.preventa_ref}` : '';
    if (r.preventa_estado === 'enviando') return 'Enviando la preventa…';
    // Se cobró distinto de lo prometido (2026-11-17): también en Reservas.
    if (r.preventa_estado === 'facturada') {
        // Facturada y todavía abierta: falta aplicar lo pagado (2026-11-21).
        const abierta = ESTADOS_CON_PREVENTA.includes(r.estado);
        return `Facturada${r.factura ? ` · ${r.factura}` : ''}${r.cobro_distinto?.alerta ? ' · se cobró distinto' : ''}${abierta ? ' · termínala con «Retirar»' : ''}`;
    }
    if (r.preventa_estado === 'sin_enlace') return `Preventa${ref} en caja · al facturar, ciérrala con «Retirar»`;
    return `Preventa${ref} en caja`;
}
