import { describe, expect, it } from 'vitest';
import { formaDelPanel } from '../../supabase/functions/_shared/panelDeCredito.ts';

const panel = (tabla) => `<div><h4>MARIA PEREZ</h4><input type="hidden" id="id_factura" value="3098"><input id="monto" value="12.50">
  <select id="tipo_doc"></select>${tabla}<button id="99123">x</button></div>`;

describe('forma de la página de abonos', () => {
    it('distingue tabla vacía, tabla con filas y sin tabla', () => {
        expect(formaDelPanel(panel('<table><tbody id="appas"></tbody></table>'), '3098')).toMatchObject({ tabla: true, cierra: true, filas: 0, menciona_credito: true, pide_clave: false });
        expect(formaDelPanel(panel('<table><tbody id="appas"><tr><td>1</td></tr></tbody></table>'), '3098').filas).toBe(1);
        expect(formaDelPanel(panel(''), '3098')).toMatchObject({ tabla: false, filas: null });
    });
    it('la entrada del sistema se reconoce', () => {
        expect(formaDelPanel('<input id="username"><input type="password" id="password">', '3098')).toMatchObject({ pide_clave: true, tabla: false, menciona_credito: false });
    });
    it('no deja salir nada del cliente', () => {
        const s = JSON.stringify(formaDelPanel(panel('<table><tbody id="appas"><tr><td>PORTAL A1</td><td>$5.00</td></tr></tbody></table>'), '3098'));
        for (const dato of ['MARIA', 'PEREZ', '12.50', '5.00', 'PORTAL', '99123']) expect(s).not.toContain(dato);
    });
});
