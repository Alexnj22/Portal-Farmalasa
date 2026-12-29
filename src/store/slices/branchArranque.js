// Lo de esta porción que hace falta para ABRIR el portal. Lo demás vive en
// `branchSlice.js` y se baja al primer uso (ver `porcionesDiferidas.js`).
import { supabase } from '../../supabaseClient';
import { safeJsonParse, CACHE_KEYS } from '../utils';
import * as almacen from '@plataforma/almacen';
import { ordenarSucursales } from '../../constants/erp';

// Siempre en el orden del negocio: de aquí sale casi toda lista de sucursales.
export const persistBranches = (filas) => {
    const branches = ordenarSucursales(filas);
    almacen.guardar(CACHE_KEYS.BRANCHES, JSON.stringify(branches));
    return branches;
};

export const createBranchArranque = (set) => ({
    branches: ordenarSucursales(safeJsonParse(almacen.leer(CACHE_KEYS.BRANCHES), [])),
    
    // 🔴 NUEVO: ESTADO GLOBAL PARA EL HISTORIAL (Vital para que no requiera F5)
    branchHistory: {}, 

    setBranches: (updater) => set((state) => {
        const next = typeof updater === 'function' ? updater(state.branches) : updater;
        return { branches: persistBranches(next) };
    }),

    validateKioskToken: async (deviceId, token) => {
        // Auditoría 2026-07 (0B.8): antes hacía SELECT directo sobre kiosk_devices,
        // que requería una policy anon SELECT true (cualquiera sin sesión leía toda
        // la tabla). Ahora valida server-side vía RPC SECURITY DEFINER.
        //
        // 7B.8: distinguir "la RPC respondió que NO" (dispositivo revocado/token
        // inválido — negativo real) de "la RPC no pudo ejecutarse" (sin conexión,
        // timeout, etc.). useKioskDevice.js depende de esta distinción para no
        // desvincular un kiosco solo porque se quedó sin internet un momento.
        const { data, error } = await supabase.rpc('verify_kiosk_device', {
            p_device_id: deviceId,
            p_device_token: token,
        });

        if (error) {
            return { authorized: false, networkError: true, message: error.message };
        }
        return { authorized: Array.isArray(data) && data.length > 0, networkError: false };
    },
});
