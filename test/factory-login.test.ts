import { beforeEach, expect, setSystemTime, afterEach, test } from "bun:test";
import { app } from "../src/index.ts";
import { LOGIN_LIMIT, resetGuard } from "../src/guard.ts";
import { SESSION_COOKIE, SESSION_SECONDS } from "../src/factory-auth.ts";
import { call, makeEnv } from "./fakes.ts";

const admin="test-only-admin-token-32-characters-long";
const origin="https://telemetry.test";
const html={accept:"text/html,application/xhtml+xml"};
let f: ReturnType<typeof makeEnv>;
beforeEach(()=>{
	resetGuard();
	f=makeEnv();
	f.env.TELEMETRY_MODE="factory";
	f.env.FACTORY_ADMIN_TOKEN=admin;
});
afterEach(()=>{setSystemTime();});
const get=(path:string,headers:Record<string,string>={})=>call(app,f.env,path,{headers});
const login=(fields:Record<string,string>={},headers:Record<string,string>={},ip?:string)=>call(app,f.env,"/login",{
	method:"POST",ip,
	headers:{origin,"content-type":"application/x-www-form-urlencoded",...headers},
	body:new URLSearchParams({username:"telemetry",password:admin,...fields}).toString(),
});
const cookieOf=(r:Response)=>(r.headers.get("set-cookie")||"").split(";")[0]!;

test("a browser without a session goes to the login page, not to the native password prompt",async()=>{
	const r=await get("/app?app=com.runlumi.game&environment=production",html);
	expect(r.status).toBe(303);
	expect(r.headers.get("www-authenticate")).toBeNull();
	const to=new URL(r.headers.get("location")!,origin);
	expect(to.pathname).toBe("/login");
	expect(to.searchParams.get("next")).toBe("/app?app=com.runlumi.game&environment=production");
});

test("API clients still get 401 JSON with a Basic challenge",async()=>{
	for(const path of ["/","/v1/apps"]){
		const r=await get(path);
		expect(r.status).toBe(401);
		expect(r.headers.get("www-authenticate")).toContain("Basic");
	}
	expect((await get("/v1/apps",html)).status).toBe(401);
});

test("the login page is public, uncached, and touches no data",async()=>{
	const r=await get("/login",html);
	expect(r.status).toBe(200);
	expect(r.headers.get("cache-control")).toBe("no-store");
	expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
	const body=await r.text();
	expect(body).toContain('autocomplete="username"');
	expect(body).toContain('autocomplete="current-password"');
	expect(body).not.toContain(admin);
	expect(f.db.reads+f.db.writes).toBe(0);
});

test("valid credentials set a hardened cookie that opens the dashboard",async()=>{
	const r=await login({next:"/admin/operations"});
	expect(r.status).toBe(303);
	expect(r.headers.get("location")).toBe("/admin/operations");
	const set=r.headers.get("set-cookie")!;
	for(const flag of ["HttpOnly","Secure","SameSite=Lax","Path=/"])expect(set).toContain(flag);
	expect(set).toStartWith("__Host-");
	expect(set).not.toContain(admin);
	const cookie=cookieOf(r);
	for(const path of ["/","/admin/operations","/v1/apps"])expect((await get(path,{...html,cookie})).status).toBe(200);
	expect((await get("/login",{...html,cookie})).status).toBe(303);
});

test("wrong credentials get one generic message and no cookie",async()=>{
	for(const fields of <Record<string,string>[]>[{password:"wrong"},{username:"mallory"},{password:""}]){
		const r=await login(fields);
		expect(r.status).toBe(401);
		expect(r.headers.get("set-cookie")).toBeNull();
		expect(r.headers.get("www-authenticate")).toBeNull();
		const body=await r.text();
		expect(body).toContain('role="alert"');
		expect(body).toContain("Wrong username or password");
		expect(body).not.toContain("mallory");
	}
});

test("a forged, altered or expired session is refused, and rotating the admin token ends every session",async()=>{
	const cookie=cookieOf(await login());
	const [exp,sig]=cookie.slice(SESSION_COOKIE.length+1).split(".") as [string,string];
	const later=SESSION_COOKIE+"="+(Number(exp)+60)+"."+sig;
	for(const bad of [later,SESSION_COOKIE+"="+exp+"."+"0".repeat(64),SESSION_COOKIE+"=",SESSION_COOKIE+"=x.y"]){
		expect((await get("/v1/apps",{cookie:bad})).status).toBe(401);
	}
	setSystemTime(new Date(Date.now()+SESSION_SECONDS*1000+1000));
	expect((await get("/v1/apps",{cookie})).status).toBe(401);
	setSystemTime();
	f.env.FACTORY_ADMIN_TOKEN="another-admin-token-32-characters-long";
	expect((await get("/v1/apps",{cookie})).status).toBe(401);
});

test("next only leads to a dashboard page, so login is not an open redirect",async()=>{
	for(const next of ["https://evil.example/","//evil.example","/\\evil.example","/\t/evil.example","javascript:alert(1)","/login","/logout","/nope"]){
		expect((await login({next})).headers.get("location")).toBe("/");
	}
	const body=await (await get("/login?next="+encodeURIComponent('/app?app="><script>x</script>'),html)).text();
	expect(body).not.toContain("<script>x");
});

test("login and logout refuse cross-site posts",async()=>{
	for(const path of ["/login","/logout"]){
		const r=await call(app,f.env,path,{method:"POST",headers:{origin:"https://evil.example","content-type":"application/x-www-form-urlencoded"},body:"username=telemetry&password="+admin});
		expect(r.status).toBe(403);
		expect(r.headers.get("set-cookie")).toBeNull();
	}
});

test("a session cookie never authorizes the bearer-only deletion route",async()=>{
	const cookie=cookieOf(await login());
	const post=(headers:Record<string,string>)=>call(app,f.env,"/v1/delete-install",{method:"POST",headers:{"content-type":"application/json",cookie,...headers},body:"{}"});
	expect((await post({})).status).toBe(403);
	// A wrong bearer token must not fall back to the cookie.
	expect((await post({authorization:"Bearer wrong"})).status).toBe(401);
});

test("logout clears the cookie, and the dashboard offers it",async()=>{
	const cookie=cookieOf(await login());
	expect(await (await get("/",{...html,cookie})).text()).toContain('action="/logout"');
	const r=await call(app,f.env,"/logout",{method:"POST",headers:{origin,cookie}});
	expect(r.status).toBe(303);
	expect(r.headers.get("location")).toBe("/login");
	expect(r.headers.get("set-cookie")).toContain("Max-Age=0");
});

test("login attempts are limited per IP and do not use up the ingestion limit",async()=>{
	for(let i=0;i<LOGIN_LIMIT;i++)expect((await login({password:"wrong"})).status).toBe(401);
	const r=await login();
	expect(r.status).toBe(429);
	expect(Number(r.headers.get("retry-after"))).toBeGreaterThan(0);
	expect((await login({},{},"203.0.113.8")).status).toBe(303);
});

test("login fails closed when the admin token is missing or short",async()=>{
	for(const token of [undefined,"short"]){
		f.env.FACTORY_ADMIN_TOKEN=token;
		expect((await get("/login",html)).status).toBe(503);
		const r=await login({password:token??""});
		expect(r.status).toBe(503);
		expect(r.headers.get("set-cookie")).toBeNull();
	}
});

test("oversized or non-form login bodies are refused",async()=>{
	expect((await login({password:"x".repeat(40000)})).status).toBe(400);
	expect((await login({},{"content-type":"application/json"})).status).toBe(415);
});

test("a Basic password cached by the old browser prompt cannot block login or undo logout",async()=>{
	const cookie=cookieOf(await login());
	const stale={authorization:"Basic "+btoa("telemetry:old-token")};
	const valid={authorization:"Basic "+btoa("telemetry:"+admin)};
	// After a token rotation the browser still sends the old password with the new session.
	for(const path of ["/","/v1/apps"])expect((await get(path,{...html,...stale,cookie})).status).toBe(200);
	// After logout the browser still sends the valid password, but pages accept only the session.
	expect((await get("/",{...html,...valid})).headers.get("location")).toBe("/login");
	expect((await get("/login",{...html,...valid})).status).toBe(200);
	// Scripts keep Basic.
	for(const path of ["/","/v1/apps"])expect((await get(path,valid)).status).toBe(200);
});
