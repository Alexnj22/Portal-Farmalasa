// Una dirección que no existe (2026-12-23). Sin esto sale la pantalla de
// expo-router: en inglés, con fondo negro y la lista interna de pantallas.
import { View } from 'react-native';
import { router } from 'expo-router';
import { EN_COLUMNA } from '../componentes/MargenWeb';
import { Pantalla, Vacio } from '../componentes/ui';
import { useInvitado } from '../lib/invitado';
import { useSesion } from '../lib/sesion';

export default function NoEncontrada() {
  const dentro = !!useSesion((s) => s.token) || !!useInvitado((s) => s.activo);
  return (
    <Pantalla>
      <View style={{ paddingTop: 48, ...EN_COLUMNA }}>
        <Vacio titulo="Esta pantalla no existe" icono="questionmark.circle" respaldo="?" accion="Ir al inicio" alAccion={() => router.replace(dentro ? '/puntos' : '/bienvenida')}>El enlace ya no sirve o está incompleto.</Vacio>
      </View>
    </Pantalla>
  );
}
