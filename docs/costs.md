# Cost notes

Cloudflare list prices checked in November 2026 ([R2](https://developers.cloudflare.com/r2/pricing/),
[Workers](https://developers.cloudflare.com/workers/platform/pricing/)). Check them again before
quoting a price to anyone.

| Item                          | Price                                                        | Included per month (Workers Paid, $5) |
| ----------------------------- | ------------------------------------------------------------ | ------------------------------------- |
| R2 storage (Standard)         | $0.015 / GB-month                                            | 10 GB                                 |
| R2 Class A (put, list)        | $4.50 / million                                              | 1 M                                   |
| R2 Class B (get, head)        | $0.36 / million                                              | 10 M                                  |
| R2 egress                     | free                                                         |                                       |
| Workers requests              | $0.30 / million                                              | 10 M                                  |
| Workers CPU                   | $0.02 / million ms                                           | 30 M ms                               |
| Workers Cache API (edge hits) | free (a hit is still a Worker request, with little CPU)      |                                       |
| Analytics Engine              | $0.25 / million points written, $1.00 / million read queries | 10 M points, 1 M queries              |
| D1                            | off the hot path; negligible at this scale                   |                                       |

## Per build

Measured on the prototype app: 1239 action-cache entries, 4.3k objects, about 0.98 GB per fill.

**A build fully from the cache** reads one bundle per entry: about 1.2k R2 Class B reads (fewer on
a custom domain, where edge hits replace R2 reads). That is about 20–40 batch requests and roughly
10 s of Worker CPU in total.
≈ **$0.0005 R2 + $0.0002 CPU ≈ $0.001 per build**. Data transfer is free.

**A full fill** (every entry a miss) puts each object, entry and bundle: about 6.7k Class A ops and
4.3k Class B ops (each object put first checks whether a fresh copy exists).
≈ **$0.03 per fill**. Builds after a small change fill only what changed, usually a few percent of that.

**Storage.** Bundles copy the objects they name, so a full fill stores about twice its size:
~2 GB, kept 14 days. ≈ 2 GB × 14/30 × $0.015 ≈ **$0.014 per full fill**. Repeated fills of an
unchanged module write nothing new.

## A typical tenant per month

30 full fills + 600 builds from the cache + 1,000 small incremental fills:
30 × $0.044 + 600 × $0.001 + 1,000 × ~$0.002 ≈ **$4 / month**, before the free allowances (which
cover most of a single tenant). The $5 Workers Paid minimum is per Cloudflare account, not per
tenant.

## What drives cost, and the quota that bounds it

| Driver                                             | Quota (defaults in `migrations/0002_tenants.sql`)                     |
| -------------------------------------------------- | --------------------------------------------------------------------- |
| Storage written in 14 days                         | `quota_storage_bytes`, 50 GB: past it, writes stop and reads continue |
| Bytes read per month (Worker CPU, not egress fees) | `quota_egress_bytes`, 500 GB: past it, the cache pauses               |
| Operations per month (R2 ops, Worker requests)     | `quota_ops`, 20 M: past it, the cache pauses                          |

A tenant at every default limit costs roughly 50 GB × $0.015 ≈ $0.75 of storage, plus 20 M ops
(mostly Class B) ≈ $7, plus the CPU to serve 500 GB (~$1–3): under $15 a month at worst.

## Levers if costs grow

- Custom domain on every stage: the Workers Cache API turns repeat reads of objects into edge
  hits (no R2 op).
- Per-region buckets (docs/architecture.md, Regions) cut latency, not cost: replication doubles
  storage and writes.
- R2 Infrequent Access is a poor fit: reads cost more and there is a 30-day minimum against a
  14-day lifetime.
