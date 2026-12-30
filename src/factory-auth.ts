// Operator authentication: Bearer or Basic for scripts, a signed session cookie for browsers.
import type { Bindings } from "./types.ts";
import { checkLogin } from "./guard.ts";
import { capped, json } from "./factory-http.ts";
import { loginPage } from "./factory-login.ts";

export const USERNAME="telemetry";
// The __Host- prefix makes browsers refuse the cookie unless it is Secure, host-only and Path=/.
export const SESSION_COOKIE="__Host-telemetry_session";
export const SESSION_SECONDS=7*86400;
const PAGES=new Set(["/","/app","/admin/operations","/v1/export"]);
const encoder=new TextEncoder();
const cookieFlags="; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=";

const configured=(env:Bindings)=>!!env.FACTORY_ADMIN_TOKEN&&env.FACTORY_ADMIN_TOKEN.length>=32;
export async function sameSecret(given:string,expected:string){
	const [a,b]=(await Promise.all([given,expected].map(v=>crypto.subtle.digest("SHA-256",encoder.encode(v))))).map(v=>new Uint8Array(v));
	let diff=0;for(let i=0;i<a!.length;i++)diff|=a![i]!^b![i]!;
	return diff===0;
}
// Signed with the admin token, so rotating the token ends every session. Nothing is stored.
const sessionKey=(env:Bindings)=>crypto.subtle.importKey("raw",encoder.encode(env.FACTORY_ADMIN_TOKEN),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
const sessionData=(expires:string)=>encoder.encode(JSON.stringify(["session",expires]));
async function createSession(env:Bindings){
	const expires=String(Math.floor(Date.now()/1000)+SESSION_SECONDS);
	const sig=new Uint8Array(await crypto.subtle.sign("HMAC",await sessionKey(env),sessionData(expires)));
	return expires+"."+Array.from(sig,v=>v.toString(16).padStart(2,"0")).join("");
}
async function validSession(req:Request,env:Bindings){
	const prefix=SESSION_COOKIE+"=";
	const value=(req.headers.get("cookie")||"").split(";").map(v=>v.trim()).find(v=>v.startsWith(prefix))?.slice(prefix.length);
	const match=/^(\d{1,12})\.([0-9a-f]{64})$/.exec(value||"");
	if(!match||Number(match[1])*1000<=Date.now())return false;
	const sig=Uint8Array.from(match[2]!.match(/../g)!,v=>parseInt(v,16));
	return crypto.subtle.verify("HMAC",await sessionKey(env),sig,sessionData(match[1]!));
}
/** A browser opening a dashboard page, as opposed to a script or an API call. */
function pageVisit(req:Request){
	return req.method==="GET"&&PAGES.has(new URL(req.url).pathname)&&(req.headers.get("accept")||"").includes("text/html");
}
function basicPassword(header:string){
	try{const v=atob(header.slice(6));return v.startsWith(USERNAME+":")?v.slice(USERNAME.length+1):"";}
	catch{return "";}// Malformed base64 is a wrong credential.
}
export async function authorized(req:Request,env:Bindings):Promise<boolean>{
	if(!configured(env))return false;
	const header=req.headers.get("authorization")||"";
	// An explicit bearer token is final. A wrong one never falls back to the cookie.
	if(header.startsWith("Bearer "))return sameSecret(header.slice(7),env.FACTORY_ADMIN_TOKEN!);
	if(await validSession(req,env))return true;
	// Browsers keep resending a cached Basic password, which would undo logout. Pages accept only the session.
	return header.startsWith("Basic ")&&!pageVisit(req)&&sameSecret(basicPassword(header),env.FACTORY_ADMIN_TOKEN!);
}
/** Keeps only paths of dashboard pages, so the login form cannot send anyone to another site. */
function safeNext(value:string|null,origin:string){
	if(!value?.startsWith("/")||value.length>2048)return "/";
	try{
		const url=new URL(value,origin);
		return url.origin===origin&&PAGES.has(url.pathname)?url.pathname+url.search:"/";
	}catch{return "/";}
}
const redirect=(location:string,cookie?:string)=>new Response(null,{status:303,headers:{location,"cache-control":"no-store",...(cookie?{"set-cookie":cookie}:{})}});

/** Browsers that open a page go to the login form. Everything else gets a plain 401. */
export function unauthorized(req:Request):Response{
	if(pageVisit(req)){
		const url=new URL(req.url);
		const next=url.pathname+url.search;
		return redirect("/login"+(next==="/"?"":"?"+new URLSearchParams({next})));
	}
	return json({error:"unauthorized"},401,{"www-authenticate":'Basic realm="Telemetry", charset="UTF-8"'});
}
async function submitLogin(req:Request,env:Bindings,origin:string){
	const limit=checkLogin(req.headers.get("cf-connecting-ip")||"unknown");
	if(!limit.ok)return loginPage({status:429,error:"Too many attempts. Try again in "+limit.retryAfter+" seconds.",retryAfter:limit.retryAfter});
	if(!(req.headers.get("content-type")||"").startsWith("application/x-www-form-urlencoded"))return json({error:"form required"},415);
	const raw=await capped(req);
	if(!raw)return json({error:"invalid form"},400);
	const form=new URLSearchParams(new TextDecoder().decode(raw));
	const next=safeNext(form.get("next"),origin);
	const passwordOk=await sameSecret(form.get("password")||"",env.FACTORY_ADMIN_TOKEN!);
	if(!passwordOk||form.get("username")!==USERNAME)return loginPage({status:401,error:"Wrong username or password.",next});
	return redirect(next,SESSION_COOKIE+"="+await createSession(env)+cookieFlags+SESSION_SECONDS);
}
/** Handles /login and /logout. Returns null for every other request. */
export async function authRoute(req:Request,env:Bindings):Promise<Response|null>{
	const url=new URL(req.url);
	if(url.pathname!=="/login"&&url.pathname!=="/logout")return null;
	if(req.method==="POST"&&req.headers.get("origin")!==url.origin)return json({error:"same-origin form required"},403);
	if(url.pathname==="/logout")return req.method==="POST"?redirect("/login",SESSION_COOKIE+"="+cookieFlags+"0"):json({error:"method not allowed"},405,{allow:"POST"});
	if(!configured(env))return loginPage({status:503,error:"This deployment has no admin token yet. Set FACTORY_ADMIN_TOKEN first."});
	if(req.method==="POST")return submitLogin(req,env,url.origin);
	if(req.method!=="GET")return json({error:"method not allowed"},405,{allow:"GET, POST"});
	const next=safeNext(url.searchParams.get("next"),url.origin);
	return await validSession(req,env)?redirect(next):loginPage({next});
}
