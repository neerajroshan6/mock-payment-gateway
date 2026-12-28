import type { MockGatewayConfig } from "./config.js";
import { hmacHex, randomId, safeEqual } from "./crypto.js";
import { HttpError, parseJsonBody, route, type Route, type RouteContext } from "./http.js";
import type { FireOptions, WebhookLog } from "./webhooks.js";

interface Order {
  id: string;
  entity: "order";
  amount: number;
  amount_paid: number;
  amount_due: number;
  currency: string;
  receipt: string | null;
  status: "created" | "attempted" | "paid";
  attempts: number;
  notes: Record<string, string>;
  created_at: number;
}

interface Payment {
  id: string;
  entity: "payment";
  amount: number;
  currency: string;
  status: "captured" | "failed";
  order_id: string;
  method: string;
  captured: boolean;
  email: string;
  contact: string;
  vpa: string | null;
  error_code: string | null;
  error_description: string | null;
  created_at: number;
}

export class RazorpayMock {
  readonly orders = new Map<string, Order>();
  readonly payments = new Map<string, Payment>();

  constructor(private readonly config: MockGatewayConfig["razorpay"], private readonly log: WebhookLog) {}

  private authenticate({ req }: RouteContext): void {
    const header = req.headers.authorization ?? "";
    const expected = "Basic " + Buffer.from(`${this.config.keyId}:${this.config.keySecret}`).toString("base64");
    if (!safeEqual(header, expected)) {
      throw new HttpError(401, { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } });
    }
  }

  private order(id: string): Order {
    const o = this.orders.get(id);
    if (!o) throw new HttpError(400, { error: { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" } });
    return o;
  }

  /** Signature the Checkout handler returns: hex HMAC(order_id|payment_id, key_secret). */
  checkoutSignature(orderId: string, paymentId: string): string {
    return hmacHex(this.config.keySecret, `${orderId}|${paymentId}`);
  }

  async pay(orderId: string, body: Record<string, unknown>) {
    const order = this.order(orderId);
    if (order.status === "paid") throw new HttpError(400, { error: "order already paid" });
    const failed = body.outcome === "failed";
    const now = Math.floor(Date.now() / 1000);
    const payment: Payment = {
      id: randomId("pay_"),
      entity: "payment",
      amount: order.amount,
      currency: order.currency,
      status: failed ? "failed" : "captured",
      order_id: order.id,
      method: typeof body.method === "string" ? body.method : "upi",
      captured: !failed,
      email: "payer@example.com",
      contact: "+919999999999",
      vpa: "payer@mockbank",
      error_code: failed ? "BAD_REQUEST_ERROR" : null,
      error_description: failed ? "Payment failed (mock)" : null,
      created_at: now,
    };
    this.payments.set(payment.id, payment);
    order.attempts += 1;
    if (failed) order.status = "attempted";
    else Object.assign(order, { status: "paid", amount_paid: order.amount, amount_due: 0 });

    const fire: FireOptions = { deliveries: Number(body.deliveries ?? 1), concurrent: body.concurrent === true };
    const webhooks = [];
    if (this.config.webhookUrl) {
      webhooks.push(await this.fireEvent(failed ? "payment.failed" : "payment.captured", { payment: { entity: payment } }, fire));
      if (!failed) webhooks.push(await this.fireEvent("order.paid", { payment: { entity: payment }, order: { entity: order } }, fire));
    }
    const checkout = failed
      ? { error: { code: payment.error_code, description: payment.error_description, metadata: { order_id: order.id, payment_id: payment.id } } }
      : { razorpay_payment_id: payment.id, razorpay_order_id: order.id, razorpay_signature: this.checkoutSignature(order.id, payment.id) };
    return { checkout, payment, webhooks: webhooks.map((w) => w.id) };
  }

  private fireEvent(event: string, payload: Record<string, unknown>, opts: FireOptions) {
    const body = JSON.stringify({
      entity: "event",
      account_id: "acc_mock00000000",
      event,
      contains: Object.keys(payload),
      payload,
      created_at: Math.floor(Date.now() / 1000),
    });
    return this.log.fire(
      {
        gateway: "razorpay",
        event,
        url: this.config.webhookUrl!,
        body,
        headers: {
          "content-type": "application/json",
          "x-razorpay-signature": hmacHex(this.config.webhookSecret, body),
          "x-razorpay-event-id": randomId("evt_"),
        },
      },
      opts,
    );
  }

  routes(): Route[] {
    return [
      route("POST", "/v1/orders", (ctx) => {
        this.authenticate(ctx);
        const b = parseJsonBody(ctx.rawBody);
        if (!Number.isInteger(b.amount) || (b.amount as number) < 100) {
          throw new HttpError(400, { error: { code: "BAD_REQUEST_ERROR", description: "amount must be an integer of at least 100 paise" } });
        }
        const order: Order = {
          id: randomId("order_"),
          entity: "order",
          amount: b.amount as number,
          amount_paid: 0,
          amount_due: b.amount as number,
          currency: typeof b.currency === "string" ? b.currency : "INR",
          receipt: typeof b.receipt === "string" ? b.receipt : null,
          status: "created",
          attempts: 0,
          notes: (b.notes as Record<string, string>) ?? {},
          created_at: Math.floor(Date.now() / 1000),
        };
        this.orders.set(order.id, order);
        return { body: order };
      }),
      route("GET", "/v1/orders/:id", (ctx) => {
        this.authenticate(ctx);
        return { body: this.order(ctx.params.id!) };
      }),
      route("GET", "/v1/orders/:id/payments", (ctx) => {
        this.authenticate(ctx);
        const items = [...this.payments.values()].filter((p) => p.order_id === this.order(ctx.params.id!).id);
        return { body: { entity: "collection", count: items.length, items } };
      }),
      route("GET", "/v1/payments/:id", (ctx) => {
        this.authenticate(ctx);
        const p = this.payments.get(ctx.params.id!);
        if (!p) throw new HttpError(400, { error: { code: "BAD_REQUEST_ERROR", description: "The id provided does not exist" } });
        return { body: p };
      }),
      route("POST", "/mock/razorpay/orders/:id/pay", async (ctx) => ({ body: await this.pay(ctx.params.id!, parseJsonBody(ctx.rawBody)) })),
    ];
  }

  reset(): void {
    this.orders.clear();
    this.payments.clear();
  }
}
