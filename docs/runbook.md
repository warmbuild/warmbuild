# Runbook

Every command that needs credentials runs through Proton Pass (see AGENTS.md):

```sh
export PROTON_PASS_AGENT_REASON="<why>"
pp run --env-file .env.pass -- <command>
```

## Deploy

```sh
vp install --frozen-lockfile
vp run --filter @warmbuild/web build          # the site and dashboard, merged into apps/web/dist
pp run --env-file .env.pass -- vp exec alchemy plan --stage dev --no-input
pp run --env-file .env.pass -- vp exec alchemy deploy --stage dev --no-input --yes
```

`prod` is deployed by the owner only, the same way with `--stage prod`, from `main`. It needs its
own GitHub App and secrets (see _Prod_ below), and runs in GitHub Actions: Actions → _Deploy prod_ →
Run workflow on `main` (first with _Only print the plan_, then without). The environment admits only `main`.

Smoke test after a deploy:

```sh
curl -s https://cache-dev.warmbuild.dev/            # {"service":"warmbuild-cache-api","status":"ok"}
curl -s https://dev.warmbuild.dev/api/cli/config    # githubClientId is set
curl -s -o /dev/null -w "%{redirect_url}\n" https://dev.warmbuild.dev/auth/github/login   # github.com/login/oauth/authorize…
```

Then run the macOS e2e by hand: `gh workflow run e2e-macos.yml --ref main`.

## Publish the Action

Workflows use the Action from the public repository `warmbuild/action`, which holds
only released builds: a copy of `apps/action` (`action.yml`, `src/`, the bundled client in
`client/`, `test-cache/`, `step-cache/`, a README and the MIT license). Release from a clean `main` with your own `gh`
login (no deploy keys or tokens):

```sh
scripts/publish-action.sh 1.0.1      # builds, copies, checks for secrets/internal hosts, commits, tags v1.0.1, moves v1
```

Bump the patch for fixes, the minor for new inputs, the major (and the snippets'
`ACTION_REF` in `alchemy.run.ts`) for breaking changes. The script refuses to publish when the
files contain credentials, vault references or hosts other than the dev cache and dashboard.
Users on `@v1` get the new release at their next run; pin `@v1.0.0` to hold a version.

The release also carries the flake (`flake.nix`, `nix/`) pinned to the binaries it uploads, so a
repository can pin `github:warmbuild/action/vX.Y.Z`. This repository's own `nix/release.json`
follows after the publish: `scripts/pin-nix-release.sh X.Y.Z`, then merge that PR.

Order: merge the release PR (it pins `install.sh` and the setup page; the script refuses otherwise),
run the macOS e2e on `main`, publish, and only then deploy the dashboard. A dev deploy between the
merge and the publish serves an `install.sh` naming a release that does not exist yet; it then
installs the latest published release and says so, instead of failing.

## Kill switch

Turns the cache off for everyone. Every cache call answers 503 and clients build without the cache:
nothing fails, builds are just slower.

```sh
CACHE_DISABLED=1 pp run --env-file .env.pass -- vp exec alchemy deploy --stage <stage> --no-input --yes
```

To turn it back on, deploy again without `CACHE_DISABLED`. For a single tenant, revoke it instead
(below); that applies within a minute (the tenant cache TTL).

## Approve, revoke, quotas

- In the dashboard as the admin (GitHub id `ADMIN_GITHUB_ID`, default 35845120): **Admin → Accounts**.
  _Approve_ or _Revoke_, _Quotas_ per tenant. Every action lands in **Admin → Audit log**.
- **Admin → Accounts → New accounts**: _Approve new accounts automatically_ (D1 `settings`,
  `auto_approve`, on by default). On, a new install starts `approved` at the default quotas (audit
  entry `status:approved` by `auto`). Off, it shows up as `pending`, from the installation webhook
  or the user's first sign-in, and waits for _Approve_; invite links still approve. Pending and
  revoked tenants can sign in and set up; the cache answers "not approved" and their builds run
  without it. The setting applies to new tenants only; an existing one keeps its status on a
  re-install.
- Changes reach the cache API within 60 s (in-isolate tenant cache).
- Without the dashboard (e.g. it is down), in D1 directly. Add an audit row by hand:

```sql
UPDATE tenants SET status = 'approved', updated_at = unixepoch() * 1000 WHERE login = '<account>';
INSERT INTO admin_audit (at, admin_id, action, tenant_id, detail) VALUES (unixepoch() * 1000, '<your id>', 'status:approved', '<tenant id>', '{"via":"sql"}');
```

## Invite links

Links like `https://warmbuild.dev/r/iosdevweekly`, one per channel or person, to see where accounts
come from and, optionally, to give them credit.

- **Admin → Invite links → New link**: code (empty for a generated 8-character one, or a slug of
  3–40 of `a-z 0-9 -`; case does not matter), label (where it went out: `twitter`, `jane`; only the
  admin sees it), credit in USD (default 0: attribution only), max accounts (default 30), expiry in
  days (default none). The table shows each link's redemptions against its cap; click the count for
  the accounts. _Disable_ stops new redemptions at once; _Enable_ undoes it.
- What a visitor gets: `/r/<code>` sets a 7-day cookie and goes on to the landing page. Whoever then
  signs in with GitHub and installs the App gets the account approved (if pending) and credited, once.
  An account redeems one link ever, whatever the link. A disabled, expired or used-up link shows a
  page that says so and still offers sign-up; that account follows the normal flow.
- If the automatic redemption did not happen (the user already had accounts, or installed on an
  older account), the dashboard offers _Redeem for <account>_ to the account's admin while the
  cookie lasts.
- Each redemption writes an `invite-link:redeem` audit entry and keeps the code on the account
  (`tenants.invite_code`, shown as "via /r/<code>" in Admin → Accounts).
- Credit lives in `credit_ledger` in integer cents; the balance is the sum. Nothing spends it yet. To
  grant credit by hand:

```sql
INSERT INTO credit_ledger (tenant_id, amount_cents, reason, note, created_by, created_at) VALUES ('<tenant id>', 5000, 'grant', 'conference', '<your id>', unixepoch() * 1000);
```

## Team plan requests

The Team plan's button on the pricing section opens a request form (no billing yet). Each request
lands in D1 (`team_requests`), shows under **Admin → Growth → Team plan requests**, and records a
`team_request` event. No IP address is kept.

Support gets an email per request once the `send_email` binding is on. One-time setup:

1. Cloudflare dashboard → **warmbuild.dev** → **Email** → **Email Routing** → enable it. Cloudflare
   adds its MX and SPF records to the zone (the zone must not have other MX records).
2. **Routing rules**: a custom address `support@warmbuild.dev` that forwards to the inbox that
   answers support.
3. **Destination addresses**: add `support@warmbuild.dev` and click the link in the verification
   email (it arrives through the rule from step 2). A Worker can send only to verified addresses.
4. Turn the binding on: set `TEAM_REQUEST_EMAIL=true` for the deploy (GitHub → environment `prod` →
   variable `TEAM_REQUEST_EMAIL`, and in the shell for a `dev` deploy), then deploy. The Worker
   sends from `team-requests@warmbuild.dev` with the requester as Reply-To.

Without the binding, or if a send fails, the request is still stored and the Worker logs it.

To read them in D1:

```sql
SELECT datetime(created_at / 1000, 'unixepoch'), email, organization, size, note
FROM team_requests ORDER BY created_at DESC LIMIT 50;
```

## Rotate secrets

The owner changes the value in the vault **Warmbuild**; agents only read it. Then deploy each
affected stage.

| Item / field                | Where to make a new one                                                           | Effect of rotating                                                                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Session/SECRET`            | `openssl rand -hex 32`                                                            | Every cache session (≤ 2 h, clients re-exchange by themselves) and every dashboard session (users sign in again) becomes invalid. API tokens are unaffected. |
| `GitHub App/CLIENT_SECRET`  | GitHub → App settings → Client secrets: generate, deploy, then delete the old one | None if done in that order                                                                                                                                   |
| `GitHub App/PRIVATE_KEY`    | App settings → Private keys: generate, deploy, then delete the old one            | Default-branch lookups fall back to main/master meanwhile; the team access re-check and logins by GitHub access wait (recorded access stays)                 |
| `GitHub App/WEBHOOK_SECRET` | App settings → Webhook secret (set the same value in the vault)                   | Deliveries between the two steps fail; redeliver them from the App's Advanced tab                                                                            |
| `Cloudflare/API_TOKEN`      | Cloudflare → API tokens: roll, update the vault                                   | Deploys and the quota sweep / dashboard stats (Analytics reads)                                                                                              |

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
   _Redirect on update_, webhook `/github/webhook`, Device Flow on, permissions Metadata R,
   Organization members R, Email R, "Request user authorization during installation" off).
2. The vault **Warmbuild Release** (no agent access), copied by the owner into the repository's
   environment `prod` (Settings → Environments; deployments from `main` only): `CLOUDFLARE_ACCOUNT_ID`,
   `CLOUDFLARE_API_TOKEN`, `SESSION_SECRET`, `GH_APP_ID`, `GH_APP_SLUG`, `GH_CLIENT_ID`,
   `GH_CLIENT_SECRET`, `GH_APP_PRIVATE_KEY`, `GH_WEBHOOK_SECRET`.
3. Hostnames: `warmbuild.dev`, `cache.warmbuild.dev` and `mcp.warmbuild.dev` are the prod
   defaults in `alchemy.run.ts`; the prod App's URLs use `https://warmbuild.dev`.
4. Approve the first tenants in the admin panel.
5. The client, the Action's `url` default and the setup snippets point at prod; `WARMBUILD_URL` (or
   the Action's `url` input) points them at dev.
