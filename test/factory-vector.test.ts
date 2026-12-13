import { expect,test } from "bun:test";
import { aad } from "../src/factory.ts";
const v={"key":"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8","nonce":"ICEiIyQlJicoKSor","kid":"vector","aad":"telemetry:v1:vector:POST:/v1/ingest","plaintext":"{\"app\":\"com.runlumi.vector\",\"environment\":\"production\",\"platform\":\"ios\",\"events\":[]}","ciphertext":"qRjHABy6ICx5Ey_gs22alaUkhbLx5QCaA4ROPmvvMH8c_Ipq40BbrjbHTOIqZnu9gV6F4fQeAUO-Dh5pKt14sPoc72L55Me6qQ-fQtUpSkPvzG55KhYQEUQl77Zk7-_RDnqI-A"};
const dec=(s:string)=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(s.length/4)*4,"=")),c=>c.charCodeAt(0));
test("AES-GCM matches independently generated Node/OpenSSL fixture",async()=>{
	const key=await crypto.subtle.importKey("raw",dec(v.key),"AES-GCM",false,["encrypt","decrypt"]);
	const params={name:"AES-GCM",iv:dec(v.nonce),additionalData:aad(v.kid),tagLength:128};
	const clear=new TextEncoder().encode(v.plaintext);
	const sealed=await crypto.subtle.encrypt(params,key,clear);
	expect(Array.from(new Uint8Array(sealed))).toEqual(Array.from(dec(v.ciphertext)));
	expect(new TextDecoder().decode(await crypto.subtle.decrypt(params,key,dec(v.ciphertext)))).toBe(v.plaintext);
});
