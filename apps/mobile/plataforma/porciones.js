// En la app todo el código ya viene dentro: no hay nada que bajar ni reintentar.
// El gemelo de la web es `src/plataforma/porciones.js`.
export const bajarPorcion = (importar, nombre) => async () => (await importar())[nombre];
