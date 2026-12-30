// Producto nuevo con su ficha COMPLETA, NATIVO — la `FichaDeProducto` del
// portal al crear (2026-12-15): datos, códigos de barra, cómo se maneja, uso,
// presentaciones con costo y Regular, y el % de cada lista con la vista de los
// precios que salen. «Crear producto» primero busca iguales y parecidos (la
// función `ficha-producto`, sin crear nada) y sólo frena si los hay. Salvi dice
// lo que falta o lo que no deja ganancia. Las reglas viven en el núcleo
// (`utils/fichaDeProducto`); lo escribe la misma función que el portal.
//
// `inicial`: `{ barcode, nombre, srs }` ya puestos (el código que se escaneó y no
// se reconoció). `inventarioId`: para no pedir el nombre ni el costo que ya se
// saben. Lo escrito se guarda como borrador en el teléfono.
import { useEffect, useMemo, useState } from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../Tocable';
import { useStaffStore } from '@nucleo/store/staffStore';
import { crearProducto, opcionesDeFicha, revisarFicha } from '@nucleo/data/fichaProducto';
import {
  BANDERAS_AL_CREAR, CLAVE_BORRADOR_PRODUCTO, LISTAS_PCT, PREGUNTAS_AL_CREAR, PRESENTACION_VACIA,
  cambiarPresentacion, campoDeCosto, conLoQueYaSeSabe, costoYaPuesto, datosDeProductoNuevo, empezarProducto, gananciaDe, numeroDeFicha, precioDeLista, productoDesdeSrs, repartirCosto, salviEnProductoNuevo,
} from '@nucleo/utils/fichaDeProducto';
import { loQueYaSeSabeDelCodigo } from '@nucleo/data/inventarioInicial';
import { aplicarPrincipiosDeSrs } from '@nucleo/data/srs';
import { clearDraft, loadDraft, saveDraft } from '@nucleo/utils/draftUtils';
import { formatMoney } from '@nucleo/utils/formatNumber';
import ConAurora from '../inventarioInicial/piel/ConAurora';
import EncabezadoDeHoja from '../inventarioInicial/piel/EncabezadoDeHoja';
import Escaner from '../Escaner';
import Interruptor from '../Interruptor';
import { colorSistema } from '../inventarioInicial/piel/Formulario';
import { Aviso, BotonGrande, Campo, Cargando, Seccion } from '../inventarioInicial/piel/Piezas';
import { CampoDeEleccion, ElegirDeLista, Rotulo } from '../inventarioInicial/piel/carga';
import Saly from '../inventarioInicial/piel/Saly';
import Segmentos from '../inventarioInicial/piel/Segmentos';
import BuscarEnSrs from '../inventarioInicial/BuscarEnSrs';
import { animoSegunEstado } from '../inventarioInicial/piel/animos';
import { MARCA } from '../inventarioInicial/piel/marca';

const SI_O_NO = [{ id: 'si', label: 'Sí' }, { id: 'no', label: 'No' }];

function Enlace({ texto, onPress, color = MARCA.azulClaro }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" hitSlop={6}
      style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
      <Text style={{ color, fontSize: 15, fontWeight: '600' }}>{texto}</Text>
    </Pressable>
  );
}

// Un campo con su rótulo arriba.
function ConRotulo({ rotulo, children, flex }) {
  return <View style={{ gap: 4, flex }}><Rotulo>{rotulo}</Rotulo>{children}</View>;
}

function Presentacion({ p, tipos, onCambio, onEscanear, onQuitar, onElegirTipo }) {
  const [cambiando, setCambiando] = useState(false);   // tras «Cambiar», el foco cae en el costo
  const costo = campoDeCosto(p);
  const tipo = tipos.find((o) => String(o.id) === String(p.id_presentacion))?.label;
  return (
    <View style={{ gap: 10, paddingVertical: 4 }}>
      <ConRotulo rotulo="Tipo"><CampoDeEleccion texto={tipo} vacio="Elige el tipo" onPress={onElegirTipo} /></ConRotulo>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <ConRotulo rotulo="Descripción" flex={2}>
          <Campo multiline={false} value={p.descripcion} maxLength={40} autoCapitalize="characters"
            onChangeText={(v) => onCambio('descripcion', v.toUpperCase())} />
        </ConRotulo>
        <ConRotulo rotulo="Unidades" flex={1}>
          <Campo multiline={false} value={p.unidades} keyboardType="number-pad" onChangeText={(v) => onCambio('unidades', v.replace(/\D/g, ''))} />
        </ConRotulo>
      </View>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        {costoYaPuesto(p) ? (
          <ConRotulo rotulo="Costo" flex={1}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Text style={{ color: colorSistema.texto, fontSize: 17, fontVariant: ['tabular-nums'] }}>{formatMoney(numeroDeFicha(p.costo))}</Text>
              <Enlace texto="Cambiar" onPress={() => { setCambiando(true); onCambio('costo_puesto', false); }} />
            </View>
          </ConRotulo>
        ) : (
          <ConRotulo rotulo={costo.antes ? `Costo $, antes ${formatMoney(numeroDeFicha(costo.antes))}` : 'Costo $'} flex={1}>
            <Campo multiline={false} autoFocus={cambiando} value={costo.valor} keyboardType="decimal-pad" onChangeText={(v) => onCambio('costo', v)} />
          </ConRotulo>
        )}
        <ConRotulo rotulo="Regular $" flex={1}>
          <Campo multiline={false} value={p.regular} keyboardType="decimal-pad" onChangeText={(v) => onCambio('regular', v)} />
        </ConRotulo>
      </View>
      <ConRotulo rotulo="Código de la presentación">
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
          <View style={{ flex: 1 }}>
            <Campo multiline={false} value={p.barcode} keyboardType="number-pad" maxLength={30} onChangeText={(v) => onCambio('barcode', v.trim())} />
          </View>
          <Enlace texto="Escanear" onPress={onEscanear} />
        </View>
      </ConRotulo>
      {onQuitar ? <Enlace texto="Quitar esta presentación" color={MARCA.rojo} onPress={onQuitar} /> : null}
    </View>
  );
}

export default function ProductoNuevo({ inicial = null, inventarioId = null, onCerrar, onCreado }) {
  const auditar = useStaffStore((s) => s.appendAuditLog);
  const [opciones, setOpciones] = useState(null);
  const [f, setF] = useState(() => empezarProducto(loadDraft(CLAVE_BORRADOR_PRODUCTO), inicial));
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(null);
  const [ocupado, setOcupado] = useState('');
  const [lista, setLista] = useState(null);      // qué lista de opciones está abierta
  const [lector, setLector] = useState(null);    // a qué campo va lo escaneado
  const [codigoNuevo, setCodigoNuevo] = useState('');

  useEffect(() => {
    let vivo = true;
    opcionesDeFicha().then((o) => { if (vivo) { 
      if (o.error) { setError(o.error); return; }
      setOpciones(o.data);
      if (inicial?.srs) setF((x) => ({ ...x, ...productoDesdeSrs(inicial.srs, o.data.laboratorios) }));
    } });
    return () => { vivo = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- `inicial` sólo cuenta al abrir
  useEffect(() => {
    let vivo = true;
    if (inventarioId) loQueYaSeSabeDelCodigo(inventarioId, inicial?.barcode).then((s) => { if (vivo && s) setF((x) => conLoQueYaSeSabe(x, s)); });
    return () => { vivo = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- `inicial` sólo cuenta al abrir
  useEffect(() => { saveDraft(CLAVE_BORRADOR_PRODUCTO, f); }, [f]);

  const ops = useMemo(() => ({
    laboratorio: (opciones?.laboratorios ?? []).map((o) => ({ id: o.value, label: o.label })),
    proveedor: (opciones?.proveedores ?? []).map((o) => ({ id: o.value, label: o.label })),
    tipo: (opciones?.presentaciones ?? []).map((o) => ({ id: o.value, label: o.label })),
    categoria: (opciones?.categorias ?? []).map((c) => ({ id: c.nombre, label: c.nombre })),
  }), [opciones]);

  const poner = (k, v) => { setF((x) => ({ ...x, [k]: v })); setRevision(null); };
  const ponerPrincipio = (i, k, v) => poner('principios', f.principios.map((p, j) => (j === i ? { ...p, [k]: v } : p)));
  const ponerPres = (i, k, v) => {
    setF((x) => ({ ...x, presentaciones_nuevas: repartirCosto(x.presentaciones_nuevas.map((p, j) => (j === i ? cambiarPresentacion(p, k, v) : p))) }));
    setRevision(null);
  };
  const sumarCodigo = (codigo) => {
    const c = String(codigo ?? '').trim();
    if (c && !f.codigos_extra.includes(c)) poner('codigos_extra', [...f.codigos_extra, c]);
    setCodigoNuevo('');
  };
  const leyo = (codigo) => {
    const destino = lector; setLector(null);
    if (destino === 'principal') poner('barcode', codigo);
    else if (destino === 'extra') sumarCodigo(codigo);
    else if (typeof destino === 'number') ponerPres(destino, 'barcode', codigo);
  };
  const elegido = (id) => {
    if (lista?.startsWith('tipo-')) ponerPres(Number(lista.slice(5)), 'id_presentacion', id);
    else poner(lista, id);
  };
  const rotuloDe = (cual, valor) => ops[cual].find((o) => String(o.id) === String(valor))?.label;

  // Un solo toque: primero busca iguales y parecidos; sólo frena si hay algo que decidir.
  const crear = async () => {
    setError('');
    if (!revision) {
      setOcupado('revisar');
      const v = await revisarFicha(null, { ...datosDeProductoNuevo(f), presentaciones: f.presentaciones_nuevas });
      setOcupado('');
      if (v.error) { setError(v.error); return; }
      if (v.data.problemas?.length || v.data.iguales?.length || v.data.parecidos?.length) { setRevision(v.data); return; }
    }
    setOcupado('crear');
    const { data, error: e } = await crearProducto(datosDeProductoNuevo(f));
    setOcupado('');
    if (e) { setError(e); return; }
    auditar('PRODUCTO_CREADO', String(data.ficha?.id ?? ''), { nombre: data.ficha?.nombre, desde: 'app' });
    clearDraft(CLAVE_BORRADOR_PRODUCTO);
    const principios = (f.principios ?? []).filter((p) => p.nombre.trim());
    if (principios.length && data.ficha?.id) {
      try { await aplicarPrincipiosDeSrs(data.ficha.id, principios, { desde: 'producto nuevo en la app' }); }
      catch (x) {
        console.error('[producto nuevo] principio activo', x);
        Alert.alert('Se creó el producto', 'El principio activo no se guardó. Agrégalo en los datos del producto.');
      }
    }
    onCreado?.(data.ficha, { srs: f.srs ?? null, presentaciones: f.presentaciones_nuevas });
  };

  const salvi = salviEnProductoNuevo(f);
  const frena = salvi.frena || !!revision?.problemas?.length || !!revision?.iguales?.length;
  const conPrecio = f.presentaciones_nuevas.filter((p) => numeroDeFicha(p.regular) > 0);

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!ocupado} onRequestClose={onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo="Producto nuevo" subtitulo="Con sus presentaciones y precios" onCerrar={onCerrar} ocupado={ocupado === 'crear'} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          {!opciones ? (error ? <View style={{ padding: 20 }}><Aviso tono="freno" texto={error} /></View> : <Cargando />) : (
            <ScrollView contentContainerStyle={{ padding: 20, gap: 18, paddingBottom: 60 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
              <Seccion titulo="Qué producto es" pie="Nombre, concentración y presentación. Ej.: ACETAMINOFEN 500 MG X 100 TABLETAS">
                <ConRotulo rotulo="Nombre">
                  <Campo value={f.nombre} maxLength={120} autoCapitalize="characters" onChangeText={(v) => poner('nombre', v.toUpperCase())} />
                </ConRotulo>
                <BuscarEnSrs texto={f.nombre} onElegir={(r) => { setF((x) => ({ ...x, ...productoDesdeSrs(r, opciones.laboratorios) })); setRevision(null); }} />
                <ConRotulo rotulo="Laboratorio"><CampoDeEleccion texto={rotuloDe('laboratorio', f.laboratorio)} vacio="Elige el laboratorio" onPress={() => setLista('laboratorio')} /></ConRotulo>
                {f.lab_srs && !f.laboratorio ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`En la SRS: ${f.lab_srs}. Elige el nuestro.`}</Text> : null}
                {f.principios?.length ? (
                  <ConRotulo rotulo="Principio activo (confírmalo con la caja)">
                    {f.principios.map((p, i) => (
                      <View key={i} style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                        <View style={{ flex: 2 }}><Campo multiline={false} value={p.nombre} onChangeText={(v) => ponerPrincipio(i, 'nombre', v)} /></View>
                        <View style={{ flex: 1 }}><Campo multiline={false} value={p.concentracion} placeholder="Concentración" onChangeText={(v) => ponerPrincipio(i, 'concentracion', v)} /></View>
                        <Enlace texto="Quitar" color={MARCA.rojo} onPress={() => poner('principios', f.principios.filter((_, j) => j !== i))} />
                      </View>
                    ))}
                  </ConRotulo>
                ) : null}
                <ConRotulo rotulo="Proveedor (opcional)"><CampoDeEleccion texto={rotuloDe('proveedor', f.proveedor)} vacio="Elige el proveedor" onPress={() => setLista('proveedor')} /></ConRotulo>
                <ConRotulo rotulo="Categoría (opcional)"><CampoDeEleccion texto={rotuloDe('categoria', f.categoria)} vacio="Elige la categoría" onPress={() => setLista('categoria')} /></ConRotulo>
              </Seccion>

              <Seccion titulo="Códigos de barra" pie="El principal es el que trae el empaque. Los otros, de otro proveedor o de un empaque anterior.">
                <ConRotulo rotulo="Código principal">
                  <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                    <View style={{ flex: 1 }}>
                      <Campo multiline={false} value={f.barcode} keyboardType="number-pad" maxLength={30} onChangeText={(v) => poner('barcode', v.trim())} />
                    </View>
                    <Enlace texto="Escanear" onPress={() => setLector('principal')} />
                  </View>
                </ConRotulo>
                <ConRotulo rotulo="Otro código">
                  <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                    <View style={{ flex: 1 }}>
                      <Campo multiline={false} value={codigoNuevo} keyboardType="number-pad" maxLength={30}
                        onChangeText={(v) => setCodigoNuevo(v.trim())} onSiguiente={() => sumarCodigo(codigoNuevo)} />
                    </View>
                    {codigoNuevo ? <Enlace texto="Agregar" onPress={() => sumarCodigo(codigoNuevo)} /> : <Enlace texto="Escanear" onPress={() => setLector('extra')} />}
                  </View>
                </ConRotulo>
                {f.codigos_extra.map((c) => (
                  <View key={c} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 16 }}>{c}</Text>
                    <Enlace texto="Quitar" color={MARCA.rojo} onPress={() => poner('codigos_extra', f.codigos_extra.filter((x) => x !== c))} />
                  </View>
                ))}
              </Seccion>

              <Seccion titulo="Cómo se maneja">
                {PREGUNTAS_AL_CREAR.map((q) => (
                  <View key={q.k} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{q.titulo}</Text>
                      <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{q.detalle}</Text>
                    </View>
                    <View style={{ width: 130, height: 44, justifyContent: 'center' }} accessibilityLabel={q.titulo}>
                      <Segmentos margen={0} opciones={SI_O_NO} activa={f[q.k] == null ? null : f[q.k] ? 'si' : 'no'} onCambiar={(v) => poner(q.k, v === 'si')} />
                    </View>
                  </View>
                ))}
                {BANDERAS_AL_CREAR.map((b) => (
                  <View key={b.k} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{b.titulo}</Text>
                      <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{b.detalle}</Text>
                    </View>
                    <Interruptor value={!!f[b.k]} onValueChange={(v) => poner(b.k, v)} />
                  </View>
                ))}
              </Seccion>

              <Seccion titulo="Para qué sirve (opcional)" pie="Para qué sirve y cómo se usa. Máximo 4 líneas.">
                <Campo value={f.composicion} maxLength={600} onChangeText={(v) => poner('composicion', v)} style={{ minHeight: 88 }} />
              </Seccion>

              <Seccion titulo="Presentaciones">
                {f.presentaciones_nuevas.map((p, i) => (
                  <View key={i} style={{ borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador, paddingTop: i ? 10 : 0 }}>
                    <Presentacion p={p} tipos={ops.tipo} onCambio={(k, v) => ponerPres(i, k, v)}
                      onElegirTipo={() => setLista(`tipo-${i}`)} onEscanear={() => setLector(i)}
                      onQuitar={f.presentaciones_nuevas.length > 1 ? () => poner('presentaciones_nuevas', f.presentaciones_nuevas.filter((_, j) => j !== i)) : null} />
                  </View>
                ))}
                <Enlace texto="Otra presentación" onPress={() => poner('presentaciones_nuevas', [...f.presentaciones_nuevas, { ...PRESENTACION_VACIA, descripcion: '', unidades: '', costo_puesto: f.presentaciones_nuevas[0]?.costo_puesto === undefined ? undefined : true }])} />
              </Seccion>

              <Seccion titulo="Precios" pie="El Regular va en cada presentación. Aquí, el % de descuento de cada lista sobre el Regular. Vacío = igual al Regular.">
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                  {LISTAS_PCT.map((l) => (
                    <View key={l.k} style={{ width: '47%' }}>
                      <ConRotulo rotulo={`${l.t} %`}>
                        <Campo multiline={false} value={f.regla[l.k]} keyboardType="decimal-pad" onChangeText={(v) => poner('regla', { ...f.regla, [l.k]: v })} />
                      </ConRotulo>
                    </View>
                  ))}
                </View>
                {conPrecio.map((p, i) => {
                  const reg = numeroDeFicha(p.regular);
                  return (
                    <View key={i} style={{ gap: 6, paddingTop: 8 }}>
                      <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{`${p.descripcion || 'Presentación'} · Regular ${formatMoney(reg)}`}</Text>
                      {LISTAS_PCT.map((l) => {
                        const v = precioDeLista(reg, f.regla[l.k]);
                        const deja = gananciaDe(v, p.costo);
                        const mal = deja && deja.gana <= 0;
                        return (
                          <View key={l.k} style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                            <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 15 }}>{l.t}</Text>
                            {deja ? <Text style={{ color: mal ? MARCA.rojo : colorSistema.texto2, fontSize: 13 }}>{mal ? 'No deja ganancia' : `Deja ${formatMoney(deja.gana)}`}</Text> : null}
                            <Text style={{ color: mal ? MARCA.rojo : colorSistema.texto, fontSize: 17, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{formatMoney(v)}</Text>
                          </View>
                        );
                      })}
                    </View>
                  );
                })}
              </Seccion>

              {error ? <Aviso tono="freno" texto={error} /> : null}
              {revision?.problemas?.length ? <Aviso tono="cuidado" texto={revision.problemas.join(' ')} /> : null}
              {revision?.iguales?.length ? <Aviso tono="freno" texto={`Ya existe: ${revision.iguales.map((x) => `${x.nombre} (${x.por})`).join(', ')}.`} /> : null}
              {revision?.parecidos?.length ? <Aviso tono="cuidado" texto={`Se parece a: ${revision.parecidos.map((x) => x.nombre).join(', ')}. Revisa que no sea uno de ellos.`} /> : null}
              {revision ? null : (
                <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
                  <Saly tamano={48} animo={animoSegunEstado(salvi.estado)} decorativa />
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={{ color: colorSistema.texto, fontSize: 16, lineHeight: 22 }}>{salvi.texto}</Text>
                    {salvi.arreglo ? <Enlace texto={salvi.arreglo.texto} onPress={() => poner('regla', salvi.arreglo.regla)} /> : null}
                  </View>
                </View>
              )}
              <BotonGrande texto={ocupado === 'revisar' ? 'Revisando…' : ocupado === 'crear' ? 'Creando…' : revision?.parecidos?.length ? 'Crear de todos modos' : 'Crear producto'}
                deshabilitado={!!ocupado || frena} onPress={crear} />
            </ScrollView>
          )}
        </KeyboardAvoidingView>
        <ElegirDeLista visible={!!lista} titulo={lista?.startsWith('tipo-') ? 'Tipo de presentación' : lista === 'laboratorio' ? 'Laboratorio' : lista === 'proveedor' ? 'Proveedor' : 'Categoría'}
          opciones={lista ? ops[lista.startsWith('tipo-') ? 'tipo' : lista] : []}
          valor={lista?.startsWith('tipo-') ? f.presentaciones_nuevas[Number(lista.slice(5))]?.id_presentacion : f[lista]}
          onElegir={elegido} onCerrar={() => setLista(null)} />
        <Escaner visible={lector != null} titulo="Escanear el código" ayuda="Apunta al código de barras del empaque." onCodigo={leyo} onCerrar={() => setLector(null)} />
      </ConAurora>
    </Modal>
  );
}
