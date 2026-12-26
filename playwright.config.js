import { defineConfig, devices } from '@playwright/test';

// Smoke suite corre contra `vite preview` (build de producción), no el dev
// server (ver reference_qa_browser_setup: dev server históricamente
// inestable para pruebas automatizadas en este proyecto).
export default defineConfig({
    testDir: './tests/e2e',
    fullyParallel: false,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    workers: 1,
    reporter: process.env.CI ? 'github' : 'list',
    use: {
        baseURL: process.env.E2E_BASE_URL || 'http://localhost:4173',
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
    },
    projects: [
        { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
        // WebKit iPhone 13 para la auditoría móvil: los bugs de layout móvil de
        // este proyecto han sido WebKit-only más de una vez, y Chromium móvil
        // emula el TAMAÑO, no el motor. Sólo corre los specs de `*movil*`.
        {
            name: 'webkit-movil',
            testMatch: /movil\.spec\.js/,
            use: { ...devices['iPhone 13'] },
        },
    ],
    webServer: process.env.E2E_BASE_URL ? undefined : {
        // El 4173 y no otro: la entrada llama a `ensure_user_by_code`, y las
        // edge functions sólo aceptan ese puerto (`_shared/security.ts`). Con
        // el 4174 la contraseña pasaba y la ficha no se podía leer.
        command: 'npm run build && QA_PORT=4173 npm run preview',
        url: 'http://localhost:4173',
        // Nunca el que ya esté abierto: puede ser el de otra sesión, contra producción.
        reuseExistingServer: false,
        timeout: 120_000,
    },
});
