import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

function deriveKey(secret: string): Buffer {
  return createHash("sha256").update(secret).digest();
}

export function encryptSecret(plaintext: string, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(secret), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(".");
}

export function decryptSecret(ciphertext: string, secret: string): string {
  const parts = ciphertext.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Unsupported encrypted secret format");
  }
  const ivPart = parts[1];
  const tagPart = parts[2];
  const dataPart = parts[3];
  if (ivPart === undefined || tagPart === undefined || dataPart === undefined) {
    throw new Error("Malformed encrypted secret");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    deriveKey(secret),
    Buffer.from(ivPart, "base64url"),
  );
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(dataPart, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

export function hashKey(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function randomToken(byteLength = 24): string {
  return randomBytes(byteLength).toString("base64url");
}

export function safeEqual(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

export interface SignedSessionClaims {
  readonly sub: string;
  readonly role: string;
  readonly name: string;
  readonly exp: number;
}

interface SessionPayload {
  readonly sub: string;
  readonly role: string;
  readonly name: string;
  readonly exp: number;
}

function sign(value: string, secret: string): string {
  return createHmac("sha256", secret).update(value).digest("base64url");
}

export function createSessionToken(
  secret: string,
  claims: Omit<SignedSessionClaims, "exp">,
  ttlMs: number,
  nowMs = Date.now(),
): string {
  const payload: SessionPayload = {
    sub: claims.sub,
    role: claims.role,
    name: claims.name,
    exp: nowMs + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded, secret)}`;
}

export function verifySessionToken(
  token: string,
  secret: string,
  nowMs = Date.now(),
): SignedSessionClaims | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, signature] = parts;
  if (encoded === undefined || signature === undefined) return null;
  const expected = sign(encoded, secret);
  if (!safeEqual(signature, expected)) return null;
  try {
    const raw = Buffer.from(encoded, "base64url").toString("utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.sub !== "string" ||
      typeof record.role !== "string" ||
      typeof record.name !== "string" ||
      typeof record.exp !== "number"
    ) {
      return null;
    }
    if (record.exp <= nowMs) return null;
    return { sub: record.sub, role: record.role, name: record.name, exp: record.exp };
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

export function maskPincode(pincode: string): string {
  if (pincode.length <= 2) return "••";
  return `${"•".repeat(Math.max(0, pincode.length - 3))}${pincode.slice(-3)}`;
}

export function maskPhone(phone: string): string {
  if (phone.length <= 4) return "••••";
  return `${"•".repeat(Math.max(0, phone.length - 4))}${phone.slice(-4)}`;
}

export function maskName(name: string): string {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "Customer";
  const parts = trimmed.split(/\s+/);
  const first = parts[0] ?? "";
  return first.length > 1 ? `${first.slice(0, 1)}${"•".repeat(first.length - 1)}` : "•";
}
