import { useEffect, useMemo, useState } from 'react';
import { necesitaFirma, signStorageUrls } from '@nucleo/utils/storageFiles';

/* La foto lista para pintar (2026-12-18).
 *
 * 46 de las 59 fichas guardan la foto como URL «pública» del bucket
 * `empleados`, que es privado desde que nació. Las pantallas que firman antes
 * de pintar se ven bien; las que pintaban `photo_url` tal cual pedían esa URL
 * cruda y el almacén contestaba 400 (unas 28 por día en los registros, desde el
 * portal en producción). Este hook firma lo que hay que firmar y, mientras
 * tanto, devuelve null para que el avatar muestre las iniciales en vez de una
 * imagen rota.
 *
 * Firma con `signStorageUrls`, que guarda las firmas 12 h en el navegador: la
 * misma foto en 40 filas es un solo pedido, y al recargar no se vuelve a pedir.
 * La promesa se recuerda 6 h por URL, menos que lo que dura la firma.
 *
 * La firmada lista también vence a las 6 h. Sin eso, una pestaña abierta
 * desde la noche pintaba primero la firma de ayer, ya vencida, mientras
 * llegaba la nueva: un 400 en los registros y un parpadeo de iniciales.
 * Pasadas 6 h se muestran las iniciales hasta que llega la nueva. */
const SEIS_HORAS = 6 * 3_600_000;   // duración, no el desfase horario
const pedidas = new Map();   // url cruda → { promesa, desde }
const listas = new Map();    // url cruda → { firmada, desde } (para no parpadear al volver a montar)

// La firmada guardada, sólo si es de hace menos de 6 h.
function lista(clave) {
  const l = listas.get(clave);
  if (!l) return null;
  if (Date.now() - l.desde < SEIS_HORAS) return l.firmada;
  listas.delete(clave);
  return null;
}

export function fotoFirmada(cruda) {
  const clave = String(cruda);
  const previa = pedidas.get(clave);
  if (previa && Date.now() - previa.desde < SEIS_HORAS) return previa.promesa;
  const promesa = signStorageUrls([clave])
    .then((mapa) => {
      const u = mapa.get(clave);
      // Si no se pudo firmar, `signStorageUrls` devuelve la cruda: esa da 400.
      const firmada = u && u !== clave ? u : null;
      if (firmada) listas.set(clave, { firmada, desde: Date.now() }); else pedidas.delete(clave);
      return firmada;
    })
    .catch(() => { pedidas.delete(clave); return null; });
  pedidas.set(clave, { promesa, desde: Date.now() });
  return promesa;
}

export function useFotoFirmada(cruda) {
  const hayQueFirmar = necesitaFirma(cruda);
  const guardada = useMemo(() => (hayQueFirmar ? lista(String(cruda)) : null), [hayQueFirmar, cruda]);
  const [leida, setLeida] = useState(null);   // { cruda, url }: la respuesta de otra foto no vale para ésta
  useEffect(() => {
    if (!hayQueFirmar) return undefined;
    let vivo = true;
    fotoFirmada(cruda).then((url) => { if (vivo) setLeida({ cruda, url }); });
    return () => { vivo = false; };
  }, [hayQueFirmar, cruda]);
  const firmada = leida?.cruda === cruda ? leida.url : guardada;
  if (!cruda) return null;
  return hayQueFirmar ? firmada : cruda;
}
