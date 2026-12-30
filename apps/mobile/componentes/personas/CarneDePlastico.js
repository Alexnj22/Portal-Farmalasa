// El carné de plástico en la ficha, como en el portal (`CarneDePlastico.jsx`):
// reimprimirlo, dar uno nuevo y apagar el anterior. Al dar uno nuevo el
// anterior SIGUE sirviendo hasta que la persona use el nuevo; «Apagar el
// anterior» es para uno perdido. Quién puede lo decide la base.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import { apagarCarneAnterior, carneNuevo, fetchCarnesSinEstrenar } from '@nucleo/data/carnes';
import { fechaTexto } from '@nucleo/utils/fecha';
import { nuevoUuid } from '@nucleo/utils/distribucionComercial';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { BotonGrande, Seccion } from '../formulario/Piezas';
import { MARCA } from '../inicio/marca';
import { fallo, listo, trabajando } from '../Progreso';

export default function CarneDePlastico({ empleadoId, nombre, puedeCambiar, imprimir }) {
  // undefined = leyendo · null = no hay nuevo · false = no se pudo leer
  const [espera, setEspera] = useState(undefined);
  const clave = useRef(null);      // la misma para todos los intentos de UN carné
  const ocupado = useRef(false);   // un segundo toque no saca otro
  const releer = useCallback(async () => {
    if (!puedeCambiar || !empleadoId) return;
    try {
      const lista = await fetchCarnesSinEstrenar();
      setEspera(lista.find((c) => String(c.employee_id) === String(empleadoId)) || null);
    } catch { setEspera(false); }
  }, [puedeCambiar, empleadoId]);
  useEffect(() => { clave.current = null; releer(); }, [releer]);

  const hacer = async (texto, titulo, fn) => {
    if (ocupado.current) return;
    ocupado.current = true;
    trabajando(texto);
    try { await fn(); } catch (e) { fallo(titulo, mensajeAmigable(e, 'Intenta de nuevo.')); }
    ocupado.current = false;
    releer();
  };
  const nuevo = () => Alert.alert('¿Dar un carné nuevo?',
    `Se manda a imprimir el carné nuevo de ${nombre}. El que tiene sigue sirviendo hasta que use el nuevo por primera vez. En ese momento se cierra lo que tenga abierto con el anterior.${espera ? ' El nuevo que todavía no estrenó deja de servir.' : ''}`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Dar carné nuevo', onPress: () => hacer('Preparando el carné…', 'No se dio el carné nuevo', async () => {
        clave.current ||= nuevoUuid();
        const r = await carneNuevo(empleadoId, clave.current);
        clave.current = null;
        await imprimir(r.valor);
      }) },
    ]);
  const apagar = () => Alert.alert('¿Apagar el carné anterior?',
    `El carné anterior de ${nombre} deja de servir ahora y se cierra lo que tenga abierto con él. Sólo servirá el nuevo. Úsalo si lo perdió o se lo robaron.`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Apagar', style: 'destructive', onPress: () => hacer('Apagando…', 'No se apagó el carné anterior', async () => {
        const r = await apagarCarneAnterior(empleadoId);
        if (r?.apagado) listo('Carné anterior apagado', 'Ya sólo sirve el nuevo.');
        else listo('No había nada que apagar', 'Esta persona ya usa su carné nuevo.');
      }) },
    ]);

  return (
    <Seccion titulo="Carné de plástico" pie={!puedeCambiar ? null
      : espera ? `Tiene un carné nuevo sin estrenar desde el ${fechaTexto(espera.desde, { day: 'numeric', month: 'long' })}. El anterior sirve hasta que use el nuevo.`
        : espera === false ? 'No se pudo leer si tiene un carné nuevo sin estrenar.' : null}>
      <View style={{ gap: 8 }}>
        <BotonGrande texto={espera ? 'Reimprimir el carné nuevo' : 'Reimprimir el carné de plástico'} borde color={MARCA.azulClaro} onPress={() => imprimir()} />
        {puedeCambiar ? <BotonGrande texto="Nuevo carné" borde color={MARCA.azulClaro} onPress={nuevo} /> : null}
        {espera ? <BotonGrande texto="Apagar el anterior" borde color={MARCA.rojo} onPress={apagar} /> : null}
      </View>
    </Seccion>
  );
}
