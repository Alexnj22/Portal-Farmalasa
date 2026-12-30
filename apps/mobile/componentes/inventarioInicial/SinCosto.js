// Los productos contados que no tienen costo, para escribirlo. Sale en «Costos»,
// también después de aprobar. Sólo lo abre quien ve costos.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { ponerCostoDeInventarioInicial, sinCostoEnInventarioInicial } from '@nucleo/data/inventarioInicial';
import { aNumero } from '@nucleo/utils/lotesDeLaHoja';
import { formatQty } from '@nucleo/utils/formatNumber';
import { SOLO_COMPLETA_EL_TOTAL } from '@nucleo/utils/inventarioInicial';
import { fallo, listo } from '../Progreso';
import { colorSistema } from './piel/Formulario';
import { Aviso, BotonGrande, Campo, Seccion } from './piel/Piezas';

const DE_A = 30;

export default function SinCosto({ inventarioId, onCambio }) {
  const [productos, setProductos] = useState(null);
  const [error, setError] = useState(null);
  const [escritos, setEscritos] = useState({});
  const [ver, setVer] = useState(DE_A);
  const [guardando, setGuardando] = useState(false);
  const vivo = useRef(true);
  useEffect(() => { vivo.current = true; return () => { vivo.current = false; }; }, []);
  const leer = useCallback(async () => {
    const r = await sinCostoEnInventarioInicial(inventarioId);
    if (!vivo.current) return;
    setError(r.error);
    if (!r.error) setProductos(r.productos);
  }, [inventarioId]);
  useEffect(() => { leer(); }, [leer]);

  const listos = (productos ?? []).filter((p) => aNumero(escritos[p.id]) > 0);
  const guardar = async () => {
    setGuardando(true);
    let bien = 0; let mal = null;
    for (const p of listos) {
      const r = await ponerCostoDeInventarioInicial(inventarioId, p.id, null, aNumero(escritos[p.id]));
      if (r.error) { mal = r.error; break; }
      bien += 1;
      setEscritos((x) => { const n = { ...x }; delete n[p.id]; return n; });
    }
    setGuardando(false);
    if (mal) fallo('Falta guardar', mal); else listo('Costos guardados', `${bien} ${bien === 1 ? 'producto' : 'productos'}`);
    if (bien) { leer(); onCambio?.(); }
  };

  if (error && !productos) return (
    <View style={{ gap: 10 }}><Aviso tono="freno" texto={`No se pudo leer qué falta. ${error}`} /><BotonGrande texto="Intentar de nuevo" borde onPress={leer} /></View>
  );
  if (!productos?.length) return null;
  return (
    <Seccion titulo={`Sin costo (${formatQty(productos.length)})`} pie="El costo va por unidad.">
      <Text style={{ color: colorSistema.texto2, fontSize: 14, paddingBottom: 6 }}>{SOLO_COMPLETA_EL_TOTAL}</Text>
      {productos.slice(0, ver).map((p, i) => (
        <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{p.nombre}</Text>
            <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{`${formatQty(p.unidades)} ${p.unidades === 1 ? 'unidad' : 'unidades'}`}</Text>
          </View>
          <View style={{ width: 110 }}>
            <Campo multiline={false} value={escritos[p.id] ?? ''} placeholder="$" keyboardType="decimal-pad" accessibilityLabel={`Costo por unidad de ${p.nombre}`}
              onChangeText={(v) => setEscritos((x) => ({ ...x, [p.id]: v }))} />
          </View>
        </View>
      ))}
      {productos.length > ver ? <BotonGrande texto="Ver más" borde onPress={() => setVer(ver + DE_A)} /> : null}
      {listos.length ? <BotonGrande texto={guardando ? 'Guardando…' : listos.length === 1 ? 'Guardar 1 costo' : `Guardar ${listos.length} costos`} deshabilitado={guardando} onPress={guardar} /> : null}
    </Seccion>
  );
}
