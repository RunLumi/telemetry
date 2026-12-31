import { beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { app } from "../src/index.ts";
import { aad } from "../src/factory.ts";
import { botReason, testDevice } from "../src/factory-bots.ts";
import { resetGuard } from "../src/guard.ts";
import { call, makeEnv } from "./fakes.ts";

type Json=Record<string,any>;
const b64=(b:Uint8Array)=>btoa(String.fromCharCode(...b)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const key=new Uint8Array(32).fill(7);
const admin="test-only-admin-token-32-characters-long",reader="test-only-reader-token-32-characters-xx";
const auth={authorization:"Bearer "+admin};
const SITE="com.runlumi.site";
const DAY=86400000;
const CHROME="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";
const META=CHROME+" (compatible; meta-webindexer/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler))";
const AWS=16509,HOME_ISP=7552;
let f: ReturnType<typeof makeEnv>;
beforeEach(()=>{
	resetGuard();
	f=makeEnv();
	Object.assign(f.env,{TELEMETRY_MODE:"factory",FACTORY_KEYS:JSON.stringify({v1:b64(key)}),FACTORY_HASH_KEY:b64(new Uint8Array(32).fill(9)),FACTORY_ADMIN_TOKEN:admin,FACTORY_MCP_TOKEN:reader});
});
type Visit={ua?:string;asn?:number;platform?:string;environment?:string;install?:string;name?:string;cf?:Json;os?:string;more?:Json[]};
async function visit({ua=CHROME,asn=HOME_ISP,platform="web",environment="production",install=crypto.randomUUID(),name="session_start",cf={},os,more=[]}:Visit={}){
	const nonce=crypto.getRandomValues(new Uint8Array(12));
	const k=await crypto.subtle.importKey("raw",key,"AES-GCM",false,["encrypt"]);
	const body={app:SITE,environment,platform,version:"1.0",os,events:[{id:crypto.randomUUID(),install_id:install,session_id:crypto.randomUUID(),name,occurred_at:Date.now()},...more.map(x=>({id:crypto.randomUUID(),install_id:install,session_id:crypto.randomUUID(),name,occurred_at:Date.now(),...x}))]};
	const ciphertext=await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce,additionalData:aad("v1")},k,new TextEncoder().encode(JSON.stringify(body)));
	return call(app,f.env,"/v1/ingest",{method:"POST",cf:{asn,...cf},headers:{"content-type":"application/json","user-agent":ua},body:JSON.stringify({v:1,kid:"v1",nonce:b64(nonce),ciphertext:b64(new Uint8Array(ciphertext))})});
}
const read=async(path:string)=>await (await call(app,f.env,path,{headers:auth})).json() as Json;
async function tool(name:string,args:Json={}){
	const r=await call(app,f.env,"/mcp",{method:"POST",headers:{authorization:"Bearer "+reader,"content-type":"application/json",accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name,arguments:args}})});
	return ((await r.json()) as Json).result.structuredContent as Json;
}

test("crawlers that name themselves and cloud networks count as likely bots, ordinary browsers do not",()=>{
	const at=(ua:string,asn=HOME_ISP,extra:Json={})=>botReason(new Headers({"user-agent":ua}),{asn,...extra});
	for(const ua of [META,"Mozilla/5.0 (Macintosh) Version/17.4 Safari/605.1.15 (Applebot/0.1; +http://www.apple.com/go/applebot)","Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)","Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36","facebookexternalhit/1.1","Mozilla/5.0 (compatible; Baiduspider-render/2.0)"])expect(at(ua)).toBe("declared");
	expect(at(CHROME,HOME_ISP,{verifiedBotCategory:"Page Preview"})).toBe("declared");
	expect(at(CHROME,AWS)).toBe("network");
	// Real phones and in-app browsers. CUBOT is a phone brand.
	for(const ua of [CHROME,"","Mozilla/5.0 (Linux; Android 13; CUBOT P80) Chrome/130.0.0.0 Mobile Safari/537.36","Mozilla/5.0 (Linux; Android 14; SM-A065F) Chrome/160.0.8195.60 Mobile Safari/537.36 Zalo android/261202911 ZaloTheme/light ZaloLanguage/vi","Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) FxiOS/162.1.1 Mobile/15E148 Safari/604.1"])expect(at(ua)).toBeNull();
	expect(botReason(new Headers(),undefined)).toBeNull();
});

test("likely bots stay out of every number and are counted apart",async()=>{
	await visit();
	expect((await visit({ua:META})).status).toBe(202);
	await visit({ua:META});
	await visit({asn:AWS});
	const stats=await read("/v1/stats?app="+SITE);
	expect(stats.totals).toEqual({dau:1,wau:1,mau:1});
	expect(stats.new_installs.n).toBe(1);
	expect(stats.quality.accepted).toBe(1);
	expect(stats.dimensions.country[0].installs).toBe(1);
	expect(stats.likely_bots).toEqual({installs:3,events:3,reasons:[{reason:"declared",installs:2,events:2},{reason:"network",installs:1,events:1}]});
	// "All environments" must not bring them back.
	for(const env of ["all","production"]){
		const all=await read("/v1/apps?environment="+env);
		expect(all.apps).toHaveLength(1);
		expect(all.totals.mau).toBe(1);
		expect(all.series.at(-1)).toMatchObject({dau:1,events:1});
		expect(all.dimensions.platform[0].installs).toBe(1);
	}
	expect((await read("/v1/operations")).apps.n).toBe(1);
	expect(await (await call(app,f.env,"/app?app="+SITE,{headers:auth})).text()).toContain("Likely bots");
});

test("only production web traffic is judged by network and browser: native apps and CI test traffic often run in clouds",async()=>{
	await visit({platform:"android",asn:AWS});
	await visit({environment:"staging",asn:AWS,ua:META});
	expect((await read("/v1/stats?app="+SITE)).totals.mau).toBe(1);
	expect((await read("/v1/stats?environment=staging&app="+SITE)).totals.mau).toBe(1);
});

const LAB={platform:"android",os:"30.2006701342",cf:{country:"US"}};

test("a test device needs the exact build, Android and the US, so real phones keep counting",()=>{
	for(const os of ["30.2006701342","36.13894323"])expect(testDevice("android",os,"US")).toBe("test_device");
	expect(testDevice("android","30.2006701342","VN")).toBeNull();
	expect(testDevice("android","30.2006701342","")).toBeNull();
	expect(testDevice("ios","30.2006701342","US")).toBeNull();
	// The same Android versions on other builds are real phones.
	for(const os of ["30","30.1725938230840","36.1785122419","36.138943230",""])expect(testDevice("android",os,"US")).toBeNull();
});

test("automated test devices stay out of an app's numbers and are counted apart",async()=>{
	await visit({...LAB,os:"37.A356BXXUCEZJ2"});
	for(let i=0;i<30;i++)expect((await visit(LAB)).status).toBe(202);
	const stats=await read("/v1/stats?app="+SITE);
	expect(stats.totals.mau).toBe(1);
	expect(stats.new_installs.n).toBe(1);
	expect(stats.dimensions.os).toHaveLength(1);
	expect(stats.likely_bots).toEqual({installs:30,events:30,reasons:[{reason:"test_device",installs:30,events:30}]});
	expect((await tool("list_apps")).apps).toMatchObject([{app:SITE,mau:1,likely_bots:30}]);
});

test("test devices in staging are kept, because that is where tests belong",async()=>{
	await visit({...LAB,environment:"staging"});
	expect((await read("/v1/stats?environment=staging&app="+SITE)).totals.mau).toBe(1);
});

test("each event is judged by its own OS, because queued events can carry their own metadata",async()=>{
	const person=crypto.randomUUID();
	const r=await visit({...LAB,more:[{install_id:person,metadata:{os:"37.A356BXXUCEZJ2"}}]});
	expect(await r.json()).toMatchObject({accepted:2});
	const stats=await read("/v1/stats?app="+SITE);
	expect(stats.totals.mau).toBe(1);
	expect(stats.likely_bots.installs).toBe(1);
});

test("a paused app also refuses its test devices",async()=>{
	await visit(LAB);
	f.db.sqlite.run("INSERT INTO factory_controls VALUES (?,'production','',1)",[SITE]);
	expect((await visit(LAB)).status).toBe(429);
	expect(f.db.sqlite.query("SELECT count(*) n FROM factory_events").get()).toEqual({n:1});
});

test("the user agent and network are never stored, only the reason",async()=>{
	await visit({ua:META,asn:AWS});
	const rows=JSON.stringify(f.db.sqlite.query("SELECT * FROM factory_events").all());
	expect(rows).toContain('_bot');
	for(const secret of ["meta-webindexer","Chrome","16509"])expect(rows).not.toContain(secret);
});

test("pausing an app and deleting an installation also cover its likely-bot rows",async()=>{
	const install=crypto.randomUUID();
	await visit({install});
	await visit({install,asn:AWS});
	const count=()=>(f.db.sqlite.query("SELECT (SELECT count(*) FROM factory_events)+(SELECT count(*) FROM factory_active)+(SELECT count(*) FROM factory_installs) n").get() as {n:number}).n;
	expect(count()).toBe(6);
	expect((await call(app,f.env,"/v1/delete-install",{method:"POST",headers:{...auth,"content-type":"application/json"},body:JSON.stringify({app:SITE,environment:"production",install_id:install})})).status).toBe(200);
	expect(count()).toBe(0);
	await visit({install,asn:AWS});
	expect(count()).toBe(0);
	f.db.sqlite.run("INSERT INTO factory_controls VALUES (?,'production','',1)",[SITE]);
	// The same answer as for a person: a 202 would make the app drop events of someone behind a cloud VPN.
	const paused=await visit({asn:AWS});
	expect(paused.status).toBe(429);
	expect(paused.headers.get("retry-after")).toBe("3600");
	expect(count()).toBe(0);
});

test("a site that only bots visit is still listed, so it can be seen and paused",async()=>{
	for(let i=0;i<30;i++)await visit({ua:META});
	expect((await read("/v1/apps")).apps).toMatchObject([{app:SITE,mau:0}]);
	expect((await read("/v1/stats?app="+SITE)).likely_bots.installs).toBe(30);
	const result=await tool("find_opportunities");
	expect(result.findings).toMatchObject([{kind:"bot_traffic",affected_installs:30}]);
	expect(result.too_small).toEqual([]);
	// Bots must not hide that real ingestion stopped.
	expect((await read("/v1/operations")).latest).toBeNull();
});

test("AI clients see the bot count, and bots cause no usage or retention finding",async()=>{
	await visit();
	for(let i=0;i<30;i++)await visit({ua:META});
	expect((await tool("app_overview",{app:SITE})).likely_bots.installs).toBe(30);
	expect((await tool("list_apps")).apps).toMatchObject([{app:SITE,mau:1,likely_bots:30}]);
	const found=(await tool("find_opportunities")).findings as Json[];
	expect(found.filter(x=>x.kind!=="tracking_gap")).toMatchObject([{kind:"bot_traffic",priority:"low",affected_installs:30,evidence:{likely_bots:30,active_installs:1}}]);
});

test("the one-off cleanup moves only past large-screen visits that did nothing, and can be undone",async()=>{
	await read("/v1/apps");
	const add=(uid:string,o:{name?:string;ago?:number;screen?:string;country?:string;platform?:string;app?:string}={})=>{
		const day=new Date(Date.now()-(o.ago??3)*DAY).toISOString().slice(0,10);
		f.db.sqlite.run("INSERT INTO factory_events(app,env,event_id,uid,day,received_day,name,platform,version,os,device,country,locale,session,props) VALUES (?,'production',?,?,?,?,?,?,'1','','',?,'en','',?)",[o.app??SITE,crypto.randomUUID(),uid,day,day,o.name??"session_start",o.platform??"web",o.country??"US",JSON.stringify({_screen:o.screen??"large"})]);
	};
	add("bot",{name:"first_open"});add("bot");
	add("reader");add("reader",{name:"feature_used"});
	add("returning");add("returning",{ago:1});
	add("phone",{screen:"compact"});
	add("vietnam",{country:"VN"});
	add("native",{platform:"macos"});
	add("other",{app:"com.runlumi.other"});
	add("after-deploy",{ago:0}); // Already judged on arrival, so the guess must not touch it.
	const script=(name:string)=>readFileSync("scripts/"+name,"utf8").replaceAll("io.github.streamentry.kinhtangpali.web",SITE).replaceAll("2026-12-30",new Date().toISOString().slice(0,10));
	const dump=()=>["factory_installs","factory_active"].map(t=>f.db.sqlite.query(`SELECT * FROM ${t} ORDER BY app,env,uid,${t==="factory_active"?"day":"first_day"}`).all());
	const before=dump(),sql=script("separate-past-bots.sql"),undo=script("undo-separate-past-bots.sql");
	for(let run=0;run<2;run++){
		f.db.sqlite.exec(sql);
		for(const table of ["factory_events","factory_active","factory_installs"]){
			expect(f.db.sqlite.query(`SELECT DISTINCT uid FROM ${table} WHERE env='production:bot'`).all()).toEqual([{uid:"bot"}]);
			expect((f.db.sqlite.query(`SELECT count(DISTINCT uid) n FROM ${table} WHERE env='production'`).get() as {n:number}).n).toBe(7);
		}
	}
	expect((await read("/v1/stats?app="+SITE)).likely_bots).toMatchObject({installs:1,events:2,reasons:[{reason:"past_guess"}]});
	f.db.sqlite.exec(undo);
	expect(dump()).toEqual(before);
	expect(f.db.sqlite.query("SELECT count(*) n FROM factory_events WHERE env<>'production' OR json_extract(props,'$._bot') IS NOT NULL").get()).toEqual({n:0});
	// A moved visitor who came back has rows on both sides. Undo merges them.
	f.db.sqlite.exec(sql);
	add("bot",{ago:1});
	f.db.sqlite.exec(undo);
	const iso=(ago:number)=>new Date(Date.now()-ago*DAY).toISOString().slice(0,10);
	expect(f.db.sqlite.query("SELECT env,first_day,last_day FROM factory_installs WHERE uid='bot'").all()).toEqual([{env:"production",first_day:iso(3),last_day:iso(1)}]);
	expect(f.db.sqlite.query("SELECT count(*) n FROM factory_active WHERE uid='bot'").get()).toEqual({n:2});
});

test("the test-device cleanup moves only installations that are nothing but a test device, in every app, and can be undone",async()=>{
	await read("/v1/apps");
	const OTHER="com.runlumi.other",[OLD,NEW]=["30.2006701342","36.13894323"];
	const iso=(ago:number)=>new Date(Date.now()-ago*DAY).toISOString().slice(0,10);
	const add=(uid:string,o:{os?:string;ago?:number;country?:string;platform?:string;app?:string;env?:string;props?:Json}={})=>
		f.db.sqlite.run("INSERT INTO factory_events(app,env,event_id,uid,day,received_day,name,platform,version,os,device,country,locale,session,props) VALUES (?,?,?,?,?,?,'session_start',?,'1',?,'',?,'en','',?)",[o.app??SITE,o.env??"production",crypto.randomUUID(),uid,iso(o.ago??3),iso(o.ago??3),o.platform??"android",o.os??OLD,o.country??"US",JSON.stringify(o.props??{_build:"1"})]);
	add("lab");add("lab",{ago:2});
	add("lab-other-app",{app:OTHER,os:NEW});
	add("returned",{ago:4});add("returned",{ago:1,env:"production:bot",props:{_bot:"test_device"}}); // Recognized on arrival since the deploy.
	add("crawler",{platform:"web",env:"production:bot",props:{_bot:"declared"}});
	add("abroad",{country:"VN"});add("unknown-country",{country:""});
	add("real-phone",{os:"37.A356BXXUCEZJ2"});
	add("updated-phone");add("updated-phone",{os:"37.1",ago:1});
	add("traveller");add("traveller",{country:"FR",ago:1});
	add("ios",{platform:"ios"});
	add("staging",{env:"staging"});
	f.db.sqlite.run("UPDATE factory_apps SET created_day=? WHERE env='production'",[iso(9)]);
	const script=(name:string)=>readFileSync("scripts/"+name,"utf8");
	const sql=script("separate-past-test-devices.sql"),undo=script("undo-separate-past-test-devices.sql");
	// The script and the check on arrival must agree on the builds.
	const listed=new Set(sql.match(/'\d+\.\d+'/g)!.map(x=>x.slice(1,-1)));
	expect([...listed].sort()).toEqual([OLD,NEW]);
	for(const os of listed)expect(testDevice("android",os,"US")).toBe("test_device");
	const dump=()=>["factory_installs","factory_active","factory_events"].map(t=>f.db.sqlite.query(`SELECT * FROM ${t} ORDER BY 1,2,3,4`).all());
	const uids=(table:string,env:string)=>(f.db.sqlite.query(`SELECT DISTINCT uid FROM ${table} WHERE env=? ORDER BY uid`).all(env) as {uid:string}[]).map(r=>r.uid);
	const before=dump();
	const preview=sql.split("\n").filter(l=>l.startsWith("--   ")).map(l=>l.slice(5)).join("\n");
	expect(f.db.sqlite.query(preview).get()).toEqual({installs:3,apps:2});
	for(let run=0;run<2;run++){
		f.db.sqlite.exec(sql);
		for(const table of ["factory_events","factory_active","factory_installs"]){
			expect(uids(table,"production:bot")).toEqual(["crawler","lab","lab-other-app","returned"]);
			expect(uids(table,"production")).toEqual(["abroad","ios","real-phone","traveller","unknown-country","updated-phone"]);
			expect(uids(table,"staging")).toEqual(["staging"]);
		}
		expect(f.db.sqlite.query("SELECT first_day,last_day FROM factory_installs WHERE uid='returned'").all()).toEqual([{first_day:iso(4),last_day:iso(1)}]);
	}
	expect(f.db.sqlite.query(preview).get()).toEqual({installs:0,apps:0});
	expect((await read("/v1/stats?app="+OTHER)).likely_bots).toMatchObject({installs:1,reasons:[{reason:"past_test_device"}]});
	expect(f.db.sqlite.query("SELECT created_day FROM factory_apps WHERE app=? AND env='production:bot'").get(OTHER)).toEqual({created_day:iso(9)});
	f.db.sqlite.exec(undo);
	expect(dump().slice(1)).toEqual(before.slice(1));
	expect(uids("factory_installs","production")).toEqual(["abroad","ios","lab","lab-other-app","real-phone","returned","traveller","unknown-country","updated-phone"]);
	expect(uids("factory_installs","production:bot")).toEqual(["crawler","returned"]);
});
