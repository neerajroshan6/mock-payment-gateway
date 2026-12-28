import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { assertSafeConfig, createMockGateway, DEFAULT_CONFIG, paytmParamString, paytmSign, paytmVerify, type MockGateway } from "../src/index.js";

type Received = { path: string; headers: Record<string, string | string[] | undefined>; body: string };
let receiver: Server;
let received: Received[] = [];
let receiverUrl = "";
let gw: MockGateway;
let base = "";

const { keyId, keySecret, webhookSecret } = DEFAULT_CONFIG.razorpay;
const { mid, merchantKey } = DEFAULT_CONFIG.paytm;
const auth = { authorization: "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64"), "content-type": "application/json" };
const post = (path: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
  fetch(base + path, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });

beforeAll(async () => {
  receiver = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ path: req.url ?? "", headers: req.headers, body });
      res.end("ok");
    });
  });
  await new Promise<void>((r) => receiver.listen(0, "127.0.0.1", r));
  receiverUrl = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`;
  gw = createMockGateway({ port: 0, razorpay: { webhookUrl: `${receiverUrl}/rzp` }, paytm: { webhookUrl: `${receiverUrl}/paytm` } });
  base = await gw.listen();
});
afterAll(async () => {
  await gw.close();
  receiver.closeAllConnections();
  await new Promise((r) => receiver.close(r));
});
afterEach(async () => {
  await post("/mock/reset", {});
  received = [];
});

describe("razorpay", () => {
  const createOrder = async () => (await (await post("/v1/orders", { amount: 49900, receipt: "rcpt_1" }, auth)).json()) as { id: string; status: string };

  it("requires basic auth", async () => {
    expect((await post("/v1/orders", { amount: 49900 })).status).toBe(401);
  });

  it("creates an order, pays it, and fires signed webhooks", async () => {
    const order = await createOrder();
    expect(order).toMatchObject({ status: "created" });
    const paid = await (await post(`/mock/razorpay/orders/${order.id}/pay`, {})).json();

    const expectedSig = createHmac("sha256", keySecret).update(`${order.id}|${paid.checkout.razorpay_payment_id}`).digest("hex");
    expect(paid.checkout.razorpay_signature).toBe(expectedSig);

    expect(received.map((r) => JSON.parse(r.body).event)).toEqual(["payment.captured", "order.paid"]);
    for (const r of received) {
      expect(r.headers["x-razorpay-signature"]).toBe(createHmac("sha256", webhookSecret).update(r.body).digest("hex"));
      expect(r.headers["x-razorpay-event-id"]).toMatch(/^evt_/);
    }
    const fetched = await (await fetch(`${base}/v1/orders/${order.id}`, { headers: auth })).json();
    expect(fetched).toMatchObject({ status: "paid", amount_due: 0 });
  });

  it("simulates failure", async () => {
    const order = await createOrder();
    const paid = await (await post(`/mock/razorpay/orders/${order.id}/pay`, { outcome: "failed" })).json();
    expect(paid.checkout.error.code).toBe("BAD_REQUEST_ERROR");
    expect(received.map((r) => JSON.parse(r.body).event)).toEqual(["payment.failed"]);
  });

  it("sends identical concurrent duplicates and redelivers byte-for-byte", async () => {
    const order = await createOrder();
    const paid = await (await post(`/mock/razorpay/orders/${order.id}/pay`, { deliveries: 3, concurrent: true })).json();
    const captured = received.filter((r) => JSON.parse(r.body).event === "payment.captured");
    expect(captured).toHaveLength(3);
    expect(new Set(captured.map((r) => r.body + r.headers["x-razorpay-event-id"])).size).toBe(1);

    received = [];
    await post(`/mock/webhooks/${paid.webhooks[0]}/redeliver`, {});
    expect(received[0]!.body).toBe(captured[0]!.body);
    const log = await (await fetch(`${base}/mock/webhooks`)).json();
    expect(log[0].attempts).toHaveLength(4);
    expect(log[0].attempts.every((a: { status: number }) => a.status === 200)).toBe(true);
  });

  it("rejects double payment and unknown ids", async () => {
    const order = await createOrder();
    await post(`/mock/razorpay/orders/${order.id}/pay`, {});
    expect((await post(`/mock/razorpay/orders/${order.id}/pay`, {})).status).toBe(400);
    expect((await fetch(`${base}/v1/payments/pay_nope`, { headers: auth })).status).toBe(400);
  });
});

describe("paytm", () => {
  const signedRequest = (body: Record<string, unknown>) => {
    const text = JSON.stringify(body);
    return `{"head":{"signature":"${paytmSign(text, merchantKey)}"},"body":${text}}`;
  };

  it("initiates, pays, fires a checksummed form webhook, and reports signed status", async () => {
    const init = await (await post(`/theia/api/v1/initiateTransaction?mid=${mid}&orderId=ORD-P1`, signedRequest({
      mid, orderId: "ORD-P1", txnAmount: { value: "499.00", currency: "INR" }, userInfo: { custId: "CUST-1" },
    }))).json();
    expect(init.body.resultInfo.resultStatus).toBe("S");
    expect(paytmVerify(JSON.stringify(init.body), merchantKey, init.head.signature)).toBe(true);

    await post("/mock/paytm/orders/ORD-P1/pay", {});
    expect(received).toHaveLength(1);
    const fields = Object.fromEntries(new URLSearchParams(received[0]!.body));
    expect(fields).toMatchObject({ ORDERID: "ORD-P1", STATUS: "TXN_SUCCESS", TXNAMOUNT: "499.00", MID: mid });
    expect(paytmVerify(paytmParamString(fields), merchantKey, fields.CHECKSUMHASH!)).toBe(true);

    const status = await (await post("/v3/order/status", signedRequest({ mid, orderId: "ORD-P1" }))).json();
    expect(status.body.resultInfo.resultStatus).toBe("TXN_SUCCESS");
    expect(status.body.txnId).toBe(fields.TXNID);
  });

  it("accepts body-first requests signed over the compact body", async () => {
    const body = { mid, orderId: "ORD-P2", txnAmount: { value: "10.00" } };
    const raw = JSON.stringify({ body, head: { signature: paytmSign(JSON.stringify(body), merchantKey) } });
    const r = await (await post(`/theia/api/v1/initiateTransaction?mid=${mid}&orderId=ORD-P2`, raw)).json();
    expect(r.body.resultInfo.resultStatus).toBe("S");
  });

  it("rejects bad checksums", async () => {
    const r = await (await post(`/theia/api/v1/initiateTransaction?mid=${mid}&orderId=X`, { head: { signature: "bad" }, body: { mid, orderId: "X" } })).json();
    expect(r.body.resultInfo.resultCode).toBe("2005");
  });
});

describe("safety", () => {
  it("refuses live Razorpay keys", () => {
    expect(() => createMockGateway({ razorpay: { keyId: "rzp_live_abc" } })).toThrow(/live/);
  });
  it("refuses non-loopback binds unless allowed", () => {
    expect(() => assertSafeConfig({ ...DEFAULT_CONFIG, host: "0.0.0.0" })).toThrow(/ALLOW_REMOTE/);
    expect(() => assertSafeConfig({ ...DEFAULT_CONFIG, host: "0.0.0.0" }, true)).not.toThrow();
  });
  it("rejects oversized and malformed bodies", async () => {
    expect((await post("/v1/orders", "{not json", auth)).status).toBe(400);
    expect((await post("/v1/orders", "x".repeat(1_100_000), auth)).status).toBe(413);
  });
});
