import { Clock, Console, Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import { credentialsPath, saveCredentials, SecretStore } from "./credentials.ts";
import { markGlyph, Output, type Style, waiting } from "@warmbuild/core/terminal-output";

// GitHub's device flow for the Warmbuild GitHub App, then a Warmbuild API token for one account,
// read-only unless `write` is set. The GitHub token is used once and not kept.

export class LoginError extends Schema.TaggedError<LoginError>()("LoginError", {
  message: Schema.String,
}) {}

export interface LoginOptions {
  readonly web: string;
  readonly tenant?: string | undefined;
  readonly github?: string;
  // Tests poll faster than GitHub allows.
  readonly minIntervalMs?: number;
  // A token that may also write (account admins only). Off by default: laptops read what CI filled.
  readonly write?: boolean;
  // GitHub repositories (owner/name) this Mac builds: a teammate who is no member of the account
  // gets read access to those GitHub lists them as a collaborator on.
  readonly repositories?: ReadonlyArray<string>;
  // Picks one of several accounts after the GitHub sign-in, so the code is not entered again;
  // undefined (no terminal, or no answer) fails with the list to pass as --tenant.
  readonly chooseTenant?: (tenants: ReadonlyArray<string>) => Effect.Effect<string | undefined>;
}

const GITHUB = "https://github.com";
// GitHub's minimum polling interval for the device flow; polling faster gets `slow_down`.
const MIN_POLL_INTERVAL_MS = 1000;
// What GitHub's documentation gives when the answer names no interval or lifetime.
const DEFAULT_POLL_INTERVAL_S = 5;
const DEFAULT_CODE_LIFETIME_S = 900;
// GitHub's `slow_down` answer asks for this much more time between polls from then on.
const SLOW_DOWN_MS = 5000;
// The server keeps at most this many repositories on a token.
const MAX_REPOSITORIES = 50;
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

const CliConfig = Schema.Struct({
  githubClientId: Schema.NullOr(Schema.String),
  cacheUrl: Schema.String,
});

const DeviceCode = Schema.Struct({
  device_code: Schema.optional(Schema.String),
  user_code: Schema.optional(Schema.String),
  verification_uri: Schema.optional(Schema.String),
  interval: Schema.optional(Schema.Number),
  expires_in: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
});
type DeviceCode = typeof DeviceCode.Type;

const AccessToken = Schema.Struct({
  access_token: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  error_description: Schema.optional(Schema.String),
});

const LoginAnswer = Schema.Struct({
  token: Schema.optional(Schema.String),
  tenant: Schema.optional(Schema.String),
  expiresAt: Schema.optional(Schema.Number),
  tenants: Schema.optional(Schema.Array(Schema.String)),
  repositories: Schema.optional(Schema.Array(Schema.String)),
  message: Schema.optional(Schema.String),
  _tag: Schema.optional(Schema.String),
});
type LoginAnswer = typeof LoginAnswer.Type;

// Network, decoding and Keychain failures, as one line for the user.
const loginFailure = (error: unknown) => {
  if (error instanceof LoginError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new LoginError({ message });
};

const fail = (message: string) => Effect.fail(new LoginError({ message }));

const decodeJson = <S extends Schema.Top & { readonly DecodingServices: never }>(
  response: HttpClientResponse.HttpClientResponse,
  schema: S,
) => Effect.flatMap(response.json, Schema.decodeUnknownEffect(schema));

const postForm = <S extends Schema.Top & { readonly DecodingServices: never }>(
  url: string,
  values: Record<string, string>,
  schema: S,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.post(url).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.setHeader("user-agent", "warmbuild-cli"),
      HttpClientRequest.bodyUrlParams(values),
    );
    return yield* decodeJson(yield* client.execute(request), schema);
  });

const fetchCliConfig = (web: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(`${web}/api/cli/config`);
    return yield* decodeJson(response, CliConfig);
  });

const requestDeviceCode = (github: string, clientId: string) =>
  Effect.gen(function* () {
    const device = yield* postForm(
      `${github}/login/device/code`,
      { client_id: clientId },
      DeviceCode,
    );
    if (!device.device_code) {
      return yield* fail(`GitHub refused the device flow: ${device.error ?? "unknown error"}`);
    }
    return { ...device, device_code: device.device_code };
  });

// Polls until the user entered the code, at the interval GitHub asks for.
const waitForGithubToken = Effect.fnUntraced(function* (
  github: string,
  clientId: string,
  device: DeviceCode & { readonly device_code: string },
  minIntervalMs: number,
) {
  const requestedMs = (device.interval ?? DEFAULT_POLL_INTERVAL_S) * 1000;
  let intervalMs = Math.max(minIntervalMs, requestedMs);
  const lifetimeMs = (device.expires_in ?? DEFAULT_CODE_LIFETIME_S) * 1000;
  const deadline = (yield* Clock.currentTimeMillis) + lifetimeMs;
  const form = { client_id: clientId, device_code: device.device_code, grant_type: DEVICE_GRANT };
  while (true) {
    if ((yield* Clock.currentTimeMillis) > deadline) {
      return yield* fail("the code expired; run warmbuild login again");
    }
    yield* Effect.sleep(intervalMs);
    const answer = yield* postForm(`${github}/login/oauth/access_token`, form, AccessToken);
    if (answer.access_token !== undefined) return answer.access_token;
    if (answer.error === "slow_down") {
      intervalMs += SLOW_DOWN_MS;
    } else if (answer.error !== "authorization_pending") {
      const reason = answer.error_description ?? answer.error;
      return yield* fail(`GitHub sign-in failed: ${reason}`);
    }
  }
});

const loginPayload = (githubToken: string, options: LoginOptions) => ({
  githubToken,
  ...(options.tenant ? { tenant: options.tenant } : {}),
  ...(options.write ? { write: true } : {}),
  ...(options.repositories?.length
    ? { repositories: options.repositories.slice(0, MAX_REPOSITORIES) }
    : {}),
});

type IssuedToken = LoginAnswer & {
  readonly token: string;
  readonly tenant: string;
  readonly expiresAt: number;
};

// The GitHub token for a Warmbuild API token: the server's answer, unchanged.
const postLogin = (web: string, githubToken: string, options: LoginOptions) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.post(`${web}/api/cli/login`).pipe(
      HttpClientRequest.bodyJsonUnsafe(loginPayload(githubToken, options)),
    );
    const response = yield* client.execute(request);
    const answer = yield* decodeJson(response, LoginAnswer);
    return { answer, status: response.status };
  });

const severalAccounts = (tenants: ReadonlyArray<string>) =>
  fail(`you have access to several accounts; pass --tenant with one of: ${tenants.join(", ")}`);

// The account to sign in to when the server lists several: asked once, with the same GitHub
// token, so the device code is never entered for nothing.
const pickTenant = (tenants: ReadonlyArray<string>, options: LoginOptions) =>
  Effect.gen(function* () {
    if (!options.chooseTenant) return yield* severalAccounts(tenants);
    const chosen = yield* options.chooseTenant(tenants);
    if (chosen === undefined || !tenants.includes(chosen)) return yield* severalAccounts(tenants);
    return chosen;
  });

const SIGNING_IN = "Signing in to Warmbuild…";

// The spinner runs only while the server answers: the account question is asked between.
const requestApiToken = (web: string, githubToken: string, options: LoginOptions) =>
  Effect.gen(function* () {
    let { answer, status } = yield* waiting(SIGNING_IN, postLogin(web, githubToken, options));
    if (answer._tag === "ChooseTenant") {
      const tenant = yield* pickTenant(answer.tenants ?? [], options);
      const chosen = { ...options, tenant };
      ({ answer, status } = yield* waiting(SIGNING_IN, postLogin(web, githubToken, chosen)));
    }
    const ok = status >= 200 && status < 300;
    if (!ok || !answer.token) {
      return yield* fail(answer.message ?? `login failed (${status})`);
    }
    return answer as IssuedToken;
  });

const scopeOf = (issued: IssuedToken) => {
  if (!issued.repositories) return "";
  const names = issued.repositories.map((repository) =>
    repository === "*" ? `all of ${issued.tenant}'s repositories` : repository,
  );
  return `, for ${names.join(", ")}`;
};

const signedInMessage = Effect.fnUntraced(function* (issued: IssuedToken, write: boolean) {
  const store = yield* SecretStore;
  const where =
    store.kind === "keychain" ? "the macOS Keychain (service warmbuild)" : yield* credentialsPath;
  const until = new Date(issued.expiresAt).toLocaleDateString();
  const access = write ? "read and write" : "read-only";
  return (
    `Signed in to ${issued.tenant}. The token is in ${where} ` +
    `(${access}${scopeOf(issued)}, until ${until}).`
  );
});

// The question `login` asks in a terminal when the server lists several accounts; the numbers
// stand out, as the code does: they are what the user types.
export const tenantQuestion = (tenants: ReadonlyArray<string>, style: Style) => {
  const width = String(tenants.length).length;
  const listed = tenants.map((tenant, index) => {
    const number = `${String(index + 1).padStart(width)}.`;
    return `  ${style.strong(style.accent(number))} ${tenant}`;
  });
  return `You have access to several accounts:\n${listed.join("\n")}\nWhich one? `;
};

// The code stands out: it is what the user types into GitHub.
const deviceCodeLine = (device: DeviceCode, style: Style) =>
  `Open ${device.verification_uri} and enter the code ` +
  style.strong(style.accent(device.user_code ?? ""));

export const login = Effect.fn("login")(function* (options: LoginOptions) {
  const { style } = yield* Output;
  const github = options.github ?? GITHUB;
  const config = yield* fetchCliConfig(options.web);
  const clientId = config.githubClientId;
  if (!clientId) return yield* fail("this Warmbuild stage has no GitHub App configured yet");
  const device = yield* requestDeviceCode(github, clientId);
  yield* Console.log(deviceCodeLine(device, style));
  const minIntervalMs = options.minIntervalMs ?? MIN_POLL_INTERVAL_MS;
  const githubToken = yield* waiting(
    "Waiting for GitHub…",
    waitForGithubToken(github, clientId, device, minIntervalMs),
  );
  const issued = yield* requestApiToken(options.web, githubToken, options);
  yield* saveCredentials({
    token: issued.token,
    tenant: issued.tenant,
    expiresAt: issued.expiresAt,
    cacheUrl: config.cacheUrl,
  });
  const signedIn = yield* signedInMessage(issued, options.write ?? false);
  yield* Console.log(`${markGlyph(style, "ok")} ${signedIn}`);
}, Effect.mapError(loginFailure));
