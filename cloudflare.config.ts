import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// After a change in the Cloudflare dashboard, such as a new secret, CI refuses to
// deploy if a value here differs from the live Worker. So keep per-build values out
// of env, and name the database by the id that Cloudflare reports.
export default defineConfig({
	worker: {
		name: "telemetry",
		compatibilityDate: "2026-10-06",
		entrypoint,
		assets: { notFoundHandling: "none" },
		domains: ["telemetry.runlumi.app"],
		env: {
			DB: bindings.d1({ id: "7677714b-db37-4417-b028-109a2275f92d" }),
			EVENTS: bindings.analyticsEngineDataset({ name: "telemetry_events" }),
			ANALYTICS: bindings.analytics(),
			VERSION: bindings.versionMetadata(),
		},
		triggers: [triggers.scheduled({ schedule: "10 0 * * *" })],
	},
});
