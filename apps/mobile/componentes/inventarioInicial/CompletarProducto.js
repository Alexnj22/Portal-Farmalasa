// Completar un producto contado: su costo (queda anotado en el inventario) y
// el % de descuento de cada lista sobre el Regular. El Regular sólo se pide si
// falta. Los precios los calcula y los revisa el servidor (`precios-catalogo`):
// si alguno deja pérdida, no se guarda y lo dice.
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useStaffStore } from '@nucleo/store/staffStore';
import { ponerCostoDeInventarioInicial } from '@nucleo/data/inventarioInicial';
import { guardarPrecios, verPrecios } from '@nucleo/data/precios';
import { LISTAS_PCT, numeroDeFicha, precioDeLista } from '@nucleo/utils/fichaDeProducto';
import { cambiosAlCompletar } from '@nucleo/utils/inventarioInicial';
import { formatMoney } from '@nucleo/utils/formatNumber';
import ConAurora from './piel/ConAurora';
import EncabezadoDeHoja from './piel/EncabezadoDeHoja';
import { colorSistema } from './piel/Formulario';
import { Aviso, Campo, Cargando, Seccion } from './piel/Piezas';
import { Rotulo } from './piel/carga';
import { listo } from '../Progreso';

const aTexto = (v) => (v == null ? '' : String(v));
const deRegla = (r) => Object.fromEntries(LISTAS_PCT.map((l) => [l.k, aTexto(r?.[l.k])]));

export default function CompletarProducto({ inventarioId, producto, puedeCambiarPrecio, onCerrar, onGuardado }) {
  const auditar = useStaffStore((s) => s.appendAuditLog);
  const editaPrecios = puedeCambiarPrecio && producto.sin_descuentos;
  const [costo, setCosto] = useState('');
  const [datos, setDatos] = useState(null);
  const [regla, setRegla] = useState(null);
  const [regulares, setRegulares] = useState({});
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const costoGuardado = useRef(false);   // si fallan los precios, el costo no se manda dos veces
  const campos = useRef({});

  useEffect(() => {
    if (!editaPrecios) return undefined;
    let vivo = true;
    verPrecios(producto.id).then((r) => {
      if (!vivo) return;
      if (r.error) { setError(r.error); return; }
      setDatos(r.data); setRegla(deRegla(r.data.regla_sistema ?? r.data.regla?.producto));
    });
    return () => { vivo = false; };
  }, [producto.id, editaPrecios]);

  const presentaciones = datos?.presentaciones ?? [];
  const sinRegular = presentaciones.filter((p) => !(p.precios?.vineta > 0));
  const delLab = datos?.regla?.laboratorio ?? {};
  const regularDe = (p) => (p.precios?.vineta > 0 ? p.precios.vineta : numeroDeFicha(regulares[p.id_presentacion]));
  const orden = [producto.sin_costo ? 'costo' : null, ...sinRegular.map((p) => `r${p.id_presentacion}`), ...(regla ? LISTAS_PCT.map((l) => l.k) : [])].filter(Boolean);
  const siguiente = (k) => () => { const o = orden[orden.indexOf(k) + 1]; if (o) campos.current[o]?.focus(); else guardar(); };
  const ref = (k) => (r) => { campos.current[k] = r; };

  const guardar = async () => {
    if (guardando) return;
    const c = numeroDeFicha(costo);
    if (costo.trim() && !(c > 0)) { setError('Revisa el costo.'); campos.current.costo?.focus(); return; }
    const mala = regla && LISTAS_PCT.find((l) => regla[l.k].trim() && !(numeroDeFicha(regla[l.k]) >= 0 && numeroDeFicha(regla[l.k]) < 100));
    if (mala) { setError(`Revisa el descuento de ${mala.t}.`); campos.current[mala.k]?.focus(); return; }
    const escritos = Object.fromEntries(sinRegular.filter((p) => aTexto(regulares[p.id_presentacion]).trim())
      .map((p) => [p.id_presentacion, numeroDeFicha(regulares[p.id_presentacion])]));
    const malo = Object.keys(escritos).find((k) => !(escritos[k] > 0));
    if (malo) { setError('Revisa el precio Regular.'); campos.current[`r${malo}`]?.focus(); return; }
    const antes = deRegla(datos?.regla_sistema ?? datos?.regla?.producto);
    const cambiaRegla = !!regla && LISTAS_PCT.some((l) => regla[l.k].trim() !== antes[l.k]);
    const tocaPrecios = cambiaRegla || Object.keys(escritos).length > 0;
    if (!(c > 0) && !tocaPrecios) { setError('Escribe lo que falta.'); return; }
    setGuardando(true); setError('');
    if (c > 0 && !costoGuardado.current) {
      const r = await ponerCostoDeInventarioInicial(inventarioId, producto.id, null, c);
      if (r.error) { setGuardando(false); setError(r.error); return; }
      costoGuardado.current = true;
    }
    if (tocaPrecios) {
      const nueva = Object.fromEntries(LISTAS_PCT.map((l) => [l.k, regla[l.k].trim().replace(',', '.')]));
      const r = await guardarPrecios(producto.id, cambiosAlCompletar(presentaciones, escritos, nueva, delLab), nueva);
      if (r.error) {
        setGuardando(false);
        const porque = (r.data?.hallazgos ?? []).find((h) => h.nivel === 'bloquea')?.mensaje ?? r.error;
        setError(costoGuardado.current ? `El costo se guardó. Los precios no: ${porque}` : porque);
        return;
      }
      auditar('PRECIOS_CAMBIO', String(producto.id), { nombre: producto.nombre, precios: r.data?.diferencias?.length ?? 0, regla: cambiaRegla ? nueva : undefined, desde: 'app' });
    }
    setGuardando(false);
    listo('Guardado', producto.nombre);
    onGuardado();
  };

  // Al salir con el costo ya guardado, la lista se vuelve a leer.
  const salir = () => (costoGuardado.current ? onGuardado() : onCerrar());

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!guardando} onRequestClose={salir}>
      <ConAurora>
        <EncabezadoDeHoja titulo={producto.nombre} onCerrar={salir} ocupado={guardando}
          accion={producto.sin_costo || editaPrecios ? { etiqueta: 'Guardar', onPress: guardar, deshabilitada: !producto.sin_costo && !regla } : undefined} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
            {producto.sin_costo ? (
              <View style={{ gap: 4 }}>
                <Rotulo>Costo por unidad $</Rotulo>
                <Campo multiline={false} ref={ref('costo')} autoFocus accessibilityLabel="Costo por unidad" value={costo} keyboardType="decimal-pad"
                  onChangeText={(v) => { setCosto(v); costoGuardado.current = false; setError(''); }} onSiguiente={siguiente('costo')} />
              </View>
            ) : null}
            {producto.sin_descuentos && !puedeCambiarPrecio ? <Aviso texto="Los descuentos los pone quien cambia precios." /> : null}
            {editaPrecios && !datos && !error ? <Cargando /> : null}
            {datos?.aviso_sistema ? <Aviso tono="cuidado" texto={datos.aviso_sistema} /> : null}
            {sinRegular.length ? (
              <Seccion titulo="Precio Regular">
                {sinRegular.map((p) => (
                  <View key={p.id_presentacion} style={{ gap: 4 }}>
                    <Rotulo>{`${p.descripcion || 'Presentación'} $`}</Rotulo>
                    <Campo multiline={false} ref={ref(`r${p.id_presentacion}`)} value={aTexto(regulares[p.id_presentacion])} accessibilityLabel={`Precio Regular de ${p.descripcion || 'la presentación'}`} keyboardType="decimal-pad"
                      onChangeText={(v) => { setRegulares((x) => ({ ...x, [p.id_presentacion]: v })); setError(''); }} onSiguiente={siguiente(`r${p.id_presentacion}`)} />
                  </View>
                ))}
              </Seccion>
            ) : null}
            {regla ? (
              <Seccion titulo="Descuento sobre el Regular" pie="Vale para todas las presentaciones. Vacío = igual al Regular.">
                {LISTAS_PCT.map((l) => {
                  const pct = regla[l.k].trim() || aTexto(delLab[l.k]);
                  const salen = pct ? presentaciones.filter((p) => regularDe(p) > 0).map((p) => `${p.descripcion || 'Presentación'} ${formatMoney(precioDeLista(regularDe(p), pct))}`).join(' · ') : '';
                  return (
                    <View key={l.k} style={{ gap: 4 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                        <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 16 }}>{l.t}</Text>
                        <Campo multiline={false} ref={ref(l.k)} value={regla[l.k]} placeholder={aTexto(delLab[l.k]) || '0'} keyboardType="decimal-pad" accessibilityLabel={`${l.t}, % de descuento`}
                          onChangeText={(v) => { setRegla((x) => ({ ...x, [l.k]: v })); setError(''); }} onSiguiente={siguiente(l.k)} style={{ width: 96, textAlign: 'right' }} />
                        <Text style={{ color: colorSistema.texto2, fontSize: 16 }}>%</Text>
                      </View>
                      {salen ? <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{salen}</Text> : null}
                    </View>
                  );
                })}
              </Seccion>
            ) : null}
            {error ? <Aviso tono="freno" texto={error} /> : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </ConAurora>
    </Modal>
  );
}
