// Small HTTP helpers shared by the factory routes.
export const MAX_BODY = 32768;
export const json = (value: unknown, status = 200, extra: Record<string,string> = {}) => new Response(JSON.stringify(value), {status, headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff",...extra}});
/** Reads the body, or returns null when it is missing or larger than MAX_BODY. */
export async function capped(req: Request) {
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
