// El diseño nuevo vive sólo en este módulo: no lee ni guarda la preferencia de
// tema de la app, que es de las demás pantallas.
const FIJO = { modo: 'sistema', estilo: 'papel' };
export const usePreferenciaDeTema = (elegir = (s) => s) => elegir(FIJO);
