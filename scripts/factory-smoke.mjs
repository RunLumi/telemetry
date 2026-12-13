// Node 22+, no dependencies. Staging only; one synthetic event, no user data.
import {createCipheriv, randomBytes, randomUUID} from "node:crypto";
import assert from "node:assert/strict";
const endpoint=process.env.TELEMETRY_ENDPOINT;
const key=process.env.TELEMETRY_INGEST_KEY;
const admin=process.env.TELEMETRY_ADMIN_TOKEN;
const kid=process.env.TELEMETRY_KID||"v1";
if (!endpoint?.startsWith("https://")||!key||!admin||process.env.TELEMETRY_CONFIRM_STAGING!=="yes")
	throw new Error("Set HTTPS staging endpoint, ingestion key, admin token and TELEMETRY_CONFIRM_STAGING=yes");
const base=endpoint.replace(/\/$/,"");
const app="com.runlumi.telemetry.smoke";
const body={app,environment:"staging",platform:"other",version:"smoke",events:[{id:randomUUID(),install_id:randomUUID(),session_id:randomUUID(),name:"session_start",occurred_at:Date.now()}]};
function encrypt(){
	const nonce=randomBytes(12),raw=Buffer.from(key,"base64url");
	assert.equal(raw.length,32);
	const cipher=createCipheriv("aes-256-gcm",raw,nonce);
	cipher.setAAD(Buffer.from("telemetry:v1:"+kid+":POST:/v1/ingest"));
	const ciphertext=Buffer.concat([cipher.update(JSON.stringify(body),"utf8"),cipher.final(),cipher.getAuthTag()]);
	return JSON.stringify({v:1,kid,nonce:nonce.toString("base64url"),ciphertext:ciphertext.toString("base64url")});
}
const request=(path,init={})=>fetch(base+path,{...init,signal:AbortSignal.timeout(15000)});
assert.equal((await request("/v1/apps")).status,401);
const headers={"content-type":"application/json"};
for(const expected of [{accepted:1,duplicates:0},{accepted:0,duplicates:1}]){
	const res=await request("/v1/ingest",{method:"POST",headers,body:encrypt()});
	assert.equal(res.status,202);
	assert.deepEqual(await res.json(),expected);
}
const auth={authorization:"Bearer "+admin};
const stats=await request("/v1/stats?app="+app+"&environment=staging",{headers:auth});
assert.equal(stats.status,200);
assert.ok((await stats.json()).totals.dau>=1);
const del=await request("/v1/delete-install",{method:"POST",headers:{...headers,...auth},body:JSON.stringify({app,environment:"staging",install_id:body.events[0].install_id})});
assert.equal(del.status,200);
console.log("Factory staging smoke: encryption, dedupe, private reads, exact activity and deletion passed.");
