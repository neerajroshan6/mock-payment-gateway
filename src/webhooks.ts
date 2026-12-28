import { randomId } from "./crypto.js";

export interface WebhookDelivery {
  id: string;
  gateway: "razorpay" | "paytm";
  event: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  attempts: { at: string; status?: number; error?: string }[];
}

export interface FireOptions {
  /** Send the identical delivery this many times (same body, signature and event id). */
  deliveries?: number;
  /** Send repeated deliveries in parallel instead of one after another. */
  concurrent?: boolean;
}

export class WebhookLog {
  readonly deliveries: WebhookDelivery[] = [];

  async fire(d: Omit<WebhookDelivery, "id" | "attempts">, opts: FireOptions = {}): Promise<WebhookDelivery> {
    const delivery: WebhookDelivery = { ...d, id: randomId("whd_"), attempts: [] };
    this.deliveries.push(delivery);
    const count = Math.min(Math.max(1, opts.deliveries ?? 1), 20);
    if (opts.concurrent) await Promise.all(Array.from({ length: count }, () => this.send(delivery)));
    else for (let i = 0; i < count; i++) await this.send(delivery);
    return delivery;
  }

  /** Resends a recorded delivery byte-for-byte. */
  async redeliver(id: string): Promise<WebhookDelivery | undefined> {
    const delivery = this.deliveries.find((d) => d.id === id);
    if (delivery) await this.send(delivery);
    return delivery;
  }

  private async send(d: WebhookDelivery): Promise<void> {
    const attempt: WebhookDelivery["attempts"][number] = { at: new Date().toISOString() };
    d.attempts.push(attempt);
    try {
      const res = await fetch(d.url, { method: "POST", headers: d.headers, body: d.body, signal: AbortSignal.timeout(10_000) });
      attempt.status = res.status;
      await res.arrayBuffer();
    } catch (e) {
      attempt.error = e instanceof Error ? e.message : String(e);
    }
  }

  clear(): void {
    this.deliveries.length = 0;
  }
}
