// La hoja que tapa la pantalla. En la app es el Modal de siempre; en la web se
// queda dentro de la columna (Hoja.web.js). `columna` sólo le sirve a la web.
import { Modal } from 'react-native';

// eslint-disable-next-line no-unused-vars
export default function Hoja({ columna, ...resto }) { return <Modal {...resto} />; }
