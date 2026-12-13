// Factory mode is isolated from legacy public routes and AE rollups.
import type { Bindings } from "./types.ts";
import { checkIp } from "./guard.ts";
import {appStats,portfolio,operations,parseRange,csvRows,growth} from "./factory-queries.ts";
import {appPage,portfolioPage,operationsPage,loginPage} from "./factory-dashboard.ts";
import {role,checkPassword,createSession,clearSession,allowLogin} from "./factory-auth.ts";
import {pwaAsset} from "./factory-pwa.ts";

const DAY = 86400000;
const MAX_BATCH = 25;
const MAX_BODY = 32768;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const appId = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const code = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;
const kidPattern = /^[a-zA-Z0-9_-]{1,32}$/;
const platforms = new Set(["ios","android","macos","windows","linux","web","other"]);
const environments = new Set(["production","development","staging"]);
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const schema = [
	`CREATE TABLE IF NOT EXISTS factory_audit (id INTEGER PRIMARY KEY, day TEXT NOT NULL, action TEXT NOT NULL, app TEXT NOT NULL, env TEXT NOT NULL)`,
	`CREATE INDEX IF NOT EXISTS factory_audit_day ON factory_audit(day)`,
	`CREATE TABLE IF NOT EXISTS factory_deleted (app TEXT NOT NULL, env TEXT NOT NULL, uid TEXT NOT NULL, expires_day TEXT NOT NULL, PRIMARY KEY(app,env,uid))`,
	`CREATE INDEX IF NOT EXISTS factory_deleted_expiry ON factory_deleted(expires_day)`,
	`CREATE TABLE IF NOT EXISTS factory_controls (app TEXT NOT NULL, env TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN (0,1)), PRIMARY KEY(app,env))`,
	`CREATE INDEX IF NOT EXISTS factory_controls_paused ON factory_controls(paused)`,
	`CREATE TABLE IF NOT EXISTS factory_apps (app TEXT NOT NULL, env TEXT NOT NULL, created_day TEXT NOT NULL, PRIMARY KEY(app,env))`,
	`CREATE TABLE IF NOT EXISTS factory_events (
		app TEXT NOT NULL, env TEXT NOT NULL, event_id TEXT NOT NULL, uid TEXT NOT NULL,
		day TEXT NOT NULL, received_day TEXT NOT NULL, name TEXT NOT NULL, platform TEXT NOT NULL,
		version TEXT NOT NULL, os TEXT NOT NULL, device TEXT NOT NULL, country TEXT NOT NULL,
		locale TEXT NOT NULL, session TEXT NOT NULL, props TEXT NOT NULL,
		PRIMARY KEY(app,env,event_id))`,
	`CREATE INDEX IF NOT EXISTS factory_events_day ON factory_events(app,env,day)`,
	`CREATE INDEX IF NOT EXISTS factory_events_received ON factory_events(received_day)`,
	`CREATE INDEX IF NOT EXISTS factory_events_install ON factory_events(app,env,uid)`,
	`CREATE TABLE IF NOT EXISTS factory_active (app TEXT NOT NULL, env TEXT NOT NULL, day TEXT NOT NULL, uid TEXT NOT NULL, PRIMARY KEY(app,env,day,uid))`,
	`CREATE INDEX IF NOT EXISTS factory_active_day ON factory_active(day)`,
	`CREATE TABLE IF NOT EXISTS factory_installs (app TEXT NOT NULL, env TEXT NOT NULL, uid TEXT NOT NULL, first_day TEXT NOT NULL, last_day TEXT NOT NULL, PRIMARY KEY(app,env,uid))`,
	`CREATE INDEX IF NOT EXISTS factory_installs_last ON factory_installs(last_day)`,
	`CREATE INDEX IF NOT EXISTS factory_installs_cohort ON factory_installs(app,env,first_day)`,
	`CREATE TABLE IF NOT EXISTS factory_budget (day TEXT NOT NULL, scope TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(day,scope))`,
	// Global limits are transactional across isolates; duplicates consume no event quota.
	`CREATE TRIGGER IF NOT EXISTS factory_event_paused BEFORE INSERT ON factory_events WHEN NOT EXISTS (SELECT 1 FROM factory_events WHERE app=NEW.app AND env=NEW.env AND event_id=NEW.event_id) AND EXISTS (SELECT 1 FROM factory_controls WHERE app=NEW.app AND env=NEW.env AND paused=1) BEGIN SELECT RAISE(ABORT,'factory_paused'); END`,
	`CREATE TRIGGER IF NOT EXISTS factory_event_guard BEFORE INSERT ON factory_events
	WHEN NOT EXISTS (SELECT 1 FROM factory_events WHERE app=NEW.app AND env=NEW.env AND event_id=NEW.event_id)
	BEGIN
		SELECT CASE WHEN COALESCE((SELECT n FROM factory_budget WHERE day=NEW.received_day AND scope='*'),0)>=100000
			OR COALESCE((SELECT n FROM factory_budget WHERE day=NEW.received_day AND scope=NEW.env||':'||NEW.app),0)>=20000
			THEN RAISE(ABORT,'factory_quota') END;
		SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM factory_apps WHERE app=NEW.app AND env=NEW.env)
			AND ((SELECT count(*) FROM factory_apps)>=1000 OR (SELECT count(*) FROM factory_apps WHERE created_day=NEW.received_day)>=100)
			THEN RAISE(ABORT,'factory_quota') END;
	END`,
	`CREATE TRIGGER IF NOT EXISTS factory_event_insert AFTER INSERT ON factory_events BEGIN
		INSERT OR IGNORE INTO factory_apps VALUES (NEW.app,NEW.env,NEW.received_day);
		INSERT OR IGNORE INTO factory_active VALUES (NEW.app,NEW.env,NEW.day,NEW.uid);
		INSERT INTO factory_installs VALUES (NEW.app,NEW.env,NEW.uid,NEW.day,NEW.day)
			ON CONFLICT(app,env,uid) DO UPDATE SET first_day=min(first_day,NEW.day),last_day=max(last_day,NEW.day)
			WHERE NEW.day<first_day OR NEW.day>last_day;
		INSERT INTO factory_budget VALUES (NEW.received_day,'*',1) ON CONFLICT(day,scope) DO UPDATE SET n=n+1;
		INSERT INTO factory_budget VALUES (NEW.received_day,NEW.env||':'||NEW.app,1) ON CONFLICT(day,scope) DO UPDATE SET n=n+1;
	END`,
];
const ready = new WeakMap<D1Database, Promise<unknown>>();
async function init(db: D1Database) {
	let p = ready.get(db);
	if (!p) {
		p = db.batch(schema.map(s => db.prepare(s)));
		ready.set(db,p);
		p.catch(() => ready.delete(db));
	}
	await p;
}
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0,10);
const record = (x: unknown): x is Record<string,unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const str = (x: unknown, re: RegExp) => typeof x === "string" && re.test(x) ? x : "";
const json = (value: unknown, status = 200, extra: Record<string,string> = {}) => new Response(JSON.stringify(value), {status, headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff",...extra}});
function bytes(s: string) {
	if (!/^[A-Za-z0-9_-]+$/.test(s) || s.length % 4 === 1) throw new Error("encoding");
	return Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(s.length/4)*4,"=")), c=>c.charCodeAt(0));
}
function keyBytes(s: string) {
	const b=bytes(s);
	if(b.length!==32) throw new Error("key length");
	return b;
}
export function aad(kid: string) { return encoder.encode("telemetry:v1:"+kid+":POST:/v1/ingest"); }
async function capped(req: Request) {
	if(Number(req.headers.get("content-length") || 0)>MAX_BODY) return null;
	const reader=req.body?.getReader();
	if(!reader) return null;
	const out=new Uint8Array(MAX_BODY);
	let size=0;
	for(;;){
		const {done,value}=await reader.read();
		if(done) break;
		if(size+value.length>MAX_BODY){await reader.cancel();return null;}
		out.set(value,size);size+=value.length;
	}
	return out.subarray(0,size);
}
async function decrypt(env: Bindings, outer: unknown): Promise<unknown> {
	if(!record(outer)||outer.v!==1||!str(outer.kid,kidPattern)||typeof outer.nonce!=="string"||typeof outer.ciphertext!=="string") throw new Error("envelope");
	const kid=outer.kid as string;
	const keys: unknown=JSON.parse(env.FACTORY_KEYS || "{}");
	if(!record(keys)||!Object.hasOwn(keys,kid)||typeof keys[kid]!=="string") throw new Error("kid");
	const nonce=bytes(outer.nonce), ciphertext=bytes(outer.ciphertext);
	if(nonce.length!==12||ciphertext.length<17||ciphertext.length>16384+16) throw new Error("length");
	const key=await crypto.subtle.importKey("raw",keyBytes(keys[kid]),"AES-GCM",false,["decrypt"]);
	const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:nonce,additionalData:aad(kid),tagLength:128},key,ciphertext);
	return JSON.parse(decoder.decode(plain));
}
const allowedProps = new Set(["feature","level","duration_seconds","duration_ms","error_code","currency","amount_minor","amount_micros","precision","source","placement","achievement","result","reason","step","dropped_count"]);
function props(x: unknown): Record<string,string|number|boolean> {
	if(!record(x)) return {};
	const out: Record<string,string|number|boolean>={};
	for(const [k,v] of Object.entries(x)){
		if(!allowedProps.has(k)||Object.keys(out).length>=8) continue;
		if(typeof v==="boolean"||(typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=1e12)) out[k]=v;
		else if(typeof v==="string"&&code.test(v)) out[k]=v;
	}
	return out;
}
const metaKeys=["build","sdk_version","arch","screen","performance_tier","distribution"] as const;
const distributions=new Set(["app_store","google_play","direct","microsoft_store","steam","testflight","other","unknown"]);
type Normal = {id:string; name:string; day:string; uid:string; session:string; props:string; version:string; os:string; device:string; locale:string};
async function ingest(req: Request, env: Bindings) {
	if(env.FACTORY_INGEST_DISABLED==="1")return json({error:"ingestion temporarily disabled"},503,{"retry-after":"3600"});
	if(!env.FACTORY_KEYS||!env.FACTORY_HASH_KEY||!env.FACTORY_ADMIN_TOKEN||env.FACTORY_ADMIN_TOKEN.length<32) return json({error:"factory not configured"},503);
	const limit=checkIp(req.headers.get("cf-connecting-ip") || "unknown");
	if(!limit.ok) return json({error:"rate limited"},429,{"retry-after":String(limit.retryAfter)});
	if(req.headers.get("content-encoding") && req.headers.get("content-encoding")!=="identity") return json({error:"unsupported encoding"},415);
	if(!(req.headers.get("content-type")||"").toLowerCase().includes("application/json")) return json({error:"JSON required"},415);
	const raw=await capped(req);
	if(!raw) return json({error:"body missing or too large"},413);
	let p: unknown;
	try { p=await decrypt(env,JSON.parse(decoder.decode(raw))); }
	catch {return json({error:"invalid encrypted envelope"},401);}
	if(!record(p)||!str(p.app,appId)||typeof p.environment!=="string"||!environments.has(p.environment)||typeof p.platform!=="string"||!platforms.has(p.platform)||!Array.isArray(p.events)||p.events.length<1||p.events.length>MAX_BATCH) return json({error:"invalid batch"},400);
	const app=p.app as string, environment=p.environment, platform=p.platform;
	const now=Date.now(), today=dayOf(now);
	let hashKey: CryptoKey;
	try {hashKey=await crypto.subtle.importKey("raw",keyBytes(env.FACTORY_HASH_KEY),{name:"HMAC",hash:"SHA-256"},false,["sign"]);}
	catch {return json({error:"factory not configured"},503);}
	const memo=new Map<string,Promise<string>>();
	function hash(kind: string,id: string) {
		const input=JSON.stringify([kind,app,environment,id]);
		let hit=memo.get(input);
		if(!hit){hit=crypto.subtle.sign("HMAC",hashKey,encoder.encode(input)).then(b=>Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join(""));memo.set(input,hit);}
		return hit;
	}
	const events: Normal[]=[];
	let rejected=0;
	for(const e of p.events){
		if(!record(e)||!str(e.id,uuid)||!str(e.install_id,uuid)||!str(e.name,code)||typeof e.occurred_at!=="number"||!Number.isSafeInteger(e.occurred_at)||e.occurred_at<now-7*DAY||e.occurred_at>now+300000){rejected++;continue;}
		// Minor clock skew across midnight is clamped to receipt day, never future activity.
		const eventMs=Math.min(e.occurred_at,now);
		const meta=record(e.metadata)?e.metadata:p;
		const clean=props(e.props);
		for(const field of metaKeys){
			const value=str(meta[field],code);
			if(value&&(field!=="distribution"||distributions.has(value)))clean["_"+field]=value;
		}
		if(e.occurred_at>now)clean._clock_adjusted=true;
		if(now-eventMs>DAY)clean._delayed=true;
		if((e.name==="purchase_completed"||e.name==="ad_impression")&&record(e.props)){
			const tx=str(e.props.transaction_id,/^[A-Za-z0-9._:-]{1,200}$/);
			if(tx)clean._transaction=await hash("revenue:"+e.name+":"+String(clean.source||"unknown"),tx);
		}
		const uid=await hash("install",e.install_id as string);
		events.push({id:e.id as string,name:e.name as string,day:dayOf(eventMs),uid,session:str(e.session_id,uuid)?await hash("session",e.session_id as string):"",props:JSON.stringify(clean),version:str(meta.version,code),os:str(meta.os,code),device:str(meta.device,code),locale:str(meta.locale,/^[a-zA-Z0-9-]{1,24}$/)});
	}
	if(!events.length)return json({error:"no valid events",rejected},400);
	const cf=req.cf as {country?:unknown}|undefined;
	const country=str(cf?.country,/^[A-Z]{2}$/);
	await init(env.DB);
	try{
		const results=await env.DB.batch(events.map(e=>env.DB.prepare("INSERT INTO factory_events(app,env,event_id,uid,day,received_day,name,platform,version,os,device,country,locale,session,props) SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM factory_deleted WHERE app=? AND env=? AND uid=? AND expires_day>=?) ON CONFLICT(app,env,event_id) DO NOTHING").bind(app,environment,e.id,e.uid,e.day,today,e.name,platform,e.version,e.os,e.device,country,e.locale,e.session,e.props,app,environment,e.uid,today)));
		const accepted=results.reduce((n,r)=>n+(r.meta.changes>0?1:0),0);
		return json({accepted,duplicates:events.length-accepted,...(rejected?{rejected}:{} )},202);
	}catch(e){
		if(String(e).includes("factory_paused")) return json({error:"app ingestion paused"},429,{"retry-after":"3600"});
		if(String(e).includes("factory_quota")) return json({error:"daily quota reached"},429,{"retry-after":String(Math.ceil((Date.parse(today+"T00:00:00Z")+DAY-now)/1000))});
		return json({error:"storage unavailable"},503);
	}
}
// Action-bound CSRF token; operator authentication is still required.
async function csrf(env:Bindings,app:string,environment:string,slot:number){
	const key=await crypto.subtle.importKey("raw",encoder.encode(env.FACTORY_ADMIN_TOKEN||""),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
	const sig=await crypto.subtle.sign("HMAC",key,encoder.encode(JSON.stringify(["app-settings",app,environment,slot])));
	return Array.from(new Uint8Array(sig),v=>v.toString(16).padStart(2,"0")).join("");
}
async function validCsrf(token:string,env:Bindings,app:string,environment:string){
	if(!/^[0-9a-f]{64}$/.test(token))return false;
	const slot=Math.floor(Date.now()/3600000);
	let ok=0;
	for(const t of [slot,slot-1]){
		const expected=await csrf(env,app,environment,t);
		let diff=0;
		for(let i=0;i<expected.length;i++)diff|=expected.charCodeAt(i)^token.charCodeAt(i);
		ok|=Number(diff===0);
	}
	return ok===1;
}
function keyIds(env:Bindings){
	try{
		const keys:unknown=JSON.parse(env.FACTORY_KEYS||"{}");
		return record(keys)?Object.keys(keys).filter(k=>kidPattern.test(k)).sort():[];
	}catch{return [];}
}
function download(rows:unknown[][],filename:string){
	return new Response(csvRows(rows),{headers:{"content-type":"text/csv; charset=utf-8","content-disposition":'attachment; filename="'+filename+'"',"cache-control":"no-store","x-content-type-options":"nosniff"}});
}
export async function factoryFetch(req:Request,env:Bindings):Promise<Response>{
	const url=new URL(req.url);
	if(req.method==="GET"){const asset=await pwaAsset(url.pathname);if(asset)return asset;}
	if(url.pathname==="/health"&&req.method==="GET")return json({status:env.FACTORY_KEYS&&env.FACTORY_HASH_KEY&&env.FACTORY_ADMIN_TOKEN?"configured":"unconfigured"});
	if(url.pathname==="/v1/ingest"){
		const cors={"access-control-allow-origin":"*","access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"content-type","access-control-max-age":"3600"};
		if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
		if(req.method==="POST"){
			const response=await ingest(req,env);
			for(const [k,v] of Object.entries(cors))response.headers.set(k,v);
			response.headers.set("access-control-expose-headers","retry-after");
			return response;
		}
		return json({error:"method not allowed"},405);
	}
	if(url.pathname==="/login"&&req.method==="GET")return loginPage();
	if(url.pathname==="/login"&&req.method==="POST"){
		if(req.headers.get("origin")!==url.origin)return json({error:"same-origin form required"},403);
		if(!allowLogin(req.headers.get("cf-connecting-ip")||"unknown"))return loginPage("Too many attempts. Try again later.",429);
		if(!(req.headers.get("content-type")||"").startsWith("application/x-www-form-urlencoded"))return json({error:"form required"},415);
		const raw=await capped(req);
		let form:URLSearchParams;
		try{if(!raw)throw Error();form=new URLSearchParams(decoder.decode(raw));}catch{return loginPage("Invalid request.",400);}
		if(!await checkPassword(env.FACTORY_ADMIN_TOKEN,form.get("password")||""))return loginPage("Invalid credentials.",401);
		return new Response(null,{status:303,headers:{location:"/","set-cookie":await createSession(env.FACTORY_ADMIN_TOKEN!),"cache-control":"no-store"}});
	}
	const access=await role(req,env);
	if(!access){
		if(req.method==="GET"&&["/","/app","/admin/operations"].includes(url.pathname)&&!req.headers.get("authorization")&&(req.headers.get("accept")||"").includes("text/html"))return loginPage();
		return json({error:"unauthorized"},401);
	}
	if(access==="reader"&&(req.method!=="GET"||!["/v1/apps","/v1/stats","/v1/export"].includes(url.pathname)))return json({error:"admin required"},403);
	if(url.pathname==="/logout"&&req.method==="POST"){
		if(req.headers.get("origin")!==url.origin)return json({error:"same-origin form required"},403);
		return new Response(null,{status:303,headers:{location:"/login","set-cookie":clearSession(),"cache-control":"no-store"}});
	}
	if(req.method==="POST"&&url.pathname==="/v1/delete-install"){
		// Never accept ambient browser Basic credentials for mutations.
		if(!(req.headers.get("authorization")||"").startsWith("Bearer "))return json({error:"bearer token required"},403);
		if(!(req.headers.get("content-type")||"").toLowerCase().includes("application/json"))return json({error:"JSON required"},415);
		if(!env.FACTORY_HASH_KEY)return json({error:"factory not configured"},503);
		const raw=await capped(req);
		let p:unknown;
		try{p=raw?JSON.parse(decoder.decode(raw)):null;}catch{return json({error:"invalid JSON"},400);}
		if(!record(p)||!str(p.app,appId)||typeof p.environment!=="string"||!environments.has(p.environment)||!str(p.install_id,uuid))return json({error:"invalid deletion request"},400);
		const key=await crypto.subtle.importKey("raw",keyBytes(env.FACTORY_HASH_KEY),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
		const b=await crypto.subtle.sign("HMAC",key,encoder.encode(JSON.stringify(["install",p.app,p.environment,p.install_id])));
		const uid=Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join("");
		await init(env.DB);
		await env.DB.batch([env.DB.prepare("INSERT INTO factory_deleted VALUES (?,?,?,?) ON CONFLICT(app,env,uid) DO UPDATE SET expires_day=excluded.expires_day").bind(p.app,p.environment,uid,dayOf(Date.now()+8*DAY)),...["factory_events","factory_active","factory_installs"].map(table=>env.DB.prepare(`DELETE FROM ${table} WHERE app=? AND env=? AND uid=?`).bind(p.app,p.environment,uid)),env.DB.prepare("INSERT INTO factory_audit(day,action,app,env) VALUES (?,?,?,?)").bind(dayOf(Date.now()),"delete_install",p.app,p.environment)]);
		return json({deleted:true});
	}
	if(req.method==="POST"&&url.pathname==="/admin/app"){
		if(req.headers.get("origin")!==url.origin)return json({error:"same-origin form required"},403);
		if(!(req.headers.get("content-type")||"").startsWith("application/x-www-form-urlencoded"))return json({error:"form required"},415);
		const raw=await capped(req);
		if(!raw)return json({error:"invalid form"},400);
		let form:URLSearchParams;
		try{form=new URLSearchParams(decoder.decode(raw));}catch{return json({error:"invalid form"},400);}
		const app=form.get("app")||"",environment=form.get("environment")||"",label=(form.get("label")||"").trim(),paused=form.get("paused")||"";
		if(!appId.test(app)||!environments.has(environment)||label.length>80||/[\u0000-\u001f\u007f]/.test(label)||!["receiving","paused"].includes(paused))return json({error:"invalid settings"},400);
		if(!await validCsrf(form.get("csrf")||"",env,app,environment))return json({error:"invalid or expired form token"},403);
		await init(env.DB);
		if(!await env.DB.prepare("SELECT app FROM factory_apps WHERE app=? AND env=?").bind(app,environment).first())return json({error:"app not found"},404);
		await env.DB.batch([env.DB.prepare("INSERT INTO factory_controls(app,env,label,paused) VALUES (?,?,?,?) ON CONFLICT(app,env) DO UPDATE SET label=excluded.label,paused=excluded.paused").bind(app,environment,label,Number(paused==="paused")),env.DB.prepare("INSERT INTO factory_audit(day,action,app,env) VALUES (?,?,?,?)").bind(dayOf(Date.now()),paused==="paused"?"pause_app":"save_app_settings",app,environment)]);
		return new Response(null,{status:303,headers:{location:"/app?"+new URLSearchParams({app,environment}).toString(),"cache-control":"no-store"}});
	}
	if(req.method!=="GET")return json({error:"not found"},404);
	await init(env.DB);
	const now=Date.now(),today=dayOf(now);
	const days=parseRange(url.searchParams.get("days"));
	const envFilter=url.searchParams.get("environment")||(url.pathname==="/v1/apps"?"all":"production");
	const q=(url.searchParams.get("q")||"").trim().slice(0,100);
	const exportScope=url.pathname==="/v1/export"?url.searchParams.get("scope"):null;
	if(url.pathname==="/"||url.pathname==="/v1/apps"||exportScope==="portfolio"||exportScope==="portfolio_daily"){
		if(envFilter!=="all"&&!environments.has(envFilter))return json({error:"invalid environment"},400);
		const data=await portfolio(env.DB,now,envFilter,q,days);
		if(exportScope==="portfolio")return download([["app","environment","label","paused","dau_today_partial","wau","mau","recent_7_closed_days","previous_7_closed_days","growth_fraction"],...data.apps.map(r=>[r.app,r.env,r.label,r.paused,r.dau,r.wau,r.mau,r.recent,r.previous,growth(r.recent,r.previous)])],"telemetry-portfolio.csv");
		if(exportScope==="portfolio_daily")return download([["day_utc","active_installations","accepted_events","partial"],...data.series.map(r=>[r.day,r.dau,r.events,r.day===today])],"telemetry-portfolio-daily.csv");
		if(url.pathname==="/v1/apps")return json(data);
		const sort=url.searchParams.get("sort")||"mau";
		return portfolioPage(data,["mau","dau","growth","name"].includes(sort)?sort:"mau");
	}
	if(url.pathname==="/admin/operations"||url.pathname==="/v1/operations"){
		const data=await operations(env.DB,now);
		const kids=keyIds(env);
		return url.pathname==="/v1/operations"?json({...data,key_ids:kids,ingestion_disabled:env.FACTORY_INGEST_DISABLED==="1"}):operationsPage(data,kids,env.FACTORY_INGEST_DISABLED==="1");
	}
	if(url.pathname==="/v1/stats"||url.pathname==="/app"||exportScope==="app"){
		const app=url.searchParams.get("app")||"",environment=url.searchParams.get("environment")||"production";
		if(!appId.test(app)||!environments.has(environment))return json({error:"invalid app"},400);
		const exists=await env.DB.prepare("SELECT app FROM factory_apps WHERE app=? AND env=?").bind(app,environment).first();
		if(!exists)return json({error:"app not found"},404);
		const data=await appStats(env.DB,app,environment,now,days);
		if(exportScope==="app")return download([["day_utc","active_installations","accepted_events","partial"],...data.series.map(r=>[r.day,r.dau,r.events,r.day===today])],"telemetry-app-daily.csv");
		if(url.pathname==="/v1/stats")return json(data);
		return appPage(data,await csrf(env,app,environment,Math.floor(now/3600000)));
	}
	return json({error:"not found"},404);
}
export async function pruneFactory(env:Bindings){
	await init(env.DB);
	const now=Date.now();
	for(const [table,column,days] of [["factory_events","received_day",90],["factory_active","day",120],["factory_installs","last_day",120],["factory_budget","day",2],["factory_deleted","expires_day",0],["factory_audit","day",90]] as const){
		for(let i=0;i<7;i++){
			const result=await env.DB.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column}<? LIMIT 15000)`).bind(dayOf(now-days*DAY)).run();
			if(result.meta.changes<15000)break;
		}
	}
}
