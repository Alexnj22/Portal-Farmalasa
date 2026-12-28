import Button from './Button';
import Notice from './Notice';

/** La lectura no llegó: se dice y se puede volver a pedir. `lectura`: lo que devuelve `useLectura`. */
export default function LecturaFallida({ lectura, children }) {
    return (
        <Notice variant="danger" action={<Button size="sm" variant="secondary" loading={lectura.cargando} onClick={lectura.reintentar}>Volver a intentar</Button>}>
            {children}
        </Notice>
    );
}
