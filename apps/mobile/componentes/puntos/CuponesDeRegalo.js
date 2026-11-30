// El control de los cupones de regalo, NATIVO — `CuponesDeRegalo` del Resumen
// de Puntos en el portal (2026-11-30). Un código para todos que el cliente
// escribe en su app; aquí, por promoción, cuántos lo canjearon y qué pasó con
// esos puntos. La base cuenta (`puntos_promocion_canjes`); aquí no se suma nada.
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { fetchCanjesDePromociones } from '@nucleo/data/puntos';
import { dolaresDePuntos, puntosTexto } from '@nucleo/utils/puntosTexto';
import { fechaTexto } from '@nucleo/utils/fecha';
import { rango12 } from '@nucleo/utils/hora';
import { Dato, Seccion } from '../formulario/Piezas';

const pts = puntosTexto;

export default function CuponesDeRegalo() {
  const [lista, setLista] = useState([]);

  useEffect(() => {
    let vivo = true;
    fetchCanjesDePromociones()
      .then((r) => { if (vivo) setLista(r.filter((p) => p.codigo)); })
      .catch((e) => { console.error('puntos_promocion_canjes:', e?.message ?? e); });
    return () => { vivo = false; };
  }, []);

  if (!lista.length) return null;
  return (
    <View style={{ marginHorizontal: 16, gap: 10 }}>
      {lista.map((p) => (
        <Seccion key={p.clave} titulo={`${p.nombre} · ${p.codigo}`}
          pie={`${fechaTexto(p.inicia_at, { weekday: 'long', day: 'numeric', month: 'long' })}, ${rango12(p.inicia_at, p.termina_at)} · ${pts(p.puntos)} puntos que duran ${p.dias_vigencia} días`}>
          <Dato primero rotulo="Canjeados" valor={`${pts(p.canjeados)} personas`} fuerte />
          <Dato rotulo="Puntos dados" valor={`${pts(p.puntos_dados)} (${dolaresDePuntos(p.puntos_dados)})`} />
          <Dato rotulo="Usados" valor={pts(p.puntos_usados)} />
          <Dato rotulo="Por usar" valor={pts(p.puntos_vigentes)} />
          <Dato rotulo="Vencidos" valor={pts(p.puntos_vencidos)} />
          {/* Los premios del sorteo (2026-11-30): salieron de su cupo y retirados. */}
          {(p.premios ?? []).map((pr) => (
            <Dato key={pr.nombre} rotulo={pr.nombre} valor={`${pts(pr.salieron)} de ${pts(pr.cupo)} · ${pts(pr.entregados)} retirados`} />
          ))}
        </Seccion>
      ))}
    </View>
  );
}
