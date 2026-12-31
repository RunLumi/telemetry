// Aggregate, read-only answers to "what should we improve?". Used by the MCP server. All dates use UTC.
import { appRows, DAY, dayOf, growth, type PortfolioRow, type Range } from "./factory-queries.ts";
import { botInstalls } from "./factory-bots.ts";
import { languageSql, regionSql } from "./factory-geo.ts";

/** Fewer installations than this say too little to judge an app. */
export const MIN_SAMPLE=30;
export const THRESHOLDS={
	min_sample:MIN_SAMPLE,
	usage_change:.2, // last 7 closed days against the 7 before
	error_install_rate:.05,
	funnel_completion:.5,
	retention_against_other_apps:.7,
	queue_loss_rate:.05,
	silent_days:3,
	bot_share:.5,
} as const;
const WINDOW=30;
const PROPS=["feature","level","step","result","reason","source","placement","achievement","error_code"] as const;
const META=["build","sdk_version","arch","screen","performance_tier","distribution"] as const;
// SQL text comes from these constants only, never from a request.
const DIMENSIONS:Record<string,string>={
	event:"name",platform:"platform",version:"version",os:"os",device:"device",country:"country",region:regionSql("country"),locale:"locale",language:languageSql("locale"),
	...Object.fromEntries(META.map(k=>[k,`json_extract(props,'$._${k}')`])),
	...Object.fromEntries(PROPS.map(k=>[k,`json_extract(props,'$.${k}')`])),
};
export const dimensionNames=Object.keys(DIMENSIONS);
const rate=(part:number,whole:number)=>whole?Math.round(part/whole*1000)/1000:null;
const windowOf=(now:number,days:number)=>[dayOf(now-(days-1)*DAY),dayOf(now)] as const;

export async function breakdown(db:D1Database,app:string,env:string,now:number,days:Range,dimension:string,event?:string){
	const [from,to]=windowOf(now,days);
	const expr=DIMENSIONS[dimension];
	if(!expr)throw new Error("unknown dimension");
	const rows=(await db.prepare(`SELECT CAST(${expr} AS TEXT) value,count(*) events,count(DISTINCT uid) installs FROM factory_events
		WHERE app=? AND env=? AND day BETWEEN ? AND ? AND (?='' OR name=?) AND ${expr} IS NOT NULL GROUP BY 1 ORDER BY installs DESC,events DESC,value LIMIT 50`).bind(app,env,from,to,event??"",event??"").all<{value:string;events:number;installs:number}>()).results;
	return {app,environment:env,from,to,dimension,event:event??null,rows:rows.map(r=>({...r,value:r.value||"unknown"}))};
}
/** Median foreground seconds per session, by version. Sessions over a day count as a day. */
async function sessionMedians(db:D1Database,app:string,env:string,from:string,to:string,group:"version"|"''"){
	return (await db.prepare(`WITH d AS (SELECT ${group} g,min(max(json_extract(props,'$.duration_seconds'),0),86400) s FROM factory_events
		WHERE app=? AND env=? AND day BETWEEN ? AND ? AND name='session_end' AND json_type(props,'$.duration_seconds') IN ('integer','real')),
		r AS (SELECT g,s,row_number() OVER (PARTITION BY g ORDER BY s) i,count(*) OVER (PARTITION BY g) n FROM d)
		SELECT g,avg(s) median,max(n) n FROM r WHERE i IN ((n+1)/2,(n+2)/2) GROUP BY g`).bind(app,env,from,to).all<{g:string;median:number;n:number}>()).results;
}
export async function sessionLength(db:D1Database,app:string,env:string,now:number,days:Range){
	const [row]=await sessionMedians(db,app,env,...windowOf(now,days),"''");
	return {ended:row?.n??0,median_seconds:row?.median??null};
}
export async function versions(db:D1Database,app:string,env:string,now:number,days:Range){
	const [from,to]=windowOf(now,days);
	type Row={version:string;installs:number;sessions:number;events:number;errors:number;error_installs:number;first_day:string;last_day:string};
	// The most used versions, and always the newest: a fresh release has few installations.
	const rows=(await db.prepare(`WITH v AS (SELECT version,count(DISTINCT uid) installs,count(DISTINCT CASE WHEN session<>'' THEN session END) sessions,count(*) events,
		sum(name='app_error') errors,count(DISTINCT CASE WHEN name='app_error' THEN uid END) error_installs,min(day) first_day,max(day) last_day
		FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ? GROUP BY version),
		r AS (SELECT *,row_number() OVER (ORDER BY installs DESC,version) used,row_number() OVER (ORDER BY first_day DESC,installs DESC,version) recent FROM v)
		SELECT version,installs,sessions,events,errors,error_installs,first_day,last_day FROM r WHERE used<=20 OR recent<=5 ORDER BY installs DESC,version`).bind(app,env,from,to).all<Row>()).results;
	const medians=new Map((await sessionMedians(db,app,env,from,to,"version")).map(r=>[r.g,r.median]));
	return {app,environment:env,from,to,versions:rows.map(r=>({...r,version:r.version||"unknown",error_install_rate:rate(r.error_installs,r.installs),median_session_seconds:medians.get(r.version)??null,enough_data:r.installs>=MIN_SAMPLE})),note:"An installation that updated counts in each version it used. first_day is the first day inside this window."};
}
export async function errors(db:D1Database,app:string,env:string,now:number,days:Range){
	const [from,to]=windowOf(now,days);
	type Row={code:string;events:number;installs:number;first_day:string;last_day:string;versions:string;platforms:string};
	const rows=(await db.prepare(`SELECT coalesce(CAST(json_extract(props,'$.error_code') AS TEXT),'missing_code') code,count(*) events,count(DISTINCT uid) installs,min(day) first_day,max(day) last_day,
		group_concat(DISTINCT version) versions,group_concat(DISTINCT platform) platforms
		FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ? AND name='app_error' GROUP BY 1 ORDER BY installs DESC,events DESC,code LIMIT 50`).bind(app,env,from,to).all<Row>()).results;
	const list=(s:string)=>s.split(",").filter(Boolean).sort().slice(0,20);
	return {app,environment:env,from,to,errors:rows.map(r=>({...r,versions:list(r.versions),platforms:list(r.platforms)}))};
}
/** Steps are event names, or feature_used:<feature>. Both parts must already match the identifier pattern. */
export async function funnel(db:D1Database,app:string,env:string,now:number,days:Range,steps:string[]){
	const [from,to]=windowOf(now,days);
	const parts=steps.map(s=>{const [name,feature]=s.split(":");return {name:name!,feature};});
	const did=parts.map((p,i)=>`max(name=?${p.feature?" AND coalesce(json_extract(props,'$.feature'),'')=?":""}) s${i}`).join(",");
	const reached=parts.map((_,i)=>`coalesce(sum(${parts.slice(0,i+1).map((_,j)=>`s${j}`).join(" AND ")}),0) n${i}`).join(",");
	const row=await db.prepare(`SELECT ${reached} FROM (SELECT ${did} FROM factory_events WHERE app=? AND env=? AND day BETWEEN ? AND ? AND name IN (${parts.map(()=>"?").join(",")}) GROUP BY uid)`)
		.bind(...parts.flatMap(p=>p.feature?[p.name,p.feature]:[p.name]),app,env,from,to,...parts.map(p=>p.name)).first<Record<string,number>>();
	const counts=parts.map((_,i)=>row?.[`n${i}`]??0);
	return {app,environment:env,from,to,steps:steps.map((step,i)=>({step,installs:counts[i]!,from_previous:i?rate(counts[i]!,counts[i-1]!):null,from_first:rate(counts[i]!,counts[0]!)})),enough_data:counts[0]!>=MIN_SAMPLE,note:"Counts installations that did every step up to this one inside the window. Events keep only a day, so the order within the window is not checked."};
}

type Priority="high"|"medium"|"low";
type Kind="went_silent"|"usage_drop"|"usage_growth"|"errors"|"funnel_drop"|"low_retention"|"event_loss"|"tracking_mistake"|"tracking_gap"|"bot_traffic";
export type Finding={app:string;environment:string;kind:Kind;priority:Priority;affected_installs:number;summary:string;evidence:Record<string,unknown>;next:string};
type Presence=Map<string,{events:number;installs:number}>;
type Quality={accepted:number;loss:number;refused:number};
type Returns={day:1|7;eligible:number;returned:number};
type Pair={start:string;done:string;started:number;completed:number};
type Signals={row:PortfolioRow;bots:number;events:Presence;quality?:Quality;returns:Returns[];pairs:Pair[]};

const PAIRS=[["onboarding_started","onboarding_completed"],["game_started","game_completed"],["level_started","level_completed"]] as const;
const KNOWN=["session_start","session_end","feature_used","app_error",...PAIRS.flat()];
const ORDER:Priority[]=["high","medium","low"];
const keyOf=(r:{app:string;env:string})=>r.env+":"+r.app;
function group<T extends {app:string;env:string}>(rows:T[]){
	const out=new Map<string,T[]>();
	for(const r of rows)out.set(keyOf(r),[...(out.get(keyOf(r))??[]),r]);
	return out;
}
const percent=(v:number)=>Math.round(v*100)+"%";

function usageFindings({row}:Signals,today:string):Omit<Finding,"app"|"environment">[]{
	if(row.mau<MIN_SAMPLE||!row.last_day)return [];
	const quiet=Math.round((Date.parse(today)-Date.parse(row.last_day))/DAY);
	if(quiet>=THRESHOLDS.silent_days)return [{kind:"went_silent",priority:"high",affected_installs:row.mau,summary:row.paused?"Ingestion is paused for this app.":`No activity for ${quiet} days after ${row.mau} active installations this month.`,evidence:{last_day:row.last_day,mau:row.mau,paused:!!row.paused},next:"Check that the latest release still has its telemetry config and that the endpoint accepts its key. Rule this out before you treat it as lost users."}];
	const change=growth(row.recent,row.previous);
	if(change===null||row.previous<MIN_SAMPLE||Math.abs(change)<THRESHOLDS.usage_change)return [];
	const evidence={last_7_closed_days:row.recent,previous_7_days:row.previous,change:rate(row.recent-row.previous,row.previous)};
	return [change<0
		?{kind:"usage_drop",priority:change<=-.4?"high":"medium",affected_installs:row.previous-row.recent,summary:`Weekly active installations fell ${percent(-change)}.`,evidence,next:"Compare app_versions and app_breakdown by platform and country to see where the drop is."}
		:{kind:"usage_growth",priority:"low",affected_installs:row.recent-row.previous,summary:`Weekly active installations grew ${percent(change)}.`,evidence,next:"Find what drives it with app_breakdown by country, platform and feature, then build on that."}];
}
function healthFindings({row,events,pairs}:Signals):Omit<Finding,"app"|"environment">[]{
	const out:Omit<Finding,"app"|"environment">[]=[];
	const failed=events.get("app_error");
	if(row.mau>=MIN_SAMPLE&&failed&&failed.installs/row.mau>=THRESHOLDS.error_install_rate)out.push({kind:"errors",priority:failed.installs/row.mau>=.2?"high":"medium",affected_installs:failed.installs,summary:`${percent(Math.min(1,failed.installs/row.mau))} of active installations reported an error.`,evidence:{error_installs:failed.installs,error_events:failed.events,active_installs:row.mau},next:"Call app_errors for the codes and app_versions to see which release added them, then find the code in the app's source."});
	for(const p of pairs){
		if(p.started<MIN_SAMPLE||p.completed/p.started>=THRESHOLDS.funnel_completion)continue;
		out.push({kind:"funnel_drop",priority:p.completed/p.started<.25?"high":"medium",affected_installs:p.started-p.completed,summary:`Only ${percent(p.completed/p.started)} of installations with ${p.start} also have ${p.done}.`,evidence:{started_event:p.start,completed_event:p.done,started:p.started,completed:p.completed},next:"Use app_breakdown with this event and the step or level dimension to see where people stop."});
	}
	return out;
}
function retentionFindings(s:Signals,all:Signals[]):Omit<Finding,"app"|"environment">[]{
	return s.returns.flatMap(r=>{
		const others=all.filter(x=>x!==s).flatMap(x=>x.returns.filter(y=>y.day===r.day));
		const eligible=others.reduce((n,x)=>n+x.eligible,0),returned=others.reduce((n,x)=>n+x.returned,0);
		if(r.eligible<MIN_SAMPLE||eligible<MIN_SAMPLE||!returned)return [];
		const own=r.returned/r.eligible,typical=returned/eligible;
		if(own>=typical*THRESHOLDS.retention_against_other_apps)return [];
		return [{kind:"low_retention" as const,priority:own<typical*.4?"high" as const:"medium" as const,affected_installs:Math.round((typical-own)*r.eligible),summary:`Day ${r.day} return is ${percent(own)}, against ${percent(typical)} for your other apps.`,evidence:{return_day:r.day,eligible:r.eligible,returned:r.returned,rate:rate(r.returned,r.eligible),other_apps_rate:rate(returned,eligible)},next:"Look at the first session: app_funnel from first_open to the app's main feature."}];
	});
}
function botFindings({row,bots}:Signals):Omit<Finding,"app"|"environment">[]{
	if(bots<MIN_SAMPLE||bots/(bots+row.mau)<THRESHOLDS.bot_share)return [];
	return [{kind:"bot_traffic",priority:"low",affected_installs:bots,summary:`${percent(bots/(bots+row.mau))} of installations are likely bots or test devices. They are not counted in any other number.`,evidence:{likely_bots:bots,active_installs:row.mau},next:"Nothing to fix in the app. app_overview lists the reasons under likely_bots. test_device means automated Android test devices. Block crawlers at the edge only if they cost you money."}];
}
function trackingFindings({row,events,quality}:Signals):Omit<Finding,"app"|"environment">[]{
	const out:Omit<Finding,"app"|"environment">[]=[];
	if(quality&&quality.loss/quality.accepted>=THRESHOLDS.queue_loss_rate)out.push({kind:"event_loss",priority:"medium",affected_installs:row.mau,summary:`Clients dropped ${quality.loss} events before sending.`,evidence:{dropped:quality.loss,accepted:quality.accepted},next:"Numbers for this app are too low. Check how often it tracks events and whether it flushes in the background."});
	if(quality?.refused)out.push({kind:"tracking_mistake",priority:"medium",affected_installs:row.mau,summary:`${quality.refused} event properties were refused.`,evidence:{refused_properties:quality.refused},next:"The app sends a property that is not on the allowlist or is not a short identifier. Compare its track calls with docs/FACTORY.md."});
	const has=(...names:string[])=>names.some(n=>events.has(n));
	const missing=[
		!has("session_start")&&{event:"session_start",blocks:"sessions"},
		!has("session_end")&&{event:"session_end",blocks:"session length"},
		!has("feature_used","game_started","level_started")&&{event:"feature_used",blocks:"which features people use"},
		!has("app_error")&&{event:"app_error",blocks:"error rate (or the app had no errors)"},
	].filter(x=>!!x);
	if(row.mau>0&&missing.length)out.push({kind:"tracking_gap",priority:missing.some(m=>m.event==="session_start")?"medium":"low",affected_installs:row.mau,summary:`Missing in the last ${WINDOW} days: ${missing.map(m=>m.event).join(", ")}.`,evidence:{missing},next:"Add these events with the SDK. docs/ADOPTING.md has the rules. The owner approves each new event."});
	return out;
}
async function signals(db:D1Database,now:number,env:string,rows:PortfolioRow[],bots:Map<string,number>):Promise<Signals[]>{
	const [from,to]=windowOf(now,WINDOW);
	type Key={app:string;env:string};
	const scope="env=? AND day BETWEEN ? AND ?";
	const events=group((await db.prepare(`SELECT app,env,name,count(*) events,count(DISTINCT uid) installs FROM factory_events WHERE ${scope} AND name IN (${KNOWN.map(()=>"?").join(",")}) GROUP BY app,env,name`).bind(env,from,to,...KNOWN).all<Key&{name:string;events:number;installs:number}>()).results);
	const quality=group((await db.prepare(`SELECT app,env,count(*) accepted,
		coalesce(sum(CASE WHEN name='telemetry_queue_loss' AND json_type(props,'$.dropped_count')='integer' THEN max(0,json_extract(props,'$.dropped_count')) END),0) loss,
		coalesce(sum(json_extract(props,'$._refused')),0) refused FROM factory_events WHERE ${scope} GROUP BY app,env`).bind(env,from,to).all<Key&Quality>()).results);
	const pairs:(Key&Pair)[]=[];
	for(const [start,done] of PAIRS){
		const found=(await db.prepare(`SELECT app,env,count(*) started,sum(d) completed FROM (SELECT app,env,max(name=?) s,max(name=?) d FROM factory_events WHERE ${scope} AND name IN (?,?) GROUP BY app,env,uid) WHERE s=1 GROUP BY app,env`).bind(start,done,env,from,to,start,done).all<Key&{started:number;completed:number}>()).results;
		pairs.push(...found.map(r=>({...r,start,done})));
	}
	const returns:(Key&Returns)[]=[];
	for(const day of [1,7] as const){
		// Only cohorts whose return day has closed, and not after the app stopped sending: nobody could be seen returning then.
		const found=(await db.prepare(`SELECT i.app,i.env,count(*) eligible,count(a.uid) returned FROM factory_installs i
			JOIN (SELECT app,env,max(day) last_day FROM factory_active WHERE env=? AND day BETWEEN ? AND ? GROUP BY app,env) s ON s.app=i.app AND s.env=i.env AND date(i.first_day,'+${day} days')<=s.last_day
			LEFT JOIN factory_active a ON a.app=i.app AND a.env=i.env AND a.uid=i.uid AND a.day=date(i.first_day,'+${day} days')
			WHERE i.env=? AND i.first_day BETWEEN ? AND ? GROUP BY i.app,i.env`).bind(env,from,to,env,from,dayOf(now-(day+1)*DAY)).all<Key&{eligible:number;returned:number}>()).results;
		returns.push(...found.map(r=>({...r,day})));
	}
	const pairsBy=group(pairs),returnsBy=group(returns);
	// Retention compares with every app, so an app filter applies later.
	return rows.map(row=>({row,bots:bots.get(row.app)??0,events:new Map((events.get(keyOf(row))??[]).map(e=>[e.name,e])),quality:quality.get(keyOf(row))?.[0],pairs:pairsBy.get(keyOf(row))??[],returns:returnsBy.get(keyOf(row))??[]}));
}
export async function opportunities(db:D1Database,now:number,env:string,app:string|undefined,limit:number){
	const [from,today]=windowOf(now,WINDOW);
	const rows=await appRows(db,now,env,"");
	const bots=await botInstalls(db,env,from,today);
	const all=await signals(db,now,env,rows.filter(r=>r.mau>0||bots.has(r.app)),bots);
	// Silent for the whole window. Listed, so a broken app never looks healthy.
	const quiet=rows.filter(r=>!r.mau&&(!app||r.app===app));
	const lastDays=new Map(quiet.length?(await db.prepare("SELECT app,max(last_day) day FROM factory_installs WHERE env=? GROUP BY app").bind(env).all<{app:string;day:string}>()).results.map(r=>[r.app,r.day]):[]);
	const chosen=all.filter(s=>!app||s.row.app===app);
	const findings:Finding[]=chosen.flatMap(s=>[...usageFindings(s,today),...healthFindings(s),...retentionFindings(s,all),...trackingFindings(s),...botFindings(s)].map(f=>({app:s.row.app,environment:s.row.env,...f})));
	const ranked=findings.sort((a,b)=>ORDER.indexOf(a.priority)-ORDER.indexOf(b.priority)||b.affected_installs-a.affected_installs||a.app.localeCompare(b.app));
	return {environment:env,from,to:today,apps_checked:chosen.length,total_findings:ranked.length,findings:ranked.slice(0,limit),too_small:chosen.filter(s=>s.row.mau>0&&s.row.mau<MIN_SAMPLE).map(s=>({app:s.row.app,mau:s.row.mau})).slice(0,200),inactive:quiet.slice(0,200).map(r=>({app:r.app,last_active_day:lastDays.get(r.app)??null})),thresholds:THRESHOLDS,note:"Findings are fixed rules over accepted events, not proof of a cause. Apps in too_small have too few active installations to judge, so only tracking problems are reported for them. Apps in inactive sent nothing in this window: check whether their tracking broke or the app was retired."};
}
