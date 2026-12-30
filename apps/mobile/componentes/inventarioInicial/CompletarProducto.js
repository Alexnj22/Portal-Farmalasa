// Completar un producto contado: su costo (queda anotado en el inventario) y
// el % de descuento de cada lista sobre el Regular. El Regular sólo se pide si
// falta. Los precios los calcula y los revisa el servidor (`precios-catalogo`):
// si alguno deja pérdida, no se guarda y lo dice.
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useStaffStore } from '@nucleo/store/staffStore';
import { ponerCostoDeInventarioInicial } from '@nucleo/data/inventarioInicial';
import { guardarPrecios, verPrecios } from '@nucleo/data/precios';
import { conPremiumGuardado } from '@nucleo/utils/preciosDeProducto';
import { LISTAS_PCT, numeroDeFicha, precioDeLista } from '@nucleo/utils/fichaDeProducto';
import { cambiosAlCompletar, textoDeHallazgo, textoSinPorcentaje } from '@nucleo/utils/inventarioInicial';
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
  // Lo que frena va arriba: abajo lo tapa el teclado y parece que no pasó nada.
  const hoja = useRef(null);
  useEffect(() => { if (error) hoja.current?.scrollTo({ y: 0, animated: true }); }, [error]);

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
  const nombreDe = (p) => producto.presentaciones?.[p.id_presentacion] || p.descripcion || 'Presentación';
  // El catálogo trae a veces la misma presentación dos veces: un solo campo
  // para las iguales, y el precio va a todas.
  const grupos = [...sinRegular.reduce((m, p) => {
    const k = `${nombreDe(p)}|${p.factor}`;
    return m.set(k, [...(m.get(k) ?? []), p]);
  }, new Map()).values()];
  const delLab = datos?.regla?.laboratorio ?? {};
  const regularDe = (p) => (p.precios?.vineta > 0 ? p.precios.vineta : numeroDeFicha(regulares[p.id_presentacion]));
  const orden = [producto.sin_costo ? 'costo' : null, ...grupos.map(([p]) => `r${p.id_presentacion}`), ...(regla ? LISTAS_PCT.map((l) => l.k) : [])].filter(Boolean);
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
    if (malo) { setError('Revisa el precio Regular.'); campos.current[`r${grupos.find((g) => g.some((p) => String(p.id_presentacion) === malo))?.[0].id_presentacion}`]?.focus(); return; }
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
      const r = await guardarPrecios(producto.id, cambiosAlCompletar(presentaciones, escritos, nueva, delLab), conPremiumGuardado(nueva, datos?.regla_sistema, datos?.regla?.producto), c);
      if (r.error) {
        setGuardando(false);
        const frena = (r.data?.hallazgos ?? []).find((h) => h.nivel === 'bloquea');
        const porque = frena ? textoDeHallazgo(frena, presentaciones, nombreDe) : r.error;
        setError(costoGuardado.current ? `El costo se guardó, los precios no. ${porque}` : porque);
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
        <EncabezadoDeHoja titulo="Completar" onCerrar={salir} ocupado={guardando}
          accion={producto.sin_costo || editaPrecios ? { etiqueta: 'Guardar', onPress: guardar, deshabilitada: !producto.sin_costo && !regla } : undefined} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView ref={hoja} contentContainerStyle={{ padding: 20, gap: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
            <Text style={{ color: colorSistema.texto, fontSize: 20, fontWeight: '600' }}>{producto.nombre}</Text>
            {error ? <Aviso tono="freno" texto={error} /> : null}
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
                {grupos.map((g) => { const p = g[0]; return (
                  <View key={p.id_presentacion} style={{ gap: 4 }}>
                    <Rotulo>{`${nombreDe(p)} $`}</Rotulo>
                    <Campo multiline={false} ref={ref(`r${p.id_presentacion}`)} value={aTexto(regulares[p.id_presentacion])} accessibilityLabel={`Precio Regular de ${nombreDe(p)}`} keyboardType="decimal-pad"
                      onChangeText={(v) => { setRegulares((x) => ({ ...x, ...Object.fromEntries(g.map((y) => [y.id_presentacion, v])) })); setError(''); }} onSiguiente={siguiente(`r${p.id_presentacion}`)} />
                  </View>
                ); })}
              </Seccion>
            ) : null}
            {regla ? (
              <Seccion titulo="Descuento sobre el Regular" pie={`Vale para todas las presentaciones. ${textoSinPorcentaje(sinRegular.length > 0)}`}>
                {LISTAS_PCT.map((l) => {
                  const pct = regla[l.k].trim() || aTexto(delLab[l.k]);
                  const salen = pct ? [...new Set(presentaciones.filter((p) => regularDe(p) > 0).map((p) => `${nombreDe(p)} ${formatMoney(precioDeLista(regularDe(p), pct))}`))].join(' · ') : '';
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
          </ScrollView>
        </KeyboardAvoidingView>
      </ConAurora>
    </Modal>
  );
}
