import { utcDay } from "./util.ts";

// The Workers free quota (100k requests/day) and the Analytics Engine quota
// (100k data points/day) are account-wide, so one noisy client must not eat them all.
export const IP_LIMIT = 60;
/** Dashboard login attempts per IP per minute. */
export const LOGIN_LIMIT = 10;
/** MCP requests per IP per minute. One tool call can run about 30 D1 queries. */
export const MCP_LIMIT = 60;
export const DAILY_CAP = 20_000;
// Every new slug costs a D1 row, so project creation by first event is capped too.
export const NEW_PROJECTS_PER_IP_PER_DAY = 3;
export const NEW_PROJECTS_PER_DAY = 100;

const WINDOW_MS = 60_000;
const MAX_IPS = 10_000;

type Windows = Map<string, { start: number; count: number }>;
type Limit = { ok: true } | { ok: false; retryAfter: number };
const ips: Windows = new Map();
const logins: Windows = new Map();
const mcp: Windows = new Map();
const used = new Map<string, number>();
let usedDay = "";
const creates = new Map<string, number>();
let createsDay = "";
let createsFull = false;

/** Fixed-window limiter, per isolate. */
function checkWindow(windows: Windows, ip: string, max: number, now: number): Limit {
	if (windows.size > MAX_IPS) windows.clear();
	let w = windows.get(ip);
	if (!w || now - w.start >= WINDOW_MS) {
		w = { start: now, count: 0 };
		windows.set(ip, w);
	}
	w.count++;
	if (w.count <= max) return { ok: true };
	return { ok: false, retryAfter: Math.max(1, Math.ceil((w.start + WINDOW_MS - now) / 1000)) };
}

export function checkIp(ip: string, now = Date.now()): Limit {
	return checkWindow(ips, ip, IP_LIMIT, now);
}

/** Dashboard login attempts. Kept apart from ingestion, so neither uses up the other's limit. */
export function checkLogin(ip: string, now = Date.now()): Limit {
	return checkWindow(logins, ip, LOGIN_LIMIT, now);
}

export function checkMcp(ip: string, now = Date.now()): Limit {
	return checkWindow(mcp, ip, MCP_LIMIT, now);
}

/** Reserves `points` of the project's UTC-day budget. All or nothing: a refused batch uses none. */
export function reserve(project: string, points: number, now = Date.now()): boolean {
	const day = utcDay(new Date(now));
	if (day !== usedDay) {
		used.clear();
		usedDay = day;
	}
	const total = (used.get(project) ?? 0) + points;
	if (total > DAILY_CAP) return false;
	used.set(project, total);
	return true;
}

function rollCreates(now: number): void {
	const day = utcDay(new Date(now));
	if (day === createsDay) return;
	creates.clear();
	createsFull = false;
	createsDay = day;
}

/** In-memory pre-check for a new project, so spam stops before any D1 call. D1 enforces the same caps durably. */
export function canCreate(ip: string, now = Date.now()): boolean {
	rollCreates(now);
	return !createsFull && (creates.get(ip) ?? 0) < NEW_PROJECTS_PER_IP_PER_DAY;
}

export function noteCreate(ip: string, now = Date.now()): void {
	rollCreates(now);
	if (creates.size > MAX_IPS) creates.clear();
	creates.set(ip, (creates.get(ip) ?? 0) + 1);
}

/** D1 refused a create: remember which cap, so retries stop reaching D1 today. */
export function noteCreateRefused(ip: string, globalFull: boolean, now = Date.now()): void {
	rollCreates(now);
	if (globalFull) {
		createsFull = true;
		return;
	}
	if (creates.size > MAX_IPS) creates.clear();
	creates.set(ip, NEW_PROJECTS_PER_IP_PER_DAY);
}

/** Test hook. */
export function resetGuard(): void {
	ips.clear();
	logins.clear();
	mcp.clear();
	used.clear();
	usedDay = "";
	creates.clear();
	createsDay = "";
	createsFull = false;
}
