// El regalo de una promoción de puntos, NATIVO — `RegalarPromocion` de la
// cuenta del cliente en el portal (2026-11-30). Una cantidad fija, una vez por
// persona y con su propio vencimiento. La base decide si se puede
// (`puntos_regalar_promocion`); acá sólo se ofrece el botón cuando hay una
// promoción vigente hoy y se confirma lo que va a pasar.
import { useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { fetchPromocionesDePuntos, regalarPromocionDePuntos } from '@nucleo/data/puntos';
import { puntosTexto } from '@nucleo/utils/puntosTexto';
import { fechaTexto } from '@nucleo/utils/fecha';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { Aviso, BotonGrande } from '../formulario/Piezas';
import { MARCA } from '../inicio/marca';
import { fallo, listo, trabajando } from '../Progreso';

const pts = puntosTexto;
const larga = (f) => fechaTexto(f, { weekday: 'long', day: 'numeric', month: 'long' });

export default function RegalarPromocion({ customerId, nombre, version, onHecho }) {
  const [promociones, setPromociones] = useState([]);
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    let vivo = true;
    fetchPromocionesDePuntos(customerId).then((r) => { if (vivo) setPromociones(r); });
    return () => { vivo = false; };
  }, [customerId, version]);

  if (!promociones.length) return null;

  const regalar = (p) => Alert.alert(`¿Regalarle ${pts(p.puntos)} puntos?`,
    `${nombre} · ${p.nombre}. Puede usarlos hasta el ${larga(p.vence_el)}. Después vencen.`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Regalar', onPress: async () => {
        setGuardando(true);
        trabajando('Regalando…');
        try {
          const r = await regalarPromocionDePuntos({ customerId, clave: p.clave }, { nombre, desde: 'app' });
          listo('Puntos regalados', `Ahora tiene ${pts(r?.saldo)} puntos. Vencen el ${larga(r?.vence_el)}.`);
          onHecho?.();
        } catch (e) {
          fallo('No se pudo regalar', mensajeAmigable(e));
        } finally { setGuardando(false); }
      } },
    ]);

  return promociones.map((p) => (p.recibido_el
    ? <Aviso key={p.clave} texto={`Ya recibió el ${p.nombre.toLowerCase()} (${fechaTexto(p.recibido_el, { day: 'numeric', month: 'short' })}).`} />
    : <BotonGrande key={p.clave} texto={guardando ? 'Regalando…' : `Regalar ${pts(p.puntos)} puntos`}
        color={MARCA.verde} deshabilitado={guardando} onPress={() => regalar(p)} />));
}
