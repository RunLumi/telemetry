// Browser sessions and optional read-only API credentials.
import type { Bindings } from "./types.ts";
const enc=new TextEncoder(), COOKIE="__Host-telemetry_session", TTL=12*3600;
const configured=(v:string|undefined):v is string=>typeof v==="string"&&v.length>=32;
const hex=(b:ArrayBuffer)=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,"0")).join("");
async function equal(a:string,b:string){
	const [x,y]=await Promise.all([crypto.subtle.digest("SHA-256",enc.encode(a)),crypto.subtle.digest("SHA-256",enc.encode(b))]);
	const aa=new Uint8Array(x),bb=new Uint8Array(y);let diff=0;
	for(let i=0;i<aa.length;i++)diff|=aa[i]^bb[i];
	return diff===0;
}
async function sign(secret:string,value:string){
	const key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
	return hex(await crypto.subtle.sign("HMAC",key,enc.encode("telemetry-session-v1:"+value)));
}
export async function createSession(secret:string,now=Date.now()){
	if(!configured(secret))throw Error("admin not configured");
	const nonce=hex(crypto.getRandomValues(new Uint8Array(16)).buffer);
	const value=String(Math.floor(now/1000)+TTL)+"."+nonce;
	return COOKIE+"="+value+"."+await sign(secret,value)+"; Path=/; Max-Age="+TTL+"; HttpOnly; Secure; SameSite=Strict";
}
export const clearSession=()=>COOKIE+"=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict";
async function validSession(req:Request,secret:string,now:number){
	const matches=(req.headers.get("cookie")||"").split(";").map(s=>s.trim()).filter(s=>s.startsWith(COOKIE+"="));
	if(matches.length!==1)return false;
	const match=/^(\d{1,12})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(matches[0].slice(COOKIE.length+1));
	if(!match)return false;
	const t=Number(match[1]),seconds=Math.floor(now/1000);
	return t>seconds&&t<=seconds+TTL&&await equal(match[3],await sign(secret,match[1]+"."+match[2]));
}
export async function checkPassword(secret:string|undefined,password:string){
	return configured(secret)&&password.length<=1024&&await equal(secret,password);
}
export async function role(req:Request,env:Bindings,now=Date.now()):Promise<"admin"|"reader"|null>{
	const header=req.headers.get("authorization")||"";
	if(header.length>4096)return null;
	if(header.startsWith("Bearer ")){
		const token=header.slice(7);
		if(await checkPassword(env.FACTORY_ADMIN_TOKEN,token))return "admin";
		if(await checkPassword(env.FACTORY_READ_TOKEN,token))return "reader";
		return null;
	}
	if(header.startsWith("Basic ")){
		try{const decoded=atob(header.slice(6));if(decoded.startsWith("telemetry:")&&await checkPassword(env.FACTORY_ADMIN_TOKEN,decoded.slice(10)))return "admin";}catch{}
		return null;
	}
	if(header)return null;
	const secret=env.FACTORY_ADMIN_TOKEN;
	return configured(secret)&&await validSession(req,secret,now)?"admin":null;
}
const attempts=new Map<string,{count:number;until:number}>();
export function allowLogin(ip:string,now=Date.now()){
	if(attempts.size>=4096){for(const [k,v] of attempts){if(v.until<=now)attempts.delete(k);}if(attempts.size>=4096&&!attempts.has(ip))return false;}
	let row=attempts.get(ip);
	if(!row||row.until<=now){row={count:0,until:now+15*60*1000};attempts.set(ip,row);}
	return ++row.count<=12;
}
