export interface MockGatewayConfig {
  host: string;
  port: number;
  razorpay: { keyId: string; keySecret: string; webhookSecret: string; webhookUrl?: string };
  paytm: { mid: string; merchantKey: string; webhookUrl?: string };
}

// Fake credentials so the mock runs with no setup. They authenticate only against this mock.
export const DEFAULT_CONFIG: MockGatewayConfig = {
  host: "127.0.0.1",
  port: 4010,
  razorpay: { keyId: "rzp_test_mock000000000", keySecret: "mock_key_secret", webhookSecret: "mock_webhook_secret" },
  paytm: { mid: "MOCKMID00000000000", merchantKey: "mockmerchantkey1" },
};

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** Throws when the config looks like production or exposes the mock beyond this machine. */
export function assertSafeConfig(config: MockGatewayConfig, allowRemote = false): void {
  if (/^rzp_live_/i.test(config.razorpay.keyId)) {
    throw new Error("Refusing to start: Razorpay key id looks live (rzp_live_). Use rzp_test_ or the mock defaults.");
  }
  if (Buffer.byteLength(config.paytm.merchantKey) !== 16) throw new Error("Paytm merchant key must be 16 bytes");
  if (!LOOPBACK.has(config.host) && !allowRemote) {
    throw new Error(`Refusing to bind ${config.host}: set MOCK_GATEWAY_ALLOW_REMOTE=1 to expose the mock beyond loopback.`);
  }
}

/** Reads MOCK_* environment variables over the defaults. */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): MockGatewayConfig {
  const d = DEFAULT_CONFIG;
  return {
    host: env.MOCK_GATEWAY_HOST ?? d.host,
    port: env.MOCK_GATEWAY_PORT ? Number(env.MOCK_GATEWAY_PORT) : d.port,
    razorpay: {
      keyId: env.MOCK_RAZORPAY_KEY_ID ?? d.razorpay.keyId,
      keySecret: env.MOCK_RAZORPAY_KEY_SECRET ?? d.razorpay.keySecret,
      webhookSecret: env.MOCK_RAZORPAY_WEBHOOK_SECRET ?? d.razorpay.webhookSecret,
      webhookUrl: env.MOCK_RAZORPAY_WEBHOOK_URL,
    },
    paytm: {
      mid: env.MOCK_PAYTM_MID ?? d.paytm.mid,
      merchantKey: env.MOCK_PAYTM_MERCHANT_KEY ?? d.paytm.merchantKey,
      webhookUrl: env.MOCK_PAYTM_WEBHOOK_URL,
    },
  };
}
