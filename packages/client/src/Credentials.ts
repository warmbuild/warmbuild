import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

// Where `warmbuild login` keeps the API token. On macOS the token lives in the login Keychain
// (generic password, service "warmbuild"), never in a file; the file next to it holds only the
// account, expiry and cache URL. Elsewhere (Linux, for tests and non-Mac use) the token goes in that
// file, mode 600.

export const KEYCHAIN_SERVICE = "warmbuild";
const KEYCHAIN_ACCOUNT = "api-token";

export const credentialsPath = () =>
  process.env.WARMBUILD_CREDENTIALS ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "warmbuild", "credentials.json");

export interface StoredCredentials {
  readonly token: string;
  readonly tenant: string;
  readonly expiresAt: number;
  readonly cacheUrl: string;
}

export interface SecretStore {
  readonly kind: "keychain" | "file";
  readonly save: (token: string) => void;
  readonly read: () => string | undefined;
  readonly remove: () => void;
}

const TOKEN = /^[A-Za-z0-9_.~+/=-]{8,512}$/;

// The macOS Keychain through /usr/bin/security. The token is passed on stdin to `security -i`, so it
// never appears in a process list or a log.
export const keychainStore = (security = process.env.WARMBUILD_SECURITY_BIN ?? "/usr/bin/security"): SecretStore => {
  const store: SecretStore = {
  kind: "keychain",
  save: (token) => {
    if (!TOKEN.test(token)) throw new Error("the server sent a token in an unexpected format");
    const r = spawnSync(security, ["-i"], {
      input: `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -l warmbuild -w ${token}\n`,
      stdio: ["pipe", "ignore", "ignore"],
      timeout: 30_000,
    });
    // `security -i` does not always pass a failed command's status on, so read the item back.
    if (r.status !== 0 || store.read() !== token) throw new Error(`could not store the token in the Keychain (security exited ${r.status})`);
  },
  read: () => {
    const r = spawnSync(security, ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT, "-w"], {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      timeout: 30_000,
    });
    const token = r.status === 0 ? r.stdout.trim() : "";
    return token || undefined;
  },
  remove: () => {
    spawnSync(security, ["delete-generic-password", "-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT], { stdio: "ignore", timeout: 30_000 });
  },
  };
  return store;
};

interface FileContents {
  readonly token?: string;
  readonly tenant?: string;
  readonly expiresAt?: number;
  readonly cacheUrl?: string;
}

const readFile = (): FileContents | undefined => {
  try {
    return JSON.parse(readFileSync(credentialsPath(), "utf8")) as FileContents;
  } catch {
    return undefined;
  }
};

const writeFile = (c: FileContents) => {
  const path = credentialsPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(c, null, 2), { mode: 0o600 });
  chmodSync(path, 0o600);
};

export const fileStore = (): SecretStore => ({
  kind: "file",
  save: (token) => writeFile({ ...readFile(), token }),
  read: () => readFile()?.token,
  remove: () => {
    const { token: _, ...rest } = readFile() ?? {};
    writeFile(rest);
  },
});

export const defaultStore = (): SecretStore =>
  process.env.WARMBUILD_SECRET_STORE === "file" || (process.platform !== "darwin" && !process.env.WARMBUILD_SECURITY_BIN)
    ? fileStore()
    : keychainStore();

export const saveCredentials = (c: StoredCredentials, store = defaultStore()) => {
  const { token, ...meta } = c;
  store.save(token);
  // The file never holds the token when the Keychain does.
  writeFile(store.kind === "file" ? c : meta);
};

export const readCredentials = (store = defaultStore()): StoredCredentials | undefined => {
  const meta = readFile();
  if (!meta || typeof meta.expiresAt !== "number" || meta.expiresAt <= Date.now()) return undefined;
  // A token from an older client that kept it in the file moves to the Keychain.
  if (store.kind === "keychain" && meta.token) {
    try {
      store.save(meta.token);
      const { token: _, ...rest } = meta;
      writeFile(rest);
    } catch {
      // Keep using the file until the Keychain works.
      return { token: meta.token, tenant: meta.tenant ?? "", expiresAt: meta.expiresAt, cacheUrl: meta.cacheUrl ?? "" };
    }
  }
  const token = store.read();
  return token ? { token, tenant: meta.tenant ?? "", expiresAt: meta.expiresAt, cacheUrl: meta.cacheUrl ?? "" } : undefined;
};

// Account details without touching the secret: for `warmbuild status`.
export const readAccount = () => {
  const meta = readFile();
  return meta && typeof meta.expiresAt === "number"
    ? { tenant: meta.tenant ?? "", expiresAt: meta.expiresAt, cacheUrl: meta.cacheUrl ?? "" }
    : undefined;
};

export const forgetCredentials = (store = defaultStore()) => {
  store.remove();
  rmSync(credentialsPath(), { force: true });
};
