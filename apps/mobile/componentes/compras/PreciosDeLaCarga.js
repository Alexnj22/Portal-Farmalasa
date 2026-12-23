// Cómo quedan los otros precios cuando la compra cambia el Regular (gemelo de
// `purchases/PreciosDeLaCarga.jsx`, 2026-12-22). Se ve antes de cargar y se
// guarda exactamente esto. Lo que quedaría bajo el costo va en rojo.
import { Text, View } from 'react-native';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { colorSistema } from '../Formulario';
import { Seccion } from '../formulario/Piezas';
import { MARCA } from '../inicio/marca';

function Precio({ rotulo, antes, despues, malo = false }) {
  const cambia = Math.abs(Number(antes) - Number(despues)) > 0.004;
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
      <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{rotulo}</Text>
      <Text style={{ color: malo ? MARCA.rojo : colorSistema.texto, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
        {cambia ? <Text style={{ color: colorSistema.texto2, fontWeight: '400' }}>{`${formatMoney(antes)}  →  `}</Text> : null}
        {formatMoney(despues)}
      </Text>
    </View>
  );
}

export default function PreciosDeLaCarga({ precios }) {
  const productos = (precios ?? []).filter((p) => p.cambios?.length || p.avisos?.length);
  if (!productos.length) return null;
  return (
    <Seccion titulo="Precios que cambian" pie="Al cargar, estos precios llegan a la caja en unos minutos.">
      {productos.map((p, i) => (
        <View key={p.product_id} style={{ gap: 8, paddingTop: i ? 12 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
          <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{p.nombre}</Text>
          {p.presentaciones
            .filter((x) => x.regular !== x.regular_antes || x.precios.some((c) => c.antes !== c.despues || c.motivo === 'bajo_costo'))
            .map((x) => (
              <View key={x.id_presentacion} style={{ gap: 3 }}>
                <Text style={{ color: colorSistema.texto2, fontSize: 13, fontWeight: '600' }}>{`${x.descripcion}${x.nueva ? ' · nueva' : ''}`}</Text>
                <Precio rotulo="Regular" antes={x.nueva ? x.regular : x.regular_antes} despues={x.regular} />
                {x.precios.map((c) => <Precio key={c.lista} rotulo={c.nombre} antes={x.nueva ? c.despues : c.antes} despues={c.despues} malo={c.motivo === 'bajo_costo'} />)}
              </View>
            ))}
          {p.avisos.map((t) => (
            <Text key={t} style={{ color: /bajo el costo/.test(t) ? MARCA.rojo : MARCA.ambar, fontSize: 13, fontWeight: '600' }}>{t}</Text>
          ))}
        </View>
      ))}
    </Seccion>
  );
}
