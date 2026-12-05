# Documentación oficial de Hacienda (DTE 2.0)

Descargada de factura.gob.sv el 2026-12-05 para la migración del portal a
sistema único de la farmacia (plan: Claude Doc «Plan de migración: el portal
como sistema único»). Fuentes: <https://factura.gob.sv/normativa/> y
<https://factura.gob.sv/informacion-tecnica-y-funcional/>.

| Archivo | Qué es | Versión / fecha |
|---|---|---|
| `normativa-de-cumplimiento-dte-v2.0-2026-05.pdf` | Normativa de Cumplimiento de los DTE (escaneada, 137 págs.) | v2.0, mayo 2026 |
| `manual-funcional-sistema-de-transmision-v2.0-2026-05.pdf` | Manual funcional: estructuras, eventos y **pruebas mínimas** (sección XXIV) | v2.0, 05/2026 |
| `manual-solicitud-ambiente-de-pruebas-v2.1-2026-09.pdf` | Cómo pedir el ingreso al ambiente de pruebas | v2.1, 09/2026 |
| `manual-acreditamiento-y-certificado-de-firma.pdf` | Certificado de firma y clave de API, en pruebas y en producción | v1.1, mayo 2026 |
| `catalogos-sistema-de-transmision.pdf` | Catálogos (CAT-xxx) | julio 2026 |
| `catalogo-actualizado-sistema-de-facturacion-v1.2.xlsx` | Catálogo en hoja de cálculo | v1.2 |
| `json-schemas/` | Los 15 esquemas oficiales (anexo al manual técnico, actualizado 2026-08-11) | — |

## Lo que dicen y nos importa

- **Los 8 esquemas que ya usa el motor** (`supabase/functions/_shared/dte/esquemas/`)
  son idénticos byte a byte a los oficiales vigentes. Se agregó `fe-fse-v2.json`
  (factura de sujeto excluido), que la farmacia tiene autorizada y el motor
  todavía no arma.
- **El ambiente de pruebas tiene su propio certificado y su propia clave de
  API**: «el certificado de firma electrónica y la contraseña de acceso API
  deben personalizarse en ambos ambientes» (manual de acreditamiento, §2).
  Generarlos en pruebas no afecta producción.
- **Plazo de las pruebas: 2 meses** desde que se entra al ambiente (Sistema de
  Transmisión). Si no se terminan, hay que volver a pedir el ingreso. Se pide
  cuando el motor esté listo, no antes.
- **Tipo de solicitud**: el manual tiene «Sistema de Transmisión
  Ajustes/Agregar DTE» para emisores ya autorizados que agregan un DTE o
  evento. Cambiar de sistema sin cambiar de plataforma no aparece: confirmar
  con la mesa de servicio de Hacienda qué opción elegir.
- **Solo cuentan las pruebas con sello de recepción.**
- **Las cajas no se autorizan una por una.** En el esquema 2.0, `codEstable` y
  `codPuntoVenta` son «asignado[s] por el contribuyente», y desaparecieron los
  campos `codEstableMH`/`codPuntoVentaMH` que asignaba Hacienda. El número de
  control (manual funcional §XI) lo arma el emisor: establecimiento
  (M/B/S/P + 3 dígitos), punto de venta (P + 3 dígitos) y un correlativo que no
  se repite en el año. Una caja nueva es un código nuevo, sin trámite. Lo que se
  autoriza es el emisor y cada tipo de DTE.
- **Pero los eventos sí piden los códigos de Hacienda.** El evento de
  invalidación (v3) y el aviso de contingencia (v4) siguen exigiendo
  `codEstableMH` y `codPuntoVentaMH` (4 caracteres). Son los que Hacienda
  asignó al registrar cada establecimiento; viven en
  `emision_establecimientos.cod_estable_mh` y
  `emision_puntos_venta.cod_punto_venta_mh`. Sin ellos se emite, pero no se
  invalida ni se avisa una contingencia.

## Pruebas mínimas que le tocan a la farmacia

Autorizada en producción desde el 29/04/2025 para factura, crédito fiscal,
nota de crédito y sujeto excluido (manual funcional, sección XXIV):

| Documento / evento | Pruebas |
|---|---|
| Factura | 90 |
| Comprobante de crédito fiscal | 75 |
| Nota de crédito | 50 |
| Factura de sujeto excluido | 25 |
| Evento de invalidación | 5 |
| Evento de contingencia | 5 |
| **Total** | **250** |
