import {Telemetry,type Options} from "./index.ts";

/** Browser adapter. Supply a stable manifest app ID; never derive identity from a URL query. */
export function startWeb(options:Omit<Options,"storage"|"platform">){
	const storage={get:(k:string)=>localStorage.getItem(k),set:(k:string,v:string)=>localStorage.setItem(k,v),remove:(k:string)=>localStorage.removeItem(k)};
	const dnt=navigator.doNotTrack==="1"||(navigator as Navigator & {globalPrivacyControl?:boolean}).globalPrivacyControl===true;
	const client=new Telemetry({...options,enabled:options.enabled===true&&!dnt,platform:"web",storage,locale:options.locale||navigator.language,screen:options.screen||(window.innerWidth<640?"compact":window.innerWidth<1024?"medium":"large")});
	let timer: ReturnType<typeof setTimeout>|undefined;
	let active=false;
	const stop=()=>{if(timer)clearTimeout(timer);timer=undefined;};
	const schedule=()=>{
		stop();
		const now=Date.now();
		timer=setTimeout(()=>{client.heartbeat();schedule();},86400000-now%86400000+100);
	};
	const update=()=>{
		if(document.visibilityState==="visible"&&!active){active=true;client.foreground();schedule();}
		else if(document.visibilityState!=="visible"&&active){active=false;stop();client.background();}
	};
	const close=()=>{if(active){active=false;client.background();}stop();};
	document.addEventListener("visibilitychange",update);
	window.addEventListener("pagehide",close);
	window.addEventListener("pageshow",update);
	update();
	return {client,dispose:()=>{close();document.removeEventListener("visibilitychange",update);window.removeEventListener("pagehide",close);window.removeEventListener("pageshow",update);}};
}
