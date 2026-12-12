import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Clock, Context, Effect, FileSystem, Layer, Path, Schema } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcessSpawner } from "effect/process";
import {
  credentialsFile,
  secretStoreKind,
  securityBinary,
  xdgConfigHome,
} from "@warmbuild/core/environment-variables";
import { readJsonIfPresent, removeIfPresent, writeAtomic } from "@warmbuild/core/files";
import { runCommand } from "@warmbuild/core/run-command";

// Where `warmbuild login` keeps the API token. On macOS the token lives in the login Keychain
// (generic password, service "warmbuild"), never in a file; the file next to it holds only the
// account, expiry and cache URL. Elsewhere (Linux, for tests and non-Mac use) the token goes in
// that file, mode 600.

export const KEYCHAIN_SERVICE = "warmbuild";
const KEYCHAIN_ACCOUNT = "api-token";
const DEFAULT_SECURITY = "/usr/bin/security";
// `security` waits on a locked Keychain's password prompt; a prompt nobody answers must not hang
// the CLI.
const SECURITY_TIMEOUT = "30 seconds";
// Only the owner may read the token file or list the directory that holds it.
const FILE_MODE = 0o600;
const DIRECTORY_MODE = 0o700;

// The tokens the server issues. Anything else could smuggle a second command into `security -i`.
const TOKEN = /^[A-Za-z0-9_.~+/=-]{8,512}$/;

export class CredentialsError extends Schema.TaggedError<CredentialsError>()("CredentialsError", {
  message: Schema.String,
}) {}

export interface StoredCredentials {
  readonly token: string;
  readonly tenant: string;
  readonly expiresAt: number;
  readonly cacheUrl: string;
}

export type Account = Omit<StoredCredentials, "token">;

// The credentials file. Older clients kept the token in it on macOS too.
const CredentialsFile = Schema.Struct({
  token: Schema.optional(Schema.String),
  tenant: Schema.optional(Schema.String),
  expiresAt: Schema.optional(Schema.Number),
  cacheUrl: Schema.optional(Schema.String),
});
type CredentialsFile = typeof CredentialsFile.Type;

export const credentialsPath: Effect.Effect<string> = Effect.gen(function* () {
  const explicit = yield* credentialsFile;
  if (explicit) return explicit;
  const configHome = (yield* xdgConfigHome) ?? join(homedir(), ".config");
  return join(configHome, "warmbuild", "credentials.json");
});

const readCredentialsFile = Effect.gen(function* () {
  return yield* readJsonIfPresent(yield* credentialsPath, CredentialsFile);
});

const writeCredentialsFile = (contents: CredentialsFile) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* credentialsPath;
    yield* fileSystem.makeDirectory(dirname(path), { recursive: true, mode: DIRECTORY_MODE });
    yield* writeAtomic(path, JSON.stringify(contents, null, 2), { mode: FILE_MODE });
    yield* fileSystem.chmod(path, FILE_MODE);
  });

const fileFailure = (error: PlatformError) => new CredentialsError({ message: error.message });

// Where the API token is kept: the macOS Keychain, or the credentials file.
export interface SecretStoreShape {
  readonly kind: "keychain" | "file";
  readonly save: (token: string) => Effect.Effect<void, CredentialsError>;
  readonly read: Effect.Effect<string | undefined>;
  readonly remove: Effect.Effect<void>;
}

const keychainItem = ["-s", KEYCHAIN_SERVICE, "-a", KEYCHAIN_ACCOUNT];

// The command `security -i` reads from stdin, so the token never appears in a process list or a
// log.
const addTokenCommand = (token: string) =>
  `add-generic-password -U -s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT} -l warmbuild ` +
  `-w ${token}\n`;

const keychainFailure = (exitCode: number | null) =>
  new CredentialsError({
    message: `could not store the token in the Keychain (security exited ${exitCode})`,
  });

const makeKeychainStore = Effect.fnUntraced(function* (security: string | undefined) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const program = security ?? DEFAULT_SECURITY;
  const run = (args: ReadonlyArray<string>, input?: string) =>
    runCommand(program, args, { timeout: SECURITY_TIMEOUT, input }).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );

  const read = run(["find-generic-password", ...keychainItem, "-w"]).pipe(
    Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : "")),
    Effect.map((token) => token || undefined),
    Effect.orElseSucceed(() => undefined),
  );

  const save = (token: string) =>
    Effect.gen(function* () {
      if (!TOKEN.test(token)) {
        return yield* new CredentialsError({
          message: "the server sent a token in an unexpected format",
        });
      }
      const result = yield* run(["-i"], addTokenCommand(token)).pipe(
        Effect.mapError(() => keychainFailure(null)),
      );
      // `security -i` does not always pass a failed command's status on, so read the item back.
      const stored = yield* read;
      if (result.exitCode !== 0 || stored !== token) {
        return yield* keychainFailure(result.exitCode);
      }
    });

  const remove = run(["delete-generic-password", ...keychainItem]).pipe(Effect.ignore);

  const store: SecretStoreShape = { kind: "keychain", save, read, remove };
  return store;
});

const makeFileStore = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const provideFiles = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>) =>
    effect.pipe(
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.provideService(Path.Path, path),
    );

  const save = (token: string) =>
    Effect.gen(function* () {
      const contents = yield* readCredentialsFile;
      yield* writeCredentialsFile({ ...contents, token });
    }).pipe(Effect.mapError(fileFailure), provideFiles);

  const read = readCredentialsFile.pipe(
    Effect.map((contents) => contents?.token),
    provideFiles,
  );

  const remove = Effect.gen(function* () {
    const contents = yield* readCredentialsFile;
    const { token: _token, ...account } = contents ?? {};
    yield* writeCredentialsFile(account);
  }).pipe(Effect.ignore, provideFiles);

  const store: SecretStoreShape = { kind: "file", save, read, remove };
  return store;
});

export class SecretStore extends Context.Service<SecretStore, SecretStoreShape>()(
  "warmbuild/SecretStore",
) {
  // The macOS Keychain through /usr/bin/security (or a stand-in, for tests).
  static readonly keychain = (security?: string) =>
    Layer.effect(SecretStore, makeKeychainStore(security));

  static readonly file = Layer.effect(SecretStore, makeFileStore);

  // The Keychain on macOS unless WARMBUILD_SECRET_STORE=file; the file elsewhere, unless a
  // stand-in for `security` is set.
  static readonly layer: Layer.Layer<
    SecretStore,
    never,
    FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
  > = Layer.unwrap(
    Effect.gen(function* () {
      const kind = yield* secretStoreKind;
      const security = yield* securityBinary;
      const useFile = kind === "file" || (process.platform !== "darwin" && !security);
      const store: Layer.Layer<
        SecretStore,
        never,
        FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
      > = useFile ? SecretStore.file : SecretStore.keychain(security);
      return store;
    }),
  );
}

type CurrentFile = CredentialsFile & { readonly expiresAt: number };

const notExpired = (contents: CredentialsFile | undefined, now: number): contents is CurrentFile =>
  contents !== undefined && typeof contents.expiresAt === "number" && contents.expiresAt > now;

const accountOf = (contents: CredentialsFile & { readonly expiresAt: number }): Account => ({
  tenant: contents.tenant ?? "",
  expiresAt: contents.expiresAt,
  cacheUrl: contents.cacheUrl ?? "",
});

const withToken = (contents: CurrentFile, token: string): StoredCredentials => ({
  token,
  ...accountOf(contents),
});

// A token an older client left in the file moves to the Keychain. False when the Keychain did not
// take it: the file keeps it until the Keychain works.
const moveTokenToKeychain = (store: SecretStoreShape, contents: CurrentFile, token: string) =>
  Effect.gen(function* () {
    yield* store.save(token);
    const { token: _token, ...account } = contents;
    yield* writeCredentialsFile(account);
  }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

export const saveCredentials = Effect.fn("saveCredentials")(function* (
  credentials: StoredCredentials,
) {
  const store = yield* SecretStore;
  yield* store.save(credentials.token);
  const { token: _token, ...account } = credentials;
  // The file never holds the token when the Keychain does.
  const contents = store.kind === "file" ? credentials : account;
  yield* writeCredentialsFile(contents).pipe(Effect.mapError(fileFailure));
});

// The signed-in credentials, or undefined when there are none or they expired.
export const readCredentials = Effect.fn("readCredentials")(function* () {
  const contents = yield* readCredentialsFile;
  const now = yield* Clock.currentTimeMillis;
  if (!notExpired(contents, now)) return undefined;
  const store = yield* SecretStore;
  if (store.kind === "keychain" && contents.token) {
    const moved = yield* moveTokenToKeychain(store, contents, contents.token);
    if (!moved) return withToken(contents, contents.token);
  }
  const token = yield* store.read;
  return token ? withToken(contents, token) : undefined;
});

// Account details without touching the secret, expired or not: for `warmbuild status`.
export const readAccount = Effect.fn("readAccount")(function* () {
  const contents = yield* readCredentialsFile;
  if (contents === undefined || typeof contents.expiresAt !== "number") return undefined;
  return accountOf({ ...contents, expiresAt: contents.expiresAt });
});

export const forgetCredentials = Effect.fn("forgetCredentials")(function* () {
  const store = yield* SecretStore;
  yield* store.remove;
  yield* removeIfPresent(yield* credentialsPath);
});
