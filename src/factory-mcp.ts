// Stateless MCP server over Streamable HTTP at POST /mcp. Serves the per-request protocol (2026-07-28)
// and the older initialize handshake. It never starts a stream or a session.
import type { Bindings } from "./types.ts";
import { sameSecret } from "./factory-auth.ts";
import { capped, json, record } from "./factory-http.ts";
import { improvePrompt, instructions, prompts, runTool, ToolError, toolList, tools, validApp } from "./factory-mcp-tools.ts";
import { checkMcp } from "./guard.ts";
import { buildInfo } from "./util.ts";

export const MODERN_VERSION="2026-07-28";
const LEGACY=["2025-11-25","2025-06-18","2025-03-26"];
const SUPPORTED=[MODERN_VERSION,...LEGACY];
const VERSION_KEY="io.modelcontextprotocol/protocolVersion";
const capabilities={tools:{},prompts:{}};
type Id=string|number;
type Message={id?:Id;method:string;params:Record<string,unknown>};
class RpcError extends Error {
	constructor(readonly code:number,message:string,readonly status=200,readonly data?:unknown){super(message);}
}
const failure=(e:RpcError,id?:Id,status=e.status)=>json({jsonrpc:"2.0",...(id===undefined?{}:{id}),error:{code:e.code,message:e.message,...(e.data===undefined?{}:{data:e.data})}},status);

function parse(raw:Uint8Array):Message{
	let body:unknown;
	try{body=JSON.parse(new TextDecoder("utf-8",{fatal:true,ignoreBOM:false}).decode(raw));}catch{throw new RpcError(-32700,"Parse error",400);}
	if(!record(body)||body.jsonrpc!=="2.0"||typeof body.method!=="string")throw new RpcError(-32600,"Send one JSON-RPC request",400);
	const id=body.id;
	if(id!==undefined&&typeof id!=="string"&&typeof id!=="number")throw new RpcError(-32600,"Invalid id",400);
	if(body.params!==undefined&&!record(body.params))throw new RpcError(-32602,"params must be an object",400);
	return {id,method:body.method,params:body.params??{}};
}
function headerValue(value:string|null):string|null{
	const encoded=/^=\?base64\?(.*)\?=$/.exec(value??"");
	if(!encoded)return value;
	try{return new TextDecoder().decode(Uint8Array.from(atob(encoded[1]!),c=>c.charCodeAt(0)));}catch{return null;}
}
/** True for the per-request protocol. Throws when the version is unknown or a header disagrees with the body. */
function isModern(req:Request,message:Message):boolean{
	const meta=record(message.params._meta)?message.params._meta[VERSION_KEY]:undefined;
	const header=req.headers.get("mcp-protocol-version");
	const asked=meta??(message.method==="initialize"?undefined:header??undefined);
	if(asked!==undefined&&!SUPPORTED.includes(String(asked)))throw new RpcError(-32022,"Unsupported protocol version",400,{supported:SUPPORTED,requested:String(asked).slice(0,40)});
	if(asked!==MODERN_VERSION)return false;
	const mismatch=(name:string)=>new RpcError(-32020,"Header mismatch: "+name+" is missing or does not match the body",400);
	if(header!==meta)throw mismatch("MCP-Protocol-Version");
	if(req.headers.get("mcp-method")!==message.method)throw mismatch("Mcp-Method");
	if((message.method==="tools/call"||message.method==="prompts/get")&&headerValue(req.headers.get("mcp-name"))!==message.params.name)throw mismatch("Mcp-Name");
	return true;
}
async function callTool(params:Record<string,unknown>,database:()=>Promise<D1Database>){
	const tool=tools.find(t=>t.name===params.name);
	if(!tool)throw new RpcError(-32602,"Unknown tool");
	const text=(value:string)=>[{type:"text",text:value}];
	try{
		const data=await runTool(tool,await database(),params.arguments);
		return {content:text(JSON.stringify(data)),structuredContent:data,isError:false};
	}catch(e){
		if(e instanceof ToolError)return {content:text(e.message),isError:true};
		console.error("mcp tool failed",tool.name,e);
		return {content:text("The telemetry database did not answer. Try again later."),isError:true};
	}
}
function getPrompt(params:Record<string,unknown>){
	const app=record(params.arguments)?params.arguments.app:undefined;
	if(params.name!=="improve_app")throw new RpcError(-32602,"Unknown prompt");
	if(!validApp(app))throw new RpcError(-32602,"app must be an app id from list_apps");
	return {description:prompts[0]!.description,messages:[{role:"user",content:{type:"text",text:improvePrompt(app)}}]};
}
async function handle({method,params}:Message,modern:boolean,env:Bindings,database:()=>Promise<D1Database>):Promise<Record<string,unknown>>{
	const serverInfo={name:"runlumi-telemetry",title:"RunLumi Telemetry",version:buildInfo(env.VERSION).sha?.slice(0,7)||"dev"};
	// The lists change only with a deploy. Private, because they need a token.
	const cache=modern?{ttlMs:300000,cacheScope:"private"}:{};
	switch(method){
		case "tools/list":return {tools:toolList,...cache};
		case "tools/call":return callTool(params,database);
		case "prompts/list":return {prompts,...cache};
		case "prompts/get":return getPrompt(params);
	}
	if(modern&&method==="server/discover")return {supportedVersions:SUPPORTED,capabilities,instructions,_meta:{"io.modelcontextprotocol/serverInfo":serverInfo},...cache};
	if(!modern&&method==="ping")return {};
	if(!modern&&method==="initialize")return {protocolVersion:LEGACY.find(v=>v===params.protocolVersion)??LEGACY[0],capabilities,serverInfo,instructions};
	throw new RpcError(-32601,"Method not found",modern?404:200);
}
async function denied(req:Request,env:Bindings):Promise<Response|null>{
	const origin=req.headers.get("origin");
	if(origin!==null&&origin!==new URL(req.url).origin)return json({error:"origin not allowed"},403);
	const token=env.FACTORY_MCP_TOKEN;
	// The admin token can delete data, so it must never double as the token AI clients hold.
	if(!token||token.length<32||token===env.FACTORY_ADMIN_TOKEN)return json({error:"MCP is not configured"},503);
	const header=req.headers.get("authorization")||"";
	if(!header.startsWith("Bearer ")||!await sameSecret(header.slice(7),token))return json({error:"unauthorized"},401,{"www-authenticate":'Bearer realm="Telemetry MCP"'});
	const limit=checkMcp(req.headers.get("cf-connecting-ip")||"unknown");
	return limit.ok?null:json({error:"rate limited"},429,{"retry-after":String(limit.retryAfter)});
}
export async function mcpRoute(req:Request,env:Bindings,database:()=>Promise<D1Database>):Promise<Response>{
	const refused=await denied(req,env);
	if(refused)return refused;
	if(req.method!=="POST")return json({error:"method not allowed"},405,{allow:"POST"});
	if(!(req.headers.get("content-type")||"").toLowerCase().startsWith("application/json"))return json({error:"JSON required"},415);
	const raw=await capped(req);
	if(!raw)return json({error:"body missing or too large"},413);
	let id:Id|undefined;
	try{
		const message=parse(raw);
		id=message.id;
		if(id===undefined)return new Response(null,{status:202,headers:{"cache-control":"no-store"}});
		const modern=isModern(req,message);
		const result=await handle(message,modern,env,database);
		return json({jsonrpc:"2.0",id,result:modern?{resultType:"complete",...result}:result});
	}catch(e){
		if(e instanceof RpcError)return failure(e,id);
		console.error("mcp request failed",e);
		return failure(new RpcError(-32603,"Internal error",500),id);
	}
}
