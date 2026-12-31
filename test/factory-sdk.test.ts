import {expect,test} from "bun:test";
import {Telemetry,type Storage} from "../sdk/typescript/index.ts";
import {app} from "../src/index.ts";
import {call,makeEnv} from "./fakes.ts";
import {resetGuard} from "../src/guard.ts";
test("reference client encrypted wire format interoperates with worker; opt-out persists",async()=>{
	resetGuard();
	const {env}=makeEnv();
	env.TELEMETRY_MODE="factory";
	const key=btoa(String.fromCharCode(...new Uint8Array(32).fill(7))).replace(/=+$/,"");
	env.FACTORY_KEYS=JSON.stringify({v1:key});
	env.FACTORY_HASH_KEY=key; // fixture only; production keys must differ
	env.FACTORY_ADMIN_TOKEN="test-token-not-for-production-01234567";
	const map=new Map<string,string>();
	const storage:Storage={get:k=>map.get(k)||null,set:(k,v)=>{map.set(k,v);},remove:k=>{map.delete(k);}};
	const opts={enabled:true,endpoint:"https://telemetry.test",key,app:"com.runlumi.test",platform:"web" as const,storage,fetch:(async(input:RequestInfo|URL,init?:RequestInit)=>call(app,env,new URL(String(input)).pathname,init)) as typeof fetch};
	const client=new Telemetry(opts);
	client.foreground();
	client.track("feature_used",{feature:"export"});
	await client.flush();
	await client.flush();
	const r=await call(app,env,"/v1/stats?app=com.runlumi.test",{headers:{authorization:"Bearer "+env.FACTORY_ADMIN_TOKEN}});
	const data=await r.json() as {totals:{dau:number}};
	expect(data.totals.dau).toBe(1);
	client.setEnabled(false);
	const restarted=new Telemetry(opts);
	restarted.track("should_not_send");
	await restarted.flush();
	expect(map.get("telemetry:v1:com.runlumi.test:production:queue")).toBeUndefined();
});

test("opt-out while encrypting prevents a stale batch from sending even after re-enable",async()=>{
	const map=new Map<string,string>();
	const storage:Storage={get:k=>map.get(k)||null,set:(k,v)=>{map.set(k,v);},remove:k=>{map.delete(k);}};
	let release!:()=>void;
	const gate=new Promise<void>(r=>{release=r;});
	const native=(globalThis as unknown as {crypto:Crypto}).crypto;
	const subtle=new Proxy(native.subtle,{get(target,p){
		if(p==="encrypt")return async (...args:Parameters<SubtleCrypto["encrypt"]>)=>{await gate;return target.encrypt(...args);};
		const value=Reflect.get(target,p);
		return typeof value==="function"?value.bind(target):value;
	}});
	const fakeCrypto={subtle,randomUUID:()=>native.randomUUID(),getRandomValues:native.getRandomValues.bind(native)} as unknown as Crypto;
	let sends=0;
	const client=new Telemetry({enabled:true,endpoint:"https://telemetry.test",key:"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",app:"com.runlumi.optout",platform:"web",storage,crypto:fakeCrypto,fetch:(async()=>{sends++;return new Response("{}",{status:202});}) as unknown as typeof fetch});
	const pending=client.flush();
	client.setEnabled(false);
	client.setEnabled(true);
	release();
	await pending;
	expect(sends).toBe(0);
	client.setEnabled(false);
});

test("re-enabling consent records first_open for the new install",()=>{
	const map=new Map<string,string>();
	const storage:Storage={get:k=>map.get(k)||null,set:(k,v)=>{map.set(k,v);},remove:k=>{map.delete(k);}};
	const client=new Telemetry({enabled:false,endpoint:"https://telemetry.test",key:"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",app:"com.runlumi.reenabled",platform:"web",storage});
	expect(client.installationIdForPrivacy()).toBeNull();
	client.setEnabled(true);
	client.setEnabled(true);
	const install=client.installationIdForPrivacy();
	if(install===null)throw new Error("re-enable did not create an install id");
	const queue=JSON.parse(map.get("telemetry:v1:com.runlumi.reenabled:production:queue")||"[]") as {name:string;install_id:string}[];
	expect(queue.map(event=>event.name)).toEqual(["first_open"]);
	expect(queue[0]?.install_id).toBe(install);
	client.setEnabled(false);
});

test("trackError sends one app_error per code and session, so an error loop cannot use up the daily quota",()=>{
	const map=new Map<string,string>();
	const storage:Storage={get:k=>map.get(k)||null,set:(k,v)=>{map.set(k,v);},remove:k=>{map.delete(k);}};
	const client=new Telemetry({enabled:true,endpoint:"https://telemetry.test",key:"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",app:"com.runlumi.errors",platform:"web",storage,fetch:(()=>new Promise<Response>(()=>{})) as unknown as typeof fetch});
	const sent=()=>(JSON.parse(map.get("telemetry:v1:com.runlumi.errors:production:queue")||"[]") as {name:string;props:Record<string,unknown>}[]).filter(e=>e.name==="app_error"||e.name==="feature_used");
	client.foreground();
	for(let i=0;i<50;i++)client.trackError("save_failed");
	client.trackError("load_failed");
	client.trackError("Could not open /Users/me/diary.txt"); // free text is never sent
	client.trackFeature("export");
	client.trackFeature("my secret note");
	expect(sent().map(e=>[e.name,e.props])).toEqual([["app_error",{error_code:"save_failed"}],["app_error",{error_code:"load_failed"}],["feature_used",{feature:"export"}]]);
	client.background();client.foreground();
	client.trackError("save_failed");
	expect(sent().length).toBe(4);
	client.setEnabled(false);
});

test("the client reports how many properties it dropped, never which ones",()=>{
	const map=new Map<string,string>();
	const storage:Storage={get:k=>map.get(k)||null,set:(k,v)=>{map.set(k,v);},remove:k=>{map.delete(k);}};
	const client=new Telemetry({enabled:true,endpoint:"https://telemetry.test",key:"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",app:"com.runlumi.refused",platform:"web",storage,fetch:(()=>new Promise<Response>(()=>{})) as unknown as typeof fetch});
	client.foreground();
	client.track("level_failed",{level:3,levl:3,reason:"free text here"});
	client.track("level_failed",{level:4,transaction_id:"T-1"}); // a rule of its own, not a mistake to count
	const queue=JSON.parse(map.get("telemetry:v1:com.runlumi.refused:production:queue")||"[]") as {name:string;props:unknown}[];
	expect(queue.filter(e=>e.name==="level_failed").map(e=>e.props)).toEqual([{level:3,refused_count:2},{level:4}]);
	client.setEnabled(false);
});
