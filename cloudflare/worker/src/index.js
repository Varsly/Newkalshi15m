const DEFAULT_BASE_URL = "https://newkalshi15m.onrender.com";

async function readJson(baseUrl, route) {
  const response = await fetch(new URL(route, baseUrl), {
    headers: { "Accept": "application/json", "Cache-Control": "no-store" }
  });
  if (!response.ok) throw new Error(route + " returned HTTP " + response.status);
  return response.json();
}

async function inspectAtlas(env) {
  const baseUrl = (env.ATLAS_BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, "");
  const routes = [
    ["/api/status", "status"],
    ["/api/cf-feed-health", "cfFeed"],
    ["/api/orderbook-health", "orderbook"],
    ["/api/market-health", "market"],
    ["/api/paper-status", "paper"]
  ];

  const results = await Promise.all(routes.map(async ([route, key]) => {
    try {
      return [key, await readJson(baseUrl, route), null];
    } catch (error) {
      return [key, null, String(error && error.message || error)];
    }
  }));

  const data = Object.fromEntries(results.map(([key, value]) => [key, value]));
  const errors = results.filter(([, , error]) => error).map(([key, , error]) => key + ": " + error);
  const tickAgeMs = Number(data.cfFeed && data.cfFeed.benchmarkTickAgeMs);
  const checks = {
    apiReachable: errors.length === 0,
    kalshiSocketOpen: Boolean(data.status && data.status.connected),
    benchmarkSocketOpen: Boolean(data.cfFeed && data.cfFeed.socketOpen),
    benchmarkFresh: Number.isFinite(tickAgeMs) && tickAgeMs >= -30000 && tickAgeMs <= 30000,
    activeMarketKnown: Boolean(data.market && data.market.activeMarket && data.market.activeMarket.ticker),
    orderbookTrusted: Boolean(data.orderbook && data.orderbook.entriesBlocked === false),
    paperOnly: Boolean(data.paper && data.paper.enabled)
  };
  const healthy = checks.apiReachable && checks.kalshiSocketOpen &&
    checks.benchmarkSocketOpen && checks.benchmarkFresh &&
    checks.activeMarketKnown && checks.orderbookTrusted;

  return {
    ok: healthy,
    checkedAt: new Date().toISOString(),
    paperOnly: true,
    checks,
    details: {
      ticker: data.market && data.market.activeMarket && data.market.activeMarket.ticker,
      benchmarkTickAgeMs: Number.isFinite(tickAgeMs) ? tickAgeMs : null,
      orderbookHealth: data.orderbook && data.orderbook.status,
      entriesBlocked: data.orderbook && data.orderbook.entriesBlocked,
      paperOpen: data.paper && data.paper.open,
      paperTradesRecorded: data.paper && data.paper.tradesRecorded
    },
    errors
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/health" && url.pathname !== "/") {
      return new Response("Not found", { status: 404 });
    }
    const report = await inspectAtlas(env);
    return Response.json(report, {
      status: report.ok ? 200 : 503,
      headers: { "Cache-Control": "no-store" }
    });
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(inspectAtlas(env).then(report => {
      console.log("ATLAS_MONITOR", JSON.stringify(report));
    }).catch(error => {
      console.error("ATLAS_MONITOR_FAILED", String(error && error.message || error));
    }));
  }
};
