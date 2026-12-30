// El permiso de cada pantalla, en un solo sitio: la raíz envuelve con esto a
// TODAS (`screenLayout` en app/_layout.js). Sin permiso no se dibuja nada de
// la pantalla y se vuelve a la anterior; a Inicio, si no hay.
//
// Se decide una vez por apertura y por persona: si los permisos se releen con
// la pantalla abierta, a nadie se le cierra a medio llenar.
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useAuth } from '@nucleo/context/AuthContext';
import { enSuLugar, LIBRE, PERMISOS_DE_PANTALLA, puedeAbrir, renglonDe } from '../permisosDePantalla';
import { avisar } from './Progreso';
import Indicador from './Indicador';
import { BotonGrande, Vacio } from './formulario/Piezas';

export default function GuardiaDePantalla({ nombre, navigation, children }) {
  if (PERMISOS_DE_PANTALLA[renglonDe(nombre)] === LIBRE) return children;
  return <ConPermiso nombre={nombre} navigation={navigation}>{children}</ConPermiso>;
}

function ConPermiso({ nombre, navigation, children }) {
  const { user, isSU, rolePerms, permsError, hasPermission, refreshPermissions } = useAuth();
  const [abiertaPara, setAbiertaPara] = useState(null);
  const yo = user?.id ?? null;
  const conDatos = !!yo && (isSU || !!rolePerms);
  const puede = conDatos && puedeAbrir(nombre, hasPermission);
  const abierta = !!yo && abiertaPara === yo;
  useEffect(() => { if (puede && !abierta) setAbiertaPara(yo); }, [puede, abierta, yo]);

  const dibujar = puede || abierta;
  // Sin la pantalla nadie pone el título, y saldría el nombre del archivo.
  useEffect(() => { if (!dibujar) navigation.setOptions({ title: '' }); }, [dibujar, navigation]);

  // Antes de decir que no, se releen los permisos una vez: pudieron cambiar
  // desde que se guardaron en el teléfono. Si en 2 s no la abren, valen esos.
  const negada = conDatos && !dibujar;
  const [releidos, setReleidos] = useState(false);
  useEffect(() => {
    if (!negada) return undefined;
    refreshPermissions?.(user);
    const t = setTimeout(() => setReleidos(true), 2000);
    return () => clearTimeout(t);
  }, [negada]); // eslint-disable-line react-hooks/exhaustive-deps
  const fuera = negada && releidos;
  useFocusEffect(useCallback(() => {
    if (!fuera) return;
    const otra = enSuLugar(nombre);
    if (otra) { router.replace(otra); return; }
    if (navigation.canGoBack()) navigation.goBack(); else router.replace('/inicio');
    avisar('No tienes acceso a esta pantalla');
  }, [fuera, nombre, navigation]));

  if (dibujar) return children;
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 }}>
      {yo && !conDatos && permsError ? (
        <>
          <Vacio titulo="No se pudo revisar tu acceso" detalle="Revisa tu conexión e intenta de nuevo." icono="Info" />
          <BotonGrande texto="Intentar de nuevo" onPress={() => refreshPermissions?.(user)} />
        </>
      ) : <Indicador />}
    </View>
  );
}
