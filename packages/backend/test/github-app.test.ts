import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { appJwt, importAppKey } from "../src/github-app.ts";
import { fromBase64url } from "../src/crypto.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

describe("GitHub App key", () => {
  for (const type of ["pkcs1", "pkcs8"] as const) {
    it(`signs app JWTs with a ${type} PEM`, async () => {
      const pem = privateKey.export({ type, format: "pem" }).toString();
      expect(pem).toContain(type === "pkcs1" ? "BEGIN RSA PRIVATE KEY" : "BEGIN PRIVATE KEY");
      const jwt = await appJwt("12345", await importAppKey(pem));
      const [header, payload, sig] = jwt.split(".");
      const ok = verify(
        "sha256",
        Buffer.from(`${header}.${payload}`),
        createPublicKey(publicKey.export({ type: "spki", format: "pem" })),
        fromBase64url(sig!),
      );
      expect(ok).toBe(true);
      const claims = JSON.parse(new TextDecoder().decode(fromBase64url(payload!)));
      expect(claims.iss).toBe("12345");
      expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    });
  }
});
