// El lote y el vencimiento que trae la caja, NATIVO — gemelo de
// `src/views/traslados/LoteDeLaCaja.jsx` (2026-11-13). Se pide cuando lo que
// sale de la sala no los trae: un regulado sin lote asignado (lote + vence) o un
// perecedero sin control de lote y sin fecha (`soloVence`: sólo el vence).
//
// La regla es la del núcleo (`utils/loteDeCaja`), no se repite acá: qué falta,
// el choque con un lote ya registrado y la fecha que viaja. El valor es
// `{ lote, vence: 'AAAA-MM', nuevo?, envio }`; `envio` lo pone este componente
// (`{ lote, vence: 'AAAA-MM-DD' }` cuando se puede mandar, `null` mientras no).
//
// Para CORREGIR un lote (`app/corregir-lote.js`), los dos agregados del gemelo
// web, que nadie más usa:
//   · `excluir` ({ lote, fecha }): el par que se corrige no cuenta como
//     «registrado» (si no, corregirle la fecha chocaría consigo mismo).
//   · `permitirOtraFecha`: con el mismo número registrado con otra fecha,
//     además de «Usar …» ofrece «Esa fecha también está mal».
import { useEffect, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { Presionable as Pressable } from './Tocable';
import { fetchLotesConocidosDeProducto } from '@nucleo/data/traslados';
import {
  choqueDeLote, loteDeCajaParaEnviar, motivoDeLoteDeCaja, motivoDeVenceDeCaja, venceDeCajaParaEnviar,
} from '@nucleo/utils/loteDeCaja';
import { venceNormal } from '@nucleo/utils/cobroDeAplicacion';
import { colorSistema } from './Formulario';
import { Aviso, Campo } from './formulario/Piezas';
import { MARCA } from './inicio/marca';

export const LOTE_DE_CAJA_VACIO = { lote: '', vence: '' };

const mesAnio = (v) => { const [a, m] = String(v).split('-'); return `${m}/${a}`; };

/** Lo que se escribe como MM/AAAA, guardado como AAAA-MM (lo que lee la regla). */
const aGuardado = (t) => {
  const limpio = String(t).replace(/[^\d/]/g, '').slice(0, 7);
  const v = venceNormal(limpio);
  return /^\d{4}-\d{2}$/.test(v) ? v : limpio;
};
const aPantalla = (v) => (/^\d{4}-\d{2}$/.test(String(v)) ? mesAnio(v) : String(v ?? ''));

function Chip({ texto, onPress, color = MARCA.azulClaro }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => ({
      minHeight: 44, justifyContent: 'center', paddingHorizontal: 12, borderRadius: 22,
      borderWidth: 1, borderColor: color, opacity: pressed ? 0.6 : 1,
    })}>
      <Text style={{ color, fontSize: 14, fontWeight: '600' }}>{texto}</Text>
    </Pressable>
  );
}

export default function LoteDeLaCaja({
  erpProductId, producto, valor, onChange, soloVence = false, excluir = null, permitirOtraFecha = false,
}) {
  // Mientras no se lee la lista no se sabe qué lotes hay. No es lo mismo que
  // «no hay ninguno»: con la lista vacía mientras carga, una fecha que choca se
  // daba por buena por un instante y se podía guardar (2026-12-21).
  const [leido, setLeido] = useState(null);
  const [intento, setIntento] = useState(0);
  const cual = `${erpProductId}|${intento}`;
  useEffect(() => {
    if (soloVence) return undefined;
    let vivo = true;
    fetchLotesConocidosDeProducto(erpProductId, { lanzar: true })
      .then((lista) => { if (vivo) setLeido({ cual, lista: lista ?? [] }); })
      .catch(() => { if (vivo) setLeido({ cual, lista: null }); });
    return () => { vivo = false; };
  }, [erpProductId, soloVence, cual]);
  const lista = leido?.cual === cual ? leido.lista : undefined;
  const fallo = !soloVence && lista === null;
  const esperando = !soloVence && !lista;
  const todos = useMemo(() => lista ?? [], [lista]);
  const exLote = String(excluir?.lote ?? '').trim().toUpperCase();
  const exFecha = String(excluir?.fecha ?? '').slice(0, 10);
  const conocidos = useMemo(() => (exLote
    ? todos.filter((c) => !(c.lote === exLote && c.fecha === exFecha))
    : todos), [todos, exLote, exFecha]);

  const choqueCrudo = soloVence ? null : choqueDeLote(valor, conocidos);
  // «Esa fecha también está mal»: sólo vale mientras siga siendo el MISMO
  // número que chocó; si cambia lo escrito, se vuelve a preguntar.
  const otraFechaVale = permitirOtraFecha && choqueCrudo?.mismoNumero
    && valor?.otraFecha === String(valor?.lote || '').trim().toUpperCase();
  const choque = otraFechaVale ? null : choqueCrudo;
  const motivo = soloVence || otraFechaVale ? motivoDeVenceDeCaja(valor) : motivoDeLoteDeCaja(valor, conocidos);
  const envio = motivo || esperando ? null
    : soloVence ? venceDeCajaParaEnviar(valor)
    : otraFechaVale ? { lote: String(valor.lote).trim().toUpperCase(), vence: venceDeCajaParaEnviar(valor).vence }
    : loteDeCajaParaEnviar(valor, conocidos);
  const tocado = Boolean(valor?.lote || valor?.vence);

  const envioLote = envio ? envio.lote : null;
  const envioVence = envio?.vence ?? null;
  useEffect(() => {
    if ((valor?.envio?.lote ?? null) !== envioLote || (valor?.envio?.vence ?? null) !== envioVence)
      onChange({ ...valor, envio: envioVence ? { lote: envioLote, vence: envioVence } : null });
  }, [envioLote, envioVence, valor, onChange]);

  const usar = (c) => onChange({ lote: c.lote, vence: c.vence, envio: valor?.envio ?? null });
  const escrito = String(valor?.lote || '').trim().toUpperCase();
  const sugeridos = soloVence ? [] : conocidos
    .filter((c) => !escrito || c.lote.startsWith(escrito))
    .slice(0, 6);

  return (
    <View style={{ gap: 8 }}>
      {!soloVence ? (
        <>
          <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Lote de la caja</Text>
          <Campo multiline={false} value={valor?.lote ?? ''} autoCapitalize="characters" autoCorrect={false}
            accessibilityLabel={`Lote de ${producto}`} placeholder="Lote"
            onChangeText={(t) => {
              const lote = t.toUpperCase();
              const c = conocidos.find((k) => k.lote === lote);
              onChange({ ...valor, lote, nuevo: false, ...(c && !valor?.vence ? { vence: c.vence } : {}) });
            }} />
          {sugeridos.length && !(sugeridos.length === 1 && sugeridos[0].lote === escrito) ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {sugeridos.map((c) => (
                <Chip key={`${c.lote}|${c.fecha}`} texto={`${c.lote} · ${mesAnio(c.vence)}`} onPress={() => usar(c)} />
              ))}
            </View>
          ) : null}
        </>
      ) : null}
      <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Vencimiento de la caja</Text>
      <Campo multiline={false} value={aPantalla(valor?.vence)} placeholder="MM/AAAA" keyboardType="numbers-and-punctuation"
        accessibilityLabel={`Vencimiento de ${producto}`}
        onChangeText={(t) => onChange({ ...valor, ...(soloVence ? { lote: '' } : {}), vence: aGuardado(t), nuevo: false })} />
      {choque ? (
        <View style={{ gap: 8 }}>
          <Aviso tono="cuidado" texto={choque.mismoNumero
            ? `El lote ${choque.lote} ya está registrado con vencimiento ${mesAnio(choque.vence)}. Un lote tiene un solo vencimiento. Revisa la caja.`
            : `¿Es el lote ${choque.lote} · ${mesAnio(choque.vence)}? Se parece al que escribiste.`} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Chip texto={`Usar ${choque.lote} · ${mesAnio(choque.vence)}`} onPress={() => usar(choque)} />
            {!choque.mismoNumero ? (
              <Chip texto="No, es otro lote" color={colorSistema.texto2} onPress={() => onChange({ ...valor, nuevo: true })} />
            ) : null}
            {choque.mismoNumero && permitirOtraFecha ? (
              <Chip texto="Esa fecha también está mal" color={MARCA.ambar}
                onPress={() => onChange({ ...valor, otraFecha: String(valor?.lote || '').trim().toUpperCase() })} />
            ) : null}
          </View>
        </View>
      ) : fallo ? (
        <View style={{ gap: 8, alignItems: 'flex-start' }}>
          <Aviso tono="cuidado" texto="No pudimos leer los lotes registrados." />
          <Chip texto="Reintentar" onPress={() => setIntento((n) => n + 1)} />
        </View>
      ) : motivo ? (
        <Aviso tono={tocado ? 'cuidado' : 'nota'} texto={motivo} />
      ) : esperando ? (
        <Aviso tono="nota" texto="Revisando los lotes registrados…" />
      ) : otraFechaVale ? (
        <Aviso tono="nota" texto={`El lote ${choqueCrudo.lote} sigue registrado con ${mesAnio(choqueCrudo.vence)}: corrígelo también.`} />
      ) : null}
    </View>
  );
}
