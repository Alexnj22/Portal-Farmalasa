// Producto nuevo desde un renglón de la factura, NATIVO — el `NuevoProducto`
// del portal. Copia de un producto PARECIDO categoría, laboratorio, marca, las
// casillas y un precio con su mismo margen, y sólo pide lo que el modelo no
// puede saber. «Revisar» arma el alta sin crearla (`simularProductoNuevo`);
// «Crear producto» la da de alta con lo MISMO que se revisó.
import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { crearProductoNuevo, simularProductoNuevo } from '@nucleo/data/cargarCompra';
import { barrasDelRenglon, nombreDelRenglon, textoDelRenglon, detalleDelRenglon, pctContraRegular, nivelDelAlta, problemaDelNivel, problemaDelCodigo, preciosDelAlta, problemaDelNombre, pareceElMismoProducto,
  preciosVistosDePresentacion, problemaDePresentacion, presentacionesParaEnviar, MAX_PRESENTACIONES } from '@nucleo/utils/cargaDeCompra';
import { NIVELES_DE_PRECIO } from '@nucleo/utils/preciosDeProducto';
import { clearDraft, loadDraft, saveDraft } from '@nucleo/utils/draftUtils';
import { formatMoney } from '@nucleo/utils/formatNumber';
import ConAurora from '../ConAurora';
import EncabezadoDeHoja from '../EncabezadoDeHoja';
import Interruptor from '../Interruptor';
import { colorSistema } from '../Formulario';
import { Aviso, BotonGrande, Campo, Seccion } from '../formulario/Piezas';
import { Pildora } from '../avisos/Piezas';
import { MARCA } from '../inicio/marca';
import { trabajando, cerrarProgreso } from '../Progreso';
import BuscadorProducto from './BuscadorProducto';
import { Accion, CampoDeEleccion, ElegirDeLista, Rotulo } from './carga';

// Los niveles que se editan, con los rótulos de la ficha (2026-12-19, usuario:
// «no me permite editar los % de descuento»). El resto va como lo propone el parecido.
const NIVELES_DEL_ALTA = NIVELES_DE_PRECIO.slice(0, 5);
const VACIO = { proveedor: null, categoria: null, laboratorio: null, marca: null, perecedero: null, exento: null, decimal: null, regulado: null };
const LISTAS = { proveedor: ['proveedores', 'Proveedor'], laboratorio: ['laboratorios', 'Laboratorio'], categoria: ['categorias', 'Categoría'] };

export default function NuevoProducto({ renglon, factor, documentId, manualId = null, pausada, onCerrar, onCreado, onUsar }) {
  const costo = Number(renglon.costo) / (Number(factor) > 0 ? Number(factor) : 1);
  const clave = `producto-nuevo:${documentId ?? `m${manualId}`}:${renglon.codigo_proveedor ?? renglon.descripcion}`;
  const [f, setF] = useState(() => {
    const base = loadDraft(clave)?.f ?? { nombre: nombreDelRenglon(renglon.descripcion), barcode: barrasDelRenglon(renglon.descripcion), precio: '', ...VACIO };
    return { ...base, barras: base.barras ?? (base.barcode ? [base.barcode] : []) };
  });
  // {índice de nivel: { valor, por: 'precio' | 'pct' }}; null = todavía no llegó la propuesta.
  const [niveles, setNiveles] = useState(() => loadDraft(clave)?.niveles ?? null);
  const [propuesta, setProp] = useState(null);
  // Otras presentaciones (blíster, caja…), como en el portal.
  const [pres, setPres] = useState(() => loadDraft(clave)?.pres ?? []);
  const [eligiendoPres, setEligPres] = useState(null);   // id de la fila cuyo tipo se elige
  const [codigo, setCodigo] = useState('');
  const [errCodigo, setErrCodigo] = useState('');
  const detalle = detalleDelRenglon(renglon.descripcion);
  const [modelo, setModelo] = useState(() => loadDraft(clave)?.modelo ?? (renglon.producto_id ? { id: renglon.producto_id, nombre: renglon.producto } : null));
  const [eligiendo, setElig] = useState(false);
  const [lista, setLista] = useState(null);   // qué catálogo se está eligiendo
  const [catalogos, setCat] = useState(null);
  const [res, setRes] = useState(null);
  const [revisando, setRev] = useState(false);
  const [creando, setCreando] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { saveDraft(clave, { f, modelo, niveles, pres }); }, [clave, f, modelo, niveles, pres]);
  const regular = Number(f.precio) || 0;
  const { precios, descuentos } = preciosDelAlta({ regular, niveles, propuesta, descuentosModelo: propuesta?.descuentos });

  const datos = (campos) => ({
    documentId, manualId, modeloId: modelo?.id ?? null, costo: Math.round(costo * 1e4) / 1e4,
    nombre: campos.nombre, barcode: campos.barras[0] ?? '', barcodes: campos.barras, precio: Number(campos.precio) || null, ...(precios ? { precios, descuentos } : {}),
    ...(pres.length ? { presentaciones: presentacionesParaEnviar(pres, precios) } : {}),
    ...Object.fromEntries(Object.keys(VACIO).filter((k) => k !== 'marca' && campos[k] != null).map((k) => [k, campos[k]])),
    // La marca ES el laboratorio (usuario, 2026-12-19); nunca la del parecido, que traía al proveedor.
    marca: (catalogos?.laboratorios ?? []).find((o) => String(o.value) === String(campos.laboratorio ?? ''))?.label ?? '',
  });
  const revisar = async (campos, conCatalogos) => {
    setRev(true); setError('');
    const { resultado, error: e } = await simularProductoNuevo({ ...datos(campos), catalogos: conCatalogos });
    setRev(false);
    if (e) { setError(e); return; }
    if (resultado.catalogos) setCat(resultado.catalogos);
    const r = resultado.revision;
    // Lo que la persona no tocó toma lo sugerido.
    setF((x) => ({ ...x, ...Object.fromEntries(Object.keys(VACIO).map((k) => [k, x[k] ?? r.valores[k]])),
      precio: x.precio !== '' ? x.precio : (r.precio_sugerido != null ? String(r.precio_sugerido) : '') }));
    if (Array.isArray(r.precios) && r.precios.length) {
      setProp(Object.assign([...r.precios], { descuentos: r.descuentos_modelo ?? r.descuentos ?? null }));
      // Los niveles quedan como % del Regular: si cambia el Regular, bajan con él.
      setNiveles((n) => n ?? Object.fromEntries(NIVELES_DEL_ALTA.slice(1).map((_, i) => [i + 1, { valor: String(pctContraRegular(r.precios[i + 1], r.precios[0]) ?? ''), por: 'pct' }])));
    }
    setRes(r);
  };
  // Al abrir y al cambiar el parecido: pedir sugerencias de nuevo.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- sólo al abrir y al cambiar el parecido
  useEffect(() => { revisar(f, !catalogos); }, [modelo?.id]);

  const poner = (k, v) => { setF((x) => ({ ...x, [k]: v })); setRes(null); };
  const ponerNivel = (k, valor, por) => { setNiveles((n) => ({ ...(n ?? {}), [k]: { valor, por } })); setRes(null); };
  const agregarCodigo = () => {
    const c = codigo.trim();
    if (!c) return;
    const p = problemaDelCodigo(c, f.barras);
    if (p) { setErrCodigo(p); return; }
    poner('barras', [...f.barras, c]); setCodigo(''); setErrCodigo('');
  };
  const quitarCodigo = (c) => poner('barras', f.barras.filter((x) => x !== c));
  const ponerPres = (id, cambio) => { setPres((l) => l.map((p) => (p.id === id ? { ...p, ...cambio } : p))); setRes(null); };
  const ponerNivelPres = (id, k, valor, por) => { setPres((l) => l.map((p) => (p.id === id ? { ...p, niveles: { ...(p.niveles ?? {}), [k]: { valor, por } } } : p))); setRes(null); };
  const agregarPres = () => { setPres((l) => [...l, { id: Date.now(), idPp: '', unidades: '', barcode: '', regular: '', niveles: null, abierto: false }]); setRes(null); };
  const quitarPres = (id) => { setPres((l) => l.filter((p) => p.id !== id)); setRes(null); };
  const elegirModelo = (prod) => {
    setElig(false);
    setF((x) => ({ ...x, categoria: null, laboratorio: null, marca: null, perecedero: null, exento: null, decimal: null, regulado: null, precio: '' }));
    setNiveles(null); setProp(null);
    setModelo({ id: prod.id, nombre: prod.nombre });
  };
  const usarExistente = (x) => { clearDraft(clave); onUsar({ id: x.id, nombre: x.nombre }); };
  const crear = async () => {
    setCreando(true); setError(''); trabajando('Creando el producto…');
    const { resultado, error: e } = await crearProductoNuevo(datos(f));
    setCreando(false); cerrarProgreso();
    if (e) { setError(e); return; }
    clearDraft(clave);
    onCreado(resultado.producto, resultado.notas ?? []);
  };
  const margen = regular > 0 ? Math.round((1 - costo / regular) * 100) : null;
  const problemasDePrecio = niveles ? NIVELES_DEL_ALTA.slice(1).map((_, i) => problemaDelNivel(niveles[i + 1], regular)) : [];
  const preciosMal = problemasDePrecio.some(Boolean);
  const problemasDePres = pres.map((p) => problemaDePresentacion(p, pres, f.barras));
  const presMal = problemasDePres.some(Boolean);
  const tiposDePres = (catalogos?.presentaciones ?? []).map((o) => ({ id: String(o.value), label: o.label }));
  const nombreDePres = (id) => tiposDePres.find((o) => o.id === String(id))?.label ?? 'Presentación';
  const detalleTexto = [detalle.lote && `Lote ${detalle.lote}`, detalle.cantidad && `${detalle.cantidad} unidades`, detalle.vence && `vence ${detalle.vence}`].filter(Boolean).join(' · ');
  const opciones = (k) => (catalogos?.[LISTAS[k][0]] ?? []).map((o) => ({ id: String(o.value), label: o.label }));
  const rotuloDe = (k) => opciones(k).find((o) => o.id === String(f[k] ?? ''))?.label;
  const malNombre = problemaDelNombre(f.nombre, { laboratorio: rotuloDe('laboratorio'), proveedor: rotuloDe('proveedor') });
  const mismo = modelo && !eligiendo && pareceElMismoProducto(f.nombre, modelo.nombre);
  const margenSugerido = res?.precio_sugerido > 0 ? Math.round((1 - costo / res.precio_sugerido) * 100) : null;
  const otros = [...(res?.existentes ?? []), ...(res?.parecidos ?? [])].filter((x) => x.activo);

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal onRequestClose={() => !creando && onCerrar()}>
      <ConAurora>
        <EncabezadoDeHoja titulo="Producto nuevo" subtitulo={textoDelRenglon(renglon.descripcion)} onCerrar={onCerrar} ocupado={creando} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
            {detalleTexto ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`La factura dice: ${detalleTexto}`}</Text> : null}
            {error ? <Aviso tono="freno" texto={error} /> : null}
            {mismo ? (
              <Seccion titulo="Parece que ya existe">
                <Text style={{ color: colorSistema.texto, fontSize: 15 }}>{`${modelo.nombre}. ¿Es este?`}</Text>
                <Accion texto="Sí, usar este" onPress={() => usarExistente(modelo)} />
              </Seccion>
            ) : null}
            <Seccion titulo="Parecido a…" pie="De él se copian la categoría, el laboratorio y los precios.">
              {modelo && !eligiendo ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <Pildora texto={modelo.nombre} color={MARCA.azulClaro} />
                  <Accion texto="Cambiar" onPress={() => setElig(true)} />
                </View>
              ) : <BuscadorProducto onElegir={elegirModelo} onCancelar={() => setElig(false)} />}
            </Seccion>
            <Seccion titulo="Datos">
              <Rotulo>Nombre</Rotulo>
              <Campo value={f.nombre} onChangeText={(v) => poner('nombre', v)} autoCapitalize="characters" />
              {malNombre ? <Text style={{ color: MARCA.rojo, fontSize: 13 }}>{malNombre}</Text> : null}
              {Object.keys(LISTAS).map((k) => (
                <View key={k} style={{ gap: 4 }}>
                  <Rotulo>{LISTAS[k][1]}</Rotulo>
                  <CampoDeEleccion texto={rotuloDe(k)} vacio={catalogos ? `Elegir ${LISTAS[k][1].toLowerCase()}` : 'Cargando…'} deshabilitado={!catalogos} onPress={() => setLista(k)} />
                </View>
              ))}
            </Seccion>
            <Seccion titulo="Códigos de barras" pie="Agrega todos los que trae el producto. El primero es el principal.">
              {f.barras.map((c, i) => (
                <View key={c} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}>
                  <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15, fontVariant: ['tabular-nums'] }}>{i === 0 && f.barras.length > 1 ? `${c} · principal` : c}</Text>
                  <Accion texto="Quitar" onPress={() => quitarCodigo(c)} />
                </View>
              ))}
              <Campo multiline={false} keyboardType="number-pad" returnKeyType="done" placeholder={f.barras.length ? 'Otro código' : 'Escribe el código'}
                value={codigo} onChangeText={(v) => { setCodigo(String(v).replace(/\D/g, '')); setErrCodigo(''); }}
                onSubmitEditing={agregarCodigo} onBlur={agregarCodigo} />
              {errCodigo ? <Text style={{ color: MARCA.rojo, fontSize: 13 }}>{errCodigo}</Text> : null}
            </Seccion>
            <Seccion titulo="Precios" pie={`Costo ${formatMoney(costo)}${margen != null ? ` · margen ${margen} %` : ''}${res?.precio_sugerido ? ` · sugerido ${formatMoney(res.precio_sugerido)}` : ''}`}>
              {modelo ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`Los % salen de ${modelo.nombre} (el parecido).${margenSugerido != null ? ` El Regular sugerido es el costo con su margen (${margenSugerido} %).` : ''}`}</Text> : null}
              {NIVELES_DEL_ALTA.map((n, k) => {
                if (k === 0) return (
                  <View key={n.key} style={{ gap: 4 }}>
                    <Rotulo>{`${n.label} ($)`}</Rotulo>
                    <Campo multiline={false} keyboardType="decimal-pad" value={f.precio} onChangeText={(v) => poner('precio', String(v).replace(/[^\d.]/g, ''))} />
                  </View>
                );
                const nv = niveles?.[k];
                const { precio, pct } = nivelDelAlta(nv, regular);
                const mal = niveles ? problemasDePrecio[k - 1] : null;
                return (
                  <View key={n.key} style={{ gap: 4 }}>
                    <Rotulo>{n.label}</Rotulo>
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <View style={{ flex: 1 }}>
                        <Campo multiline={false} keyboardType="decimal-pad" editable={!!niveles} placeholder="$" accessibilityLabel={`Precio ${n.label}`}
                          value={nv?.por === 'precio' ? nv.valor : (precio != null ? precio.toFixed(2) : '')}
                          onChangeText={(v) => ponerNivel(k, String(v).replace(/[^\d.]/g, ''), 'precio')} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Campo multiline={false} keyboardType="decimal-pad" editable={!!niveles} placeholder="% menos" accessibilityLabel={`% de descuento de ${n.label}`}
                          value={nv?.por === 'pct' ? nv.valor : (pct != null ? String(pct) : '')}
                          onChangeText={(v) => ponerNivel(k, String(v).replace(/[^\d.-]/g, ''), 'pct')} />
                      </View>
                    </View>
                    {mal ? <Text style={{ color: MARCA.rojo, fontSize: 13 }}>{mal}</Text> : <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>% menos que Regular</Text>}
                  </View>
                );
              })}
            </Seccion>
            <Seccion titulo="Presentaciones" pie="La unidad es la de arriba. Agrega el blíster, la caja u otra, con cuántas unidades trae.">
              {pres.map((p, i) => {
                const vistos = preciosVistosDePresentacion(p, precios);
                const mal = (p.idPp || p.unidades || p.barcode || p.regular) ? problemasDePres[i] : null;
                return (
                  <View key={p.id} style={{ gap: 6, paddingVertical: 8, borderTopWidth: i ? 1 : 0, borderColor: colorSistema.separador ?? '#8E8E9340' }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Rotulo>Tipo</Rotulo>
                      <Accion texto="Quitar" onPress={() => quitarPres(p.id)} />
                    </View>
                    <CampoDeEleccion texto={p.idPp ? nombreDePres(p.idPp) : undefined} vacio={catalogos ? 'Blíster, caja…' : 'Cargando…'} deshabilitado={!catalogos} onPress={() => setEligPres(p.id)} />
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Rotulo>Factor</Rotulo>
                        <Campo multiline={false} keyboardType="number-pad" placeholder="Unidades" value={p.unidades} onChangeText={(v) => ponerPres(p.id, { unidades: String(v).replace(/\D/g, '') })} />
                      </View>
                      <View style={{ flex: 1, gap: 4 }}>
                        <Rotulo>Regular ($)</Rotulo>
                        <Campo multiline={false} keyboardType="decimal-pad" placeholder={vistos ? vistos[0].toFixed(2) : ''} value={p.regular} onChangeText={(v) => ponerPres(p.id, { regular: String(v).replace(/[^\d.]/g, '') })} />
                      </View>
                    </View>
                    <Rotulo>Código (opcional)</Rotulo>
                    <Campo multiline={false} keyboardType="number-pad" value={p.barcode} onChangeText={(v) => ponerPres(p.id, { barcode: String(v).replace(/\D/g, '') })} />
                    <Accion texto={p.abierto ? 'Ocultar niveles' : 'Editar niveles'} onPress={() => ponerPres(p.id, { abierto: !p.abierto })} />
                    {!p.abierto && vistos ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{NIVELES_DEL_ALTA.slice(1).map((n, j) => `${n.label} ${formatMoney(vistos[j + 1])}`).join(' · ')}</Text> : null}
                    {p.abierto ? NIVELES_DEL_ALTA.slice(1).map((n, j) => {
                      const k = j + 1;
                      const reg = vistos?.[0] ?? 0;
                      const nv = p.niveles?.[k];
                      const precio = nv ? nivelDelAlta(nv, reg).precio : vistos?.[k] ?? null;
                      const pct = nv ? nivelDelAlta(nv, reg).pct : pctContraRegular(vistos?.[k], reg);
                      return (
                        <View key={n.key} style={{ gap: 4 }}>
                          <Rotulo>{n.label}</Rotulo>
                          <View style={{ flexDirection: 'row', gap: 8 }}>
                            <View style={{ flex: 1 }}>
                              <Campo multiline={false} keyboardType="decimal-pad" placeholder="$" accessibilityLabel={`Precio ${n.label}`}
                                value={nv?.por === 'precio' ? nv.valor : (precio != null ? precio.toFixed(2) : '')}
                                onChangeText={(v) => ponerNivelPres(p.id, k, String(v).replace(/[^\d.]/g, ''), 'precio')} />
                            </View>
                            <View style={{ flex: 1 }}>
                              <Campo multiline={false} keyboardType="decimal-pad" placeholder="% menos" accessibilityLabel={`% de descuento de ${n.label}`}
                                value={nv?.por === 'pct' ? nv.valor : (pct != null ? String(pct) : '')}
                                onChangeText={(v) => ponerNivelPres(p.id, k, String(v).replace(/[^\d.-]/g, ''), 'pct')} />
                            </View>
                          </View>
                        </View>
                      );
                    }) : null}
                    {mal ? <Text style={{ color: MARCA.rojo, fontSize: 13 }}>{mal}</Text> : null}
                  </View>
                );
              })}
              {pres.length < MAX_PRESENTACIONES ? <Accion texto="+ Agregar presentación" onPress={agregarPres} /> : null}
            </Seccion>
            <Seccion titulo="Control">
              {[['regulado', 'Lleva lote (regulado)'], ['perecedero', 'Vence'], ['exento', 'Exento de IVA'], ['decimal', 'Se vende por fracción']].map(([k, t]) => (
                <View key={k} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 }}>
                  <Text style={{ color: colorSistema.texto, fontSize: 15 }}>{t}</Text>
                  <Interruptor value={!!f[k]} onValueChange={(v) => poner(k, v)} />
                </View>
              ))}
            </Seccion>
            {res && !res.listo ? <Aviso tono="cuidado" texto={res.problemas.join(' · ')} /> : null}
            {otros.length ? (
              <Seccion titulo={res.existentes?.length ? '¿Es éste?' : 'Ya existen parecidos. Si es uno, úsalo'}>
                {otros.map((x) => (
                  <View key={x.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 14 }} numberOfLines={2}>{x.nombre}</Text>
                    <Accion texto="Usar este" onPress={() => usarExistente(x)} />
                  </View>
                ))}
              </Seccion>
            ) : null}
            {res?.listo && !preciosMal && !presMal ? (
              <Seccion titulo="Listo para crear">
                <Text style={{ color: MARCA.verde, fontSize: 15, fontWeight: '700' }}>{`${res.nombre}: 1 unidad a ${formatMoney(regular)}${f.barras.length ? `, ${f.barras.length === 1 ? '1 código' : `${f.barras.length} códigos`}` : ', sin código'}${(res.presentaciones ?? []).filter((x) => x.unidades > 1).map((x) => `; ${nombreDePres(x.idPp)} de ${x.unidades} a ${formatMoney(x.precios?.[0])}`).join('')}.`}</Text>
              </Seccion>
            ) : null}
            {pausada ? <Aviso tono="cuidado" texto="Con las compras en pausa no se crean productos." /> : null}
            <Aviso texto={presMal ? 'Completa o quita la presentación que falta.' : res?.listo ? 'Se crea y queda elegido aquí.' : 'Revisa los datos antes de crearlo.'} />
            {res?.listo
              ? <BotonGrande texto={creando ? 'Creando…' : 'Crear producto'} deshabilitado={creando || pausada || preciosMal || presMal || !!malNombre} onPress={crear} />
              : <BotonGrande texto={revisando ? 'Revisando…' : 'Revisar'} deshabilitado={revisando || !f.nombre.trim() || !!malNombre} onPress={() => revisar(f, !catalogos)} />}
          </ScrollView>
        </KeyboardAvoidingView>
        <ElegirDeLista visible={!!lista} titulo={lista ? LISTAS[lista][1] : ''} valor={lista ? String(f[lista] ?? '') : ''} opciones={lista ? opciones(lista) : []}
          onElegir={(v) => { const o = (catalogos?.[LISTAS[lista][0]] ?? []).find((x) => String(x.value) === String(v)); poner(lista, o ? o.value : v); }}
          onCerrar={() => setLista(null)} />
        <ElegirDeLista visible={!!eligiendoPres} titulo="Tipo de presentación" valor={String(pres.find((p) => p.id === eligiendoPres)?.idPp ?? '')} opciones={tiposDePres}
          onElegir={(v) => ponerPres(eligiendoPres, { idPp: v })} onCerrar={() => setEligPres(null)} />
      </ConAurora>
    </Modal>
  );
}
