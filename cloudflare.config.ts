import { execFileSync } from "node:child_process";
import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Stamped at deploy time so the dashboard footer says which build is live.
function gitSha(): string {
	if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA;
	try { return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(); }
	catch { return ""; }
}

export default defineConfig({
	worker: {
		name: "telemetry",
		compatibilityDate: "2026-10-06",
		entrypoint,
		assets: { notFoundHandling: "none" },
		domains: ["telemetry.runlumi.app"],
		env: {
			DB: bindings.d1({ name: "telemetry" }),
			EVENTS: bindings.analyticsEngineDataset({ name: "telemetry_events" }),
			ANALYTICS: bindings.analytics(),
			BUILD_SHA: bindings.text(gitSha()),
			BUILD_TIME: bindings.text(new Date().toISOString()),
		},
		triggers: [triggers.scheduled({ schedule: "10 0 * * *" })],
	},
});
