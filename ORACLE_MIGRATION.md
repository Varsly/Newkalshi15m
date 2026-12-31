# Oracle Cloud migration runbook

## Target
- Oracle Cloud Infrastructure Always Free Ampere A1 VM (Ubuntu, ARM64).
- Docker deployment using the repository Dockerfile.
- Persistent host directory mounted at /opt/app/data.
- Existing Render service remains online until the Oracle deployment passes acceptance tests.

## Oracle Console prerequisites
Create an Always Free-eligible VM in the tenancy home region:
- Shape: VM.Standard.A1.Flex
- Allocation: 2 OCPUs and 12 GB RAM (within the published Always Free monthly allowance)
- Image: Ubuntu ARM64, Always Free eligible
- Boot volume: 50 GB (within the 200 GB combined Always Free block-volume allowance)
- Assign a reserved public IPv4 address.
- Configure ingress TCP 22 from the operator's IP only; TCP 80 and 443 from the internet. Do not expose the Node app port directly.
- Do not create paid resources or exceed Always Free quotas.

Oracle Always Free limits and regional capacity are subject to Oracle's current documentation:
https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm

## VM setup (Ubuntu)
Install Docker Engine and the Docker Compose plugin using Docker's official Ubuntu instructions.
Create a dedicated deployment user and a persistent data directory:
```bash
sudo install -d -o "$USER" -g "$USER" /opt/newkalshi15m/data
cd /opt/newkalshi15m
```

Clone the private repository using a GitHub deploy key with read-only access. Do not put a GitHub token in the clone URL or shell history.

## Runtime secrets
Create `/opt/newkalshi15m/.env` with mode 600. Populate these exact variable names from the existing secret manager / Render dashboard:
- KALSHI_API_KEY_ID
- KALSHI_PRIVATE_KEY

Never commit .env, paste secret values into chat, or print them in logs. Preserve the private-key PEM formatting.

## Compose
Use Docker Compose with:
- build: .
- restart: unless-stopped
- env_file: .env
- ports: bind application port only to 127.0.0.1:10000
- volume: /opt/newkalshi15m/data:/opt/app/data
- memory and CPU limits within the VM allocation.

Put Caddy or Nginx in front for HTTPS and WebSocket proxying. Proxy both normal HTTP requests and the `/live` WebSocket path. Keep the app's 10000 port private.

## Acceptance checks before cutover
1. `/api/status`, paper stats, Atlas local-engine status, shadow-model and orderbook-health/recovery endpoints return valid JSON.
2. XRP price updates continuously for at least 30 minutes.
3. Kalshi authenticated WebSocket connects; snapshots and deltas remain sequenced; no persistent crossed book is hidden.
4. Atlas local decision engine returns a fresh snapshot and correctly abstains when inputs or orderbook integrity are insufficient.
5. A simulated paper entry can be recorded and settled correctly.
6. Restart the container and verify journal/history survives.
7. HTTPS dashboard and `/live` WebSocket work externally.
8. Verify service starts automatically after VM reboot.

## Cutover
Do not stop Render until all acceptance checks pass. Then point the dashboard URL/domain to Oracle, keep Render intact for rollback, and compare the two systems before decommissioning anything.

## Important
Oracle's Always Free Ampere capacity can be unavailable in some home regions. Oracle may reclaim idle compute instances under its published policy. Keep backups of the persistent data directory off the VM.
