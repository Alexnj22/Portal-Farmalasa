// Mis puntos. Se habla en DÓLARES primero —«$4.20 de descuento» se entiende,
// «420 puntos» no— y el número de puntos va como el detalle de la cifra.
// Misma decisión que /mis-puntos de la web.
import { useMemo, useCallback, useEffect, useRef, useState } from 'react';
import { useVolverAPedir } from '../../../componentes/VolverAPedir';
import { Alert, AppState, Image, Platform, Text, useWindowDimensions, View } from 'react-native';
import Presionable from '../../../componentes/Presionable';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as SecureStore from 'expo-secure-store';
import * as Haptics from 'expo-haptics';
import { Aviso, Cargando, Pantalla, RADIO, Seccion, Tarjeta, Texto, Titulo, Vacio } from '../../../componentes/ui';
import Vidrio from '../../../componentes/Vidrio';
import { useCuenta } from '../../../lib/cuenta';
import { diasHasta, entero, fechaLarga, nombrePropio } from '../../../lib/formato';
import TarjetaSocio from '../../../componentes/TarjetaSocio';
import AvatarInicio from '../../../componentes/AvatarInicio';
import Nivel from '../../../componentes/Nivel';
import Mayorista, { BeneficiosEquipo, Equipo, rangoDePrueba, rangoReal } from '../../../componentes/Mayorista';
import Cupon from '../../../componentes/Cupon';
import SubisteDeNivel from '../../../componentes/SubisteDeNivel';
import Vencimientos from '../../../componentes/Vencimientos';
import Cumpleanos from '../../../componentes/Cumpleanos';
import Historias from '../../../componentes/Historias';
import InvitacionAvisos from '../../../componentes/InvitacionAvisos';
import Icono from '../../../componentes/Icono';
import FraseDelDia from '../../../componentes/FraseDelDia';
import { Regalo } from '../../../componentes/IlustracionesInicio';
import { useVisible } from '../../../lib/visible';
import { BarraAnimada, Confeti, Entrada, Tocable } from '../../../componentes/animacion';
import { useConCodigo, useSesion } from '../../../lib/sesion';
import { sincronizarAvisos } from '../../../lib/avisos';
import { cuponDePrueba, nivelDePrueba, raspableDePrueba, useModoPrueba } from '../../../lib/prueba';
import { resumenConDemo, useDemo } from '../../../lib/demo';
import { BotonWalletNativo, agregarAGoogleWallet, agregarDirecto, agregarPorSafari, googleWalletDisponible, googleWalletYaAgregada, marcarGoogleWalletAgregada, serieEnWallet, walletDisponible } from '../../../modules/wallet';
import { suave, useTema } from '../../../tema/tema';
import { colorSistema } from '../../../componentes/sistema';
import { navegar } from '../../../lib/navegar';
import { sinBloquear } from '../../../lib/bloqueo';
import { AlLado } from '../../../componentes/MargenWeb';
import { useDesplazamiento } from '../../../lib/desplazamiento';
import { useShallow } from 'zustand/react/shallow';
import { UneteParaUsar } from '../../../componentes/SinCuenta';
import MuestraTuDui from '../../../componentes/MuestraTuDui';
import { useSinCuenta } from '../../../lib/invitado';

const MINIMO_DE_CANJE = 100;
let confetiMostrado = false;
const marcarConfeti = () => { confetiMostrado = true; };

// iOS envuelve lo que va en la barra en una burbuja de vidrio: con la foto
// adentro había doble fondo y la foto quedaba chica. Sin burbuja, el aro del
// nivel es el fondo.
const fotoEnEncabezado = (foto) => (Platform.OS === 'ios'
  ? { unstable_headerLeftItems: () => [{ type: 'custom', element: foto, hidesSharedBackground: true }] }
  // Web: con margen, como en el teléfono (sin él, la foto tocaba la orilla).
  : { headerLeft: () => (Platform.OS === 'web' ? <AlLado lado="izq">{foto}</AlLado> : foto) });

// Sin cuenta (2026-12-21) la pestaña dice qué se gana al unirse.
export default function PuntosSegunCuenta() {
  return useSinCuenta() ? <UneteParaUsar /> : <Puntos />;
}

function Puntos() {
  const t = useTema();
  // Los `ver*` (modo de prueba y avisos) llegan con un valor que cambia en cada
  // toque (2026-10-20): con un '1' fijo, la segunda vez no volvía a abrirse.
  const { cumple, nivel: verNivel, rango: verRango, precio: verPrecio, mayoreo: verMayoreo, tunivel: verTuNivel } = useLocalSearchParams();
  // Sólo lo que esta pantalla pinta (2026-10-14): con el almacén entero, cada
  // `cargando: true/false` de una consulta repintaba el Inicio completo.
  const { resumen: crudo, error, cargar, generacion } = useCuenta(useShallow((s) => ({
    resumen: s.resumen, error: s.error, cargar: s.cargar, generacion: s.generacion,
  })));
  // El demo del modo de prueba (2026-10-20): las reservas y el saldo a favor de
  // muestra cuentan en el Inicio como si fueran reales (lib/demo.js).
  const demo = useDemo();
  // Antes de cualquier `return`: es un hook.
  const sesionDeCodigo = useConCodigo();
  const real = useMemo(() => resumenConDemo(crudo, demo), [crudo, demo]);
  // Modo de prueba (sólo la cuenta de prueba): se ve como el nivel elegido.
  // Sólo lo que esta pantalla lee, con `useShallow` (2026-11-04): con la
  // tienda entera, cualquier cambio del modo de prueba —también los que no se
  // ven acá— volvía a pintar todo el Inicio.
  const prueba = useModoPrueba(useShallow((s) => ({
    activo: s.activo, ajuste: s.ajuste, cuponUsado: s.cuponUsado, demoCupon: s.demoCupon, empleado: s.empleado,
    logo: s.logo, mayorista: s.mayorista, nivel: s.nivel, semilla: s.semilla,
  })));
  const enPrueba = !!real?.prueba && prueba.activo;
  // En prueba el saldo se puede mover a mano («Simular: ganar/usar puntos») para ver la animación.
  const saldoPrueba = enPrueba && real ? Math.max(0, Number(real.saldo ?? 0) + prueba.ajuste) : null;
  // Cliente Mayorista (Condiciones, cláusula 5): NO tiene nivel de Puntos
  // Salud, sólo su rango. La raspable: Zafiro como Oro; Rubí y Diamante como Platino.
  // El rango: de prueba, o el real si Administración lo aprobó.
  const mayoristaReal = !enPrueba ? rangoReal(real?.mayorista, real?.programa) : null;
  const mayorista = enPrueba ? prueba.mayorista : mayoristaReal?.clave ?? null;
  // Empleado activo (2026-10-08): lleva la tarjeta de SU nivel de cliente, o la
  // de su rango si Administración lo aprobó como mayorista, con el sello de
  // Equipo encima. Acumula puntos en lo que compra a precio Preferente o más.
  const empleado = enPrueba ? !!prueba.empleado : !!real?.empleado;
  const material = mayorista;
  // El raspable de muestra (2026-10-19): con los premios CONFIGURADOS en el
  // portal para ese nivel o, si se mira como mayorista, para ese rango
  // (`resumen.programa`). Se arma UNA vez: su premio es al azar.
  const programa = real?.programa ?? null;
  const fuenteRaspable = enPrueba ? raspableDePrueba(programa, { nivel: prueba.nivel, mayorista }) : null;
  const cuponPrueba = useMemo(() => cuponDePrueba(fuenteRaspable, prueba.semilla, prueba.cuponUsado),
    [fuenteRaspable, prueba.semilla, prueba.cuponUsado]);
  const resumen = enPrueba ? { ...real, nivel: mayorista ? null : nivelDePrueba(prueba.nivel, programa), cupon: cuponPrueba,
    saldo: saldoPrueba, equivale: saldoPrueba / 100 } : real;

  // Sumar y restar se VEN (2026-10-08): el último saldo que se mostró queda en
  // el teléfono; si el nuevo es distinto, la tarjeta cuenta desde el anterior.
  const saldoActual = resumen && !resumen.pendiente ? Number(resumen.saldo ?? 0) : null;
  const claveSaldo = `puntos_salud_saldo_visto_${String(resumen?.codigo ?? '').replace(/[^\w]/g, '')}`;
  const [movSaldo, setMovSaldo] = useState({ previo: null, cambio: null });
  useEffect(() => {
    if (saldoActual == null || !resumen?.codigo) return;
    SecureStore.getItemAsync(claveSaldo).catch(() => null).then((v) => {
      const antes = v == null ? null : Number(v);
      if (antes != null && Number.isFinite(antes) && antes !== saldoActual) {
        setMovSaldo({ previo: { saldo: antes, equivale: antes / 100 }, cambio: { id: Date.now(), delta: saldoActual - antes } });
      }
      SecureStore.setItemAsync(claveSaldo, String(saldoActual)).catch(() => {});
    });
  }, [saldoActual, claveSaldo]); // eslint-disable-line react-hooks/exhaustive-deps
  const visible = useVisible();
  const [refrescando, setRefrescando] = useState(false);
  const pedir = useSesion((s) => s.pedir);

  // Al volver a la pestaña sólo se pide si el resumen tiene más de un minuto.
  useFocusEffect(useCallback(() => { cargar(); }, [cargar]));
  // Los avisos de este teléfono: si ya los había aceptado, la sesión nueva los
  // retoma sola (ver lib/avisos.js).
  const acepta = resumen?.acepta_avisos;
  const conResumen = !!resumen && !resumen.pendiente;
  useEffect(() => { if (conResumen) sincronizarAvisos(pedir, acepta === true); }, [conResumen, acepta, pedir]);

  const refrescar = async () => { setRefrescando(true); await cargar({ forzar: true }); setRefrescando(false); };

  if (!resumen && !error) return <Cargando />;
  if (!resumen) {
    return (
      <Pantalla alRefrescar={refrescar} refrescando={refrescando}>
        <Vacio titulo="No se pudo cargar" accion="Reintentar" alAccion={refrescar}>{error}</Vacio>
      </Pantalla>
    );
  }

  if (resumen.pendiente) {
    return (
      <Pantalla alRefrescar={refrescar} refrescando={refrescando}>
        <Tarjeta tono={t.color.verde}>
          <Titulo>¡Ya casi!</Titulo>
          <Texto>
            Tu registro está guardado. En tu próxima compra en cualquiera de nuestras sucursales di que te uniste desde la
            app y muestra tu DUI: desde esa compra empiezas a acumular.
          </Texto>
          <Texto nivel={3}>Mientras tanto ya puedes ver las ofertas.</Texto>
        </Tarjeta>
      </Pantalla>
    );
  }

  // Con el DUI por confirmar no hay saldo que mostrar: el servidor lo manda en
  // cero, y un «0 puntos» diría que no está acumulando.
  if (resumen.dui_por_confirmar) {
    return (
      <Pantalla alRefrescar={refrescar} refrescando={refrescando} sinVidrio>
        <Entrada indice={0}><Historias generacion={generacion} /></Entrada>
        <Entrada indice={0}><MuestraTuDui /></Entrada>
        <InvitacionAvisos resumen={resumen} conCodigo={sesionDeCodigo || resumen.alcance === 'codigo'} alGuardar={() => cargar({ forzar: true })} />
        <Entrada indice={1}><FraseDelDia /></Entrada>
        <Entrada indice={2}><Seccion>Accesos rápidos</Seccion></Entrada>
        <Entrada indice={2}><Menu resumen={resumen} urgentes={0} /></Entrada>
      </Pantalla>
    );
  }

  const saldo = Number(resumen.saldo ?? 0);
  const falta = Math.max(0, MINIMO_DE_CANJE - saldo);
  const congelado = resumen.consentimiento?.programa === false;
  const conCodigo = sesionDeCodigo || resumen.alcance === 'codigo';
  const urgentes = (Array.isArray(resumen.tratamientos) ? resumen.tratamientos : [])
    .filter((x) => { const d = diasHasta(x.se_acaba); return d != null && d <= 3; });
  const primerNombre = nombrePropio(String(resumen.nombre ?? '').split(' ')[0]);

  return (
    // `sinVidrio`: las tarjetas de esta lista, en el relleno del vidrio sin el
    // vidrio vivo (ver Pantalla en componentes/ui.js). La aurora de atrás
    // está quieta (puntos/_layout.js), así que se ven iguales.
    <Pantalla alRefrescar={refrescar} refrescando={refrescando} sinVidrio>
      {enPrueba ? (
        <Presionable onPress={() => navegar('/cuenta')} accessibilityRole="button" hitSlop={{ top: 10, bottom: 10, left: 4, right: 4 }}
          accessibilityLabel="Modo de prueba activo. Cambiarlo en Cuenta" accessibilityHint="Abre Cuenta, donde se elige el nivel de prueba"
          style={{ alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#FF9F0A', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6, minHeight: 28 }}>
          <Icono sf="testtube.2" respaldo="" tam={12} color="#1A1000" />
          <Text style={{ flexShrink: 1, fontSize: 12, fontWeight: '800', color: '#1A1000' }}>MODO DE PRUEBA · {String(`${mayorista ? `Mayoreo ${rangoDePrueba(mayorista, real?.programa).nombre}` : resumen.nivel?.nombre ?? ''}${empleado ? ' · Team' : ''}`).toUpperCase()}</Text>
        </Presionable>
      ) : null}
      <SubisteDeNivel nivel={resumen.nivel} forzar={verNivel || false} mayoreo={mayorista ? (mayoristaReal ?? rangoDePrueba(mayorista, real?.programa)) : null}
        forzarRango={verRango || false} forzarPrecio={verPrecio || false} forzarBienvenida={verMayoreo || false} forzarTuNivel={verTuNivel || false} />
      <Cumpleanos activo={!!resumen.cumpleanos} forzar={cumple ? String(cumple) : false} nombre={primerNombre} puntos={resumen.regalo_cumpleanos} />
      {/* La foto va en el encabezado, a la izquierda (2026-11-09): sin foto, la
          invitación a ponerla. Con la sesión de código no hay foto. */}
      {!conCodigo && !resumen.pendiente ? (
        <Stack.Screen options={fotoEnEncabezado(
          <AvatarInicio tam={42} fino codigo={resumen.codigo} nombre={resumen.nombre} equipo={empleado}
            material={material ?? resumen.nivel?.clave ?? null} />
        )} />
      ) : null}
      {/* El saludo sólo el día del cumpleaños; el resto, la fila es de las historias. */}
      {resumen.cumpleanos ? (
        <Entrada indice={0}>
          <Text accessibilityRole="header" numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8} maxFontSizeMultiplier={1.3}
            style={{ fontSize: 30, fontWeight: '800', letterSpacing: -0.6, color: colorSistema.texto }}>
            ¡Feliz cumpleaños, {primerNombre}!
          </Text>
        </Entrada>
      ) : null}
      <Entrada indice={0}>
        <Historias generacion={generacion} />
      </Entrada>
      {/* Avisos y promociones para quien no los tiene (2026-11-27): como mucho 3 veces, cada 7 días. */}
      <InvitacionAvisos resumen={resumen} conCodigo={conCodigo} alGuardar={() => cargar({ forzar: true })} />

      {/* Mis créditos (2026-10-15): si alguno pasó su fecha límite, la alerta
          va ARRIBA de todo. Sin créditos pendientes no se muestra nada. */}
      {resumen.creditos?.vencidos > 0 ? (
        <Entrada indice={0}>
          <AlertaCreditos vencidos={resumen.creditos.vencidos} />
        </Entrada>
      ) : null}


      {/* La tarjeta de socio: saldo al frente, código y QR al reverso. */}
      <TarjetaEnVista activa={visible} equipo={empleado} estiloLogo={enPrueba ? prueba.logo : 'material'} nivel={material ?? resumen.nivel?.clave} nombre={resumen.nombre} saldo={saldo} equivale={resumen.equivale}
        previo={movSaldo.previo} cambio={movSaldo.cambio}
        codigo={resumen.codigo} socioDesde={resumen.socio_desde} aFavor={resumen.saldo_a_favor?.total} canjeable={falta === 0} />

      {/* Apple Wallet, justo debajo de la tarjeta (usuario, 2026-10-08): la tarjeta en la Cartera, para mostrarla en caja sin abrir la app. */}
      {Platform.OS === 'ios' ? (
        <Entrada indice={1}>
          <BotonWallet serial={resumen.wallet_serial} nivelPrueba={enPrueba ? `${material ?? prueba.nivel}${empleado ? '+equipo' : ''}` : null} />
        </Entrada>
      ) : googleWalletDisponible(resumen) ? (
        <Entrada indice={1}>
          <BotonGoogleWallet id={resumen.wallet_serial ?? resumen.codigo} nivelPrueba={enPrueba ? `${material ?? prueba.nivel}${empleado ? '+equipo' : ''}` : null} />
        </Entrada>
      ) : null}

      {/* El nivel: Bronce, Plata, Oro o Platino, y cuánto falta. Justo
          debajo de la tarjeta (usuario, 2026-10-07). */}
      {/* Cliente Mayorista (el aprobado, o el modo de prueba): su rango, arriba del nivel de puntos. */}
      {mayorista ? (
        <Entrada indice={1}>
          <Mayorista rango={mayoristaReal ?? rangoDePrueba(mayorista, real?.programa)} pie={empleado ? <BeneficiosEquipo mayoreo={mayoristaReal ?? rangoDePrueba(mayorista, real?.programa)} /> : null} />
        </Entrada>
      ) : null}
      {/* Sin panel de nivel (niveles apagados), los beneficios de Equipo van solos. */}
      {empleado && !mayorista && !resumen.nivel ? (
        <Entrada indice={1}>
          <Equipo />
        </Entrada>
      ) : null}
      {/* Con los niveles apagados (Reglamento v2 sin publicar) el panel se muestra igual y lo explica; antes no se
          muestra la escalera; en el modo de prueba, sí. */}
      {resumen.nivel && !mayorista ? (
        <Entrada indice={1}>
          <Nivel nivel={resumen.nivel} pie={empleado ? <BeneficiosEquipo /> : null} />
        </Entrada>
      ) : null}

      {/* El canje (2026-11-05, «que salga sólo si aún falta para los 100, de
          ahí en la card que se entienda»): una fila mientras se junta para el
          primer descuento. Con 100 o más, la tarjeta de socio dice «PARA
          CANJEAR» sobre la cifra y esta fila desaparece. */}
      {falta > 0 ? (
        <Entrada indice={2}>
          <Tarjeta estilo={{ gap: 9, paddingVertical: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Regalo tam={40} avance={saldo / MINIMO_DE_CANJE} />
              <View style={{ flex: 1, gap: 1 }}>
                <Text style={{ fontSize: 16, fontWeight: '800', color: colorSistema.texto }}>
                  Te faltan <Text style={{ color: t.color.magentaTexto }}>{entero(falta)} pts</Text> para tu primer descuento
                </Text>
                <Text style={{ fontSize: 13, color: colorSistema.texto2, fontVariant: ['tabular-nums'] }}>
                  Llevas {entero(saldo)} de {MINIMO_DE_CANJE} · con 100 pts descuentas $1
                </Text>
              </View>
            </View>
            <BarraAnimada avance={saldo / MINIMO_DE_CANJE} color={t.color.magenta} fondo={suave(t.color.magenta, t.oscuro ? 0.3 : 0.16)} alto={8} />
          </Tarjeta>
        </Entrada>
      ) : !confetiMostrado ? (
        // El día que llega a 100 se celebra igual, una vez por sesión.
        <Confeti colores={[t.color.magenta, t.color.magentaTexto, '#FFD60A', '#FFFFFF']} alTerminar={marcarConfeti} />
      ) : null}

      {/* Las inyecciones pagadas por aplicar (2026-11-05): una fila corta al
          detalle; sólo si hay. */}
      {resumen.inyecciones_pendientes > 0 ? (
        <Entrada indice={2}>
          <Tocable alTocar={() => navegar('/inyecciones')} etiqueta={`${resumen.inyecciones_pendientes === 1 ? 'Una inyección pagada' : `${resumen.inyecciones_pendientes} inyecciones pagadas`} por aplicar. Ver detalle`}>
            <Tarjeta estilo={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 }}>
              <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: suave(t.acentos.verde.fuerte, t.oscuro ? 0.3 : 0.14) }}>
                <Icono sf="syringe.fill" respaldo="💉" tam={18} color={t.oscuro ? t.color.verde : t.acentos.verde.texto} />
              </View>
              <View style={{ flex: 1, gap: 1 }}>
                <Text style={{ fontSize: 16, fontWeight: '800', color: colorSistema.texto }}>
                  {resumen.inyecciones_pendientes === 1 ? 'Tienes 1 inyección pagada' : `Tienes ${resumen.inyecciones_pendientes} inyecciones pagadas`}
                </Text>
                <Text style={{ fontSize: 13, color: colorSistema.texto2 }}>{resumen.inyecciones_pendientes === 1 ? 'Aplícatela' : 'Aplícatelas'} en cualquiera de nuestras sucursales</Text>
              </View>
              <Icono sf="chevron.right" respaldo="›" tam={14} color={colorSistema.texto2} />
            </Tarjeta>
          </Tocable>
        </Entrada>
      ) : null}

      {/* Los cupones de regalo canjeados con un código (2026-11-30): en el
          lugar del cupón del mes (pedido del usuario: al canjear en Cuenta, la
          app vuelve aquí y el cupón aparece para rasparlo). Puntos o un
          producto que se retira en la sucursal. */}
      {(resumen.cupones_regalo ?? []).map((cu) => (
        <Entrada key={`regalo-${cu.clase}-${cu.id}`} indice={2}>
          <Cupon cupon={cu} nivel={mayorista ?? resumen.nivel?.clave} activa={visible} fondo={Platform.OS === 'android' ? colorSistema.fondo : (t.oscuro ? '#0A090E' : '#F5F4F8')} alCambiar={() => cargar({ forzar: true })} />
          <Text style={{ fontSize: 12, lineHeight: 16, color: colorSistema.texto3, textAlign: 'center', marginTop: 8, marginHorizontal: 12 }}>
            Beneficio del programa Puntos Salud, sin costo y sujeto a su reglamento. Apple y Google no patrocinan ni participan en esta promoción.
          </Text>
        </Entrada>
      ))}

      {/* El cupón del mes (Platino): saldo de regalo que vence a fin de mes. */}
      {resumen.cupon ? (
        <Entrada indice={2}>
          <Cupon cupon={resumen.cupon} nivel={mayorista ?? resumen.nivel?.clave} activa={visible} fondo={Platform.OS === 'android' ? colorSistema.fondo : (t.oscuro ? '#0A090E' : '#F5F4F8')} demo={enPrueba ? prueba.demoCupon : 0} alCambiar={() => cargar({ forzar: true })} />
          {/* Guía 5.3 de Apple y la de concursos de Google Play (2026-11-11): un
              premio al azar dice quién lo patrocina y que las tiendas no. */}
          <Text style={{ fontSize: 12, lineHeight: 16, color: colorSistema.texto3, textAlign: 'center', marginTop: 8, marginHorizontal: 12 }}>
            Beneficio del programa Puntos Salud, sin costo y sujeto a su reglamento. Apple y Google no patrocinan ni participan en esta promoción.
          </Text>
        </Entrada>
      ) : null}

      {/* Una encuesta por responder: paga puntos. */}
      {resumen.encuesta ? (
        <Entrada indice={2}>
          <Tocable alTocar={() => navegar(`/encuesta?id=${resumen.encuesta.id}`)}>
            <Tarjeta estilo={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: suave(t.color.magenta, t.oscuro ? 0.26 : 0.11) }}>
                <Icono sf="checklist" respaldo="📝" tam={19} color={t.color.magentaTexto} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 16, fontWeight: '800', color: colorSistema.texto }}>Gana {entero(resumen.encuesta.puntos)} puntos</Text>
                <Text style={{ fontSize: 14, color: colorSistema.texto2 }}>Responde «{resumen.encuesta.nombre}» en un par de minutos.</Text>
              </View>
              <Icono sf="chevron.right" respaldo="›" tam={14} color={colorSistema.texto2} />
            </Tarjeta>
          </Tocable>
        </Entrada>
      ) : null}

      {/* La frase del día (2026-11-03): lista a las 8:00; tocarla abre Bienestar. */}
      <Entrada indice={2}>
        <FraseDelDia />
      </Entrada>

      {/* Mis tratamientos: arriba SÓLO lo que se acaba en 3 días o menos; la
          lista completa está en el menú. */}
      {/* En la web no hay recordatorios de tratamientos (2026-11-14, «si no se
          pueden activar, mejor ocultémoslos de la app web»). */}
      {urgentes.length && Platform.OS !== 'web' ? (
        <Entrada indice={2}>
          <TratamientosInicio lista={urgentes} />
        </Entrada>
      ) : null}

      {congelado ? (
        <Aviso tipo="aviso">Tu saldo está en pausa porque no aceptaste el programa. Puedes volver a aceptarlo en Cuenta.</Aviso>
      ) : null}

      {resumen.vencimientos?.length ? (
        <Entrada indice={3}>
          <Vencimientos vencimientos={resumen.vencimientos} />
        </Entrada>
      ) : null}

      {/* Lo que queda del cupón del mes vence con el mes (2026-10-14): se dice
          con la fecha exacta. Sólo ya raspado. */}
      {resumen.cupon?.raspado && !resumen.cupon.descuento && Number(resumen.cupon.restantes) > 0 && (diasHasta(resumen.cupon.vence) ?? -1) >= 0 ? (
        <Entrada indice={3}>
          <Tarjeta estilo={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Icono sf="clock.badge.exclamationmark.fill" respaldo="⏰" tam={22} color={colorSistema.naranja} />
            <Text style={{ flex: 1, fontSize: 14, lineHeight: 19, color: colorSistema.texto }}>
              <Text style={{ fontWeight: '800' }}>{entero(resumen.cupon.restantes)} puntos son del cupón del mes. </Text>
              {`Vencen el ${fechaLarga(resumen.cupon.vence)}. Úsalos este mes o se pierden.`}
            </Text>
          </Tarjeta>
        </Entrada>
      ) : null}

      {/* El menú (2026-11-03): seis accesos, los más usados (ver `Menu`). El
          resto vive en Cuenta, y «Todo» lleva allá. El punto rojo es lo que
          pide atención. 2026-11-04 («lo tuyo no me gusta, cambia el texto»):
          «Accesos rápidos». */}
      <Entrada indice={4} estilo={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <View style={{ flexShrink: 1 }}><Seccion>Accesos rápidos</Seccion></View>
        <Presionable onPress={() => { Haptics.selectionAsync().catch(() => {}); navegar('/cuenta'); }} accessibilityRole="button"
          accessibilityLabel="Ver todo en Cuenta" hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 32, opacity: pressed ? 0.6 : 1 })}>
          <Text style={{ fontSize: 15, fontWeight: '600', color: t.color.magentaTexto }}>Ver todo</Text>
          <Icono sf="chevron.right" respaldo="›" tam={12} color={t.color.magentaTexto} />
        </Presionable>
      </Entrada>
      <Entrada indice={4}>
        <Menu resumen={resumen} urgentes={urgentes.length} />
      </Entrada>
    </Pantalla>
  );
}

// La tarjeta de socio, que se APAGA cuando queda fuera de la vista (2026-10-14,
// «el Inicio se siente lento»): con la lista desplazada hacia abajo, su
// material, su luz y el giroscopio seguían trabajando para nadie. Se decide al
// terminar cada desplazamiento (lib/desplazamiento.js), no cuadro a cuadro, y
// sólo se repinta este bloque, no el Inicio entero.
function TarjetaEnVista({ activa, ...props }) {
  const caja = useRef(null);
  const enVista = useDesplazamiento((e) => {
    const c = caja.current;
    if (!c || !e.alto) return true;
    return e.y < c.y + c.alto && e.y + e.alto > c.y;
  });
  const medir = useCallback((ev) => {
    const { y, height } = ev.nativeEvent.layout;
    caja.current = { y, alto: height };
  }, []);
  return (
    <Entrada indice={1} alMedir={medir}>
      <TarjetaSocio activa={activa && enVista} {...props} />
    </Entrada>
  );
}

// Apple Wallet. La tarjeta se agrega con la HOJA de Apple dentro de la app
// (modules/wallet): el servidor la firma y la manda en base64 — sin abrir
// Safari ni mostrar la dirección del servidor.
//
// 2026-11-04 («sigue saliendo agregar a la wallet… aun cuando ya está
// agregada. quítalo de ahí si ya se agregó, y pásalo a cuenta»): el botón
// sólo está mientras la tarjeta NO esté en Wallet — con cualquiera de sus
// series, también la del modo de prueba, que antes lo dejaba siempre a la
// vista—. Verla o volver a agregarla vive en Cuenta › Mis puntos.
function BotonWallet({ serial, nivelPrueba }) {
  const pedir = useSesion((s) => s.pedir);
  const [cargando, setCargando] = useState(false);
  const [tiene, setTiene] = useState(() => !!serieEnWallet(serial));
  // Al volver a la app (pudo quitarla en Wallet) se vuelve a preguntar.
  useEffect(() => {
    if (!serial) return undefined;
    setTiene(!!serieEnWallet(serial));
    const sub = AppState.addEventListener('change', (e) => { if (e === 'active') setTiene(!!serieEnWallet(serial)); });
    return () => sub.remove();
  }, [serial]);
  useFocusEffect(useCallback(() => { if (serial) setTiene(!!serieEnWallet(serial)); }, [serial]));
  if (!serial || !walletDisponible() || tiene) return null;

  const tocar = async () => {
    if (cargando) return;
    setCargando(true);
    // Directo a Wallet (2026-10-08): la tarjeta se baja acá y la hoja de Apple
    // se presenta en una ventana propia. Si algo falla, por Safari.
    const ok = await agregarDirecto(pedir, nivelPrueba);
    if (ok === null && !(await agregarPorSafari(pedir, nivelPrueba))) {
      Alert.alert('No se pudo preparar la tarjeta', 'Revisa tu conexión e intenta de nuevo.');
    }
    if (ok) setTiene(!!serieEnWallet(serial));
    setCargando(false);
  };
  // El botón oficial de Apple (PKAddPassButton) cuando está en la compilación;
  // el dibujado a mano queda de respaldo.
  if (BotonWalletNativo) {
    return (
      <View style={{ alignSelf: 'center', width: 260, height: 48, opacity: cargando ? 0.6 : 1 }} accessibilityRole="button" accessibilityLabel="Agregar a Apple Wallet">
        <BotonWalletNativo style={{ width: 260, height: 48 }} onAgregar={tocar} />
      </View>
    );
  }
  return (
    <Presionable onPress={tocar} accessibilityRole="button" accessibilityLabel="Agregar a Apple Wallet"
      style={({ pressed }) => ({
        alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#000000',
        borderRadius: 12, paddingHorizontal: 18, minHeight: 48, borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)',
        opacity: cargando ? 0.6 : 1, transform: [{ scale: pressed ? 0.97 : 1 }],
      })}>
      <Icono sf="wallet.pass.fill" respaldo="💳" tam={20} color="#FFFFFF" />
      <Text style={{ flexShrink: 1, color: '#FFFFFF', fontSize: 16, fontWeight: '600' }}>
        {cargando ? 'Preparando…' : 'Agregar a Apple Wallet'}
      </Text>
    </Presionable>
  );
}

// Google Wallet (Android): el mismo lugar y la misma forma que el de Apple —
// botón negro, redondeado, con el nombre de la cartera—. Google no sabe
// decirle a la app si ya está guardada, así que se recuerda en el teléfono que
// se abrió el enlace (modules/wallet, 2026-11-04): desde ahí el botón se va del
// Inicio, y en Cuenta › Mis puntos queda siempre «Ver mi tarjeta en Google
// Wallet» para verla o volver a agregarla.
function BotonGoogleWallet({ id, nivelPrueba }) {
  const pedir = useSesion((s) => s.pedir);
  const [cargando, setCargando] = useState(false);
  // null = todavía no se sabe: no se pinta, para que no aparezca y se vaya.
  const [agregada, setAgregada] = useState(null);
  useFocusEffect(useCallback(() => {
    let vivo = true;
    googleWalletYaAgregada(id).then((v) => { if (vivo) setAgregada(v); });
    return () => { vivo = false; };
  }, [id]));
  if (agregada !== false) return null;
  const tocar = async () => {
    if (cargando) return;
    setCargando(true);
    if (!(await sinBloquear(() => agregarAGoogleWallet(pedir, nivelPrueba)))) {
      Alert.alert('No se pudo preparar la tarjeta', 'Revisa tu conexión e intenta de nuevo.');
    } else {
      await marcarGoogleWalletAgregada(id);
      setAgregada(true);
    }
    setCargando(false);
  };
  return (
    <Presionable onPress={tocar} accessibilityRole="button" accessibilityLabel="Agregar a Google Wallet"
      style={({ pressed }) => ({
        alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#1F1F1F',
        borderRadius: 999, paddingHorizontal: 20, minHeight: 48, borderWidth: 1, borderColor: '#747775',
        opacity: cargando ? 0.6 : 1, transform: [{ scale: pressed ? 0.97 : 1 }],
      })}>
      <Icono sf="wallet.pass.fill" respaldo="💳" tam={20} color="#FFFFFF" />
      <Text style={{ flexShrink: 1, color: '#FFFFFF', fontSize: 16, fontWeight: '600' }}>
        {cargando ? 'Preparando…' : 'Agregar a Google Wallet'}
      </Text>
    </Presionable>
  );
}

// La alerta de créditos vencidos (2026-10-15): como el aviso del cupón que
// vence (reloj naranja), pero tocable y con el rojo del sistema. Sin montos y
// sin tono de cobro: dice qué pasa y a dónde ir.
function AlertaCreditos({ vencidos }) {
  return (
    <Tocable alTocar={() => navegar('/creditos')} etiqueta={vencidos === 1 ? 'Tienes un crédito vencido. Ver detalle' : `Tienes ${vencidos} créditos vencidos. Ver detalle`}>
      <Tarjeta estilo={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Icono sf="exclamationmark.circle.fill" respaldo="!" tam={24} color={colorSistema.rojo} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: 16, fontWeight: '800', color: colorSistema.texto }}>
            {vencidos === 1 ? 'Tienes un crédito vencido' : `Tienes ${vencidos} créditos vencidos`}
          </Text>
          <Text style={{ fontSize: 14, lineHeight: 19, color: colorSistema.texto2 }}>Toca para ver el detalle y ponerte al día.</Text>
        </View>
        <Icono sf="chevron.right" respaldo="›" tam={14} color={colorSistema.texto2} />
      </Tarjeta>
    </Tocable>
  );
}

// Un acceso del Inicio: ícono, nombre y una línea de cómo va.
// `diasHasta` (días desde hoy en El Salvador) viene de lib/formato.

// Desde el 2026-11-03 sólo recibe los que se acaban en 3 días o menos.
function TratamientosInicio({ lista }) {
  const t = useTema();
  const { volver, ocupado } = useVolverAPedir();
  const [volviendo, setVolviendo] = useState(null);
  const pedirOtraVez = async (x) => { setVolviendo(x.id); await volver({ productos: [x.product_id] }); setVolviendo(null); };
  return (
    <Tarjeta estilo={{ gap: 10 }}>
      <Presionable onPress={() => navegar('/tratamientos')} accessibilityRole="button" accessibilityLabel="Mis tratamientos, ver todos"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
        <View style={{ width: 36, height: 36, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: suave(t.color.magenta, t.oscuro ? 0.26 : 0.11) }}>
          <Icono sf="pills.fill" respaldo="💊" tam={17} color={t.color.magentaTexto} />
        </View>
        <Text style={{ flex: 1, fontSize: 16, fontWeight: '700', color: colorSistema.texto }}>Se te acaba pronto</Text>
        <Text style={{ fontSize: 14, fontWeight: '600', color: colorSistema.texto2 }}>Ver todos</Text>
        <Icono sf="chevron.right" respaldo="›" tam={12} color={colorSistema.texto3} />
      </Presionable>
      {lista.map((x) => {
        // Sin fecha estimada (`se_acaba` nulo) no hay plazo que contar: sin la
        // línea y sin marcarlo urgente (antes decía «Se te acaba en null días»).
        const d = diasHasta(x.se_acaba);
        const urge = d != null && d <= 3;
        return (
          <View key={x.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View style={{ flex: 1, gap: 1 }}>
              {/* En dos líneas (2026-11-04): «Losartan Potásico 50 mg Tabletas»
                  cortado en una no decía cuál se acaba. */}
              <Text style={{ fontSize: 15, fontWeight: '600', color: colorSistema.texto }} numberOfLines={2}>{nombrePropio(x.nombre)}</Text>
              {d != null ? (
                <Text style={{ fontSize: 13, fontWeight: urge ? '700' : '400', color: urge ? t.color.magentaTexto : colorSistema.texto2 }}>
                  {d < 0 ? `Se te acabó hace ${-d} día${d === -1 ? '' : 's'}` : d === 0 ? 'Se te acaba hoy' : `Se te acaba en ${d} día${d === 1 ? '' : 's'}`}
                </Text>
              ) : null}
            </View>
            {/* Un toque y al carrito (2026-11-09), con la presentación y cantidad de la última compra. */}
            <Presionable onPress={() => { Haptics.selectionAsync().catch(() => {}); pedirOtraVez(x); }} disabled={ocupado} accessibilityRole="button"
              accessibilityLabel={`Volver a pedir ${nombrePropio(x.nombre)}`} hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
              style={({ pressed }) => ({ minHeight: 34, paddingHorizontal: 14, borderRadius: 999, justifyContent: 'center',
                backgroundColor: urge ? t.color.magenta : (t.oscuro ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.06)'), transform: [{ scale: pressed ? 0.95 : 1 }] })}>
              <Text style={{ fontSize: 13, fontWeight: '800', color: urge ? '#FFFFFF' : colorSistema.texto }}>{ocupado && volviendo === x.id ? 'Agregando…' : 'Volver a pedir'}</Text>
            </Presionable>
          </View>
        );
      })}
    </Tarjeta>
  );
}

// El menú del Inicio: SEIS casillas (2026-11-03, «en inicio se quiere dejar
// solo 6 opciones abajo… que queden las más útiles, y las otras a cuenta»).
// Tres filas de dos (seis de una con letra muy grande): nunca queda un hueco.
// Se quedaron las que un cliente de farmacia abre más seguido:
//   · Reservas — lo que apartó y si ya está listo para retirar.
//   · Tratamientos — lo que toma seguido y cuándo se le acaba.
//   · Compras — qué compró, para volver a pedirlo igual.
//   · Mis puntos — en qué ganó y en qué usó; es el programa.
//   · Sucursales — horarios y cómo llegar.
//   · La sexta es «lo que te toca»: Créditos si debe algo, si no Inyecciones
//     si tiene alguna por aplicar, y si no Invitar (+50 puntos).
// Salieron al menú de Cuenta (donde está TODO, ordenado por grupos): Facturas
// (sólo la usa quien pide crédito fiscal), Inyecciones y Créditos cuando no
// piden nada, Invitar cuando hay algo más urgente, y el chat — que además
// tiene la burbuja en todas las pantallas.
function Menu({ resumen, urgentes }) {
  const t = useTema();
  const { fontScale, width: anchoVentana } = useWindowDimensions();
  // Tres columnas otra vez (2026-11-04, «en inicio accesos rápidos que sigan
  // de 3 columnas»), con el ícono arriba y el nombre debajo. La regla que manda
  // es que ningún nombre se parta a la mitad de una palabra («Tratamiento / s»):
  // se MIDE la palabra más larga en su letra real (`MedirPalabras`) y se usan
  // tantas columnas como dejen caber esa palabra. Además, con la letra grande
  // del sistema, dos (> 1.3) o una (> 1.6) aunque la medida diga otra cosa.
  const [ancho, setAncho] = useState(anchoVentana - 32);
  const [palabra, setPalabra] = useState(0);
  const tope = fontScale > 1.6 ? 1 : fontScale > 1.3 ? 2 : 3;
  // La letra de Android es más ancha: «Tratamientos» no cabía por pocos puntos
  // y la cuadrícula caía a dos columnas (2026-11-09). Se admite achicar la
  // letra hasta ESCALA_MINIMA para sostener las tres, sin partir la palabra.
  const disponible = (n) => (ancho - GAP_MENU * (n - 1)) / n - RELLENO_CASILLA * 2;
  const cabe = (n) => disponible(n) >= palabra * ESCALA_MINIMA;
  const columnas = palabra ? ([3, 2, 1].find((n) => n <= tope && cabe(n)) ?? 1) : tope;
  const escala = palabra ? Math.min(1, disponible(columnas) / palabra) : 1;
  const r = resumen;
  const tratamientos = Array.isArray(r.tratamientos) ? r.tratamientos.length : 0;
  const sexta = r.creditos?.pendientes > 0
    ? { sf: 'creditcard.fill', titulo: 'Créditos', color: t.acentos.rojo.fuerte, ruta: '/creditos', resaltar: r.creditos.vencidos > 0,
        detalle: r.creditos.vencidos > 0 ? `${r.creditos.vencidos} vencido${r.creditos.vencidos === 1 ? '' : 's'}` : `${r.creditos.pendientes} al día` }
    // (El rojo de los tokens y no `colorSistema.rojo`: en iPhone ése es un
    // PlatformColor, `suave()` no lo aclara y el fondo salía del mismo rojo
    // que el ícono.)
    : r.inyecciones_pendientes > 0
      ? { sf: 'syringe.fill', titulo: 'Inyecciones', color: t.acentos.verde.fuerte, ruta: '/inyecciones', resaltar: true,
          detalle: `${r.inyecciones_pendientes} por aplicar` }
      : { sf: 'person.2.fill', titulo: 'Invitar', color: t.acentos.verde.fuerte, ruta: '/invitar', detalle: '+50 puntos' };
  const casillas = r.dui_por_confirmar ? [
    { sf: 'bag.fill', titulo: 'Reservas', ruta: '/reservas', resaltar: r.reservas_listas > 0,
      detalle: r.reservas_listas ? `${r.reservas_listas} lista${r.reservas_listas === 1 ? '' : 's'}` : r.reservas_abiertas ? `${r.reservas_abiertas} en curso` : 'Ninguna' },
    { sf: 'tag.fill', titulo: 'Ofertas', ruta: '/ofertas', detalle: 'Precios bajos' },
    { sf: 'mappin.and.ellipse', titulo: 'Sucursales', ruta: '/sucursales', detalle: 'Horarios' },
  ] : [
    { sf: 'bag.fill', titulo: 'Reservas', color: t.color.magenta, ruta: '/reservas', resaltar: r.reservas_listas > 0,
      detalle: r.reservas_listas ? `${r.reservas_listas} lista${r.reservas_listas === 1 ? '' : 's'}` : r.reservas_abiertas ? `${r.reservas_abiertas} en curso` : 'Ninguna' },
    // En la web, Ofertas en lugar de Tratamientos (sin recordatorios ahí).
    Platform.OS === 'web'
      ? { sf: 'tag.fill', titulo: 'Ofertas', color: t.acentos.azul.fuerte, ruta: '/ofertas', detalle: 'Precios bajos' }
      : { sf: 'pills.fill', titulo: 'Tratamientos', color: t.acentos.azul.fuerte, ruta: '/tratamientos', resaltar: urgentes > 0,
        detalle: urgentes ? `${urgentes} por acabarse` : tratamientos ? `${tratamientos} activo${tratamientos === 1 ? '' : 's'}` : 'Ver' },
    { sf: 'list.bullet.rectangle.fill', titulo: 'Compras', color: t.acentos.violeta.fuerte, ruta: '/compras', detalle: 'Volver a pedir' },
    { sf: 'star.fill', titulo: 'Mis puntos', color: t.acentos.naranja.fuerte, ruta: '/movimientos', detalle: 'Movimientos' },
    { sf: 'mappin.and.ellipse', titulo: 'Sucursales', color: t.acentos.violeta.fuerte, ruta: '/sucursales', detalle: 'Horarios' },
    sexta,
  ];
  // En filas armadas a mano (y no `flexWrap` con porcentajes): así las tres
  // de una fila miden lo mismo de alto y la última fila no se estira sola.
  const filas = [];
  for (let i = 0; i < casillas.length; i += columnas) filas.push(casillas.slice(i, i + columnas));
  return (
    <View style={{ gap: GAP_MENU }} onLayout={(e) => setAncho(e.nativeEvent.layout.width)}>
      <MedirPalabras casillas={casillas} alMedir={setPalabra} />
      {filas.map((fila) => (
        <View key={fila[0].ruta} style={{ flexDirection: 'row', gap: GAP_MENU }}>
          {fila.map((c, i) => <Entrada key={c.ruta} indice={filas.indexOf(fila) + i} estilo={{ flex: 1 }}><Casilla {...c} escala={escala} /></Entrada>)}
          {/* Huecos de la última fila, para que no se ensanchen las que quedan. */}
          {Array.from({ length: columnas - fila.length }, (_, i) => <View key={`h${i}`} style={{ flex: 1 }} />)}
        </View>
      ))}
    </View>
  );
}

const GAP_MENU = 8;
const RELLENO_CASILLA = 9;
const ESCALA_MINIMA = 0.84;
const ESTILO_TITULO = { fontSize: 14, fontWeight: '800', letterSpacing: -0.2 };
const ESTILO_DETALLE = { fontSize: 13, lineHeight: 17 };
const ESTILO_DETALLE_FUERTE = { ...ESTILO_DETALLE, fontWeight: '700' };

// Mide, invisible y fuera del flujo, cada palabra de los nombres y de los
// detalles con su letra de verdad (la del sistema, con su tamaño de fuente):
// la más ancha decide cuántas columnas caben. Medir y no estimar: la letra
// de Android es más ancha que la del iPhone y la del usuario puede ser mayor.
function MedirPalabras({ casillas, alMedir }) {
  const medidas = useRef({});
  // La lista se rehace sólo si cambian las palabras (`casillas` es nueva en
  // cada pintada del Inicio).
  const clave = casillas.map((c) => `${c.titulo}|${c.detalle}`).join('|');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const lista = useMemo(() => {
    const out = [];
    casillas.forEach((c) => {
      String(c.titulo).split(/\s+/).forEach((w) => w && out.push({ w, clave: `t:${w}`, estilo: ESTILO_TITULO }));
      String(c.detalle).split(/\s+/).forEach((w) => w && out.push({ w, clave: `d:${w}`, estilo: ESTILO_DETALLE_FUERTE }));
    });
    // Sin repetidas (la clave es la palabra y su letra).
    return out.filter((x, i) => out.findIndex((y) => y.clave === x.clave) === i);
  }, [clave]);
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
      style={{ position: 'absolute', left: 0, top: 0, width: 2000, opacity: 0, alignItems: 'flex-start' }}>
      {lista.map((x) => (
        <Text key={x.clave} style={x.estilo} onLayout={(e) => {
          medidas.current[x.clave] = e.nativeEvent.layout.width;
          const anchos = lista.map((y) => medidas.current[y.clave]);
          if (anchos.every((a) => a != null)) alMedir(Math.ceil(Math.max(...anchos)) + 2);
        }}>{x.w}</Text>
      ))}
    </View>
  );
}

// Un acceso: el recuadro de la marca con el ícono arriba (un solo color, el de
// la marca, igual que en Cuenta — 2026-11-03, «demasiados colores»), el nombre
// y una línea de cómo va. Lo urgente: el punto rojo sobre el recuadro y la
// línea en negrita. Sin `numberOfLines` ni letra que se encoge: si no cabe,
// envuelve entre palabras y la ficha crece (usuario: «en ningún lado se debe
// ocultar el contenido»). Más de 44 pt de alto; al tocarla se hunde un poco.
function Casilla({ sf, titulo, detalle, resaltar, ruta, escala = 1 }) {
  const t = useTema();
  return (
    <Presionable onPress={() => { Haptics.selectionAsync().catch(() => {}); navegar(ruta); }} accessibilityRole="button"
      accessibilityLabel={`${titulo}: ${detalle}${resaltar ? ', pide atención' : ''}`}
      style={({ pressed }) => ({ flex: 1, opacity: pressed ? 0.85 : 1, transform: [{ scale: pressed ? 0.96 : 1 }] })}>
      {/* El vidrio de la tarjeta con `flex: 1`: las de una misma fila miden
          lo mismo aunque el detalle de una envuelva a dos líneas. */}
      <Vidrio radio={RADIO.tarjeta} style={{ flex: 1 }}>
      <View style={{ flex: 1, gap: 9, paddingVertical: 13, paddingHorizontal: RELLENO_CASILLA, minHeight: 96 }}>
        <View style={{ alignSelf: 'flex-start' }}>
          <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center',
            backgroundColor: suave(t.color.magenta, t.oscuro ? 0.26 : 0.12),
            borderWidth: 1, borderColor: suave(t.color.magenta, t.oscuro ? 0.32 : 0.16) }}>
            <Icono sf={sf} respaldo="" tam={18} color={t.color.magentaTexto} />
          </View>
          {resaltar ? (
            <View style={{ position: 'absolute', top: -3, right: -3, width: 12, height: 12, borderRadius: 6, backgroundColor: colorSistema.rojo,
              borderWidth: 2, borderColor: t.oscuro ? '#1C1A22' : '#FFFFFF' }} />
          ) : null}
        </View>
        <View style={{ gap: 2 }}>
          <Text style={[ESTILO_TITULO, { fontSize: ESTILO_TITULO.fontSize * escala, color: colorSistema.texto }]}>{titulo}</Text>
          <Text style={[ESTILO_DETALLE, { fontSize: ESTILO_DETALLE.fontSize * escala, lineHeight: ESTILO_DETALLE.lineHeight * escala, color: resaltar ? colorSistema.texto : colorSistema.texto2, fontWeight: resaltar ? '700' : '400' }]}>{detalle}</Text>
        </View>
      </View>
      </Vidrio>
    </Presionable>
  );
}
