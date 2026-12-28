import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mensajeAlGuardar, mensajeAmigable, MENSAJE_GENERICO, esTextoTecnico, textoLegible } from '@nucleo/utils/errorMessages.js';

// `mensajeAmigable` compara contra una tira que junta message + details + hint +
// code, porque varias reglas matchean por CÓDIGO (`23505`, `22P02`). Lo que se
// MUESTRA, en cambio, tiene que ser sólo el mensaje: un `RAISE EXCEPTION` de
// plpgsql viene siempre con `code: 'P0001'`, y hasta el 2026-08-17 toda frase
// escrita para una persona salía a pantalla con « · P0001» pegado atrás.
describe('mensajeAmigable · qué se compara y qué se muestra', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); });

    it('una frase del portal no arrastra el P0001 de Postgres', () => {
        const err = { message: 'Demasiados carnes sin reconocer seguidos. Espera unos minutos.', code: 'P0001', details: null, hint: null };
        expect(mensajeAmigable(err)).toBe('Demasiados carnes sin reconocer seguidos. Espera unos minutos.');
    });

    it('las reglas que matchean por código siguen funcionando', () => {
        // Acá el texto útil está en el código, no en el mensaje: si la
        // comparación mirara sólo `message`, este caso se perdería.
        const err = { message: 'duplicate key value violates unique constraint', code: '23505' };
        expect(mensajeAmigable(err)).toBe('Ya existe un registro con esos datos.');
    });

    it('un volcado técnico se sigue cambiando por el genérico', () => {
        const err = { message: 'sync_inventory_batch: <!DOCTYPE html><html>', code: 'PGRST202' };
        expect(mensajeAmigable(err)).not.toContain('DOCTYPE');
    });

    it('sin error, el respaldo', () => {
        expect(mensajeAmigable(null)).toBe(MENSAJE_GENERICO);
        expect(mensajeAmigable(null, 'No se pudo confirmar el carné.')).toBe('No se pudo confirmar el carné.');
    });
});

// Prueba en vivo 2026-10-22: un error escrito por el portal para una persona
// (`userFacing`) no tiene que pasar por las REGLAS; sí por el filtro de texto
// técnico, porque lo interpolado adentro puede venir de una máquina.
describe('mensajeAmigable · errores marcados userFacing', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); });

    it('se muestra tal cual aunque nombre algo que una regla traduciría', () => {
        const e = Object.assign(new Error('Falta que Talento Humano decida: 1 persona con incapacidad sin validar (en Solicitudes).'), { userFacing: true });
        expect(mensajeAmigable(e, 'No se pudo actualizar el estado.')).toBe(e.message);
        const sala = Object.assign(new Error('El renglón 403 no tiene sueldo base.'), { userFacing: true });
        expect(mensajeAmigable(sala)).toBe('El renglón 403 no tiene sueldo base.');
        // Hasta el 2026-12-21 el «403» sin la marca se leía como sesión vencida:
        // los códigos de puros dígitos ya sólo se comparan contra code/status.
        expect(mensajeAmigable(new Error('El renglón 403 no tiene sueldo base.'))).toBe('El renglón 403 no tiene sueldo base.');
    });

    it('la marca no deja pasar un volcado interpolado', () => {
        const e = Object.assign(new Error('La ficha se guardó, pero: relation "employee_branches" does not exist'), { userFacing: true });
        expect(mensajeAmigable(e)).not.toContain('employee_branches');
        const largo = Object.assign(new Error('x'.repeat(300)), { userFacing: true });
        expect(mensajeAmigable(largo)).toBe(MENSAJE_GENERICO);
    });
});

// Revisión, 2026-12-21: las reglas comparaban códigos de puros dígitos (401,
// 413, 503, 23505…) contra el MENSAJE, y las frases propias llevan montos y
// números de documento. «Faltan $413.20» salía como «archivo demasiado grande».
describe('mensajeAmigable · un número en la frase no es un código', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); });

    const propias = [
        'Faltan $413.20 en el efectivo contado.',
        'El corte esperaba $401.00 y se contaron $380.00.',
        'La boleta 503 ya está registrada en esta caja.',
        'El traslado 23505 ya fue recibido.',
        'El pedido 1413 ya salió de Bodega.',
        'Con ese canje la venta queda bajo el mínimo a pagar ($502.50).',
        'Los puntos sólo pagan los productos que canjean: hasta $403.00 (4030 puntos) en esta venta.',
        'El total cambió de $23.50 a $57.01 desde que lo viste. Revisa la venta y envía de nuevo.',
        'Quedan $22003.00 sin depositar.',
    ];
    for (const message of propias) {
        it(`pasa tal cual: ${message}`, () => {
            expect(mensajeAmigable({ message, code: 'P0001', details: null, hint: null })).toBe(message);
        });
    }

    it('el código numérico sí se traduce cuando viene en code o status', () => {
        expect(mensajeAmigable({ message: 'algo', code: '23505' })).toBe('Ya existe un registro con esos datos.');
        expect(mensajeAmigable({ message: 'x', status: 503 })).toMatch(/servidor no está respondiendo/);
        expect(mensajeAmigable({ message: '', status: 401 })).toMatch(/sesión ya no es válida/);
        expect(mensajeAmigable({ message: 'Payload too large' })).toBe('El archivo es demasiado grande.');
    });
});

// Revisión, 2026-12-21: con el 403 en la regla de sesión y los códigos en la
// misma pasada que el texto, todo 403 salía como «sesión vencida».
describe('mensajeAmigable · el 403 no es sesión vencida', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); });

    it('un RLS del almacenamiento con status 403 dice que no hay permiso', () => {
        const e = { message: 'new row violates row-level security policy', statusCode: '403', status: 403 };
        expect(mensajeAmigable(e)).toMatch(/^No tienes permiso/);
    });
    it('la frase propia de una edge function con 403 pasa tal cual', () => {
        const e = { message: 'No tienes permiso para anular en esa sucursal.', context: { status: 403 } };
        expect(mensajeAmigable(e)).toBe('No tienes permiso para anular en esa sucursal.');
    });
    it('el 401 sigue siendo sesión vencida', () => {
        expect(mensajeAmigable({ message: '', status: 401 })).toMatch(/sesión ya no es válida/);
    });
    it('un número de boleta seguido de dos puntos no es un código técnico', () => {
        expect(mensajeAmigable({ message: 'Boleta 12345: ya registrada en esta caja.', code: 'P0001' }))
            .toBe('Boleta 12345: ya registrada en esta caja.');
    });
});

// Regla del usuario (2026-12-21): ningún error sale en inglés ni como código.
describe('mensajeAmigable · inglés y códigos sueltos', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); });

    it.each(['MISSING_FIELDS', 'PERMISSION_CHECK_FAILED', 'AUTH_UPDATE_ERROR', 'METHOD_NOT_ALLOWED'])(
        'un código solo (%s) no sale tal cual', (c) => {
            expect(mensajeAmigable(c)).toBe(MENSAJE_GENERICO);
            expect(esTextoTecnico(c)).toBe(true);
        });
    it.each(['UNAUTHORIZED', 'INVALID_TOKEN', 'MISSING_AUTH_HEADER', 'Unauthorized'])(
        '%s es sesión', (c) => {
            expect(mensajeAmigable(c)).toMatch(/sesión ya no es válida/);
        });
    it.each(['INTERNAL', 'UNHANDLED', 'UNHANDLED_ERROR', 'DB_ERROR'])('%s es el genérico', (c) => {
        expect(mensajeAmigable(c)).toBe(MENSAJE_GENERICO);
    });
    it('la frase de PGRST116 sin su código', () => {
        expect(mensajeAmigable('JSON object requested, multiple (or no) rows returned'))
            .toMatch(/^Ya no está disponible/);
    });
    it.each(['Failed to read the file', 'Invalid request body', 'Object not found', 'Could not load data',
        'the operation is not allowed'])('inglés: «%s» cae al genérico o a su regla', (t) => {
        const r = mensajeAmigable(t);
        expect(r).not.toBe(t);
        expect(esTextoTecnico(r)).toBe(false);
    });
    it('los códigos con traducción siguen traduciéndose', () => {
        expect(mensajeAmigable('FACTURA_ANULADA')).toMatch(/ya está anulada/);
        expect(mensajeAmigable('META_YA_OFICIAL')).toMatch(/ya está aprobada/);
        expect(mensajeAmigable('META_EN_APROBACION')).toMatch(/espera al gerente/);
    });
    it.each([
        'Faltan $413.20 para cerrar el corte.',
        'Boleta 12345: ya registrada en esta caja.',
        'Error al guardar el horario.',
        'Ese producto ya tiene 3 cajas en camino.',
        'Selecciona una sucursal para continuar.',
        'Total $1,250.00',
    ])('una frase propia sale tal cual: «%s»', (t) => {
        expect(mensajeAmigable({ message: t, code: 'P0001' })).toBe(t);
    });
});

// La persona leyó «Error: fetch failed: UnexpectedException: La conexión de red
// se perdió» en la app (2026-12-28): el motivo venía en español y pasaba.
describe('sin internet, cada equipo lo dice a su manera', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); });

    const TEXTOS = [
        'Error: fetch failed: UnexpectedException: La conexión de red se perdió. (at ExpoModulesCore/Promise.swift:56)',
        'fetch failed: UnexpectedException: The Internet connection appears to be offline.',
        'Error: fetch failed: java.net.UnknownHostException: Unable to resolve host "x.supabase.co": No address associated with hostname',
        'fetch failed: java.net.ConnectException: Failed to connect to /10.0.2.2:443',
        'fetch failed: java.net.SocketException: Software caused connection abort',
        'TypeError: Network request failed', 'TypeError: Failed to fetch', 'TypeError: Load failed',
        'TypeError: NetworkError when attempting to fetch resource.',
    ];
    it.each(TEXTOS)('%s', (t) => {
        expect(mensajeAmigable(new Error(t))).toMatch(/^No se pudo conectar\. Revisa el internet/);
        expect(mensajeAmigable({ message: t, details: t, code: '' })).toMatch(/^No se pudo conectar/);
        expect(mensajeAlGuardar(new Error(t))).toBe('Sin internet. Lo que escribiste sigue aquí; inténtalo de nuevo.');
        expect(textoLegible(`No se pudieron leer los cortes. ${t}`)).toMatch(/^No se pudo conectar/);
    });

    it('el que tardó de más en Android tampoco sale crudo', () => {
        expect(mensajeAmigable(new Error('fetch failed: java.net.SocketTimeoutException: timeout'))).toMatch(/^La operación tardó demasiado/);
    });

    it('una regla del portal no se vuelve «sin internet» al guardar', () => {
        expect(mensajeAlGuardar({ message: 'Ese día ya está cerrado.', code: 'P0001' })).toBe('Ese día ya está cerrado.');
    });
});

describe('textoLegible · la red de lo que pinta un texto ajeno', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.restoreAllMocks(); });

    it.each([
        'La cámara no abrió: CameraUnavailableException', 'No se guardó. Lector.kt:88',
        'There is no route to host', 'The network connection was lost.', 'Something could not be expected con un no',
    ])('no deja pasar «%s»', (t) => { expect(textoLegible(t)).not.toBe(t); });

    it('una frase propia sale igual, aunque pase de 240 letras o nombre un producto en inglés', () => {
        const larga = 'La caja no aceptó el movimiento. Revisa el monto. '.repeat(8);
        for (const t of [larga, 'No hay existencia de VITAMINA FOR MEN AND WOMEN.', 'Hubo un error al leer. Intenta de nuevo.', '', null]) expect(textoLegible(t)).toBe(t);
    });
});
