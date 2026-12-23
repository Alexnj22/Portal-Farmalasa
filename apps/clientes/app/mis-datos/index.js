// «Mis datos» (2026-12-22, decisión del usuario): lo que el cliente cambia solo
// de su ficha —el teléfono, la fecha de nacimiento y los datos del crédito
// fiscal—. El nombre y el DUI se ven tapados y se corrigen en una sucursal. El
// servidor dice qué se puede y desde cuándo (`puede`).
import { useCallback, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { BotonSistema, colorSistema, Formulario, Grupo } from '../../componentes/sistema';
import { Aviso, Cargando } from '../../componentes/ui';
import FechaNacimiento from '../../componentes/FechaNacimiento';
import Icono from '../../componentes/Icono';
import Presionable from '../../componentes/Presionable';
import { fecha, fechaDeNacimiento, nombrePropio } from '../../lib/formato';
import { useMisDatos } from '../../lib/misDatos';
import { useSesion } from '../../lib/sesion';
import { navegar } from '../../lib/navegar';
import { useTema } from '../../tema/tema';

// '1990-05-04' → '04/05/1990', lo que usa el selector de la fecha.
const enBarras = (iso) => { const m = String(iso ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };

function Fila({ texto, detalle, nota, alTocar }) {
  const cuerpo = (
    <>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: 13, color: colorSistema.texto2 }}>{texto}</Text>
        <Text style={{ fontSize: 17, color: colorSistema.texto }}>{detalle}</Text>
        {nota ? <Text style={{ fontSize: 13, color: colorSistema.texto2 }}>{nota}</Text> : null}
      </View>
      {alTocar ? <Icono sf="chevron.right" respaldo="›" tam={13} color={colorSistema.texto3} /> : null}
    </>
  );
  const estilo = { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 10 };
  if (!alTocar) return <View accessible accessibilityLabel={`${texto}: ${detalle}`} style={estilo}>{cuerpo}</View>;
  return (
    <Presionable accessibilityRole="button" accessibilityLabel={`${texto}: ${detalle}${nota ? `, ${nota}` : ''}. Cambiar`}
      onPress={() => { Haptics.selectionAsync().catch(() => {}); alTocar(); }}
      style={({ pressed }) => [estilo, { opacity: pressed ? 0.6 : 1 }]}>{cuerpo}</Presionable>
  );
}

export default function MisDatos() {
  const t = useTema();
  const pedir = useSesion((s) => s.pedir);
  const { datos, error, cargar } = useMisDatos();
  const [nac, setNac] = useState(null);      // lo que se está escribiendo; null = lo guardado
  const [errorNac, setErrorNac] = useState(null);
  const [guardado, setGuardado] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const ocupado = useRef(false);
  useFocusEffect(useCallback(() => { cargar(); }, [cargar]));

  if (!datos) {
    return (
      <Formulario>
        {error ? (
          <>
            <View style={{ marginHorizontal: 16 }}><Aviso tipo="aviso">{error.mensaje}</Aviso></View>
            {error.cerrado ? null : <BotonSistema etiqueta="Intentar de nuevo" alTocar={cargar} variante="outlined" color={t.color.magenta} />}
          </>
        ) : <Cargando />}
      </Formulario>
    );
  }

  const { puede, contribuyente: c } = datos;
  const escrita = nac ?? enBarras(datos.fecha_nacimiento);
  const iso = fechaDeNacimiento(escrita);
  const cambio = !!iso && iso !== datos.fecha_nacimiento;
  const fechaMala = iso === null && escrita.length === 10;

  async function guardarFecha() {
    if (!cambio || ocupado.current) return;
    ocupado.current = true;
    setErrorNac(null);
    setEnviando(true);
    const r = await pedir('guardar_nacimiento', { fecha_nacimiento: iso });
    ocupado.current = false;
    setEnviando(false);
    if (!r?.ok) { setErrorNac(r?.mensaje ?? 'No se pudo guardar. Intenta de nuevo.'); return; }
    await cargar();
    setNac(null);
    setGuardado(true);
  }

  return (
    <Formulario>
      <Grupo titulo="Tu cuenta" pie="Si tu nombre o tu DUI están mal, pide el cambio en una sucursal.">
        <Fila texto="Nombre" detalle={nombrePropio(datos.nombre)} />
        <Fila texto="Documento" detalle={datos.documento ?? 'Sin documento'} />
      </Grupo>

      <Grupo titulo="Teléfono" pie={puede.telefono ? 'Con este número entras a tu cuenta.'
        : puede.telefono_desde ? `Lo cambiaste hace poco. Puedes cambiarlo otra vez desde el ${fecha(puede.telefono_desde)}.`
          : 'Para cambiar tu número, ve a una sucursal con tu documento.'}>
        <Fila texto="Tu número" detalle={datos.telefono ?? 'Sin teléfono'} alTocar={puede.telefono ? () => navegar('/mis-datos/telefono') : null} />
      </Grupo>

      <View style={{ gap: 12 }}>
        <Grupo titulo="Fecha de nacimiento" pie={fechaMala ? 'Esa fecha no existe. Escríbela como DD/MM/AAAA.'
          : !puede.fecha_nacimiento ? `Es para tu regalo de cumpleaños. Puedes corregirla otra vez desde el ${fecha(puede.fecha_desde)}.`
            : datos.fecha_nacimiento ? 'Es para tu regalo de cumpleaños. Puedes corregirla una vez al año.' : 'Es para tu regalo de cumpleaños.'}>
          {puede.fecha_nacimiento
            ? <FechaNacimiento valor={escrita} alCambiar={(v) => { setNac(v); setGuardado(false); setErrorNac(null); }} alEnviar={guardarFecha} />
            : <Fila texto="Nacimiento" detalle={fecha(datos.fecha_nacimiento)} />}
        </Grupo>
        {errorNac ? <View style={{ marginHorizontal: 16 }}><Aviso>{errorNac}</Aviso></View> : null}
        {guardado && !cambio ? <View style={{ marginHorizontal: 16 }}><Aviso tipo="exito">Guardamos tu fecha de nacimiento.</Aviso></View> : null}
        {cambio ? <BotonSistema etiqueta={enviando ? 'Guardando…' : 'Guardar fecha'} alTocar={guardarFecha} deshabilitado={enviando} color={t.color.magenta} /> : null}
      </View>

      <Grupo titulo="Crédito fiscal" pie="Los usamos cuando pides crédito fiscal en vez de factura normal.">
        {c ? (
          <Fila texto="A nombre de" detalle={c.nombre} nota={`NIT ${c.nit || 'sin número'} · NRC ${c.nrc || 'sin número'}`} alTocar={() => navegar('/mis-datos/fiscal')} />
        ) : <Fila texto="Aún no has agregado datos" detalle="Agregar" alTocar={() => navegar('/mis-datos/fiscal')} />}
      </Grupo>
    </Formulario>
  );
}
