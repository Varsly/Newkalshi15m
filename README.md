# XRP Kalshi V3 Direct Feed Dashboard

Recovered from the latest project artifacts and corrected for deployment from the repository root.

## Files
- `package.json` — at project root, so Render can detect Node/npm.
- `server.js` — Express site + authenticated Kalshi WebSocket relay.
- `public/index.html` — direct-feed status dashboard.
- `public/signal-lab-v2.html` — prior V2 signal lab kept alongside the direct-feed page.
- `.env.example` — local environment template.
- `render.yaml` — Render service build/start settings.

## Render setup
Create a **Web Service** from this repository:
- Runtime: Node
- Build command: `npm install`
- Start command: `npm start`
- Root directory: leave blank (project files must be at repository root)

Set environment variables in Render:
- `KALSHI_API_KEY_ID` = your Kalshi API key ID
- `KALSHI_PRIVATE_KEY` = the PEM private key contents (keep secret; do not commit it)

After deploy, open the Render URL. The direct-feed status page is `/`; the prior signal lab is `/signal-lab-v2.html`.

## Local setup
Run `npm install`, set the variables in `.env` or your shell, then `npm start`. If using a PEM file locally, set `KALSHI_PRIVATE_KEY_PATH`.

## Feed caveat
This is still an API integration prototype. Kalshi authentication, current series ticker/REST endpoint, CF Benchmarks channel/index entitlement and exact subscription schema may need adjustment based on current API docs and account access. The app logs feed errors rather than making up values. It does not place trades. Do not expose the server publicly without authentication/access control, and never commit private keys.


## Research update (2027-01-02)
- CF settlement research is versioned against the opening-minute to final-minute average comparison.
- Legacy strike-only outcome labels are excluded from the current research scorecards.
- Atlas paper value calculations include the configured quadratic taker-fee estimate.
- These changes remain research/paper-only; no live orders are enabled.
