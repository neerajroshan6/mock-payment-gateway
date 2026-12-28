import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { assertSafeConfig, DEFAULT_CONFIG, type MockGatewayConfig } from "./config.js";
import { HttpError, readBody, route, sendJson, type Route } from "./http.js";
import { PaytmMock } from "./paytm.js";
import { RazorpayMock } from "./razorpay.js";
import { WebhookLog } from "./webhooks.js";

export interface MockGateway {
  server: Server;
  razorpay: RazorpayMock;
  paytm: PaytmMock;
  webhooks: WebhookLog;
  /** Starts listening; resolves with the base URL. */
  listen(): Promise<string>;
  close(): Promise<void>;
}

export type MockGatewayOptions = Partial<Omit<MockGatewayConfig, "razorpay" | "paytm">> & {
  razorpay?: Partial<MockGatewayConfig["razorpay"]>;
  paytm?: Partial<MockGatewayConfig["paytm"]>;
  allowRemote?: boolean;
};

export function createMockGateway(opts: MockGatewayOptions = {}): MockGateway {
  const config: MockGatewayConfig = {
    host: opts.host ?? DEFAULT_CONFIG.host,
    port: opts.port ?? DEFAULT_CONFIG.port,
    razorpay: { ...DEFAULT_CONFIG.razorpay, ...opts.razorpay },
    paytm: { ...DEFAULT_CONFIG.paytm, ...opts.paytm },
  };
  assertSafeConfig(config, opts.allowRemote);

  const webhooks = new WebhookLog();
  const razorpay = new RazorpayMock(config.razorpay, webhooks);
  const paytm = new PaytmMock(config.paytm, webhooks);
  const routes: Route[] = [
    ...razorpay.routes(),
    ...paytm.routes(),
    route("GET", "/mock/health", () => ({ body: { ok: true } })),
    route("GET", "/mock/webhooks", () => ({ body: webhooks.deliveries })),
    route("POST", "/mock/webhooks/:id/redeliver", async (ctx) => {
      const d = await webhooks.redeliver(ctx.params.id!);
      if (!d) throw new HttpError(404, { error: "unknown delivery" });
      return { body: d };
    }),
    route("POST", "/mock/reset", () => {
      razorpay.reset();
      paytm.reset();
      webhooks.clear();
      return { body: { ok: true } };
    }),
  ];

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://mock.local");
      for (const r of routes) {
        const m = req.method === r.method ? r.pattern.exec(url.pathname) : null;
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]!]));
        const out = await r.handler({ req, params, query: url.searchParams, rawBody: await readBody(req) });
        sendJson(res, out.status ?? 200, out.body);
        return;
      }
      sendJson(res, 404, { error: "not found" });
    } catch (e) {
      if (e instanceof HttpError) sendJson(res, e.status, e.body);
      else sendJson(res, 500, { error: "mock internal error" });
    }
  });

  return {
    server,
    razorpay,
    paytm,
    webhooks,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(config.port, config.host, () => {
          const { address, port } = server.address() as AddressInfo;
          resolve(`http://${address.includes(":") ? `[${address}]` : address}:${port}`);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
