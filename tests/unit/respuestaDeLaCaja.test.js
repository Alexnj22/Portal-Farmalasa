// ¿Qué contestó la caja? Sólo un JSON legible con HTTP 200 y un `typeinfo`
// que no es Success es un rechazo; todo lo demás es «no se sabe».
import { describe, it, expect } from 'vitest';
import { clasificarRespuesta } from '../../supabase/functions/_shared/respuestaDeLaCaja.ts';

describe('clasificarRespuesta', () => {
    it('Success con 200 es éxito', () => {
        expect(clasificarRespuesta(200, '{"typeinfo":"Success","id_mov":"123"}')).toBe('exito');
        expect(clasificarRespuesta(200, '{"typeinfo":"success"}')).toBe('exito');
    });
    it('Error con 200 y JSON legible es rechazo', () => {
        expect(clasificarRespuesta(200, '{"typeinfo":"Error","msg":"Monto invalido"}')).toBe('rechazo');
        expect(clasificarRespuesta(200, '{"detalles":null,"typeinfo":"Warning","msg":"x"}')).toBe('rechazo');
    });
    it('la página HTML de un proxy no es rechazo', () => {
        expect(clasificarRespuesta(502, '<html><body>502 Bad Gateway</body></html>')).toBe('ilegible');
        expect(clasificarRespuesta(200, '<html><body>Iniciar sesión</body></html>')).toBe('ilegible');
    });
    it('un cuerpo vacío o cortado no es rechazo', () => {
        expect(clasificarRespuesta(200, '')).toBe('ilegible');
        expect(clasificarRespuesta(200, '{"typeinfo":"Err')).toBe('ilegible');
    });
    it('un 504, aunque traiga JSON de error, no es rechazo', () => {
        expect(clasificarRespuesta(504, '{"typeinfo":"Error","msg":"timeout"}')).toBe('ilegible');
    });
    it('un aviso de PHP antes del JSON no es rechazo', () => {
        expect(clasificarRespuesta(200, '<br /><b>Warning</b>: x in y.php\n{"typeinfo":"Error"}')).toBe('ilegible');
    });
    it('JSON sin typeinfo, o con typeinfo que no es texto, no es rechazo', () => {
        expect(clasificarRespuesta(200, '{"msg":"algo"}')).toBe('ilegible');
        expect(clasificarRespuesta(200, '{"typeinfo":0}')).toBe('ilegible');
        expect(clasificarRespuesta(200, '[]')).toBe('ilegible');
        expect(clasificarRespuesta(200, 'null')).toBe('ilegible');
    });
});
