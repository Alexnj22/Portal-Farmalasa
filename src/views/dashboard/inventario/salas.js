// Las tres tablas de salas que necesitan tanto la baldosa como el panel.
//
// Viven acá desde el 2026-08-23, cuando el cuerpo del buscador se separó del
// azulejo para sacarlo del cierre estático del Inicio. Antes eran constantes de
// módulo dentro de `WidgetInventorySearch.jsx`, así que al partir el archivo
// había que elegir entre duplicarlas —dos verdades sobre el orden de las salas,
// que es exactamente la clase de cosa que se desincroniza sola— o dejarlas de un
// lado y que el otro las importara, cerrando un ciclo entre los dos archivos.
// Un tercer archivo sin dependencias resuelve las dos.


// Los nombres y el mapa sala↔sucursal son los de `constants/erp.js`: acá
// había una copia idéntica de cada uno.
export { ERP_NAMES as ERP_BRANCH_MAP, BRANCH_A_ERP as MI_ERP_POR_BRANCH } from '@nucleo/constants/erp';

// El orden de sucursales del portal: Bodega al final (usuario, 2026-12-28). Es
// el único orden del widget: el detalle y las alternativas recorren lo que
// devuelve `groupInventory`, que sale ordenado por esta lista.
export { ERP_ORDEN as BRANCH_ORDER } from '@nucleo/constants/erp';
