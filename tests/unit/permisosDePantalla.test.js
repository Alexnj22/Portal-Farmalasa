// La app comprueba el permiso de cada pantalla en un solo sitio
// (apps/mobile/permisosDePantalla.js). Estas pruebas cuidan que ninguna pantalla
// quede sin renglón y que nadie pierda una que su menú o su Inicio le ofrece.
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { enSuLugar, LIBRE, PERMISOS_DE_PANTALLA, puedeAbrir, renglonDe } from '../../apps/mobile/permisosDePantalla';
import { MODULE_MAP } from '@nucleo/constants/moduleMap';

const APP = resolve(__dirname, '../../apps/mobile');
const leer = (r) => readFileSync(join(APP, r), 'utf8');
const pantallas = (dir = '') => readdirSync(join(APP, 'app', dir), { withFileTypes: true }).flatMap((e) => {
    const r = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) return e.name === '(tabs)' ? [] : pantallas(r);
    return /\.js$/.test(e.name) && !/^(_layout|\+native-intent)/.test(e.name) ? [r.replace(/\.js$/, '')] : [];
});
const fuente = leer('pantallas.js');
const nativas = Object.fromEntries([...fuente.matchAll(/^\s*'(\/[^']*)':\s*(true|'(\/[^']*)')/gm)].map((m) => [m[1], (m[3] ?? m[1]).slice(1)]));
const fuera = new Set([...fuente.match(/FUERA_DE_LA_APP = new Set\(\[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
const cargos = JSON.parse(readFileSync(resolve(__dirname, '../../scripts/db/permisos-de-cargos.json'), 'utf8')).cargos;
const con = (...claves) => (k) => claves.includes(k);
const deCargo = (c) => (k) => (c.p[k] ?? '').includes('v');

describe('el permiso de cada pantalla de la app', () => {
    it('toda pantalla tiene su renglón, y no sobra ninguno', () => {
        const todas = pantallas();
        expect(todas.length).toBeGreaterThan(200);
        expect(todas.filter((p) => !renglonDe(p))).toEqual([]);
        const usados = new Set(todas.map(renglonDe));
        expect(Object.keys(PERMISOS_DE_PANTALLA).filter((k) => k !== '(tabs)' && !usados.has(k))).toEqual([]);
    });

    it('sólo nombra módulos que existen', () => {
        const registro = readFileSync(resolve(__dirname, '../../src/constants/permissionModules.js'), 'utf8');
        const claves = new Set(Object.values(PERMISOS_DE_PANTALLA).filter((v) => v !== LIBRE).flat());
        expect([...claves].filter((k) => !MODULE_MAP[k] && !registro.includes(`'${k}'`))).toEqual([]);
    });

    it('lo que ofrece el Menú se abre con ese mismo módulo', () => {
        const malas = Object.entries(MODULE_MAP)
            .filter(([k, m]) => !fuera.has(k) && nativas[m.path] && nativas[m.path] !== 'inicio')
            .filter(([k, m]) => !puedeAbrir(nativas[m.path], con(k))).map(([k]) => k);
        expect(malas).toEqual([]);
    });

    it('lo que ofrece Inicio se abre con el permiso de su tarjeta', () => {
        const casos = { dash_sales: ['ventas-hoy', 'monitor-ventas'], dash_cortes_sala: ['cortes'], dash_bolsas_sala: ['bolsas-sala'],
            dash_reservas: ['reservas-sala'], dash_traslados: ['traslados'], dash_bitacoras: ['bitacoras'], dash_recetas_pendientes: ['bitacoras', 'receta/[id]'],
            dash_consulta_precios: ['consulta-precios', 'precio/[id]'], dash_inv_search: ['pedir-traslado'], dash_annulment_req: ['nueva/facturas', 'nueva/factura/[id]'],
            dash_inv_movement: ['nueva/ajuste'], dash_minmax_req: ['nueva/minmax'], dash_requests: ['solicitudes'], dash_announcements: ['comunicados'] };
        for (const [permiso, rutas] of Object.entries(casos)) for (const r of rutas) expect([permiso, r, puedeAbrir(r, con(permiso))]).toEqual([permiso, r, true]);
    });

    it('ningún cargo pierde una pantalla de su menú', () => {
        for (const c of Object.values(cargos)) {
            const puede = deCargo(c);
            const pierde = Object.entries(MODULE_MAP).filter(([k, m]) => puede(k) && !fuera.has(k) && nativas[m.path] && nativas[m.path] !== 'inicio'
                && !puedeAbrir(nativas[m.path], puede)).map(([k]) => k);
            expect([c.nombre, pierde]).toEqual([c.nombre, []]);
        }
    });

    it('lo propio y lo que toca decidir lo abre cualquiera', () => {
        for (const r of ['solicitudes', 'solicitud/[id]', 'traslado/[id]', 'envio/[id]', 'mis-documentos', 'mi-perfil', 'comunicados', 'nueva/personal', 'portal']) {
            expect([r, puedeAbrir(r, () => false)]).toEqual([r, true]);
        }
    });

    it('sin el módulo no abre, y sin renglón tampoco', () => {
        expect(puedeAbrir('minmax-producto', con('ventas', 'clientes'))).toBe(false);
        expect(puedeAbrir('nomina/aguinaldo', con('payroll'))).toBe(false);
        expect(puedeAbrir('empleado/sancion', con('monitor'))).toBe(false);
        expect(puedeAbrir('una-pantalla-nueva', () => true)).toBe(false);
    });

    it('gana el renglón más largo, y los índices usan el de su carpeta', () => {
        expect(renglonDe('nomina/fila/[id]')).toBe('nomina');
        expect(renglonDe('producto/principios')).toBe('producto/principios');
        expect(renglonDe('torogoz/index')).toBe('torogoz');
        expect(renglonDe('index')).toBe('index');
    });

    it('el aviso de un documento propio lleva a Mis documentos', () => {
        expect(enSuLugar('personal')).toBe('/mis-documentos');
        expect(enSuLugar('minmax-sala')).toBeNull();
    });
});
