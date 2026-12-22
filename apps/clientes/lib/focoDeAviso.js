// El foco de los avisos en la web (componentes/AlertaWeb.js). Sin imports: se prueba solo.

/**
 * Qué botón toma el foco al abrir: el principal (el último que no cancela).
 * Si alguno es peligroso (`destructive`), el de cancelar: un segundo Enter, o
 * dejarlo apretado, no puede confirmar un borrado.
 */
export function botonConFoco(botones) {
  if (botones.some((b) => b.style === 'destructive')) {
    return botones.find((b) => b.style === 'cancel') ?? botones.find((b) => b.style !== 'destructive');
  }
  return [...botones].reverse().find((b) => b.style !== 'cancel') ?? botones[0];
}
