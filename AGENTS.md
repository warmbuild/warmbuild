# Working on Warmbuild

## Secrets

- Every secret lives in the Proton Pass vault **Warmbuild**. Agents have read-only access and never
  write to it: no new items, no edits.
- Never generate a secret that has to persist (signing keys, webhook secrets, tokens for services).
  The owner creates it in the vault, and the code reads it from there. Values that only live for one
  request or one test may be random.
- `.env.pass` holds `pass://Warmbuild/<item>/<field>` references and nothing else. Run anything that
  needs them through `pp run --env-file .env.pass -- <command>`, with `PROTON_PASS_AGENT_REASON` set
  to a short reason.
- Never print, log or commit a secret value. To check one, print only its length or format.

| Item | Fields | Used by |
| --- | --- | --- |
| `Cloudflare` | `ACCOUNT_ID`, `API_TOKEN` | Alchemy deploys (Warmbuild-only token), Analytics reads for quotas and stats |
| `Session` | `SECRET` | cache and dashboard session signing |
| `GitHub App` | `APP_ID`, `APP_SLUG`, `CLIENT_ID`, `CLIENT_SECRET`, `PRIVATE_KEY`, `WEBHOOK_SECRET` | the dev GitHub App: login, installations, default branches |

## Cloudflare

- Every resource is named `warmbuild-…`. Never touch a resource without that prefix, and never
  change a DNS record outside the `warmbuild.dev` zone.
- Prod secrets live in the owner's vault **Warmbuild Prod** and in the GitHub environment `prod`;
  agents read neither. Prod deploys run in the *Deploy prod* workflow. Agents deploy the `dev` stage only. Run `alchemy plan` first, then
  `alchemy deploy --stage dev --no-input --yes`. `prod` is deployed by the owner.
- Before a deploy, build the dashboard: `vp run --filter @warmbuild/web build`. Run Alchemy with
  `vp exec alchemy …` (`vp run` hides most environment variables from the script).

## Repository

- One branch and PR per change, Conventional Commits, squash-merge once CI is green. Never
  force-push `main`.
- CI runs on ubuntu. The macOS e2e runs nightly and on manual dispatch only.
- The toolchain is Vite+ (`vp`), configured in the root `vite.config.ts` (format, lint, test
  projects); pnpm stays the package manager. Before a PR: `vp check`, `vp run typecheck`,
  `vp run build`, `vp test`. Without a global `vp`, prefix with `pnpm exec`.
- After changing `packages/client`, run `vp run --filter @warmbuild/client build:action` and commit
  `action/client` (CI checks it).
