// Likely bots on websites and automated test devices running native apps. Their rows live under a separate environment, so no query over real installations can count them.
export const BOT_SUFFIX=":bot";
/** Where likely-bot rows are stored. ":" is not allowed in a client environment, so no app can send or read it directly. */
export const botEnv=(env:string)=>env+BOT_SUFFIX;
export type BotReason="declared"|"network"|"test_device";
export type LikelyBots={installs:number;events:number;reasons:{reason:string;installs:number;events:number}[]};

// A crawler that names itself, or links to its own page as "+https://". CUBOT is a phone brand.
const DECLARED=/(?<!cu)bot\b|crawler|spider|webindexer|externalhit|headless|phantomjs|lighthouse|slurp|\+https?:/i;
// Networks that host servers, not people. Hosts that many VPN services use are left out, because people browse through them.
const CLOUD_ASNS:ReadonlySet<number>=new Set([
	16509,14618, // Amazon
	15169,396982, // Google
	8075, // Microsoft
	31898, // Oracle
	14061, // DigitalOcean
	24940,213230, // Hetzner
	16276, // OVH
	63949, // Akamai Linode
	45102,37963, // Alibaba
	132203,45090, // Tencent
	136907,55990, // Huawei Cloud
	396986,138699, // ByteDance
	32934, // Meta
]);
/** Why a request looks automated, or null. Reads the user agent and network, and keeps neither. */
export function botReason(headers:Headers,cf:Record<string,unknown>|undefined):BotReason|null{
	if((typeof cf?.verifiedBotCategory==="string"&&cf.verifiedBotCategory)||DECLARED.test(headers.get("user-agent")||""))return "declared";
	return typeof cf?.asn==="number"&&CLOUD_ASNS.has(cf.asn)?"network":null;
}
// Android builds seen on automated test devices, as the app reports them: API level, then build number.
// On 2026-12-31 these two builds were 339 of 519 installations across 86 unrelated apps, nearly all in the US.
// The owner matched both to the devices in Google Play's pre-launch report. docs/FACTORY.md says how to find new ones.
const TEST_BUILDS:ReadonlySet<string>=new Set(["30.2006701342","36.13894323"]);
/** Whether a native app runs on a known automated test device. The country is checked too, so the same build on a phone elsewhere still counts. */
export const testDevice=(platform:string,os:string,country:string):BotReason|null=>platform==="android"&&country==="US"&&TEST_BUILDS.has(os)?"test_device":null;
export async function likelyBots(db:D1Database,app:string,env:string,from:string,to:string):Promise<LikelyBots>{
	const reasons=(await db.prepare(`SELECT coalesce(json_extract(props,'$._bot'),'unknown') reason,count(DISTINCT uid) installs,count(*) events FROM factory_events
		WHERE app=? AND env=? AND day BETWEEN ? AND ? GROUP BY 1 ORDER BY installs DESC,reason`).bind(app,botEnv(env),from,to).all<{reason:string;installs:number;events:number}>()).results;
	const total=await db.prepare("SELECT count(DISTINCT uid) n FROM factory_active WHERE app=? AND env=? AND day BETWEEN ? AND ?").bind(app,botEnv(env),from,to).first<{n:number}>();
	return {installs:total?.n??0,events:reasons.reduce((n,r)=>n+r.events,0),reasons};
}
/** Likely-bot installations of every app in one environment. */
export async function botInstalls(db:D1Database,env:string,from:string,to:string):Promise<Map<string,number>>{
	const rows=(await db.prepare("SELECT app,count(DISTINCT uid) n FROM factory_active WHERE env=? AND day BETWEEN ? AND ? GROUP BY app").bind(botEnv(env),from,to).all<{app:string;n:number}>()).results;
	return new Map(rows.map(r=>[r.app,r.n]));
}
