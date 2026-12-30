// Private, aggregate-only factory reporting. All dates use UTC.
import {languageSql,regionSql} from "./factory-geo.ts";
import {BOT_SUFFIX,likelyBots} from "./factory-bots.ts";
export const DAY = 86400000;
export const dayOf = (ms:number) => new Date(ms).toISOString().slice(0,10);
export type Range = 7|30|90;
export const parseRange=(value:string|null):Range=>value==="7"?7:value==="90"?90:30;
export type PortfolioRow={app:string;env:string;label:string;paused:number;dau:number;wau:number;mau:number;recent:number;previous:number;last_day:string|null};
export type Point={day:string;dau:number;events:number};
type Cohort={day:string;installs:number;d1:number;d7:number;d30:number;d90:number};
export type Breakdown={value:string;events:number;installs:number};
export type Revenue={name:string;currency:string;unit:string;precision:string;amount:number;reports:number};
export type Retention={day:number;eligible:number;returned:number;rate:number|null};
export function fillDays(now:number,days:Range,rows:Point[]):Point[]{
	const map=new Map(rows.map(r=>[r.day,r]));
	return Array.from({length:days},(_,i)=>{const day=dayOf(now-(days-1-i)*DAY);return map.get(day)||{day,dau:0,events:0};});
}
export function growth(recent:number,previous:number):number|null{return previous>0?(recent-previous)/previous:null;}
export function retentionSummary(rows:Cohort[],today:string):Retention[]{
	return ([1,7,30,90] as const).map(offset=>{
		const eligible=rows.filter(r=>dayOf(Date.parse(r.day+"T00:00:00Z")+offset*DAY)<today);
		const n=eligible.reduce((a,r)=>a+r.installs,0);
		const returned=eligible.reduce((a,r)=>a+r[("d"+offset) as "d1"|"d7"|"d30"|"d90"],0);
		return {day:offset,eligible:n,returned,rate:n?returned/n:null};
	});
}
const APP_FILTER="a.env NOT LIKE '%"+BOT_SUFFIX+"' AND (?='all' OR a.env=?) AND (?='' OR instr(lower(a.app||' '||coalesce(c.label,'')),?)>0)";
const filterArgs=(env:string,q:string)=>[env,env,q.toLowerCase(),q.toLowerCase()];
/** Activity of every app and environment that matches the filter. */
export async function appRows(db:D1Database,now:number,env:string,q:string):Promise<PortfolioRow[]>{
	const today=dayOf(now),week=dayOf(now-6*DAY),month=dayOf(now-29*DAY);
	const previous=dayOf(now-14*DAY),recent=dayOf(now-7*DAY),yesterday=dayOf(now-DAY);
	return (await db.prepare(`SELECT a.app,a.env,coalesce(c.label,'') label,coalesce(c.paused,0) paused,
		count(DISTINCT CASE WHEN d.day=? THEN d.uid END) dau,
		count(DISTINCT CASE WHEN d.day>=? THEN d.uid END) wau,
		count(DISTINCT d.uid) mau,
		count(DISTINCT CASE WHEN d.day BETWEEN ? AND ? THEN d.uid END) recent,
		count(DISTINCT CASE WHEN d.day>=? AND d.day<? THEN d.uid END) previous,
		max(d.day) last_day
		FROM factory_apps a LEFT JOIN factory_controls c ON c.app=a.app AND c.env=a.env
		LEFT JOIN factory_active d ON d.app=a.app AND d.env=a.env AND d.day BETWEEN ? AND ?
		WHERE ${APP_FILTER} GROUP BY a.app,a.env ORDER BY mau DESC,a.app,a.env LIMIT 1000`).bind(today,week,recent,yesterday,previous,recent,month,today,...filterArgs(env,q)).all<PortfolioRow>()).results;
}
export async function portfolio(db:D1Database,now:number,env:string,q:string,days:Range){
	const today=dayOf(now),from=dayOf(now-(days-1)*DAY);
	const filter=APP_FILTER;
	const args=filterArgs(env,q);
	const rows=await appRows(db,now,env,q);
	const active=(await db.prepare(`SELECT d.day,count(*) dau FROM factory_active d JOIN factory_apps a ON d.app=a.app AND d.env=a.env
		LEFT JOIN factory_controls c ON c.app=a.app AND c.env=a.env WHERE d.day BETWEEN ? AND ? AND ${filter} GROUP BY d.day`).bind(from,today,...args).all<{day:string;dau:number}>()).results;
	const events=(await db.prepare(`SELECT d.day,count(*) events FROM factory_events d JOIN factory_apps a ON d.app=a.app AND d.env=a.env
		LEFT JOIN factory_controls c ON c.app=a.app AND c.env=a.env WHERE d.day BETWEEN ? AND ? AND ${filter} GROUP BY d.day`).bind(from,today,...args).all<{day:string;events:number}>()).results;
	const em=new Map(events.map(r=>[r.day,r.events]));
	const am=new Map(active.map(r=>[r.day,r.dau]));
	const series=fillDays(now,days,[...new Set([...am.keys(),...em.keys()])].map(day=>({day,dau:am.get(day)||0,events:em.get(day)||0})));
	// Installations across the filtered apps, counted once per app and environment. Region and language are derived from country and locale.
	const dimensions:Record<string,Breakdown[]>={};
	for(const [key,expr] of [["platform","e.platform"],["region",regionSql("e.country")],["country","e.country"],["language",languageSql("e.locale")],["device","e.device"]] as const){
		dimensions[key]=(await db.prepare(`SELECT ${expr} value,count(*) events,count(DISTINCT e.app||'|'||e.env||'|'||e.uid) installs FROM factory_events e JOIN factory_apps a ON e.app=a.app AND e.env=a.env
			LEFT JOIN factory_controls c ON c.app=a.app AND c.env=a.env WHERE e.day BETWEEN ? AND ? AND ${filter} GROUP BY value ORDER BY installs DESC,events DESC,value LIMIT 20`).bind(from,today,...args).all<Breakdown>()).results;
	}
	const totals=rows.reduce((a,r)=>({dau:a.dau+r.dau,wau:a.wau+r.wau,mau:a.mau+r.mau,recent:a.recent+r.recent,previous:a.previous+r.previous}),{dau:0,wau:0,mau:0,recent:0,previous:0});
	return {today,from,days,environment:env,query:q,apps:rows,series,totals,dimensions};
}
export async function appStats(db:D1Database,app:string,env:string,now:number,days:Range){
	const today=dayOf(now),from=dayOf(now-(days-1)*DAY),month=dayOf(now-29*DAY),week=dayOf(now-6*DAY),cohortFrom=dayOf(now-119*DAY);
	const totals=await db.prepare(`SELECT COUNT(DISTINCT CASE WHEN day=? THEN uid END) dau,COUNT(DISTINCT CASE WHEN day>=? THEN uid END) wau,COUNT(DISTINCT uid) mau FROM factory_active WHERE app=? AND env=? AND day BETWEEN ? AND ?`).bind(today,week,app,env,month,today).first<{dau:number;wau:number;mau:number}>();
	const active=(await db.prepare("SELECT day,count(*) dau FROM factory_active WHERE app=? AND env=? AND day BETWEEN ? AND ? GROUP BY day").bind(app,env,from,today).all<{day:string;dau:number}>()).results;
	const events=(await db.prepare("SELECT day,count(*) events FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ? GROUP BY day").bind(app,env,from,today).all<{day:string;events:number}>()).results;
	const em=new Map(events.map(r=>[r.day,r.events]));
	const am=new Map(active.map(r=>[r.day,r.dau]));
	const series=fillDays(now,days,[...new Set([...am.keys(),...em.keys()])].map(day=>({day,dau:am.get(day)||0,events:em.get(day)||0})));
	const newInstalls=await db.prepare("SELECT count(*) n FROM factory_installs WHERE app=? AND env=? AND first_day BETWEEN ? AND ?").bind(app,env,from,today).first<{n:number}>();
	const cohorts=(await db.prepare(`SELECT i.first_day day,count(*) installs,count(a1.uid) d1,count(a7.uid) d7,count(a30.uid) d30,count(a90.uid) d90 FROM factory_installs i
		LEFT JOIN factory_active a1 ON a1.app=i.app AND a1.env=i.env AND a1.uid=i.uid AND a1.day=date(i.first_day,'+1 days')
		LEFT JOIN factory_active a7 ON a7.app=i.app AND a7.env=i.env AND a7.uid=i.uid AND a7.day=date(i.first_day,'+7 days')
		LEFT JOIN factory_active a30 ON a30.app=i.app AND a30.env=i.env AND a30.uid=i.uid AND a30.day=date(i.first_day,'+30 days')
		LEFT JOIN factory_active a90 ON a90.app=i.app AND a90.env=i.env AND a90.uid=i.uid AND a90.day=date(i.first_day,'+90 days')
		WHERE i.app=? AND i.env=? AND i.first_day BETWEEN ? AND ? GROUP BY i.first_day ORDER BY i.first_day DESC`).bind(app,env,cohortFrom,today).all<Cohort>()).results;
	const retention=retentionSummary(cohorts,today);
	const dimensions:Record<string,Breakdown[]>={};
	const columns:[string,string][]=[["name","name"],["platform","platform"],["region",regionSql("country")],["country","country"],["language",languageSql("locale")],["locale","locale"],["version","version"],["os","os"],["device","device"]];
	for(const [key,expr] of columns){
		dimensions[key]=(await db.prepare(`SELECT ${expr} value,count(*) events,count(DISTINCT uid) installs FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ? GROUP BY value ORDER BY events DESC,value LIMIT 20`).bind(app,env,from,today).all<Breakdown>()).results;
	}
	const features=(await db.prepare(`SELECT json_extract(props,'$.feature') value,count(*) events,count(DISTINCT uid) installs FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ? AND name='feature_used' AND json_type(props,'$.feature')='text' GROUP BY value ORDER BY installs DESC,value LIMIT 20`).bind(app,env,from,today).all<Breakdown>()).results;
	const stages=(await db.prepare(`SELECT name value,count(*) events,count(DISTINCT uid) installs FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ? AND name IN ('first_open','onboarding_started','onboarding_completed','tutorial_completed','game_started','game_completed','paywall_viewed','purchase_completed','subscription_started','rewarded_ad_completed') GROUP BY name ORDER BY installs DESC,value`).bind(app,env,from,today).all<Breakdown>()).results;
	// Prefer micro-units per major currency unit; do not mix legacy minor units or currencies.
	// Dedupe provider transaction identifiers (HMAC) across the retained event window.
	const revenue=(await db.prepare(`WITH candidates AS (
		SELECT name,upper(json_extract(props,'$.currency')) currency,
		CASE WHEN json_type(props,'$.amount_micros')='integer' THEN 'micros' ELSE 'minor' END unit,
		CASE WHEN json_type(props,'$.amount_micros')='integer' THEN json_extract(props,'$.amount_micros') ELSE json_extract(props,'$.amount_minor') END amount,
		coalesce(json_extract(props,'$.precision'),'unknown') precision,day,
		row_number() OVER (PARTITION BY name,coalesce(json_extract(props,'$._transaction'),event_id) ORDER BY day,event_id) rank
		FROM factory_events WHERE app=? AND env=? AND name IN ('purchase_completed','ad_impression')
		AND (json_type(props,'$.amount_micros')='integer' OR json_type(props,'$.amount_minor')='integer'))
		SELECT name,currency,unit,precision,sum(amount) amount,count(*) reports FROM candidates WHERE rank=1 AND amount>=0 AND currency GLOB '[A-Z][A-Z][A-Z]' AND day BETWEEN ? AND ? GROUP BY name,currency,unit,precision ORDER BY name,currency,unit,precision LIMIT 100`).bind(app,env,from,today).all<Revenue>()).results;
	const quality=await db.prepare(`SELECT count(*) accepted,
		coalesce(sum(CASE WHEN received_day>day THEN 1 ELSE 0 END),0) delayed_day,
		coalesce(sum(CASE WHEN json_extract(props,'$._clock_adjusted')=1 THEN 1 ELSE 0 END),0) clock_adjusted,
		coalesce(sum(CASE WHEN name='telemetry_queue_loss' AND json_type(props,'$.dropped_count')='integer' THEN max(0,json_extract(props,'$.dropped_count')) ELSE 0 END),0) reported_queue_loss,
		coalesce(sum(json_extract(props,'$._refused')),0) refused_properties,
		max(received_day) latest_receive_day FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ?`).bind(app,env,from,today).first<{accepted:number;delayed_day:number;clock_adjusted:number;reported_queue_loss:number;refused_properties:number;latest_receive_day:string|null}>();
	for(const field of ["build","sdk_version","arch","screen","performance_tier","distribution"]){
		dimensions[field]=(await db.prepare(`SELECT json_extract(props,'$._${field}') value,count(*) events,count(DISTINCT uid) installs FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ? AND json_type(props,'$._${field}')='text' GROUP BY value ORDER BY events DESC,value LIMIT 20`).bind(app,env,from,today).all<Breakdown>()).results;
	}
	const sessions=await db.prepare("SELECT count(DISTINCT CASE WHEN session<>'' THEN session END) n FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ?").bind(app,env,from,today).first<{n:number}>();
	const control=await db.prepare("SELECT label,paused FROM factory_controls WHERE app=? AND env=?").bind(app,env).first<{label:string;paused:number}>();
	const rangeActive=await db.prepare("SELECT count(DISTINCT uid) n FROM factory_active WHERE app=? AND env=? AND day BETWEEN ? AND ?").bind(app,env,from,today).first<{n:number}>();
	const bots=await likelyBots(db,app,env,from,today);
	return {app,environment:env,label:control?.label||"",paused:!!control?.paused,today,from,days,totals:totals||{dau:0,wau:0,mau:0},series,new_installs:newInstalls||{n:0},retention,cohorts,dimensions,features,stages,sessions:sessions||{n:0},range_active:rangeActive?.n||0,revenue_estimates:revenue,quality,likely_bots:bots,revenue_note:"Unverified client reports; micro-units and legacy minor units are separate. Transaction-ID dedupe within retained events only; reconcile with store and ad-network reports.",definition:"Exact accepted installation counts; UTC. Today incomplete. First observed within retained history; late arrivals can revise counts. Retention uses mature cohorts in the last 120 days."};
}
export type Portfolio=Awaited<ReturnType<typeof portfolio>>;
export type AppStats=Awaited<ReturnType<typeof appStats>>;
export async function operations(db:D1Database,now:number){
	const today=dayOf(now);
	const budget=(await db.prepare("SELECT scope,n FROM factory_budget WHERE day=? ORDER BY n DESC LIMIT 25").bind(today).all<{scope:string;n:number}>()).results;
	const apps=await db.prepare("SELECT count(*) n,coalesce(sum(created_day=?),0) new_today FROM factory_apps WHERE env NOT LIKE '%"+BOT_SUFFIX+"'").bind(today).first<{n:number;new_today:number}>();
	const paused=await db.prepare("SELECT count(*) n FROM factory_controls WHERE paused=1").first<{n:number}>();
	const recent=await db.prepare("SELECT received_day latest FROM factory_events WHERE env NOT LIKE '%"+BOT_SUFFIX+"' ORDER BY received_day DESC LIMIT 1").first<{latest:string|null}>();
	return {today,budget,apps:apps||{n:0,new_today:0},paused:paused?.n||0,latest:recent?.latest||null};
}
export type Operations=Awaited<ReturnType<typeof operations>>;
export function csvCell(value:unknown):string{
	let s=String(value??"");
	if(typeof value==="string"&&/^[\s]*[=+\-@]|^[\t\r\n]/.test(s))s="'"+s;
	return '"'+s.replace(/"/g,'""')+'"';
}
export function csvRows(rows:unknown[][]){return rows.map(row=>row.map(csvCell).join(",")).join("\r\n")+"\r\n";}
