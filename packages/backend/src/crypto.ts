import { Protocol } from "@warmbuild/api";

const utf8 = new TextEncoder();

export const sha256 = async (bytes: Uint8Array | string): Promise<Uint8Array> =>
  new Uint8Array(
    await crypto.subtle.digest("SHA-256", typeof bytes === "string" ? utf8.encode(bytes) : bytes),
  );

export const sha256Hex = async (bytes: Uint8Array | string): Promise<string> =>
  Protocol.toHex(await sha256(bytes));

export const base64url = (bytes: Uint8Array | string): string => {
  const b = typeof bytes === "string" ? utf8.encode(bytes) : bytes;
  let s = "";
  for (const c of b) s += String.fromCharCode(c);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
};

export const fromBase64url = (text: string): Uint8Array => {
  const s = atob(
    text.replaceAll("-", "+").replaceAll("_", "/") + "===".slice((text.length + 3) % 4),
  );
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

export const hmacKey = (secret: string) =>
  crypto.subtle.importKey("raw", utf8.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);

export const randomToken = (prefix: string, bytes = 32): string => {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return `${prefix}${base64url(b)}`;
};

// Signed, expiring JSON: `<payload>.<signature>`, both base64url, HMAC-SHA256 over the payload.
export const signJson = async (secret: string, value: unknown): Promise<string> => {
  const payload = base64url(JSON.stringify(value));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), utf8.encode(payload));
  return `${payload}.${base64url(new Uint8Array(sig))}`;
};

export const verifyJson = async (secret: string, token: string): Promise<unknown> => {
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return undefined;
  let signature: Uint8Array;
  try {
    signature = fromBase64url(sig);
  } catch {
    return undefined;
  }
  const ok = await crypto.subtle.verify(
    "HMAC",
    await hmacKey(secret),
    signature,
    utf8.encode(payload),
  );
  if (!ok) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(fromBase64url(payload)));
  } catch {
    return undefined;
  }
};
