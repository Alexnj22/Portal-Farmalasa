import { useCallback, useEffect, useRef } from 'react';
import { fetchInventorySyncLogRecent } from '../data/inventory';
import { useRefrescoEnVivo } from './useRefrescoEnVivo';
import { CADA_CUANTO_SE_MIRA, salasCaidas, veEstadoDeDatos } from '../utils/estadoDeSincronizacion';
import { useToastStore } from '../store/toastStore';
import { useAuth } from '../context/AuthContext';
import { mensajeAmigable } from '../utils/errorMessages';
import { fireBrowserNotif } from '@plataforma/browserNotif';
import { ERP_NAMES } from '../constants/erp';

// Se monta UNA vez en AppLayout y avisa cuando una sucursal lleva varias
// corridas seguidas sin entregar el inventario.
//
// Desde el 2026-12-21 lo recibe una sola persona (`veEstadoDeDatos`, a pedido
// del usuario) y ya no escucha la tabla en tiempo real: mira las corridas
// recientes cada 5 minutos, sólo con la pestaña a la vista. Para los demás no
// hay consulta ni canal.
//
// Ya NO escucha `announcements` (2026-08-01). Había DOS suscripciones al mismo
// INSERT —ésta y el canal `announcements-live` que abre `fetchBoot`— y las dos
// hacían toast, con textos distintos, para el mismo aviso. Como el store de
// toasts tiene un solo espacio, el que veía el usuario dependía de cuál llegara
// última. Quedó la de `fetchBoot`, que además mantiene la lista de avisos: es
// la que tiene que existir sí o sí, y ahora también dispara la notificación del
// sistema operativo que antes salía de acá.
// Corridas seguidas sin entrar antes de avisar. El cron es de 1 minuto: son
// ~3 minutos con el inventario de la sucursal congelado.
const FALLAS_PARA_AVISAR = 3;

export function useSyncMonitor() {
  const showToast = useToastStore(s => s.showToast);
  const { user } = useAuth();
  const ve = veEstadoDeDatos(user);
  // Salas por las que ya se avisó en esta caída: una vez por caída, no cada
  // vez que se mira. Sale de la lista cuando vuelve a entrar una corrida.
  const avisadas = useRef(new Set());

  const mirar = useCallback(async () => {
    const { data, error } = await fetchInventorySyncLogRecent();
    if (error || !data) { if (error) console.warn('[useSyncMonitor]', error.message); return; }
    const caidas = new Set(salasCaidas(data, FALLAS_PARA_AVISAR));
    for (const sala of [...avisadas.current]) if (!caidas.has(sala)) avisadas.current.delete(sala);
    for (const sala of caidas) {
      if (avisadas.current.has(sala)) continue;
      avisadas.current.add(sala);
      // El texto crudo del cron queda en la tabla para quien depura; aquí se
      // dice qué pasó. El timeout se traduce aquí: quien no respondió fue la
      // sucursal, no la conexión de quien lo lee.
      const fila = data.find((f) => f.erp_sucursal_id === sala && !f.success);
      const sucursal = ERP_NAMES[sala] ?? `Sucursal ${sala}`;
      const title = `Inventario sin actualizar · ${sucursal}`;
      const causa = /timed out|timeout|aborted/i.test(fila?.error_msg ?? '')
        ? 'La sucursal no está respondiendo a tiempo.'
        : mensajeAmigable(fila?.error_msg || null, 'No se pudo traer el inventario de esta sucursal.');
      const body = `${causa} Van ${FALLAS_PARA_AVISAR} o más intentos seguidos sin actualizarse; se sigue reintentando cada minuto.`;
      showToast(title, body, 'error');
      fireBrowserNotif(`Farmalasa · ${title}`, body, `sync-fail-${sala}`);
    }
  }, [showToast]);

  useEffect(() => { if (ve) mirar(); }, [ve, mirar]);
  useRefrescoEnVivo(mirar, { ms: CADA_CUANTO_SE_MIRA, activo: ve });
}
