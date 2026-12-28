import { configFromEnv } from "./config.js";
import { createMockGateway } from "./server.js";

const config = configFromEnv();
try {
  const gw = createMockGateway({ ...config, allowRemote: process.env.MOCK_GATEWAY_ALLOW_REMOTE === "1" });
  const base = await gw.listen();
  console.log(`mock gateway listening on ${base}`);
  console.log(`  razorpay webhooks -> ${config.razorpay.webhookUrl ?? "(MOCK_RAZORPAY_WEBHOOK_URL not set)"}`);
  console.log(`  paytm webhooks    -> ${config.paytm.webhookUrl ?? "(MOCK_PAYTM_WEBHOOK_URL not set)"}`);
  const stop = () => void gw.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
