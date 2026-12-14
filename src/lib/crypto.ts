import crypto from "crypto";

const JWT_SECRET = process.env.JWT_SECRET ?? "vn-sports-nutrition-dev-jwt-secret-change-in-vault-2026";
const WEBHOOK_HMAC_SECRET = process.env.WEBHOOK_HMAC_SECRET ?? "vn-ecommerce-hmac-secret-2026";
const PII_HASH_SALT = process.env.PII_HASH_SALT ?? "vn-pii-minimization-salt-2026";

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const record = value as Record<string, unknown>;
    return Object.keys(record)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = sortDeep(record[key]);
        return acc;
      }, {});
  }
  if (value instanceof Date) return value.toISOString();
  return value;
}

export function canonicalHash(obj: unknown): string {
  return sha256Hex(JSON.stringify(sortDeep(obj)));
}

export function hashPii(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const normalized = raw.trim().toLowerCase();
  if (!normalized) return null;
  return sha256Hex(`${PII_HASH_SALT}:${normalized}`);
}

export function signWebhookPayload(
  rawBody: string,
  timestampSec: number | string,
  secret = WEBHOOK_HMAC_SECRET
): string {
  return crypto
    .createHmac("sha256", secret)
    .update(`${timestampSec}.${rawBody}`, "utf8")
    .digest("hex");
}

export function verifyWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | null;
  timestampHeader: string | null;
  secret?: string;
  maxSkewSeconds?: number;
  nowMs?: number;
}): { valid: boolean; reason?: string } {
  const {
    rawBody,
    signatureHeader,
    timestampHeader,
    secret = WEBHOOK_HMAC_SECRET,
    maxSkewSeconds = 300,
    nowMs = Date.now(),
  } = params;

  if (!signatureHeader) {
    return { valid: false, reason: "Missing webhook signature header" };
  }

  // Support both timestamped HMAC (`t=...,v1=...` or separate X-Webhook-Timestamp) and Shopify base64/hex HMAC
  if (timestampHeader) {
    const ts = Number.parseInt(timestampHeader, 10);
    if (Number.isNaN(ts)) {
      return { valid: false, reason: "Invalid webhook timestamp header" };
    }
    const skewSec = Math.abs(Math.floor(nowMs / 1000) - ts);
    if (skewSec > maxSkewSeconds) {
      return { valid: false, reason: `Webhook timestamp outside ${maxSkewSeconds}s replay window` };
    }
    const expectedHex = signWebhookPayload(rawBody, ts, secret);
    const cleaned = signatureHeader.replace(/^sha256=/i, "").trim();
    if (cleaned.length !== expectedHex.length) {
      return { valid: false, reason: "Webhook signature length mismatch" };
    }
    const ok = crypto.timingSafeEqual(Buffer.from(cleaned, "utf8"), Buffer.from(expectedHex, "utf8"));
    return ok ? { valid: true } : { valid: false, reason: "Invalid HMAC signature" };
  }

  // Fallback for Shopify/Haravan raw-body HMAC (hex or base64)
  const expectedHex = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const expectedB64 = crypto.createHmac("sha256", secret).update(rawBody, "utf8").digest("base64");
  const cleaned = signatureHeader.replace(/^sha256=/i, "").trim();

  if (
    cleaned.length === expectedHex.length &&
    crypto.timingSafeEqual(Buffer.from(cleaned, "utf8"), Buffer.from(expectedHex, "utf8"))
  ) {
    return { valid: true };
  }
  if (
    cleaned.length === expectedB64.length &&
    crypto.timingSafeEqual(Buffer.from(cleaned, "utf8"), Buffer.from(expectedB64, "utf8"))
  ) {
    return { valid: true };
  }
  return { valid: false, reason: "Invalid webhook HMAC signature" };
}

export interface JwtClaims {
  sub: string;
  email: string;
  role: string;
  influencerId?: string | null;
  managedRegion?: string | null;
  mfaVerified: boolean;
  locale: "vi" | "en";
  iat: number;
  exp: number;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function base64UrlDecode(input: string): string {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + "=".repeat(padLen), "base64").toString("utf8");
}

export function signJwt(
  claims: Omit<JwtClaims, "iat" | "exp">,
  ttlSeconds = 60 * 60 * 12
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: JwtClaims = {
    ...claims,
    iat: now,
    exp: now + ttlSeconds,
  };
  const headerB64 = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadB64 = base64UrlEncode(JSON.stringify(payload));
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto
    .createHmac("sha256", JWT_SECRET)
    .update(signingInput, "utf8")
    .digest();
  return `${signingInput}.${base64UrlEncode(sig)}`;
}

export function verifyJwt(token: string): JwtClaims | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const signingInput = `${headerB64}.${payloadB64}`;
    const expectedSig = base64UrlEncode(
      crypto.createHmac("sha256", JWT_SECRET).update(signingInput, "utf8").digest()
    );
    if (
      sigB64.length !== expectedSig.length ||
      !crypto.timingSafeEqual(Buffer.from(sigB64, "utf8"), Buffer.from(expectedSig, "utf8"))
    ) {
      return null;
    }
    const decoded = JSON.parse(base64UrlDecode(payloadB64)) as JwtClaims;
    const now = Math.floor(Date.now() / 1000);
    if (decoded.exp < now) return null;
    return decoded;
  } catch {
    return null;
  }
}
