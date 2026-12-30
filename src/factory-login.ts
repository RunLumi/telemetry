// The login page. It has no script, so it works before anything else loads.
import { esc, icon, tokens } from "./factory-dashboard.ts";

const css=tokens+`
*{box-sizing:border-box}body{margin:0;min-height:100vh;min-height:100dvh;display:grid;grid-template-columns:minmax(0,1.15fr) minmax(400px,1fr);background:var(--panel);color:var(--ink);font:15px/1.55 system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
h1,p{margin:0}
.cover{position:relative;overflow:hidden;display:flex;flex-direction:column;justify-content:space-between;gap:32px;padding:40px 48px;background:#0e1a2e;color:#e7edf7}
.brand{display:flex;align-items:center;gap:10px;font-size:18px;font-weight:750}.mark{display:grid;place-items:center;width:33px;height:33px;border-radius:10px;background:#5eead4;color:#0e1a2e}
.cover h2{position:relative;margin:0;max-width:11em;font-size:clamp(32px,3.6vw,54px);line-height:1.06;letter-spacing:-.045em;font-weight:680;text-wrap:balance}
.trace{position:absolute;left:0;top:14%;width:100%;height:42%}.trace path{fill:none;stroke:#5eead4;stroke-width:2;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}.trace .rule{stroke:#e7edf7;stroke-opacity:.09;stroke-width:1}
.trace .pulse{animation:reveal 1.4s cubic-bezier(.16,1,.3,1) both}@keyframes reveal{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0)}}
main{display:grid;align-content:center;justify-items:center;padding:40px 32px}.box{width:100%;max-width:352px}
h1{font-size:29px;line-height:1.2;letter-spacing:-.04em}.sub{margin-top:6px;color:var(--muted)}
form{display:grid;gap:18px;margin-top:30px}label{display:grid;gap:6px;font-size:13px;font-weight:600}
input,button{font:inherit;width:100%;min-height:46px;border-radius:8px;padding:10px 13px}
input{font-size:16px;font-weight:400;border:1px solid var(--field);background:var(--panel);color:var(--ink)}input:hover{border-color:var(--muted)}input[aria-invalid]{border-color:var(--warn)}
button{margin-top:4px;border:1px solid var(--brand);background:var(--brand);color:var(--panel);font-weight:650;cursor:pointer;transition:transform .15s}button:hover{filter:brightness(1.08)}button:active{transform:translateY(1px)}
input:focus-visible,button:focus-visible{outline:3px solid var(--brand);outline-offset:2px}
.error{margin-top:22px;padding:10px 13px;border-left:3px solid var(--warn);border-radius:4px;background:var(--soft);color:var(--warn);font-weight:600}
.hint{margin-top:22px;font-size:13px;color:var(--muted)}
@media(max-width:820px){body{grid-template-columns:minmax(0,1fr);grid-template-rows:auto 1fr}.cover{padding:20px 24px;min-height:132px}.cover h2{display:none}.trace{top:34%;height:62%}main{align-content:start;padding:40px 24px}.box{max-width:420px}}
@media(prefers-reduced-motion:reduce){.trace .pulse{animation:none}button{transition:none}}
`;
const trace='<svg class="trace" aria-hidden="true" viewBox="0 0 800 300" preserveAspectRatio="none"><path class="rule" d="M0 60H800M0 150H800M0 240H800"/><path class="pulse" d="M0 198 80 190 150 202 230 176 300 184 352 60 408 262 462 118 520 168 600 150 680 156 800 120"/></svg>';

export type LoginView={status?:number;error?:string;next?:string;retryAfter?:number};
export function loginPage({status=200,error="",next="/",retryAfter}:LoginView={}):Response{
	const invalid=status===401?' aria-invalid="true" aria-describedby="login-error"':"";
	const form='<form method="post" action="/login"><input type="hidden" name="next" value="'+esc(next)+'"><label>Username<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required maxlength="64" value="telemetry"'+invalid+'></label><label>Password<input name="password" type="password" autocomplete="current-password" required autofocus maxlength="1024"'+invalid+'></label><button type="submit">Log in</button></form>';
	const body='<div class="cover">'+trace+'<div class="brand"><span class="mark">'+icon("activity")+'</span>Telemetry</div><h2>Usage across every RunLumi app.</h2></div><main><div class="box"><h1>Log in</h1><p class="sub">The dashboard is private.</p>'+(error?'<p class="error" id="login-error" role="alert">'+esc(error)+'</p>':"")+(status===503?"":form+'<p class="hint">The password is the operator admin token.</p>')+'</div></main>';
	return new Response('<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="theme-color" content="#0e1a2e"><link rel="icon" href="/pwa/icon-192.png"><link rel="apple-touch-icon" href="/pwa/apple-touch-icon.png"><title>Log in · RunLumi Telemetry</title><style>'+css+'</style></head><body>'+body+'</body></html>',{status,headers:{"content-type":"text/html; charset=utf-8","cache-control":"no-store","content-security-policy":"default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'","x-content-type-options":"nosniff","referrer-policy":"same-origin","x-frame-options":"DENY",...(retryAfter?{"retry-after":String(retryAfter)}:{})}});
}
