# Product analytics

Warmbuild counts its own funnel, server-side, with no third-party scripts and no analytics
cookies. Anonymous events carry no IP address, user id or fingerprint: a page view is the path,
the referring site's host, the UTM tags, the country Cloudflare reports and a coarse device class.
Events about an account carry its tenant id (a GitHub account id), nothing about the person.

The admin reads it all on **Admin → Growth** (`GET /api/admin/growth?days=7|30|90`).

## Where it lives

| Store                                       | What                                                                                                | Retention                  |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------- | -------------------------- |
| Analytics Engine `warmbuild_<stage>_events` | every event below, one row each                                                                     | 90 days (Analytics Engine) |
| Analytics Engine `warmbuild_<stage>_usage`  | the cache's usage rows (docs/architecture.md); Growth reads activity and warm pull requests from it | 90 days                    |
| D1 `tenant_milestones`                      | each account's firsts: `approved`, `first_ci_session`, `first_write`, `first_hit`, `first_warm_pr`  | kept                       |
| D1 `users`, `tenants`, `invite_redemptions` | new sign-ins, installs and redemptions by their `created_at`                                        | kept                       |

The Growth page queries Analytics Engine through the SQL API with `ANALYTICS_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID`, like the quota sweep. Without them it still shows the D1 parts.

Writes never block a response: `writeDataPoint` is fire-and-forget, and the cache API writes a
milestone after the response (`waitUntil`), at most once per isolate, tenant and milestone.

## Events dataset

`index1` is the event name. Blobs (`packages/backend/src/Events.ts`, `EventColumns`):

| Column          | Field                                                             |
| --------------- | ----------------------------------------------------------------- |
| `blob1`         | event name                                                        |
| `blob2`         | path (no query string)                                            |
| `blob3`         | referrer host, empty for our own pages                            |
| `blob4`–`blob6` | `utm_source` (or `ref`), `utm_medium`, `utm_campaign`, lower case |
| `blob7`         | country (`request.cf.country`)                                    |
| `blob8`         | device: `desktop`, `mobile`, `tablet`, `cli` (curl, wget), `bot`  |
| `blob9`         | invite code                                                       |
| `blob10`        | tenant id                                                         |
| `blob11`        | detail, per event                                                 |
| `double1`       | 1                                                                 |

Growth leaves out `bot` rows.

## Events

| Name                        | Recorded by             | When                                                                                              | Detail                                                               |
| --------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `page_view`                 | web                     | an HTML load of `/` or `/docs…` (`Accept: text/html`; the assets they load are not counted)       | –                                                                    |
| `install_script`            | web                     | `GET /install.sh`                                                                                 | –                                                                    |
| `invite_visit`              | web                     | `GET /r/<code>`                                                                                   | link status: `active`, `expired`, `exhausted`, `disabled`, `unknown` |
| `invite_redeem`             | web                     | an invite link redeemed for an account                                                            | `approved` (it was pending) or `credited`                            |
| `sign_in`                   | web                     | GitHub sign-in on the dashboard                                                                   | `new` or `returning` user                                            |
| `cli_login`                 | web                     | `warmbuild login`                                                                                 | `new` or `returning`                                                 |
| `mcp_sign_in`               | web                     | an MCP client's sign-in handed back to the MCP server                                             | –                                                                    |
| `app_install`               | web                     | `installation` webhook, `created`                                                                 | account type                                                         |
| `app_uninstall`             | web                     | `installation` webhook, `deleted`                                                                 | –                                                                    |
| `tenant_approved`           | web                     | an account's first approval (milestone `approved`)                                                | `auto`, `admin` or `invite`                                          |
| `milestone`                 | cache API               | an account's first CI session, first action-cache write, first hit, first warm pull-request build | the milestone                                                        |
| `install_copy`, `cta_click` | the page, `POST /api/e` | the landing page's beacon                                                                         | –                                                                    |
| `team_request`              | web                     | a Team plan request stored (`POST /api/team-requests`)                                            | the team size chosen, or `unknown`                                   |

`POST /api/e` takes `{"name": "<event>"}` for the names in `BEACON_EVENTS` only, reads no cookies,
and takes the page from the `Referer` header. From a page:

```js
navigator.sendBeacon("/api/e", JSON.stringify({ name: "install_copy" }));
```

## Funnel and the other numbers

- **Funnel** for the period: visits (`page_view`) → install.sh downloads → new sign-ins (D1
  `users`) → App installs (D1 `tenants`) → approved → first CI job → activated (first hit) → first
  warm pull request (D1 `tenant_milestones`). Each step counts what happened in the period, not a
  cohort, so a step can exceed the one before.
- **Warm repositories** (the north star): repositories with a pull-request build in the last 7
  days that took at least as many hits as misses (usage `build` rows on `refs/pull/…`).
- **Weekly active accounts**: accounts with any cache traffic (usage `batch` rows) per UTC week.
- **Week-2 / week-4 retention**: of the accounts whose first hit was at least 14 (28) days ago,
  those with cache traffic in days 7–13 (21–27) after it. Analytics Engine keeps 90 days, so the
  cohort is the last 90 days.
- **Invite links**: visits (`invite_visit`) and redemptions (D1) per link in the period, and all
  redemptions against the cap.
