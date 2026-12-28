import type { IncomingMessage, ServerResponse } from "node:http";

const MAX_BODY = 1_000_000;

export class HttpError extends Error {
  constructor(public readonly status: number, public readonly body: unknown) {
    super(typeof body === "string" ? body : JSON.stringify(body));
  }
}

export function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      // Over the limit: answer 413 now and discard the rest so the client still reads the response.
      if (size > MAX_BODY) reject(new HttpError(413, { error: "body too large" }));
      else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function parseJsonBody(raw: string): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    // Falls through to the 400 below.
  }
  throw new HttpError(400, { error: "body must be a JSON object" });
}

export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

export interface RouteContext {
  req: IncomingMessage;
  params: Record<string, string>;
  query: URLSearchParams;
  rawBody: string;
}

export type Handler = (ctx: RouteContext) => Promise<{ status?: number; body: unknown }> | { status?: number; body: unknown };

export interface Route {
  method: string;
  pattern: RegExp;
  keys: string[];
  handler: Handler;
}

/** Compiles "/v1/orders/:id" into a matcher. */
export function route(method: string, path: string, handler: Handler): Route {
  const keys: string[] = [];
  const pattern = new RegExp(
    "^" + path.replace(/:([a-zA-Z]+)/g, (_, k: string) => (keys.push(k), "([^/]+)")) + "$",
  );
  return { method, pattern, keys, handler };
}
