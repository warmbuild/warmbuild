import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Layer } from "effect";
import {
  forgetCredentials,
  readAccount,
  readCredentials,
  saveCredentials,
  SecretStore,
} from "../src/credentials.ts";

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

const credentials = {
  token: "wbt_secret_token_123",
  tenant: "acme",
  expiresAt: Date.now() + 86_400_000,
  cacheUrl: "https://cache.test",
};

// A fresh directory with the credentials file and a fake `security` in it.
const keychainIn = (dir: string) =>
  SecretStore.keychain(fakeSecurity(dir)).pipe(
    Layer.provideMerge(
      ConfigProvider.layer(
        ConfigProvider.fromEnvRecord({ WARMBUILD_CREDENTIALS: join(dir, "credentials.json") }),
      ),
    ),
    Layer.provideMerge(NodeServices.layer),
  );

const freshDir = () => mkdtempSync(join(tmpdir(), "wb-cred-"));

describe("Keychain credentials", () => {
  it.live("keeps the token in the Keychain and out of files and argv", () => {
    const dir = freshDir();
    return Effect.gen(function* () {
      yield* saveCredentials(credentials);
      expect(readFileSync(join(dir, "credentials.json"), "utf8")).not.toContain(credentials.token);
      expect(readFileSync(join(dir, "argv"), "utf8")).not.toContain(credentials.token);
      expect(readFileSync(join(dir, "stdin"), "utf8")).toContain(
        "add-generic-password -U -s warmbuild -a api-token",
      );
      expect(statSync(join(dir, "credentials.json")).mode & 0o777).toBe(0o600);
      expect(yield* readCredentials()).toEqual(credentials);
      expect(yield* readAccount()).toEqual({
        tenant: "acme",
        expiresAt: credentials.expiresAt,
        cacheUrl: "https://cache.test",
      });
    }).pipe(Effect.provide(keychainIn(dir)));
  });

  it.live("moves a token an older client left in the file into the Keychain", () => {
    const dir = freshDir();
    writeFileSync(join(dir, "credentials.json"), JSON.stringify(credentials));
    return Effect.gen(function* () {
      expect((yield* readCredentials())?.token).toBe(credentials.token);
      expect(readFileSync(join(dir, "credentials.json"), "utf8")).not.toContain(credentials.token);
      expect(readFileSync(join(dir, "item"), "utf8").trim()).toBe(credentials.token);
    }).pipe(Effect.provide(keychainIn(dir)));
  });

  it.live("refuses a token it cannot pass safely, and forgets", () => {
    const dir = freshDir();
    return Effect.gen(function* () {
      const refused = yield* Effect.flip(
        saveCredentials({ ...credentials, token: "bad token\nadd" }),
      );
      expect(refused).toMatchObject({ _tag: "CredentialsError" });
      expect(refused.message).toMatch(/unexpected format/);
      yield* saveCredentials(credentials);
      yield* forgetCredentials();
      expect(yield* readCredentials()).toBeUndefined();
      expect(existsSync(join(dir, "item"))).toBe(false);
    }).pipe(Effect.provide(keychainIn(dir)));
  });

  it.live("fails when the Keychain does not keep the token", () => {
    const dir = freshDir();
    const broken = join(dir, "security-broken");
    writeFileSync(broken, "#!/bin/sh\nexit 0\n");
    chmodSync(broken, 0o755);
    return Effect.gen(function* () {
      const failed = yield* Effect.flip(saveCredentials(credentials));
      expect(failed.message).toBe("could not store the token in the Keychain (security exited 0)");
    }).pipe(
      Effect.provide(
        SecretStore.keychain(broken).pipe(
          Layer.provideMerge(
            ConfigProvider.layer(
              ConfigProvider.fromEnvRecord({
                WARMBUILD_CREDENTIALS: join(dir, "credentials.json"),
              }),
            ),
          ),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    );
  });

  it.live("treats an expired token as none", () => {
    const dir = freshDir();
    return Effect.gen(function* () {
      yield* saveCredentials({ ...credentials, expiresAt: Date.now() - 1 });
      expect(yield* readCredentials()).toBeUndefined();
    }).pipe(Effect.provide(keychainIn(dir)));
  });
});

describe("file credentials", () => {
  it.effect("keeps the token in the file, mode 600, and keeps the account when it forgets", () => {
    const dir = freshDir();
    return Effect.gen(function* () {
      yield* saveCredentials(credentials);
      const path = join(dir, "credentials.json");
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(credentials);
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(yield* readCredentials()).toEqual(credentials);
      yield* forgetCredentials();
      expect(existsSync(path)).toBe(false);
    }).pipe(
      Effect.provide(
        SecretStore.file.pipe(
          Layer.provideMerge(
            ConfigProvider.layer(
              ConfigProvider.fromEnvRecord({
                WARMBUILD_CREDENTIALS: join(dir, "credentials.json"),
              }),
            ),
          ),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
    );
  });
});
