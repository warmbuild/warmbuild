import { credentialsPath, defaultStore, saveCredentials, type SecretStore } from "./Credentials.ts";

export { readCredentials } from "./Credentials.ts";

const form = (values: Record<string, string>) => new URLSearchParams(values).toString();

const postForm = async (url: string, values: Record<string, string>) => {
  const response = await fetch(url, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "user-agent": "warmbuild-cli" },
    body: form(values),
  });
  return (await response.json()) as Record<string, string | number | undefined>;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// GitHub's device flow for the Warmbuild GitHub App, then a Warmbuild API token for one account,
// read-only unless `write` is set. The GitHub token is used once and not kept.
export const login = async (options: {
  readonly web: string;
  readonly tenant?: string | undefined;
  readonly print: (line: string) => void;
  readonly github?: string;
  readonly minIntervalMs?: number;
  // A token that may also write (account admins only). Off by default: laptops read what CI filled.
  readonly write?: boolean;
  readonly store?: SecretStore;
  // GitHub repositories (owner/name) this Mac builds: a teammate who is no member of the account
  // gets read access to those GitHub lists them as a collaborator on.
  readonly repositories?: ReadonlyArray<string>;
}) => {
  const github = options.github ?? "https://github.com";
  const config = (await (await fetch(`${options.web}/api/cli/config`)).json()) as { githubClientId: string | null; cacheUrl: string };
  if (!config.githubClientId) throw new Error("this Warmbuild stage has no GitHub App configured yet");
  const device = await postForm(`${github}/login/device/code`, { client_id: config.githubClientId });
  if (!device.device_code) throw new Error(`GitHub refused the device flow: ${device.error ?? "unknown error"}`);
  options.print(`Open ${device.verification_uri} and enter the code ${device.user_code}`);
  let interval = Math.max(options.minIntervalMs ?? 1000, Number(device.interval ?? 5) * 1000);
  const deadline = Date.now() + Number(device.expires_in ?? 900) * 1000;
  let githubToken: string | undefined;
  while (!githubToken) {
    if (Date.now() > deadline) throw new Error("the code expired; run warmbuild login again");
    await sleep(interval);
    const r = await postForm(`${github}/login/oauth/access_token`, {
      client_id: config.githubClientId,
      device_code: String(device.device_code),
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    if (typeof r.access_token === "string") githubToken = r.access_token;
    else if (r.error === "slow_down") interval += 5000;
    else if (r.error !== "authorization_pending") throw new Error(`GitHub sign-in failed: ${r.error_description ?? r.error}`);
  }
  const response = await fetch(`${options.web}/api/cli/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      githubToken,
      ...(options.tenant ? { tenant: options.tenant } : {}),
      ...(options.write ? { write: true } : {}),
      ...(options.repositories?.length ? { repositories: options.repositories.slice(0, 50) } : {}),
    }),
  });
  const body = (await response.json()) as {
    token?: string;
    tenant?: string;
    expiresAt?: number;
    tenants?: Array<string>;
    repositories?: Array<string>;
    message?: string;
    _tag?: string;
  };
  if (body._tag === "ChooseTenant") throw new Error(`you have access to several accounts; pass --tenant with one of: ${body.tenants?.join(", ")}`);
  if (!response.ok || !body.token) throw new Error(body.message ?? `login failed (${response.status})`);
  const store = options.store ?? defaultStore();
  saveCredentials({ token: body.token, tenant: body.tenant!, expiresAt: body.expiresAt!, cacheUrl: config.cacheUrl }, store);
  const where = store.kind === "keychain" ? "the macOS Keychain (service warmbuild)" : credentialsPath();
  const until = new Date(body.expiresAt!).toLocaleDateString();
  const scope = body.repositories ? `, for ${body.repositories.map((r) => (r === "*" ? `all of ${body.tenant}'s repositories` : r)).join(", ")}` : "";
  options.print(`Signed in to ${body.tenant}. The token is in ${where} (${options.write ? "read and write" : "read-only"}${scope}, until ${until}).`);
};
