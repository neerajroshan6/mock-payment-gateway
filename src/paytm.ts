import type { MockGatewayConfig } from "./config.js";
import { paytmParamString, paytmSign, paytmVerify, randomId } from "./crypto.js";
import { HttpError, parseJsonBody, route, type Route } from "./http.js";
import type { FireOptions, WebhookLog } from "./webhooks.js";

interface Txn {
  orderId: string;
  txnToken: string;
  amount: string;
  currency: string;
  custId: string;
  status: "PENDING" | "TXN_SUCCESS" | "TXN_FAILURE";
  txnId?: string;
  bankTxnId?: string;
  txnDate?: string;
}

const RESULT = {
  PENDING: { resultStatus: "PENDING", resultCode: "402", resultMsg: "Transaction pending (mock)" },
  TXN_SUCCESS: { resultStatus: "TXN_SUCCESS", resultCode: "01", resultMsg: "Txn Success" },
  TXN_FAILURE: { resultStatus: "TXN_FAILURE", resultCode: "227", resultMsg: "Payment failed (mock)" },
} as const;

/** Raw text of the top-level "body" member, so the signature is checked over the exact bytes sent. */
function signedBodyText(raw: string): string | undefined {
  const m = /^\s*\{\s*"head"\s*:\s*\{[^{}]*\}\s*,\s*"body"\s*:\s*([\s\S]*)\}\s*$/.exec(raw);
  return m?.[1]?.trimEnd();
}

export class PaytmMock {
  readonly txns = new Map<string, Txn>();

  constructor(private readonly config: MockGatewayConfig["paytm"], private readonly log: WebhookLog) {}

  private verifiedBody(raw: string): Record<string, unknown> {
    const parsed = parseJsonBody(raw);
    const signature = (parsed.head as Record<string, unknown> | undefined)?.signature;
    // Exact body bytes when head precedes body; else the compact serialization most clients sign.
    const candidates = [signedBodyText(raw), parsed.body === undefined ? undefined : JSON.stringify(parsed.body)];
    const ok = typeof signature === "string" && candidates.some((t) => t !== undefined && paytmVerify(t, this.config.merchantKey, signature));
    if (!ok) {
      throw new HttpError(200, { head: {}, body: { resultInfo: { resultStatus: "F", resultCode: "2005", resultMsg: "Checksum provided is invalid" } } });
    }
    return parsed.body as Record<string, unknown>;
  }

  private signed(body: Record<string, unknown>) {
    const text = JSON.stringify(body);
    return { head: { responseTimestamp: String(Date.now()), version: "v1", signature: paytmSign(text, this.config.merchantKey) }, body };
  }

  private statusBody(t: Txn) {
    return {
      resultInfo: RESULT[t.status],
      txnId: t.txnId ?? "",
      bankTxnId: t.bankTxnId ?? "",
      orderId: t.orderId,
      txnAmount: t.amount,
      txnType: "SALE",
      gatewayName: "MOCK",
      mid: this.config.mid,
      paymentMode: "UPI",
      txnDate: t.txnDate ?? "",
    };
  }

  async pay(orderId: string, body: Record<string, unknown>) {
    const t = this.txns.get(orderId);
    if (!t) throw new HttpError(404, { error: "unknown orderId" });
    if (t.status === "TXN_SUCCESS") throw new HttpError(400, { error: "order already paid" });
    t.status = body.outcome === "TXN_FAILURE" ? "TXN_FAILURE" : body.outcome === "PENDING" ? "PENDING" : "TXN_SUCCESS";
    t.txnId = randomId("MOCKTXN", 16);
    t.bankTxnId = randomId("", 12);
    t.txnDate = new Date().toISOString().replace("T", " ").slice(0, 21);

    let webhook: string | undefined;
    if (this.config.webhookUrl) {
      const fields: Record<string, string> = {
        MID: this.config.mid,
        ORDERID: t.orderId,
        TXNID: t.txnId,
        TXNAMOUNT: t.amount,
        CURRENCY: t.currency,
        STATUS: t.status,
        RESPCODE: RESULT[t.status].resultCode,
        RESPMSG: RESULT[t.status].resultMsg,
        TXNDATE: t.txnDate,
        GATEWAYNAME: "MOCK",
        BANKTXNID: t.bankTxnId,
        PAYMENTMODE: "UPI",
      };
      fields.CHECKSUMHASH = paytmSign(paytmParamString(fields), this.config.merchantKey);
      const fire: FireOptions = { deliveries: Number(body.deliveries ?? 1), concurrent: body.concurrent === true };
      const d = await this.log.fire(
        { gateway: "paytm", event: t.status, url: this.config.webhookUrl, headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() },
        fire,
      );
      webhook = d.id;
    }
    return { status: this.statusBody(t), webhooks: webhook ? [webhook] : [] };
  }

  routes(): Route[] {
    return [
      route("POST", "/theia/api/v1/initiateTransaction", (ctx) => {
        const b = this.verifiedBody(ctx.rawBody);
        const orderId = ctx.query.get("orderId");
        if (ctx.query.get("mid") !== this.config.mid || b.mid !== this.config.mid || !orderId || b.orderId !== orderId) {
          throw new HttpError(200, { head: {}, body: { resultInfo: { resultStatus: "F", resultCode: "501", resultMsg: "mid or orderId mismatch" } } });
        }
        const amount = (b.txnAmount as { value?: string; currency?: string } | undefined) ?? {};
        if (!amount.value || !/^\d+(\.\d{1,2})?$/.test(amount.value)) {
          throw new HttpError(200, { head: {}, body: { resultInfo: { resultStatus: "F", resultCode: "1007", resultMsg: "Invalid txnAmount" } } });
        }
        const txn: Txn = {
          orderId,
          txnToken: randomId("", 32),
          amount: amount.value,
          currency: amount.currency ?? "INR",
          custId: String((b.userInfo as { custId?: string } | undefined)?.custId ?? ""),
          status: "PENDING",
        };
        this.txns.set(orderId, txn);
        return { body: this.signed({ resultInfo: { resultStatus: "S", resultCode: "0000", resultMsg: "Success" }, txnToken: txn.txnToken, isPromoCodeValid: false, authenticated: false }) };
      }),
      route("POST", "/v3/order/status", (ctx) => {
        const b = this.verifiedBody(ctx.rawBody);
        const t = typeof b.orderId === "string" ? this.txns.get(b.orderId) : undefined;
        if (!t || b.mid !== this.config.mid) {
          return { body: this.signed({ resultInfo: { resultStatus: "TXN_FAILURE", resultCode: "334", resultMsg: "Invalid Order Id" } }) };
        }
        return { body: this.signed(this.statusBody(t)) };
      }),
      route("POST", "/mock/paytm/orders/:id/pay", async (ctx) => ({ body: await this.pay(decodeURIComponent(ctx.params.id!), parseJsonBody(ctx.rawBody)) })),
    ];
  }

  reset(): void {
    this.txns.clear();
  }
}
