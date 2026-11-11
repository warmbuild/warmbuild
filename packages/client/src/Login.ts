import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const credentialsPath = () =>
  process.env.WARMBUILD_CREDENTIALS ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "warmbuild", "credentials.json");

export interface StoredCredentials {
  readonly token: string;
  readonly tenant: string;
  readonly expiresAt: number;
  readonly cacheUrl: string;
}

export const readCredentials = (): StoredCredentials | undefined => {
  try {
    const c = JSON.parse(readFileSync(credentialsPath(), "utf8")) as StoredCredentials;
    return typeof c.token === "string" && c.expiresAt > Date.now() ? c : undefined;
  } catch {
    return undefined;
  }
};

const writeCredentials = (c: StoredCredentials) => {
  const path = credentialsPath();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(c, null, 2), { mode: 0o600 });
  chmodSync(path, 0o600);
};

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

// GitHub's device flow for the Warmbuild GitHub App, then a read-only Warmbuild API token for one
// account. The GitHub token is used once and not kept.
export const login = async (options: {
  readonly web: string;
  readonly tenant?: string | undefined;
  readonly print: (line: string) => void;
  readonly github?: string;
  readonly minIntervalMs?: number;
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
    body: JSON.stringify({ githubToken, ...(options.tenant ? { tenant: options.tenant } : {}) }),
  });
  const body = (await response.json()) as { token?: string; tenant?: string; expiresAt?: number; tenants?: Array<string>; message?: string; _tag?: string };
  if (body._tag === "ChooseTenant") throw new Error(`you belong to several accounts; pass --tenant with one of: ${body.tenants?.join(", ")}`);
  if (!response.ok || !body.token) throw new Error(body.message ?? `login failed (${response.status})`);
  writeCredentials({ token: body.token, tenant: body.tenant!, expiresAt: body.expiresAt!, cacheUrl: config.cacheUrl });
  options.print(`Signed in to ${body.tenant}. The token is in ${credentialsPath()} (read-only, until ${new Date(body.expiresAt!).toLocaleDateString()}).`);
};
