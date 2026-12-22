// «Mis datos» de la app de clientes: lo que se contesta y lo que nunca sale
// completo. La lógica que escribe vive en la base (`app_datos_*`).
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DATOS_NO, enmascararDoc, enmascararTel } from '../../supabase/functions/_shared/misDatos.ts';

const FUENTE = fs.readFileSync('supabase/functions/app-clientes/index.ts', 'utf8');
const ACCIONES = ['mis_datos', 'giros_buscar', 'guardar_nacimiento', 'guardar_contribuyente', 'cambiar_telefono'];
// Los del contrato con la app: uno nuevo no lo sabría mostrar.
const MOTIVOS = ['datos', 'distrito', 'no_coinciden', 'mismo_numero', 'numero_no_sirve', 'limite', 'muchos_intentos',
    'en_otra_cuenta', 'codigo', 'codigo_vencido', 'sin_ficha', 'sin_sesion', 'dui_por_confirmar', 'no_enviado'];

describe('mis datos', () => {
    it('el documento y el teléfono salen tapados', () => {
        expect(enmascararTel('7123-4567')).toBe('••••-4567');
        expect(enmascararTel('')).toBeNull();
        expect(enmascararDoc('01234567-8')).toBe('••••••67-8');
        expect(enmascararDoc('0614-120390-101-6')).toBe('•••••••••••01-6');
        expect(enmascararDoc('12')).toBeNull();
    });
    it('todo «no» trae mensaje y un motivo del contrato', () => {
        for (const [k, v] of Object.entries(DATOS_NO)) {
            expect(v.ok, k).toBe(false);
            expect(MOTIVOS, k).toContain(v.motivo);
            expect(v.mensaje.length, k).toBeGreaterThan(10);
        }
    });
    it('con la sesión del código o sin «DUI visto» sólo entra el catálogo de actividades', () => {
        const listas = [...FUENTE.matchAll(/(?:CON_CODIGO|SIN_DUI_VISTO)\w*\s*=\s*new Set\(\[([\s\S]*?)\]\)/g)].map(m => m[1]).join();
        const compartida = fs.readFileSync('supabase/functions/_shared/registroCliente.ts', 'utf8');
        expect(listas + compartida).toContain("'resumen'".replaceAll("'", '"'));
        for (const a of ACCIONES.filter((x) => x !== 'giros_buscar')) expect(listas + compartida, a).not.toContain(`"${a}"`);
        // El catálogo público sí, pero sólo sin «DUI visto»: con el código del ticket no.
        expect(compartida).toContain('"giros_buscar"');
        expect(listas).not.toContain('"giros_buscar"');
    });
    it('el teléfono sólo queda verificado si el código se comprobó', () => {
        const cambio = FUENTE.slice(FUENTE.indexOf('// cambiar_telefono\n'), FUENTE.indexOf('accion === "reservar_carrito"'));
        expect(cambio).toContain('probado ? "whatsapp" : "conocido"');
        expect(cambio).not.toContain('body?.reto ? "whatsapp"');
        expect(cambio).toContain('exigeCodigoWhatsapp(customerId, true)');
    });
    it('un código para cambiar de número no abre sesión', () => {
        const entrada = FUENTE.slice(FUENTE.indexOf('accion === "verificar_entrada"'), FUENTE.indexOf('accion === "verificar_entrada"') + 3500);
        expect(entrada).toContain('al_verificar?.cambio_telefono');
    });
});
