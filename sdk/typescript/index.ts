/**
 * Dependency-free reference client. Inject native storage, cryptography and lifecycle for non-browser runtimes.
 * All methods are best effort. Never use the shared ingestion key for admin authentication.
 */
export interface Storage {
	get(key:string): string|null;
	set(key:string,value:string): void;
	remove(key:string):void;
}
export type Property=string|number|boolean;
type Metadata={version?:string;os?:string;device?:string;locale?:string;build?:string;sdk_version?:string;arch?:string;screen?:string;performance_tier?:string;distribution?:string};
type Event={id:string;install_id:string;session_id:string;name:string;occurred_at:number;props?:Record<string,Property>;metadata?:Metadata};
export interface Options extends Metadata {
	endpoint:string;key:string;kid?:string;app:string;platform:"ios"|"android"|"macos"|"windows"|"linux"|"web"|"other";
	environment?:"production"|"development"|"staging";version?:string;os?:string;device?:string;locale?:string;
	storage:Storage;crypto?:Crypto;fetch?:typeof fetch;enabled?:boolean;
}
const IDENTIFIER=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const DAY=86400000, LIMIT=500, MAX_QUEUE=256*1024;
const b64=(a:Uint8Array)=>btoa(String.fromCharCode(...a)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const unb64=(s:string)=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(s.length/4)*4,"=")),c=>c.charCodeAt(0));
const encode=new TextEncoder();
export class Telemetry {
	private queue:Event[]=[];
	private readonly prefix:string;
	private readonly crypt:Crypto;
	private readonly send:typeof fetch;
	private enabled:boolean;
	private install="";
	private session="";
	private activeDay="";
	private inFlight:Promise<void>|undefined;
	private retryAt=0;
	private failures=0;
	private active=false;
	private startedAt=0;
	private losses=0;
	private reported=new Set<string>();
	private consentGeneration=0;
	private controller:AbortController|undefined;
	private timer:ReturnType<typeof setTimeout>|undefined;
	constructor(private readonly options:Options){
		this.prefix="telemetry:v1:"+options.app+":"+(options.environment||"production")+":";
		this.crypt=options.crypto||(globalThis as unknown as {crypto:Crypto}).crypto;
		this.send=options.fetch||globalThis.fetch.bind(globalThis);
		this.enabled=options.enabled===true; // explicit consent/policy decision
		try{
			if(options.storage.get(this.prefix+"disabled")==="1")this.enabled=false;
			if(!this.enabled){options.storage.remove(this.prefix+"queue");options.storage.remove(this.prefix+"install");}
			if(this.enabled){
				const saved=JSON.parse(options.storage.get(this.prefix+"queue")||"[]");
				if(Array.isArray(saved))this.queue=saved.filter(x=>x&&typeof x.id==="string"&&typeof x.occurred_at==="number").slice(-LIMIT);
				this.install=options.storage.get(this.prefix+"install")||"";
				if(!this.install){this.install=this.crypt.randomUUID();options.storage.set(this.prefix+"install",this.install);this.track("first_open");}
				this.persist();
			}
		}catch{this.enabled=false;}
	}
	private persist(){
		const cutoff=Date.now()-7*DAY;
		const before=this.queue.length;
		this.queue=this.queue.filter(e=>e.occurred_at>=cutoff).slice(-LIMIT);
		while(this.queue.length&&encode.encode(JSON.stringify(this.queue)).length>MAX_QUEUE)this.queue.shift();
		this.losses+=before-this.queue.length;
		this.options.storage.set(this.prefix+"queue",JSON.stringify(this.queue));
	}
	/** Call on foreground, including when a native app resumes. */
	foreground(){
		if(!this.enabled||this.active)return;
		try{
			this.active=true;this.startedAt=Date.now();this.reported=new Set();
			this.session=this.crypt.randomUUID();this.activeDay=new Date().toISOString().slice(0,10);
			this.track("session_start");void this.flush();
		}catch{}
	}
	/** Call on foreground timer/activity if the app stays open across UTC midnight. */
	heartbeat(){
		if(!this.enabled||!this.active)return;
		const today=new Date().toISOString().slice(0,10);
		if(today!==this.activeDay){this.activeDay=today;this.track("active_day");}
	}
	background(){
		if(!this.enabled||!this.active)return;
		this.active=false;
		this.track("session_end",{duration_seconds:Math.max(0,Math.round((Date.now()-this.startedAt)/1000))});this.session="";void this.flush();
	}
	/** A person used a feature. Pass a short fixed name from your code, never text the person typed. */
	trackFeature(feature:string){if(IDENTIFIER.test(feature))this.track("feature_used",{feature});}
	/** Something failed. Pass a short fixed code, never a message or path. Each code is sent once per session, so an error loop stays cheap. */
	trackError(errorCode:string){
		if(!this.enabled||!IDENTIFIER.test(errorCode)||this.reported.has(errorCode))return;
		this.reported.add(errorCode);
		this.track("app_error",{error_code:errorCode});
	}
	track(name:string,props?:Record<string,Property>){
		if(!this.enabled||!this.install||!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(name))return;
		try{
			const safe:Record<string,Property>={};
			for(const [k,v] of Object.entries(props||{})){
				if(Object.keys(safe).length>=8)break;
				if(!["feature","level","duration_seconds","duration_ms","error_code","currency","amount_minor","amount_micros","precision","source","placement","achievement","result","reason","step","transaction_id","dropped_count"].includes(k))continue;
				if(k==="transaction_id"){if((name==="purchase_completed"||name==="ad_impression")&&typeof v==="string"&&/^[A-Za-z0-9._:-]{1,200}$/.test(v))safe[k]=v;continue;}
				if(typeof v==="boolean"||(typeof v==="number"&&Number.isFinite(v)&&Math.abs(v)<=1e12)||(typeof v==="string"&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(v)))safe[k]=v;
			}
			// Report only how many were dropped, so a tracking mistake shows up in the dashboard.
			const refused=Object.entries(props||{}).filter(([k,v])=>v!=null&&k!=="transaction_id"&&!Object.hasOwn(safe,k)).length;
			if(refused)safe.refused_count=refused;
			const o=this.options;
			const metadata={version:o.version,os:o.os,device:o.device,locale:o.locale,build:o.build,sdk_version:o.sdk_version||"1.0.0-preview",arch:o.arch,screen:o.screen,performance_tier:o.performance_tier,distribution:o.distribution};
			this.queue.push({id:this.crypt.randomUUID(),install_id:this.install,session_id:this.session,name,occurred_at:Date.now(),props:safe,metadata});this.persist();
			this.schedule(3000);
		}catch{}
	}
	private schedule(ms:number){
		if(!this.enabled||this.timer)return;
		this.timer=setTimeout(()=>{this.timer=undefined;void this.flush();},Math.max(ms,this.retryAt-Date.now()));
	}
	/** Explicit user choice persists across restarts. Disabling drops unsent events and rotates identity on re-enable. */
	setEnabled(value:boolean){
		if(!value){this.consentGeneration++;this.controller?.abort();this.retryAt=0;this.failures=0;}
		this.enabled=value;
		try{
			if(!value){
				if(this.timer)clearTimeout(this.timer);this.timer=undefined;
				this.queue=[];this.install="";this.session="";this.active=false;this.losses=0;
				this.options.storage.set(this.prefix+"disabled","1");
				this.options.storage.remove(this.prefix+"queue");this.options.storage.remove(this.prefix+"install");
			}else{
				this.options.storage.remove(this.prefix+"disabled");
				if(!this.install){this.install=this.crypt.randomUUID();this.options.storage.set(this.prefix+"install",this.install);this.track("first_open");}
			}
		}catch{this.enabled=false;}
	}
	/** Expose only through an explicit user privacy action; never log or send to support automatically. */
	installationIdForPrivacy():string|null{return this.install||null;}
	flush():Promise<void>{
		if(!this.enabled||!this.queue.length)return Promise.resolve();
		if(this.inFlight)return this.inFlight;
		if(Date.now()<this.retryAt){this.schedule(this.retryAt-Date.now());return Promise.resolve();}
		const generation=this.consentGeneration;
		this.inFlight=this.flushOnce(generation).catch(()=>{
			if(!this.enabled||generation!==this.consentGeneration)return;
			this.failures++;this.retryAt=Date.now()+Math.min(3600000,1000*2**Math.min(this.failures,12))+Math.random()*1000;
		}).finally(()=>{this.inFlight=undefined;if(this.enabled&&this.queue.length)this.schedule(1000);});
		return this.inFlight;
	}
	private async flushOnce(generation:number){
		const o=this.options;
		if(!o.endpoint.startsWith("https://"))throw new Error("HTTPS required");
		this.persist();
		if(this.losses>0&&this.active){const count=this.losses;this.losses=0;this.track("telemetry_queue_loss",{dropped_count:count});}
		const batch=this.queue.slice(0,25);
		if(!batch.length)return;
		const kid=o.kid||"v1";
		const raw=unb64(o.key);
		if(raw.length!==32)throw new Error("invalid key");
		const nonce=this.crypt.getRandomValues(new Uint8Array(12));
		const key=await this.crypt.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt"]);
		const clear=()=>encode.encode(JSON.stringify({app:o.app,environment:o.environment||"production",platform:o.platform,version:o.version,os:o.os,device:o.device,locale:o.locale,events:batch}));
		while(batch.length>1&&clear().length>16384)batch.pop();
		if(clear().length>16384){this.queue.shift();this.losses++;this.persist();return;}
		const encrypted=await this.crypt.subtle.encrypt({name:"AES-GCM",iv:nonce,additionalData:encode.encode("telemetry:v1:"+kid+":POST:/v1/ingest"),tagLength:128},key,clear());
		if(!this.enabled||generation!==this.consentGeneration)return;
		const controller=new AbortController();
		this.controller=controller;
		const timeout=setTimeout(()=>controller.abort(),10000);
		let r:Response;
		try{
			r=await this.send(o.endpoint.replace(/\/$/,"")+"/v1/ingest",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({v:1,kid,nonce:b64(nonce),ciphertext:b64(new Uint8Array(encrypted))}),signal:controller.signal,credentials:"omit"});
		}finally{clearTimeout(timeout);if(this.controller===controller)this.controller=undefined;}
		if(!this.enabled||generation!==this.consentGeneration)return;
		if(r.status===202||[400,413,415].includes(r.status)){
			if(r.status!==202)this.losses+=batch.length;
			else try{const ack=await r.json() as {rejected?:number};if(typeof ack.rejected==="number"&&ack.rejected>0)this.losses+=Math.min(batch.length,ack.rejected);}catch{}
			if(!this.enabled||generation!==this.consentGeneration)return;
			const ids=new Set(batch.map(e=>e.id));this.queue=this.queue.filter(e=>!ids.has(e.id));this.failures=0;this.retryAt=0;this.persist();return;
		}
		if(r.status===429){
			const seconds=Number(r.headers.get("retry-after"));
			this.retryAt=Date.now()+(Number.isFinite(seconds)&&seconds>0?Math.min(seconds,86400):60)*1000;return;
		}
		throw new Error("temporary ingest failure");
	}
}
