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
