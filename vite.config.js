import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'

// Deja en `dist/version.json` qué COMPILACIÓN es ésta, y la misma marca en
// `index.html` (`<meta name="portal-build">`).
//
// Es lo único que el portal ya corriendo puede preguntarle al servidor para
// saber si lo suyo quedó viejo — y hace falta porque hasta ahora se enteraba
// sólo cuando YA había fallado un archivo, o sea con la persona ya trabada, y
// resolvía recargando sin preguntar (ver `src/utils/versionNueva.js`).
//
// Hasta el 2026-11-07 la marca era el NOMBRE del archivo de entrada
// (`index-<hash>.js`). Ese nombre ahora es fijo (`assets/index.js`, ver
// `entryFileNames` abajo), así que la marca es una huella de la compilación:
// el código final de la entrada más la lista de TODOS los archivos. Cualquier
// cambio servido la mueve: un pedazo que cambia cambia de nombre, ese nombre
// vive dentro de quien lo importa, y la cadena llega hasta la entrada. La
// lista de archivos va igual, por las dudas. El número de versión viaja
// también, pero sólo para poder nombrarlo en pantalla.
//
// `enforce: 'post'`: tiene que correr DESPUÉS de que Vite escriba
// `index.html` en el bundle, para poder ponerle la marca.
function huellaDeVersion() {
  return {
    name: 'farmalasa-huella-de-version',
    apply: 'build',
    enforce: 'post',
    generateBundle(_opciones, bundle) {
      const entrada = Object.values(bundle).find((a) => a.type === 'chunk' && a.isEntry)
      const fuente = readFileSync(new URL('./src/version.js', import.meta.url), 'utf-8')
      const version = (fuente.match(/APP_VERSION\s*=\s*['"]([^'"]+)['"]/) || [])[1] || null
      const html = bundle['index.html']
      if (!entrada || !html || typeof html.source !== 'string') {
        // Sin entrada o sin html no hay nada que comparar, y un `version.json`
        // a medias haría que el portal se crea al día para siempre. Mejor que
        // no exista: el detector trata la ausencia como «no sé» y no avisa.
        this.warn('no se encontró la entrada o index.html: no se emite version.json')
        return
      }
      const huella = createHash('sha256')
        .update(entrada.code)
        .update('\0')
        .update(Object.keys(bundle).filter((f) => f !== 'index.html').sort().join('\n'))
        .digest('hex')
        .slice(0, 16)
      if (!html.source.includes('</head>')) {
        this.warn('index.html sin </head>: no se emite version.json')
        return
      }
      html.source = html.source.replace('</head>', `  <meta name="portal-build" content="${huella}">\n  </head>`)
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify({ v: version, e: huella }),
      })
    },
  }
}

// La página del inventario inicial (`public/inventario-inicial*`) llega YA
// compilada desde la 3.0, con la dirección de PRODUCCIÓN escrita adentro
// (revisión del 2026-12-17). Copiada tal cual a una compilación del entorno de
// pruebas —`build:staging`, `dev:staging`, dev.farmasalud.lat—, quien la abriera
// ahí escribiría en producción creyendo probar. Fuera de producción no se sirve:
// en su lugar va un aviso, y sus archivos no se copian.
const REF_PRODUCCION = 'sacecdkdmsdvgqnrsett'
const AVISO_INVENTARIO = `<!doctype html><html lang="es"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" /><meta name="robots" content="noindex" />
<title>Inventario inicial</title></head><body style="font-family:system-ui,sans-serif;padding:2rem;max-width:32rem;margin:auto">
<h1 style="font-size:1.25rem">Inventario inicial</h1>
<p>Esta página no está disponible en el entorno de pruebas. Ábrela en el portal.</p></body></html>`
function inventarioInicialSoloEnProduccion(mode) {
  // Decide por una señal explícita y, si no la hay, NO borra: falla. Una URL
  // que no llegó (variable mal puesta en Vercel) haría desaparecer la página en
  // producción sin decir nada (revisión del 2026-12-17).
  const url = loadEnv(mode, process.cwd(), 'VITE_').VITE_SUPABASE_URL || process.env.VITE_SUPABASE_URL || ''
  const esProduccion = process.env.VERCEL_ENV === 'production' || url.includes(REF_PRODUCCION)
  let outDir = 'dist'
  return {
    name: 'farmalasa-inventario-inicial-solo-en-produccion',
    configResolved(c) { outDir = c.build.outDir },
    configureServer(server) {
      if (esProduccion) return
      server.middlewares.use((req, res, next) => {
        if (!/^\/inventario-inicial(\.html|\/|$|\?)/.test(req.url ?? '')) return next()
        res.statusCode = 404
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        res.end(AVISO_INVENTARIO)
      })
    },
    closeBundle() {
      if (esProduccion) return
      if (!url) throw new Error('VITE_SUPABASE_URL vacía: no se sabe si esto es producción, así que no se quita /inventario-inicial. Revisa las variables de la compilación.')
      const dir = join(process.cwd(), outDir)
      if (!existsSync(dir)) return
      rmSync(join(dir, 'inventario-inicial'), { recursive: true, force: true })
      writeFileSync(join(dir, 'inventario-inicial.html'), AVISO_INVENTARIO)
    },
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), huellaDeVersion(), inventarioInicialSoloEnProduccion(mode)],
  // El núcleo portable (F7 de docs/PLAN-NUCLEO-PORTABLE-2026-09-24.md). Todo lo
  // que cruza su borde va por alias —`@nucleo/…` desde las pantallas,
  // `@plataforma/…` desde el núcleo—, así mudarlo es cambiar esta ruta y nada
  // más. `@plataforma` lo pone cada app: la web, `src/plataforma`; el
  // teléfono, sus adaptadores. Lo vigila `scripts/nucleo-alias.mjs`.
  resolve: {
    alias: {
      '@nucleo': fileURLToPath(new URL('./src', import.meta.url)),
      '@plataforma': fileURLToPath(new URL('./src/plataforma', import.meta.url)),
    },
  },
  optimizeDeps: {
    exclude: ['@imgly/background-removal', '@capacitor/geolocation', '@capacitor-community/background-geolocation'],
  },
  // El worker de quitar fondo (`plataforma/fondoWorker.js`) importa
  // onnxruntime, que se parte en chunks: en formato iife no se puede.
  worker: { format: 'es' },
  build: {
    rollupOptions: {
      external: (id) => id.startsWith('@capacitor/geolocation') || id.startsWith('@capacitor-community/background-geolocation'),
      // B2 (PENDIENTES 33): las librerías de terceros en chunks propios. Su
      // contenido no cambia entre despliegues, así que su nombre tampoco y el
      // navegador las conserva; antes viajaban dentro del chunk de entrada y
      // se volvían a bajar enteras con cada versión del portal.
      output: {
        // Nombres estables (2026-11-07). Con `index-<hash>.js`, cada
        // publicación renombraba ~630 de ~730 archivos aunque cambiara una sola
        // línea: 623 importan la entrada por su nombre, y el número de versión
        // vive en la entrada. El navegador volvía a bajar todo y el CDN de
        // Vercel pasó de 1M a 2.8M peticiones al mes. Medido con dos
        // compilaciones seguidas: cambiar sólo la versión renombraba 633; así,
        // 0. Cambiar una vista renombra 3 (ella y sus piezas).
        //
        // Las dos líneas van juntas:
        //  - la entrada sin hash, y por eso `vercel.json` la sirve SIN la
        //    caché `immutable` de un año (se revalida en cada carga);
        //  - los nombres de lo que exporta la entrada sin acortar: acortados
        //    («a», «b»…) cambian de una compilación a otra, y entonces cada
        //    pedazo que los importa cambiaría de contenido igual. Cuesta ~1.7%
        //    del peso comprimido.
        // Una pestaña vieja no se mezcla: ya tiene SU entrada cargada en
        // memoria, y un pedazo con el mismo nombre tiene el mismo contenido,
        // o sea que importa justo lo que esa entrada exportaba.
        entryFileNames: 'assets/[name].js',
        // La hoja de estilos de la entrada, también con nombre fijo
        // (2026-11-24). El hash de un pedazo NO cuenta el nombre del CSS que
        // precarga (Vite lo escribe después de calcularlo), así que cuando el
        // CSS cambiaba, el pedazo seguía llamándose igual con otro contenido.
        // El navegador tenía guardado el viejo (`immutable`) y ese pedía un
        // `index-<hash>.css` ya borrado: «Hay una versión nueva» en cada
        // pantalla, y «Actualizar» no lo quitaba. Medido en producción con
        // `NotificationBell-1Eal6ADV.js` y `ticketPrint-XHpcPjpj.js`. Va con su
        // regla en `vercel.json` (se revalida, como `index.js`).
        assetFileNames: (asset) => {
            const nombre = asset.names?.[0] || asset.name || '';
            return /^index\.css$/.test(nombre) ? 'assets/index.css' : 'assets/[name]-[hash][extname]';
        },
        minifyInternalExports: false,
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/node_modules\/(react|react-dom|scheduler|react-router|react-router-dom)\//.test(id)) return 'vendor-react';
          if (id.includes('node_modules/@supabase/')) return 'vendor-supabase';
          // Nombre fijo para que `gate:bundle` lo reconozca si vuelve a entrar estático.
          if (id.includes('node_modules/pdfjs-dist/')) return 'pdfjs';
          return undefined;
        },
      },
    },
  },
  server: {
    // Lo que escribe un build no es fuente (2026-12-21, visto al investigar el
    // cuelgue de las 17:03 UTC): un `npm run build` en este árbol con un `vite` de
    // desarrollo abierto recargaba la página 12 veces en 18 s —cada .html de
    // `dist-*`—, y cada recarga volvía a pedir el arranque y el Inicio enteros.
    watch: { ignored: ['**/dist/**', '**/dist-*/**'] },
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      // `Cross-Origin-Embedder-Policy: require-corp` estuvo acá y bloqueaba
      // TODA imagen de Supabase Storage: 58 fotos de empleados por sesión, sin
      // CORP en la respuesta del bucket (auditoría 2026-07-29). Solo afectaba
      // a dev — `vercel.json` nunca mandó COEP, así que en producción las
      // fotos siempre cargaron — pero significa que meses de verificación
      // visual local corrieron con las fotos rotas y eso se leía como un dato
      // faltante, no como un header. Nada del portal necesita
      // `crossOriginIsolated` (no hay SharedArrayBuffer ni wasm con hilos), y
      // dev debe parecerse a producción, no ser más estricto que ella.
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './tests/setup.js',
    // Las pruebas NO hablan con ninguna base. Sin esto vitest leía el `.env` del
    // árbol, y la suite llamó a la bitácora de producción (2026-12-23). `.invalid`
    // no existe en internet por norma (RFC 2606), así que ni por error sale algo.
    env: {
      VITE_SUPABASE_URL: 'https://pruebas.invalid',
      VITE_SUPABASE_ANON_KEY: 'llave-de-mentira',
      VITE_VAPID_PUBLIC_KEY: '',
      VITE_GOOGLE_MAPS_API_KEY: '',
    },
    // `apps/` es la app del teléfono: tiene sus propias dependencias (y sus pruebas).
    // `.claude/` son los worktrees de los agentes: sin excluirlo, vitest corría
    // las pruebas de cada copia y de sus node_modules (2026-10-21).
    exclude: ['tests/e2e/**', 'node_modules/**', 'apps/**', '.claude/**'],
  },
}))
