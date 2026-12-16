// Salvi (nombre interno: Saly) · M4 Marca, en la app del personal. Es el
// MISMO dibujo de `src/components/saly/Saly.jsx`: la medialuna lima arriba, la
// magenta abajo y la cara en el blanco del centro, con las coordenadas del
// portal. Lo que no viaja es el movimiento: aquí queda en el gesto final de
// cada ánimo, que es lo que el portal muestra con «reducir movimiento».
//
// Reglas que se repiten del portal:
//  - La silueta nunca se deforma: sólo se traslada o escala parejo.
//  - El tamaño es CERRADO (`TAMANOS_SALY` del núcleo: 32 · 48 · 72 · 96).
//  - Qué siente lo decide el núcleo (`animoSegunEstado`), nunca la pantalla.
//  - Las medialunas son la marca: no cambian de color con el tema. Sólo el
//    halo (la luz del ánimo) cambia.
import { useColorScheme } from 'react-native';
import Svg, { Circle, Defs, Ellipse, G, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import { ANIMOS_DE_SALY, TAMANOS_SALY, animoValido } from './animos';

// Los colores del dibujo: los tokens de Salvi y del logo de `src/index.css`
// (--saly-rasgo, --saly-brillo, --saly-luna, --logo-green, --logo-magenta…).
// Son la marca de la farmacia, no el azul de la app: no siguen al sistema.
const C = {
  tinta: '#140a2e', blanco: '#ffffff', luna: '#ffe9a8',
  lima: '#8ec30f', limaBorde: '#7aa70e', magenta: '#981d97', magentaOscuro: '#ab4ba9',
  rubor: '#f5a3c7', gota: '#7f9cf0', signo: '#f0a020',
};
// La luz de cada ánimo (el `--luz` de saly.css, ya resuelto) y su rubor.
const LUZ = {
  alegria: ['#f6c94a', 0.75], atencion: ['#6f7fe0', 0.35], alerta: ['#f0a020', 0.2],
  preocupacion: ['#c9a36b', 0.12], pensando: ['#9a7cf0', 0.3], celebracion: ['#e86aa8', 1],
  sorpresa: ['#a9c4f5', 0.3], tristeza: ['#8f97b8', 0.04],
};
// Dónde quedan las medialunas en el gesto final de cada ánimo (saly.css).
const GESTO = {
  alegria: ['translate(0 -8) rotate(-6)', 'translate(0 8) rotate(-6)'],
  atencion: ['rotate(-14)', 'rotate(-14)'],
  alerta: ['translate(-8 -14)', 'translate(8 14)'],
  preocupacion: ['translate(0 14) rotate(6)', 'translate(0 -14) rotate(6)'],
};

const nivelDe = (n) => (n <= 36 ? 'chica' : n <= 80 ? 'mediana' : 'grande');

const OJOS = {
  atencion: { rx: 10, ry: 11.5, pr: 4.4, px: -3.6, py: -3.4 },
  alerta: { rx: 9.5, ry: 10, pr: 3.2, px: 0, py: 0 },
  sorpresa: { rx: 12.5, ry: 14, pr: 2.6, px: 0, py: 0 },
  preocupacion: { rx: 8.5, ry: 9.5, pr: 4.4, px: -2.5, py: 3 },
  pensando: { rx: 9, ry: 10.5, pr: 4.4, px: 3.5, py: -4.5 },
  tristeza: { rx: 9, ry: 9.5, pr: 4.2, px: -3, py: 3.5 },
};
const CEJA = {
  atencion: 'M-23 -23 Q-15 -26 -7 -23', alegria: 'M-23 -24 Q-15 -30 -7 -25', celebracion: 'M-23 -27 Q-15 -33 -7 -28',
  alerta: 'M-23 -23 L-8 -25', sorpresa: 'M-25 -33 Q-15 -41 -5 -34', preocupacion: 'M-24 -20 Q-16 -22 -7 -30',
  tristeza: 'M-23 -20 Q-15 -22 -8 -26',
};
const CEJA_DERECHA = { atencion: 'M-24 -30 Q-17 -37 -8 -32' };

function Ojo({ x, e, lado, animo, iris, papel, chica }) {
  const s = lado === 'i' ? -1 : 1;
  const R = e.rx + 1.2; const T = e.ry + 1.2;
  const [yi, yd] = s < 0 ? [2, -3] : [-3, 2];
  const pest = `M${s * e.rx * 0.72} ${-e.ry * 0.72} l${s * 3.4} -3.4 M${s * e.rx * 0.97} ${-e.ry * 0.32} l${s * 4} -1.4`;
  return (
    <G transform={`translate(${x} -2)`}>
      <Ellipse rx={e.rx} ry={e.ry} fill={C.blanco} stroke={C.tinta} strokeWidth={2.8} />
      <G transform={`translate(${e.px} ${e.py})`}>
        <Circle r={e.pr * 1.75} fill={iris} />
        <Circle r={e.pr} fill={C.tinta} />
        <Circle cx={e.pr * 0.45} cy={-e.pr * 0.5} r={e.pr * 0.45} fill={C.blanco} />
        <Circle cx={-e.pr * 0.7} cy={e.pr * 0.75} r={e.pr * 0.22} fill={C.blanco} />
      </G>
      {animo === 'tristeza' ? (
        <>
          <Path d={`M${-R} ${-T - 1} H${R} V${yd} L${-R} ${yi} Z`} fill={papel} />
          <Path d={`M${-R} ${yi} L${R} ${yd}`} fill="none" stroke={C.tinta} strokeWidth={3.2} strokeLinecap="round" />
        </>
      ) : null}
      {animo !== 'tristeza' && !chica ? <Path d={pest} fill="none" stroke={C.tinta} strokeWidth={2.1} strokeLinecap="round" /> : null}
    </G>
  );
}

function Boca({ animo, trazo }) {
  const t = { fill: 'none', stroke: C.tinta, strokeWidth: trazo, strokeLinecap: 'round', strokeLinejoin: 'round' };
  const llena = { fill: C.tinta, stroke: C.tinta, strokeWidth: 2.4, strokeLinejoin: 'round' };
  switch (animo) {
    case 'alegria': return <Path d="M-9 16 Q0 25 9 16" {...t} />;
    case 'celebracion': return <G><Path d="M-13 12 Q0 13.5 13 12 Q12 32 0 32 Q-12 32 -13 12 Z" {...llena} /><Ellipse cx="0" cy="27" rx="7" ry="3.4" fill={C.rubor} /></G>;
    case 'atencion': return <Ellipse cx="-2.5" cy="20" rx="2.6" ry="2.2" {...llena} />;
    case 'alerta': return <Path d="M-4.5 21 H4.5" {...t} />;
    case 'sorpresa': return <Ellipse cx="0" cy="22.5" rx="7" ry="10" {...llena} />;
    case 'preocupacion': return <Path d="M-12 21 Q-9 16.5 -6 21 Q-3 25.5 0 21 Q3 16.5 6 21 Q9 25.5 12 21" {...t} />;
    case 'tristeza': return <Path d="M-5 23 Q0 19.5 5 23" {...t} />;
    case 'pensando': return <Path d="M1 21 Q7 20.5 12 16.5" {...t} />;
    default: return <Path d="M-7 18 Q0 24 7 18" {...t} />;
  }
}

function Cara({ animo, nivel, iris, papel, rubor }) {
  const chica = nivel === 'chica';
  const trazo = chica ? 5.8 : 4.8;
  const t = { fill: 'none', stroke: C.tinta, strokeWidth: trazo, strokeLinecap: 'round', strokeLinejoin: 'round' };
  const ceja = { ...t, strokeWidth: chica ? 6.4 : animo === 'alerta' ? 6 : 5.6 };
  let ojos;
  if (animo === 'alegria') {
    ojos = <G {...t}><Path d="M-24 1 Q-15 -11 -6 1" /><Path d="M6 1 Q15 -11 24 1" /></G>;
  } else if (animo === 'celebracion') {
    ojos = <G {...t}><Path d="M-24 -7 Q-15 -3.5 -8 -1 Q-15 2 -24 5" /><Path d="M24 -7 Q15 -3.5 8 -1 Q15 2 24 5" /></G>;
  } else {
    const e = OJOS[animo];
    ojos = <><Ojo x={-15} e={e} lado="i" animo={animo} iris={iris} papel={papel} chica={chica} /><Ojo x={15} e={e} lado="d" animo={animo} iris={iris} papel={papel} chica={chica} /></>;
  }
  const cejas = animo === 'pensando'
    ? <><Path d="M-24 -29 Q-15 -36 -6 -30" {...ceja} /><Path d="M7 -20 Q15 -21 23 -20" {...ceja} /></>
    : <><Path d={CEJA[animo]} {...ceja} /><Path d={CEJA_DERECHA[animo] || CEJA[animo]} transform="scale(-1 1)" {...ceja} /></>;
  const conRubor = !chica || animo === 'celebracion';
  return (
    <G transform={chica ? 'translate(1 2) scale(0.92)' : 'translate(1 2) scale(0.84)'}>
      {conRubor ? <G fill={C.rubor} opacity={rubor}><Ellipse cx="-25" cy="12" rx="6.5" ry="3.8" /><Ellipse cx="25" cy="12" rx="6.5" ry="3.8" /></G> : null}
      {ojos}
      {cejas}
      <Boca animo={animo} trazo={trazo} />
      {animo === 'preocupacion' ? <Path d="M31 -21 C35 -14 37 -10 34 -7 C31 -4 27 -7 28 -11 C28 -14 30 -17 31 -21 Z" fill={C.gota} stroke={C.tinta} strokeWidth={2} /> : null}
      {animo === 'tristeza' ? <Path d="M-15 8 C-12 13 -11 16 -13 18 C-15 20 -18 18 -17.5 15 C-17 13 -16 11 -15 8 Z" fill={C.gota} stroke={C.tinta} strokeWidth={1.8} /> : null}
    </G>
  );
}

const L_VERDE = 'M175 575 A338 338 0 1 1 818 575 A322.8 322.8 0 1 0 175 575 Z';
const L_MAGENTA = 'M848 430 A338 338 0 1 1 205 430 A322.8 322.8 0 1 0 848 430 Z';
const CABEZA_EN = { chica: 'translate(50 51) scale(1.1)', mediana: 'translate(50 56) scale(0.8)', grande: 'translate(50 56) scale(0.8)' };
const SIGNO_EN = { chica: 'translate(8 14) scale(2)', mediana: 'translate(10 22) scale(1.2)', grande: 'translate(10 22) scale(1.2)' };

/**
 * @param {{ tamano: 32|48|72|96, animo?: string, decorativa?: boolean, etiqueta?: string }} props
 */
export default function Saly({ tamano, animo = 'atencion', decorativa = false, etiqueta }) {
  const n = Number(tamano);
  if (!TAMANOS_SALY.includes(n)) throw new Error(`Salvi: tamano="${tamano}" no existe. Usa 32, 48, 72 o 96.`);
  const oscuro = useColorScheme() === 'dark';
  const a = animoValido(animo);
  const nivel = nivelDe(n);
  const [luz, rubor] = LUZ[a];
  // En oscuro el blanco del centro es papel (luna al 20 % sobre blanco), como
  // `:root[data-modo="oscuro"] .sy-fondo`.
  const papel = '#fffbee';
  const fondo = oscuro ? papel : C.blanco;
  const [sup, inf] = GESTO[a] || ['', ''];
  const rotulo = decorativa
    ? { accessibilityElementsHidden: true, importantForAccessibility: 'no-hide-descendants' }
    : { accessible: true, accessibilityRole: 'image', accessibilityLabel: etiqueta || `Salvi ${ANIMOS_DE_SALY[a].frase}` };
  return (
    <Svg viewBox="0 0 100 100" width={n} height={n} style={{ overflow: 'visible' }} {...rotulo}>
      {nivel !== 'chica' ? (
        <>
          <Defs>
            <RadialGradient id={`sy-halo-${a}`} cx="0.5" cy="0.5" r="0.5">
              <Stop offset="0" stopColor={luz} stopOpacity={0.42} />
              <Stop offset="0.55" stopColor={luz} stopOpacity={0.16} />
              <Stop offset="1" stopColor={luz} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle cx="50" cy="54" r="52" fill={`url(#sy-halo-${a})`} />
        </>
      ) : null}
      <G transform={CABEZA_EN[nivel]}>
        <G transform="scale(0.118) translate(-512 -511)">
          <Circle cx="512" cy="511" r="326" fill={fondo} />
          <G transform={sup ? `translate(512 511) ${sup} translate(-512 -511)` : undefined}>
            <Path d={L_VERDE} fill={C.lima} stroke={oscuro ? C.lima : C.limaBorde} strokeWidth={12} strokeLinejoin="round" />
          </G>
          <G transform={inf ? `translate(512 511) ${inf} translate(-512 -511)` : undefined}>
            <Path d={L_MAGENTA} fill={oscuro ? C.magentaOscuro : C.magenta} stroke={oscuro ? C.magentaOscuro : C.magenta} strokeWidth={12} strokeLinejoin="round" />
          </G>
        </G>
        <Cara animo={a} nivel={nivel} iris={luz} papel={papel} rubor={rubor} />
      </G>
      {a === 'alerta' ? (
        <G transform={SIGNO_EN[nivel]} fill={C.signo}>
          <Rect x="-2.2" y="-11" width="4.4" height="11" rx="2.2" /><Circle cy="5" r="2.4" />
        </G>
      ) : null}
    </Svg>
  );
}
