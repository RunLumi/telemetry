// Factory mode is isolated from legacy public routes and AE rollups.
import type { Bindings } from "./types.ts";
import { checkIp } from "./guard.ts";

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
	`CREATE TABLE IF NOT EXISTS factory_budget (day TEXT NOT NULL, scope TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY(day,scope))`,
	// Global limits are transactional across isolates; duplicates consume no event quota.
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
const allowedProps = new Set(["feature","level","duration_seconds","error_code","currency","amount_minor","source","placement","achievement","result","reason","step"]);
function props(x: unknown): string {
	if(!record(x)) return "{}";
	const out: Record<string,string|number|boolean>={};
	for(const [k,v] of Object.entries(x)){
		if(!allowedProps.has(k)||Object.keys(out).length>=8) continue;
		if(typeof v==="boolean"||(typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=1e12)) out[k]=v;
		else if(typeof v==="string"&&code.test(v)) out[k]=v;
	}
	return JSON.stringify(out);
}
type Normal = {id:string; name:string; day:string; uid:string; session:string; props:string};
async function ingest(req: Request, env: Bindings) {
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
	for(const e of p.events){
		if(!record(e)||!str(e.id,uuid)||!str(e.install_id,uuid)||!str(e.name,code)||typeof e.occurred_at!=="number"||!Number.isSafeInteger(e.occurred_at)||e.occurred_at<now-7*DAY||e.occurred_at>now+300000||dayOf(e.occurred_at)>today) return json({error:"invalid or expired event"},400);
		events.push({id:e.id as string,name:e.name as string,day:dayOf(e.occurred_at),uid:await hash("install",e.install_id as string),session:str(e.session_id,uuid)?await hash("session",e.session_id as string):"",props:props(e.props)});
	}
	const cf=req.cf as {country?:unknown}|undefined;
	const country=str(cf?.country,/^[A-Z]{2}$/);
	await init(env.DB);
	try{
		const results=await env.DB.batch(events.map(e=>env.DB.prepare("INSERT INTO factory_events(app,env,event_id,uid,day,received_day,name,platform,version,os,device,country,locale,session,props) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(app,env,event_id) DO NOTHING").bind(app,environment,e.id,e.uid,e.day,today,e.name,platform,str(p.version,code),str(p.os,code),str(p.device,code),country,str(p.locale,/^[a-zA-Z0-9-]{1,24}$/),e.session,e.props)));
		const accepted=results.reduce((n,r)=>n+(r.meta.changes>0?1:0),0);
		return json({accepted,duplicates:events.length-accepted},202);
	}catch(e){
		if(String(e).includes("factory_quota")) return json({error:"daily quota reached"},429,{"retry-after":String(Math.ceil((Date.parse(today+"T00:00:00Z")+DAY-now)/1000))});
		return json({error:"storage unavailable"},503);
	}
}
async function authorized(req: Request, env: Bindings) {
	if(!env.FACTORY_ADMIN_TOKEN||env.FACTORY_ADMIN_TOKEN.length<32) return false;
	const header=req.headers.get("authorization")||"";
	let token="";
	if(header.startsWith("Bearer ")) token=header.slice(7);
	if(header.startsWith("Basic ")){
		try{const v=atob(header.slice(6));if(v.startsWith("telemetry:"))token=v.slice(10);}catch{}
	}
	const a=new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(token)));
	const b=new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(env.FACTORY_ADMIN_TOKEN)));
	let diff=0;for(let i=0;i<a.length;i++)diff|=a[i]^b[i];
	return diff===0;
}
async function portfolio(db:D1Database,today:string,from:string,week:string) {
	return (await db.prepare(`SELECT a.app,a.env,
		COUNT(DISTINCT CASE WHEN d.day=? THEN d.uid END) AS dau,
		COUNT(DISTINCT CASE WHEN d.day>=? THEN d.uid END) AS wau,
		COUNT(DISTINCT d.uid) AS mau
		FROM factory_apps a LEFT JOIN factory_active d ON a.app=d.app AND a.env=d.env AND d.day BETWEEN ? AND ?
		GROUP BY a.app,a.env ORDER BY mau DESC LIMIT 1000`).bind(today,week,from,today).all<{app:string;env:string;dau:number;wau:number;mau:number}>()).results;
}
async function stats(db:D1Database,app:string,env:string,now:number) {
	const today=dayOf(now), from=dayOf(now-29*DAY),week=dayOf(now-6*DAY),cohortFrom=dayOf(now-119*DAY);
	const totals=await db.prepare(`SELECT COUNT(DISTINCT CASE WHEN day=? THEN uid END) dau,COUNT(DISTINCT CASE WHEN day>=? THEN uid END) wau,COUNT(DISTINCT uid) mau FROM factory_active WHERE app=? AND env=? AND day BETWEEN ? AND ?`).bind(today,week,app,env,from,today).first();
	const series=(await db.prepare(`SELECT day,count(*) dau FROM factory_active WHERE app=? AND env=? AND day BETWEEN ? AND ? GROUP BY day ORDER BY day`).bind(app,env,from,today).all()).results;
	const newInstalls=await db.prepare("SELECT count(*) n FROM factory_installs WHERE app=? AND env=? AND first_day BETWEEN ? AND ?").bind(app,env,from,today).first();
	const retention=await Promise.all([1,7,30,90].map(async offset=>{
		const matured=dayOf(now-(offset+1)*DAY);
		const row=await db.prepare(`SELECT count(*) eligible, count(d.uid) returned FROM factory_installs i LEFT JOIN factory_active d ON d.app=i.app AND d.env=i.env AND d.uid=i.uid AND d.day=date(i.first_day,?)
		WHERE i.app=? AND i.env=? AND i.first_day BETWEEN ? AND ?`).bind("+"+offset+" days",app,env,cohortFrom,matured).first<{eligible:number;returned:number}>();
		return {day:offset,...row,rate:row?.eligible?row.returned/row.eligible:null};
	}));
	const dimensions:Record<string,unknown>={};
	for(const col of ["name","platform","version","os","device","country","locale"]){
		dimensions[col]=(await db.prepare(`SELECT ${col} value,count(*) events,count(DISTINCT uid) installs FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ? GROUP BY ${col} ORDER BY events DESC LIMIT 20`).bind(app,env,from,today).all()).results;
	}
	const revenue=(await db.prepare(`SELECT name,upper(json_extract(props,'$.currency')) currency,
		sum(json_extract(props,'$.amount_minor')) amount_minor,count(*) reports
		FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ?
		AND name IN ('purchase_completed','ad_impression') AND json_type(props,'$.amount_minor')='integer'
		AND json_extract(props,'$.amount_minor')>=0 AND length(json_extract(props,'$.currency'))=3
		GROUP BY name,currency ORDER BY name,currency LIMIT 100`).bind(app,env,from,today).all()).results;
	const sessions=await db.prepare("SELECT count(DISTINCT CASE WHEN session<>'' THEN session END) n FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ?").bind(app,env,from,today).first();
	return {app,environment:env,today,from,totals,series,new_installs:newInstalls,retention,dimensions,sessions,revenue_estimates:revenue,revenue_note:"Unverified client reports; separate currencies and revenue sources; event IDs only, not transaction reconciliation.",definition:"Exact distinct accepted installations, UTC, trailing 30 days. Today incomplete; late events may revise cohorts. New installations are first observed within retained history."};
}
const esc=(s:string)=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
function page(title:string,body:string){
	return new Response('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+'</title><style>body{font:16px system-ui;margin:2rem auto;padding:0 1rem;max-width:960px;color:#152231}table{border-collapse:collapse;width:100%}td,th{padding:.7rem;border-bottom:1px solid #d9e0e6;text-align:left}a{color:#1458a0}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><h1>'+esc(title)+'</h1>'+body+'</html>',{headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'","x-content-type-options":"nosniff","referrer-policy":"no-referrer"}});
}
export async function factoryFetch(req:Request,env:Bindings):Promise<Response>{
	const url=new URL(req.url);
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
	if(!await authorized(req,env))return json({error:"unauthorized"},401,{"www-authenticate":'Basic realm="Telemetry", charset="UTF-8"'});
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
		await env.DB.batch(["factory_events","factory_active","factory_installs"].map(table=>env.DB.prepare(`DELETE FROM ${table} WHERE app=? AND env=? AND uid=?`).bind(p.app,p.environment,uid)));
		return json({deleted:true});
	}
	if(req.method!=="GET")return json({error:"not found"},404);
	await init(env.DB);
	const now=Date.now(),today=dayOf(now);
	if(url.pathname==="/"||url.pathname==="/v1/apps"){
		const rows=await portfolio(env.DB,today,dayOf(now-29*DAY),dayOf(now-6*DAY));
		if(url.pathname!=="/")return json({today,apps:rows});
		return page("Telemetry · portfolio",'<p>Active installations · UTC · Today incomplete</p><table><thead><tr><th>App</th><th>Environment</th><th>DAU</th><th>WAU</th><th>MAU</th></tr></thead><tbody>'+rows.map(r=>'<tr><td><a href="/app?app='+encodeURIComponent(r.app)+'&amp;environment='+encodeURIComponent(r.env)+'">'+esc(r.app)+'</a></td><td>'+esc(r.env)+'</td><td>'+r.dau+'</td><td>'+r.wau+'</td><td>'+r.mau+'</td></tr>').join("")+'</tbody></table>');
	}
	if(url.pathname==="/v1/stats"||url.pathname==="/app"){
		const app=url.searchParams.get("app")||"",environment=url.searchParams.get("environment")||"production";
		if(!appId.test(app)||!environments.has(environment))return json({error:"invalid app"},400);
		const exists=await env.DB.prepare("SELECT app FROM factory_apps WHERE app=? AND env=?").bind(app,environment).first();
		if(!exists)return json({error:"app not found"},404);
		const data=await stats(env.DB,app,environment,now);
		if(url.pathname==="/v1/stats")return json(data);
		const table=(title:string,rows:Record<string,unknown>[])=>{
			if(!rows.length)return "<h2>"+esc(title)+"</h2><p>No data</p>";
			const columns=Object.keys(rows[0]);
			return "<h2>"+esc(title)+"</h2><table><thead><tr>"+columns.map(k=>"<th>"+esc(k)+"</th>").join("")+"</tr></thead><tbody>"+rows.map(r=>"<tr>"+columns.map(k=>"<td>"+esc(String(r[k]??"—"))+"</td>").join("")+"</tr>").join("")+"</tbody></table>";
		};
		return page(app,'<p><a href="/">Portfolio</a> · '+esc(environment)+'</p><p>'+esc(data.definition)+'</p>'+
			table("Active installations",[data.totals||{}])+table("Daily active installations",data.series)+
			table("Retention",data.retention.map(r=>({offset:r.day,eligible:r.eligible,returned:r.returned,rate:r.rate===null?"—":(100*r.rate).toFixed(1)+"%"})))+
			table("New installations (30 days)",[data.new_installs||{}])+table("Sessions (30 days)",[data.sessions||{}])+
			Object.entries(data.dimensions).map(([k,v])=>table(k,v as Record<string,unknown>[])).join("")+
			"<p>"+esc(data.revenue_note)+"</p>"+table("Revenue estimates",data.revenue_estimates));
	}
	return json({error:"not found"},404);
}
export async function pruneFactory(env:Bindings){
	await init(env.DB);
	const now=Date.now();
	for(const [table,column,days] of [["factory_events","received_day",90],["factory_active","day",120],["factory_installs","last_day",120],["factory_budget","day",2]] as const){
		for(let i=0;i<8;i++){
			const result=await env.DB.prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${column}<? LIMIT 15000)`).bind(dayOf(now-days*DAY)).run();
			if(result.meta.changes<15000)break;
		}
	}
}
