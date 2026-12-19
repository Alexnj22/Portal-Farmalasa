// La página que dibuja un PDF con pdf.js dentro de un WebView (Android: su
// WebView no pinta PDF). Vivía en `app/visor.js`; aparte desde el 2026-12-19
// porque también la usa el documento adjunto a un aviso.
// pdf.js (cdnjs, versión fija) dibuja cada página en un canvas al ancho de la
// pantalla. El PDF lo baja la APP (sin CORS) y se le pasa en base64: pedido
// desde la página, un servidor sin CORS lo negaba y se quedaba en «Cargando…».
export const paginaPdf = (datos) => `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=5">
<style>html,body{margin:0;background:#525659}canvas{display:block;margin:8px auto;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.4)}
#m{color:#fff;font:15px -apple-system,Roboto,sans-serif;text-align:center;padding:40px 16px}</style></head><body><div id="m">Cargando…</div>
<script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js"></script>
<script>
pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
const msg=document.getElementById('m');
pdfjsLib.getDocument({data:Uint8Array.from(atob(${JSON.stringify(datos)}),c=>c.charCodeAt(0))}).promise.then(async(pdf)=>{
  msg.remove();
  const ancho=document.body.clientWidth-16, dpr=window.devicePixelRatio||1;
  for(let i=1;i<=pdf.numPages;i++){
    const p=await pdf.getPage(i); const v1=p.getViewport({scale:1}); const esc=ancho/v1.width;
    const v=p.getViewport({scale:esc*dpr}); const c=document.createElement('canvas');
    c.width=v.width; c.height=v.height; c.style.width=(v.width/dpr)+'px'; c.style.height=(v.height/dpr)+'px';
    document.body.appendChild(c); await p.render({canvasContext:c.getContext('2d'),viewport:v}).promise;
  }
}).catch(()=>{msg.textContent='No se pudo mostrar el documento. Prueba con «Navegador», arriba.';});
</script></body></html>`;
