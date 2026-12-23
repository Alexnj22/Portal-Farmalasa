// Los textos de «Es el propietario» en la ficha, iguales en el portal y en la app.

export const PROPIETARIO = {
    titulo: 'Es el propietario',
    detalle: 'No lleva aguinaldo, Quincena 25, vacaciones ni liquidación.',
    planilla: 'Sale en la planilla',
    detallePlanilla: 'Apagado, no entra en la quincena: ni sueldo, ni ISSS, AFP o renta.',
};

/** Lo que se pregunta antes de cambiar la marca. */
export function preguntaDePropietario(nombre, esPropietario) {
    return esPropietario
        ? { titulo: 'Quitar la marca de propietario', texto: `${nombre} vuelve a llevar sus prestaciones y a salir en la planilla.`, boton: 'Quitar marca' }
        : { titulo: 'Marcar como propietario', texto: `${nombre} deja de llevar aguinaldo, Quincena 25, vacaciones y liquidación, y no sale en la planilla.`, boton: 'Marcar' };
}
