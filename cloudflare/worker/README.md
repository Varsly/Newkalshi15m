# Atlas XRP monitor (Cloudflare Workers)

This is a scheduled, read-only health monitor for the existing Atlas Render service.
It does not connect to Kalshi, submit orders, or change the trading engine.

## Checks

Every five minutes the Worker checks the existing Render endpoints for:
- Kalshi WebSocket connection
- XRP benchmark WebSocket and tick freshness
- Active market metadata
- Orderbook synchronization / entry block state
- Paper-trading status

The scheduled result is written to Cloudflare Worker logs. A manual GET to `/health`
returns the latest live check as JSON (it performs a new check for that request).

## Deploy

Connect this repository to Cloudflare Workers & Pages using:
- Branch: `cloudflare-monitor`
- Root directory: `cloudflare/worker`
- Build/deploy command: `npx wrangler deploy`

The free Worker plan currently includes 100,000 requests/day and supports Cron Triggers.
The five-minute schedule is approximately 288 scheduled runs/day. See Cloudflare's
current plan limits before changing the schedule.

No Kalshi API keys or private credentials are required by this monitor.
