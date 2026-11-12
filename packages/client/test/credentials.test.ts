import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { forgetCredentials, keychainStore, readAccount, readCredentials, saveCredentials } from "../src/Credentials.ts";

// A stand-in for /usr/bin/security that keeps the item in a file and records every argv.
const fakeSecurity = (dir: string) => {
  const bin = join(dir, "security");
  writeFileSync(
    bin,
    `#!/bin/sh
item="${dir}/item"
echo "$*" >> "${dir}/argv"
case "$1" in
  -i) read -r line; echo "$line" >> "${dir}/stdin"; echo "$line" | sed -n 's/.* -w \\([^ ]*\\)$/\\1/p' > "$item" ;;
  find-generic-password) [ -s "$item" ] && cat "$item" || exit 44 ;;
  delete-generic-password) rm -f "$item" ;;
esac
`,
  );
  chmodSync(bin, 0o755);
  return bin;
};

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wb-cred-"));
  process.env.WARMBUILD_CREDENTIALS = join(dir, "credentials.json");
});
afterEach(() => {
  delete process.env.WARMBUILD_CREDENTIALS;
});

const credentials = { token: "wbt_secret_token_123", tenant: "acme", expiresAt: Date.now() + 86_400_000, cacheUrl: "https://cache.test" };

describe("Keychain credentials", () => {
  it("keeps the token in the Keychain and out of files and argv", () => {
    const store = keychainStore(fakeSecurity(dir));
    saveCredentials(credentials, store);
    expect(readFileSync(join(dir, "credentials.json"), "utf8")).not.toContain(credentials.token);
    expect(readFileSync(join(dir, "argv"), "utf8")).not.toContain(credentials.token);
    expect(readFileSync(join(dir, "stdin"), "utf8")).toContain("add-generic-password -U -s warmbuild -a api-token");
    expect(readCredentials(store)).toEqual(credentials);
    expect(readAccount()).toEqual({ tenant: "acme", expiresAt: credentials.expiresAt, cacheUrl: "https://cache.test" });
  });

  it("moves a token an older client left in the file into the Keychain", () => {
    writeFileSync(join(dir, "credentials.json"), JSON.stringify(credentials));
    const store = keychainStore(fakeSecurity(dir));
    expect(readCredentials(store)?.token).toBe(credentials.token);
    expect(readFileSync(join(dir, "credentials.json"), "utf8")).not.toContain(credentials.token);
    expect(readFileSync(join(dir, "item"), "utf8").trim()).toBe(credentials.token);
  });

  it("refuses a token it cannot pass safely, and forgets", () => {
    const store = keychainStore(fakeSecurity(dir));
    expect(() => saveCredentials({ ...credentials, token: "bad token\nadd" }, store)).toThrow(/unexpected format/);
    saveCredentials(credentials, store);
    forgetCredentials(store);
    expect(readCredentials(store)).toBeUndefined();
    expect(existsSync(join(dir, "item"))).toBe(false);
  });

  it("treats an expired token as none", () => {
    const store = keychainStore(fakeSecurity(dir));
    saveCredentials({ ...credentials, expiresAt: Date.now() - 1 }, store);
    expect(readCredentials(store)).toBeUndefined();
  });
});
