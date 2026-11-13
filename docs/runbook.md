# Runbook

Every command that needs credentials runs through Proton Pass (see AGENTS.md):

```sh
export PROTON_PASS_AGENT_REASON="<why>"
pp run --env-file .env.pass -- <command>
```

## Deploy

```sh
pnpm install --frozen-lockfile
pnpm --filter @warmbuild/web build          # the dashboard's static files
pp run --env-file .env.pass -- pnpm exec alchemy plan --stage dev --no-input
pp run --env-file .env.pass -- pnpm exec alchemy deploy --stage dev --no-input --yes
```

`prod` is deployed by the owner only, the same way with `--stage prod`, from `main`. It needs its
own GitHub App and vault items first (see *Prod* below).

Smoke test after a deploy:

```sh
curl -s https://warmbuild-cache-dev.mikitahimpel.com/            # {"service":"warmbuild-cache-api","status":"ok"}
curl -s https://warmbuild-dev.mikitahimpel.com/api/cli/config    # githubClientId is set
curl -sI https://warmbuild-dev.mikitahimpel.com/auth/github/login | grep -i location   # github.com/login/oauth/authorize…
```

Then run the macOS e2e by hand: `gh workflow run e2e-macos.yml --ref main`.

## Publish the Action

Workflows use the Action from the public repository `mikitahimpel/warmbuild-action`, which holds
only released builds: `action.yml`, `action/main.mjs`, `action/post.mjs`, the bundled client in
`action/client/`, a README and the MIT license. Release from a clean `main` with your own `gh`
login (no deploy keys or tokens):

```sh
scripts/publish-action.sh 1.0.1      # builds, copies, checks for secrets/internal hosts, commits, tags v1.0.1, moves v1
```

Bump the patch for fixes, the minor for new inputs, the major (and the snippets'
`ACTION_REF` in `alchemy.run.ts`) for breaking changes. The script refuses to publish when the
files contain credentials, vault references or hosts other than the dev cache and dashboard.
Users on `@v1` get the new release at their next run; pin `@v1.0.0` to hold a version.

Order: merge the release PR (it pins `install.sh` and the setup page; the script refuses otherwise),
run the macOS e2e on `main`, publish, and only then deploy the dashboard. A dev deploy between the
merge and the publish serves an `install.sh` naming a release that does not exist yet; it then
installs the latest published release and says so, instead of failing.

## Kill switch

Turns the cache off for everyone. Every cache call answers 503 and clients build without the cache:
nothing fails, builds are just slower.

```sh
CACHE_DISABLED=1 pp run --env-file .env.pass -- pnpm exec alchemy deploy --stage <stage> --no-input --yes
```

To turn it back on, deploy again without `CACHE_DISABLED`. For a single tenant, revoke it instead
(below); that applies within a minute (the tenant cache TTL).

## Approve, revoke, quotas

- In the dashboard as the admin (GitHub id `ADMIN_GITHUB_ID`, default 35845120): **Admin → Accounts**.
  *Approve* or *Revoke*, *Quotas* per tenant. Every action lands in **Admin → Audit log**.
- A new install shows up as `pending`, from the installation webhook or the user's first sign-in.
  Pending and revoked tenants can sign in and set up; the cache answers "not approved" and their
  builds run without it.
- Changes reach the cache API within 60 s (in-isolate tenant cache).
- Without the dashboard (e.g. it is down), in D1 directly. Add an audit row by hand:

```sql
UPDATE tenants SET status = 'approved', updated_at = unixepoch() * 1000 WHERE login = '<account>';
INSERT INTO admin_audit (at, admin_id, action, tenant_id, detail) VALUES (unixepoch() * 1000, '<your id>', 'status:approved', '<tenant id>', '{"via":"sql"}');
```

## Rotate secrets

The owner changes the value in the vault **Development** (items `Warmbuild <name>`); agents only
read it. Then deploy each affected stage.

| Item / field | Where to make a new one | Effect of rotating |
| --- | --- | --- |
| `Warmbuild Session/SECRET` | `openssl rand -hex 32` | Every cache session (≤ 2 h, clients re-exchange by themselves) and every dashboard session (users sign in again) becomes invalid. API tokens are unaffected. |
| `Warmbuild GitHub App/CLIENT_SECRET` | GitHub → App settings → Client secrets: generate, deploy, then delete the old one | None if done in that order |
| `Warmbuild GitHub App/PRIVATE_KEY` | App settings → Private keys: generate, deploy, then delete the old one | Default-branch lookups fall back to main/master meanwhile; the team access re-check and logins by GitHub access wait (recorded access stays) |
| `Warmbuild GitHub App/WEBHOOK_SECRET` | App settings → Webhook secret (set the same value in the vault) | Deliveries between the two steps fail; redeliver them from the App's Advanced tab |
| `Warmbuild Cloudflare/API_TOKEN` | Cloudflare → API tokens: roll, update the vault | Deploys and the quota sweep / dashboard stats (Analytics reads) |

A leaked customer API token: the tenant's admin revokes it in the dashboard (**API tokens →
Revoke**). The site admin can do the same on any tenant.

## Purge a tenant's data

R2 keys are `t/<tenantId>/…` in each `warmbuild-store-<region>-<stage>` bucket. Everything expires
within 14 days by itself. To delete now, revoke the tenant first, then delete the prefix, for
example with `rclone purge` or the R2 dashboard.

## Quotas not updating

The sweep runs every 15 minutes on the web Worker (cron) and needs the Analytics read token
(`ANALYTICS_API_TOKEN`). Check `tenants.usage_swept_at`, and the web Worker's logs for
`quota sweep:` lines.

## Prod

Before the owner's first prod deploy:

1. A prod GitHub App (callback `https://<web host>/auth/github/callback`, Setup URL `/setup` with
   *Redirect on update*, webhook `/github/webhook`, Device Flow on, permissions Metadata R,
   Organization members R, Email R, "Request user authorization during installation" off).
2. Prod vault items, and a prod `.env.pass` (for example `.env.pass.prod`) pointing at them,
   including a separate `Warmbuild Session/SECRET`.
3. Hostnames: `warmbuild-cache.mikitahimpel.com` and `warmbuild.mikitahimpel.com` are reserved in
   `alchemy.run.ts`. For warmbuild.dev, set `DOMAIN_ZONE=warmbuild.dev`, `CACHE_API_HOSTNAME` and
   `WEB_HOSTNAME`, and update the App's URLs.
4. Approve the first tenants in the admin panel.
5. Before customers on prod: publish the Action as `warmbuild/action` (run the publish script with
   `ACTION_REPO=warmbuild/action`), and point `DEFAULT_URL`/`DEFAULT_WEB` in
   `packages/client/src/cli.ts` and the `url` default in `action.yml` at prod.
