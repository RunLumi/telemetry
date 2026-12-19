// Only public static assets are served without authentication. No private response is cached.
const manifest={id:"/",name:"RunLumi Telemetry",short_name:"Telemetry",description:"Private app and game portfolio analytics",start_url:"/",scope:"/",display:"standalone",background_color:"#0e1523",theme_color:"#172133",icons:[{src:"/pwa/icon-192.png",sizes:"192x192",type:"image/png",purpose:"any"},{src:"/pwa/icon-512.png",sizes:"512x512",type:"image/png",purpose:"any maskable"}]};
export const SERVICE_WORKER= `"use strict";
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
self.addEventListener("fetch",event=>{
  const r=event.request,u=new URL(r.url);
  if(r.mode!=="navigate"||r.method!=="GET"||u.origin!==self.location.origin||!(u.pathname==="/"||u.pathname==="/app"||u.pathname==="/admin/operations"))return;
  event.respondWith(fetch(r,{cache:"no-store"}).catch(()=>new Response(OFFLINE,{status:503,headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'"}})));
});
const OFFLINE="<!doctype html><html lang='en'><meta name='viewport' content='width=device-width,initial-scale=1'><meta charset='utf-8'><title>Telemetry offline</title><style>body{background:#0e1523;color:#e7edf7;font:16px system-ui;max-width:30rem;margin:15vh auto;padding:1.5rem}a{color:#8aafff}</style><h1>You're offline</h1><p>Private analytics are never stored for offline viewing. Reconnect to access your portfolio.</p><a href='/'>Try again</a></html>";
`;
export const PWA_CLIENT=`"use strict";
if("serviceWorker" in navigator&&window.isSecureContext)navigator.serviceWorker.register("/pwa/sw.js",{scope:"/"}).catch(()=>{});
let installPrompt;
const button=document.getElementById("pwa-install");
window.addEventListener("beforeinstallprompt",e=>{e.preventDefault();installPrompt=e;if(button)button.hidden=false;});
button?.addEventListener("click",async()=>{if(!installPrompt)return;try{await installPrompt.prompt();await installPrompt.userChoice;}finally{installPrompt=undefined;button.hidden=true;}});
window.addEventListener("appinstalled",()=>{installPrompt=undefined;if(button)button.hidden=true;});
window.addEventListener("pageshow",e=>{
	if(e.persisted){location.reload();return;}
	// Browsers may restore an older choice into a select after load. Put every form back to what the server rendered.
	for(const form of document.forms)form.reset();
});
// A filter select applies as soon as it changes, so it never shows a filter the page is not using.
for(const select of document.querySelectorAll("form.toolbar select"))select.addEventListener("change",()=>select.form.requestSubmit());
`;
const iconCache=new Map<number,Promise<Uint8Array>>();
function join(parts:Uint8Array[]){const out=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let offset=0;for(const p of parts){out.set(p,offset);offset+=p.length;}return out;}
function u32(v:number){return Uint8Array.of(v>>>24,v>>>16&255,v>>>8&255,v&255);}
function chunk(name:string,data:Uint8Array){const bytes=join([new TextEncoder().encode(name),data]);let crc=0xffffffff;for(const b of bytes){crc^=b;for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return join([u32(data.length),bytes,u32((crc^0xffffffff)>>>0)]);}
async function makeIcon(size:number){
	const stride=Math.ceil(size/8)+1,raw=new Uint8Array(stride*size);
	const points=[[.26,.53],[.38,.53],[.46,.35],[.56,.65],[.64,.47],[.74,.47]];
	for(let y=0;y<size;y++)for(let x=0;x<size;x++){
		const px=(x+.5)/size,py=(y+.5)/size;
		let hit=false;
		for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i],dx=b[0]-a[0],dy=b[1]-a[1];const t=Math.max(0,Math.min(1,((px-a[0])*dx+(py-a[1])*dy)/(dx*dx+dy*dy)));if((px-a[0]-t*dx)**2+(py-a[1]-t*dy)**2<.022**2){hit=true;break;}}
		if(hit)raw[y*stride+1+(x>>3)]|=1<<(7-(x&7));
	}
	const compressed=new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
	return join([Uint8Array.of(137,80,78,71,13,10,26,10),chunk("IHDR",join([u32(size),u32(size),Uint8Array.of(1,3,0,0,0)])),chunk("PLTE",Uint8Array.of(23,33,51,94,234,212)),chunk("IDAT",compressed),chunk("IEND",new Uint8Array())]);
}
export async function pwaAsset(path:string):Promise<Response|null>{
	const headers={"x-content-type-options":"nosniff","cache-control":"public, max-age=3600"};
	if(path==="/pwa/manifest.webmanifest")return new Response(JSON.stringify(manifest),{headers:{...headers,"content-type":"application/manifest+json"}});
	if(path==="/pwa/sw.js")return new Response(SERVICE_WORKER,{headers:{...headers,"content-type":"text/javascript; charset=utf-8","service-worker-allowed":"/","cache-control":"no-cache"}});
	if(path==="/pwa/client.js")return new Response(PWA_CLIENT,{headers:{...headers,"content-type":"text/javascript; charset=utf-8"}});
	const size=path==="/pwa/icon-192.png"?192:path==="/pwa/icon-512.png"?512:path==="/pwa/apple-touch-icon.png"?180:0;
	if(!size)return null;
	let promise=iconCache.get(size);if(!promise){promise=makeIcon(size);iconCache.set(size,promise);promise.catch(()=>iconCache.delete(size));}
	return new Response(await promise,{headers:{...headers,"content-type":"image/png"}});
}
