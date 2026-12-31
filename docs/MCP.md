# MCP server: let AI read the numbers

The Worker has a read-only [MCP](https://modelcontextprotocol.io) server at `POST /mcp`. An AI client can compare all apps, find what to improve, and then change the app's source. It cannot change telemetry data.

## Turn it on

1. Make a token. It copies to the clipboard and is not printed:

   ```sh
   node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))" | pbcopy
   ```

2. In the Cloudflare dashboard, open the `telemetry` Worker, then Settings > Variables and Secrets. Add a secret named `FACTORY_MCP_TOKEN` with that value.
3. Save the same value on your machine as `TELEMETRY_MCP_TOKEN`, outside any repo.

`/mcp` answers 503 until the secret is set. It also answers 503 if the secret is shorter than 32 characters or equals `FACTORY_ADMIN_TOKEN`. Never give an AI client the admin token, because that token can delete data. To cut off access, change or remove the secret.

## Connect a client

Claude Code, for all your projects:

```sh
claude mcp add --scope user --transport http telemetry https://telemetry.runlumi.app/mcp --header "Authorization: Bearer $TELEMETRY_MCP_TOKEN"
```

This stores the token in your Claude Code config. Other clients need the same URL and `Authorization` header. A client that supports only OAuth cannot connect yet.

Open the app's repo, then ask "what should I improve in com.example.app?" or run the `improve_app` prompt.

## Tools

| Tool | Answers |
|---|---|
| `find_opportunities` | What needs attention across all apps, ranked, with evidence and a next step |
| `list_apps` | Active installations and 7-day growth of every app |
| `app_overview` | Activity, retention, session length, features, revenue reports and data quality of one app |
| `app_versions` | Error rate and session length by release |
| `app_errors` | Error codes, affected installations, versions and platforms |
| `app_breakdown` | One event or all events by country, platform, feature, level, step and more |
| `app_funnel` | How many installations did each step and every step before it |

## Rules behind find_opportunities

It uses fixed rules, not a model. The limits are in `THRESHOLDS` in `src/factory-insights.ts` and in every answer.

- Apps with fewer than 30 active installations this month are listed as too small. Only tracking problems are reported for them.
- Usage compares the last 7 closed days with the 7 before. A change under 20% is ignored.
- Retention compares an app with your other apps, not with an industry number.
- An app that sent nothing for 3 days is reported as silent, not as a usage drop. An app that sent nothing for the whole 30 days is listed under `inactive`.
- Days after an app stopped sending do not count against its retention. An earlier pause or outage that has ended still can, because the server keeps no history of those.
- Likely bots and known Android test devices are left out of every number. When they are at least 30 installations and half of an app's traffic, `bot_traffic` says so. The rules are in [FACTORY.md](FACTORY.md#likely-bots).

## Limits

- Answers hold counts only. Installation ids never leave the database, hashed or not.
- Counts are installations, not people. Events keep a day and no time, so a funnel does not check order within its window.
- Event names, versions and error codes come from clients and the client key can be extracted from an app. Someone could send false events, or text meant to steer an AI. Values are short identifiers, and the server tells clients not to trust them. Review what the AI proposes before you ship it.
- `find_opportunities` reads all events of the last 30 days on each call. D1 bills rows read, so do not poll it. Requests are limited to 60 per IP per minute, per isolate.

## Protocol

Stateless Streamable HTTP with JSON answers. It serves `2026-07-28` and, through the `initialize` handshake, `2025-11-25`, `2025-06-18` and `2025-03-26`. It has no sessions, streams or subscriptions.
