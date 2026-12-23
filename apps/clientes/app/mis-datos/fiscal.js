// Los datos del crédito fiscal en «Mis datos» (2026-12-22). Es el formulario del
// carrito más el distrito, que la factura necesita. Pueden ser de otra persona o
// de su empresa: el servidor decide dónde se guardan.
import { useEffect, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import { router } from 'expo-router';
import { BotonSistema, Formulario } from '../../componentes/sistema';
import { Aviso, Cargando, Tarjeta, Texto } from '../../componentes/ui';
import FormularioFiscal, { Etiqueta, useCajaDeCampo } from '../../componentes/FormularioFiscal';
import SelectorDistrito from '../../componentes/SelectorDistrito';
import { errorFiscal, nitEscrito, nrcEscrito } from '../../lib/fiscal';
import { nombrePropio } from '../../lib/formato';
import { useMisDatos } from '../../lib/misDatos';
import { useSesion } from '../../lib/sesion';
import { useTema } from '../../tema/tema';

const CAMPOS = ['nombre', 'nit', 'nrc', 'giro', 'direccion'];
const deLaCuenta = (c) => ({ nombre: c?.nombre ?? '', nit: nitEscrito(c?.nit), nrc: nrcEscrito(c?.nrc), giro: c?.giro ?? '', direccion: c?.direccion ?? '' });
// La guardada viene con nombres y no con códigos: se muestra, y sólo se manda si
// la persona elige otra.
// Las fichas viejas las traen en mayúsculas; las nuevas, ya escritas bien.
const lugarEscrito = (v) => (v === String(v).toUpperCase() ? nombrePropio(v) : v);
const guardada = (c) => (c?.distrito ? { nombre: lugarEscrito(c.distrito), donde: [c.municipio, c.departamento].filter(Boolean).map(lugarEscrito).join(', ') } : null);

export default function DatosFiscales() {
  const datos = useMisDatos((s) => s.datos);
  const error = useMisDatos((s) => s.error);
  useEffect(() => { if (!useMisDatos.getState().datos) useMisDatos.getState().cargar(); }, []);
  if (!datos) {
    return <Formulario>{error ? <View style={{ marginHorizontal: 16 }}><Aviso tipo="aviso">{error.mensaje}</Aviso></View> : <Cargando />}</Formulario>;
  }
  return <Datos c={datos.contribuyente} />;
}

function Datos({ c }) {
  const t = useTema();
  const caja = useCajaDeCampo();
  const pedir = useSesion((s) => s.pedir);
  const [inicial] = useState(() => deLaCuenta(c));
  const [f, setF] = useState(inicial);
  const [lugar, setLugar] = useState(null);
  const [error, setError] = useState(null);
  const [tocado, setTocado] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const ocupado = useRef(false);

  const problema = errorFiscal(f);
  const ubicacion = lugar ?? guardada(c);
  const cambio = !!lugar || CAMPOS.some((k) => f[k] !== inicial[k]);
  const listo = cambio && !problema && !!ubicacion;

  async function guardar() {
    if (!listo || ocupado.current) return;
    ocupado.current = true;
    setError(null);
    setEnviando(true);
    const r = await pedir('guardar_contribuyente', { datos_fiscales: f,
      ...(lugar ? { departamento: lugar.departamento, municipio: lugar.municipio, distrito: lugar.distrito } : {}) });
    ocupado.current = false;
    setEnviando(false);
    if (!r?.ok) { setError(r?.mensaje ?? 'No se pudo guardar. Intenta de nuevo.'); return; }
    await useMisDatos.getState().cargar();
    if (router.canGoBack()) router.back(); else router.replace('/mis-datos');
    Alert.alert('Guardamos tus datos', 'Los usaremos cuando pidas crédito fiscal.');
  }

  return (
    <Formulario>
      <View style={{ marginHorizontal: 16 }}>
      <Tarjeta estilo={{ gap: 10 }}>
        <Texto nivel={2} estilo={{ fontSize: 13 }}>Escríbelos como aparecen en la tarjeta de IVA. Pueden ser tuyos o de tu empresa.</Texto>
        <FormularioFiscal f={f} alCambiar={(k, v) => { setF((x) => ({ ...x, [k]: v })); setTocado(true); setError(null); }} />
        <View style={{ gap: 4 }}>
          <Etiqueta>Distrito</Etiqueta>
          <SelectorDistrito valor={ubicacion} texto="Elige el distrito" titulo="¿En qué distrito está?" estilo={caja}
            alCambiar={(x) => { setLugar(x); setTocado(true); setError(null); }} />
        </View>
        {tocado && cambio && (problema || !ubicacion)
          ? <Texto nivel={2} estilo={{ fontSize: 13, color: t.color.avisoTexto }}>{problema ?? 'Elige el distrito.'}</Texto> : null}
      </Tarjeta>
      </View>
      {error ? <View style={{ marginHorizontal: 16 }}><Aviso>{error}</Aviso></View> : null}
      <BotonSistema etiqueta={enviando ? 'Guardando…' : 'Guardar'} alTocar={guardar} deshabilitado={!listo || enviando} color={t.color.magenta} />
    </Formulario>
  );
}
