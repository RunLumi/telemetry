import { beforeEach, expect, test } from "bun:test";
import { app } from "../src/index.ts";
import { aad } from "../src/factory.ts";
import { resetGuard } from "../src/guard.ts";
import { call, makeEnv } from "./fakes.ts";

const b64=(b:Uint8Array)=>btoa(String.fromCharCode(...b)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const key=new Uint8Array(32).fill(7);
const admin="test-only-admin-token-32-characters-long";
const auth={authorization:"Bearer "+admin};
const install=crypto.randomUUID();
const day=86400000;
let f: ReturnType<typeof makeEnv>;
beforeEach(()=>{
	resetGuard();
	f=makeEnv();
	f.env.TELEMETRY_MODE="factory";
	f.env.FACTORY_KEYS=JSON.stringify({v1:b64(key)});
	f.env.FACTORY_HASH_KEY=b64(new Uint8Array(32).fill(9));
	f.env.FACTORY_ADMIN_TOKEN=admin;
});
const ev=(offset=0,id=crypto.randomUUID(),uid=install)=>({id,install_id:uid,name:"session_start",occurred_at:Date.now()-offset*day,session_id:crypto.randomUUID()});
const payload=(events: unknown[], id="com.runlumi.game")=>({app:id,environment:"production",platform:"ios",version:"1.0",device:"phone",events});
async function encrypted(p:unknown,kid="v1",raw=key){
	const nonce=crypto.getRandomValues(new Uint8Array(12));
	const k=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt"]);
	const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,additionalData:aad(kid)},k,new TextEncoder().encode(JSON.stringify(p)));
	return {v:1,kid,nonce:b64(nonce),ciphertext:b64(new Uint8Array(ciphertext))};
}
async function send(p:unknown){return call(app,f.env,"/v1/ingest",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(await encrypted(p))});}
async function read(path:string){return call(app,f.env,path,{headers:auth});}

test("private by default, no legacy routes or admin-token leakage",async()=>{
	for(const p of ["/","/api/projects","/api/foo/stats","/foo","/foo/install.md","/v1/apps"]){
		expect((await call(app,f.env,p)).status).toBe(401);
	}
	expect((await call(app,f.env,"/foo",{method:"POST",body:"{}"})).status).toBe(401);
	expect((await call(app,f.env,"/foo/v1/logs",{method:"POST",headers:auth,body:"{}"})).status).toBe(404);
	const response=await send(payload([ev()]));
	expect(response.status).toBe(202);
	expect(response.headers.get("x-telemetry-admin-token")).toBeNull();
	expect(await response.json()).toEqual({accepted:1,duplicates:0});
	expect((await read("/v1/apps")).status).toBe(200);
	expect(f.events.points).toHaveLength(0);
});
test("wrong key, invalid tag, invalid time and malformed app never create a project",async()=>{
	const envelope=await encrypted(payload([ev()]));
	envelope.ciphertext=b64(new Uint8Array(32));
	for(const body of [envelope,await encrypted(payload([ev()]),"v1",new Uint8Array(32)),await encrypted(payload([ev()]),"unknown")]){
		expect((await call(app,f.env,"/v1/ingest",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)})).status).toBe(401);
	}
	expect((await send(payload([ev(8)]))).status).toBe(400);
	expect((await send(payload([ev()],"bad/app"))).status).toBe(400);
	const r=await (await read("/v1/apps")).json() as {apps:unknown[]};
	expect(r.apps).toHaveLength(0);
});
test("dedupe across batches, exact rolling uniques and mature cohort return",async()=>{
	const a=ev(4),b=ev(0),c=ev(1,crypto.randomUUID(),crypto.randomUUID());
	const old=ev(3,crypto.randomUUID(),install);
	expect((await send(payload([a,b,c,old]))).status).toBe(202);
	expect(await (await send(payload([a,b]))).json()).toEqual({accepted:0,duplicates:2});
	const data=await (await read("/v1/stats?app=com.runlumi.game")).json() as {totals:{dau:number;wau:number;mau:number};new_installs:{n:number};retention:{day:number;eligible:number;returned:number}[]};
	expect(data.totals).toEqual({dau:1,wau:2,mau:2});
	expect(data.new_installs.n).toBe(2);
	expect(data.retention.find(r=>r.day===1)).toMatchObject({eligible:1,returned:1});
	const saved=f.db.sqlite.query("SELECT uid FROM factory_events").all() as {uid:string}[];
	expect(saved.every(x=>x.uid!==install&&x.uid.length===64)).toBe(true);
});
test("global quota transactional, replay does not consume quota",async()=>{
	const e=ev();
	expect((await send(payload([e]))).status).toBe(202);
	f.db.sqlite.run("UPDATE factory_budget SET n=100000 WHERE scope='*'");
	expect((await send(payload([e]))).status).toBe(202);
	expect((await send(payload([ev()]))).status).toBe(429);
	expect((f.db.sqlite.query("SELECT count(*) n FROM factory_events").get() as {n:number}).n).toBe(1);
});
test("browser preflight allowed only for ingestion",async()=>{
	const r=await call(app,f.env,"/v1/ingest",{method:"OPTIONS"});
	expect(r.status).toBe(204);
	expect(r.headers.get("access-control-allow-origin")).toBe("*");
	expect((await call(app,f.env,"/v1/apps",{method:"OPTIONS"})).headers.get("access-control-allow-origin")).toBeNull();
});

test("operator can delete a specific installation and all related activity",async()=>{
	expect((await send(payload([ev(),ev(0,crypto.randomUUID(),crypto.randomUUID())]))).status).toBe(202);
	const body=JSON.stringify({app:"com.runlumi.game",environment:"production",install_id:install});
	expect((await call(app,f.env,"/v1/delete-install",{method:"POST",body})).status).toBe(401);
	expect((await call(app,f.env,"/v1/delete-install",{method:"POST",headers:{...auth,"content-type":"application/json"},body})).status).toBe(200);
	const result=await (await read("/v1/stats?app=com.runlumi.game")).json() as {totals:{dau:number}};
	expect(result.totals.dau).toBe(1);
});

test("dashboard forms opt out of browser form restore, so a select always shows the filter in use",async()=>{
	// Browsers restore the last chosen <option> on reload. The portfolio then said "all" while it showed production only,
	// and the app settings form could show a stale paused state that a save would write back.
	expect((await send(payload([ev()]))).status).toBe(202);
	for(const path of ["/","/app?app=com.runlumi.game&environment=production"]){
		const res=await read(path);
		expect(res.status).toBe(200);
		const forms=(await res.text()).match(/<form\b[^>]*>/g)||[];
		expect(forms.length).toBeGreaterThan(0);
		for(const form of forms) expect(form).toContain('autocomplete="off"');
	}
});

test("dashboard footer shows the deployed git hash and build time, so a screenshot tells which build it is",async()=>{
	f.env.VERSION={id:"v1",tag:"0123456789abcdef0123456789abcdef01234567",timestamp:"2026-12-19T16:40:00.000Z"};
	for(const path of ["/","/admin/operations"]){
		const html=await (await read(path)).text();
		expect(html).toContain('<footer class="build">');
		expect(html).toContain("0123456");
		expect(html).toContain("2026-12-19 16:40 UTC");
		expect(html).toContain('src="/pwa/client.js?v=0123456"');
	}
	// A deploy without a commit tag must not link to a commit that does not exist.
	for(const tag of ["","hotfix"]){
		f.env.VERSION={id:"v2",tag,timestamp:"2026-12-19T16:40:00.000Z"};
		expect(await (await read("/")).text()).toContain("Build unknown");
	}
	f.env.VERSION=undefined;
	expect(await (await read("/")).text()).toContain("Build unknown");
});

test("dashboard script makes each select show the filter in use and apply on change",async()=>{
	const {PWA_CLIENT}=await import("../src/factory-pwa.ts");
	const handlers:Record<string,(e:{persisted:boolean})=>void>={};
	const resets:string[]=[];const submits:string[]=[];
	const form=(name:string)=>({reset:()=>resets.push(name),requestSubmit:()=>submits.push(name)});
	const filters=form("filters"),settings=form("settings");
	let change=()=>{};
	const select={form:filters,addEventListener:(type:string,fn:()=>void)=>{if(type==="change")change=fn;}};
	const doc={forms:[filters,settings],getElementById:()=>null,querySelectorAll:(q:string)=>q==="form.toolbar select"?[select]:[]};
	const win={addEventListener:(type:string,fn:(e:{persisted:boolean})=>void)=>{handlers[type]=fn;}};
	new Function("window","document","navigator","location",PWA_CLIENT)(win,doc,{},{reload:()=>{}});
	// Browsers may restore an old option after load; pageshow puts every form back to the server's values.
	handlers.pageshow!({persisted:false});
	expect(resets).toEqual(["filters","settings"]);
	// Picking an option applies it, so the dropdown never shows a filter the page is not using.
	change();
	expect(submits).toEqual(["filters"]);
});

test("regions, countries and languages group installations exactly, per app and across the portfolio",async()=>{
	// Four installs. Two are in the US with different English locales: one language, one country, one region.
	const from=async(country:string,locale:string,id=crypto.randomUUID())=>{
		const body={...payload([ev(0,crypto.randomUUID(),id)]),locale};
		const res=await call(app,f.env,"/v1/ingest",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(await encrypted(body)),country});
		expect(res.status).toBe(202);
	};
	await from("VN","vi-VN");await from("US","en-US");await from("US","en-GB");await from("DE","de-DE");
	await from("US","en-US",install);await from("US","en-US",install); // same install again: still one installation
	const value=(rows:{value:string;installs:number}[],name:string)=>rows.find(r=>r.value===name)?.installs;
	const portfolio=await (await read("/v1/apps")).json() as {dimensions:Record<string,{value:string;installs:number}[]>};
	const stats=await (await read("/v1/stats?app=com.runlumi.game&environment=production")).json() as {dimensions:Record<string,{value:string;installs:number}[]>};
	for(const dims of [portfolio.dimensions,stats.dimensions]){
		expect(value(dims.region,"North America")).toBe(3);
		expect(value(dims.region,"Asia")).toBe(1);
		expect(value(dims.region,"Europe")).toBe(1);
		expect(value(dims.country,"US")).toBe(3);
		expect(value(dims.language,"en")).toBe(3);
		expect(value(dims.language,"vi")).toBe(1);
		expect(value(dims.language,"de")).toBe(1);
	}
	for(const path of ["/","/app?app=com.runlumi.game&environment=production"]){
		const html=await (await read(path)).text();
		for(const text of ["Regions","Countries","Languages","North America","United States","Vietnam","English","German"])expect(html).toContain(text);
	}
});
