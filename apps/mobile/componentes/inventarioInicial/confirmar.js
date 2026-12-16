// El aviso de «contado» del inventario inicial: un golpe y un tono corto, para
// saber sin mirar que el producto quedó. El tono respeta el interruptor de
// silencio del teléfono (no se cambia el modo de audio de la app).
//
// `expo-audio` es NATIVO: una compilación vieja puede no traerlo, y entonces
// sólo vibra (como en `componentes/chat/Voz.js`).
import * as Haptics from 'expo-haptics';

let Audio = null;
// eslint-disable-next-line global-require
try { Audio = require('expo-audio'); } catch { Audio = null; }

let reproductor = null;
function tono() {
  if (!Audio?.createAudioPlayer) return;
  try {
    // eslint-disable-next-line global-require
    if (!reproductor) reproductor = Audio.createAudioPlayer(require('../../assets/sonidos/contado.wav'));
    reproductor.seekTo(0);
    reproductor.play();
  } catch { /* sin sonido: queda la vibración */ }
}

/** Quedó guardado. */
export function avisarContado() {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
  tono();
}
/** Quedó en el teléfono, esperando señal. */
export function avisarEnEspera() {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(() => {});
  tono();
}
/** No se pudo. */
export function avisarFallo() {
  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
}
