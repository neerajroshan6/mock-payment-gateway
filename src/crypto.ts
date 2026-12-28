import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export const randomId = (prefix: string, length = 14): string =>
  prefix + Array.from(randomBytes(length), (b) => BASE62[b % 62]).join("");

export const hmacHex = (secret: string, data: string): string => createHmac("sha256", secret).update(data).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// Paytm checksum: base64(AES-128-CBC(sha256hex(data + "|" + salt) + salt)) with a fixed IV.
const PAYTM_IV = "@@@@&&&&####$$$$";
const hashWithSalt = (data: string, salt: string) => createHash("sha256").update(`${data}|${salt}`).digest("hex") + salt;

export function paytmParamString(params: Record<string, string>): string {
  return Object.keys(params)
    .filter((k) => k !== "CHECKSUMHASH")
    .sort()
    .map((k) => (params[k]!.toLowerCase() === "null" ? "" : params[k]))
    .join("|");
}

export function paytmSign(data: string, merchantKey: string): string {
  const salt = randomId("", 4);
  const cipher = createCipheriv("aes-128-cbc", Buffer.from(merchantKey), PAYTM_IV);
  return Buffer.concat([cipher.update(hashWithSalt(data, salt), "utf8"), cipher.final()]).toString("base64");
}

export function paytmVerify(data: string, merchantKey: string, checksum: string): boolean {
  try {
    const decipher = createDecipheriv("aes-128-cbc", Buffer.from(merchantKey), PAYTM_IV);
    const decoded = Buffer.concat([decipher.update(checksum, "base64"), decipher.final()]).toString("utf8");
    return decoded.length > 4 && safeEqual(decoded, hashWithSalt(data, decoded.slice(-4)));
  } catch {
    return false;
  }
}
