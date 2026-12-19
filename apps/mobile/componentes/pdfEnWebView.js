// La página que dibuja un PDF con pdf.js dentro de un WebView (Android: su
// WebView no pinta PDF). Vivía en `app/visor.js`; aparte desde el 2026-12-19
// porque también la usa el documento adjunto a un aviso.
// pdf.js (cdnjs, versión fija) dibuja cada página en un canvas al ancho de la
// pantalla. El PDF lo baja la APP (sin CORS) y se le pasa en base64: pedido
// desde la página, un servidor sin CORS lo negaba y se quedaba en «Cargando…».
//
// Seguridad (Revisión, 2026-12-19): la 3.11.174 tenía la CVE-2024-4367, que
// permite que un PDF hecho a propósito ejecute código. Ahora va la 4.10.38
// (corregida desde la 4.2.67) como módulo, y además `isEvalSupported: false`,
// que es la mitigación del propio pdf.js para esa vía.
const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/4.10.38';
// Huella del módulo principal (medida el 2026-12-19). Va en el `modulepreload`
// y en el mapa de importación, para que el `import()` use la copia verificada.
const SRI = 'sha384-+0ti2moQlmLN7WZHE2RHIf5lV8hHxhxEalN0il3YZceG26fUPyOkR0hp9daxk1i7';

export const paginaPdf = (datos) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=5">
<style>html,body{margin:0;background:#525659}canvas{display:block;margin:8px auto;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.4)}
#m{color:#fff;font:15px -apple-system,Roboto,sans-serif;text-align:center;padding:40px 16px}</style>
<script type="importmap">{"integrity":{"${PDFJS}/pdf.min.mjs":"${SRI}"}}</script>
<link rel="modulepreload" href="${PDFJS}/pdf.min.mjs" integrity="${SRI}" crossorigin="anonymous"></head><body><div id="m">Cargando…</div>
<script type="module">
const msg=document.getElementById('m');
const falla=()=>{msg.textContent='No se pudo mostrar el documento. Prueba con «Navegador», arriba.';};
try{
  const pdfjsLib=await import('${PDFJS}/pdf.min.mjs');
  pdfjsLib.GlobalWorkerOptions.workerSrc='${PDFJS}/pdf.worker.min.mjs';
  const pdf=await pdfjsLib.getDocument({data:Uint8Array.from(atob(${JSON.stringify(datos)}),c=>c.charCodeAt(0)),isEvalSupported:false}).promise;
  msg.remove();
  const ancho=document.body.clientWidth-16, dpr=window.devicePixelRatio||1;
  for(let i=1;i<=pdf.numPages;i++){
    const p=await pdf.getPage(i); const v1=p.getViewport({scale:1}); const esc=ancho/v1.width;
    const v=p.getViewport({scale:esc*dpr}); const c=document.createElement('canvas');
    c.width=v.width; c.height=v.height; c.style.width=(v.width/dpr)+'px'; c.style.height=(v.height/dpr)+'px';
    document.body.appendChild(c); await p.render({canvasContext:c.getContext('2d'),viewport:v}).promise;
  }
}catch(e){falla();}
</script></body></html>`;
