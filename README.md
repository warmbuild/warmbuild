# Warmbuild

Hosted remote compilation cache for Xcode 26+ builds (LLVM CAS + action cache over gRPC), on Cloudflare.

```sh
pnpm install
pnpm typecheck && pnpm test
pnpm dev            # alchemy dev: cache-api on :8787, web on :8788, no credentials
PROTON_PASS_AGENT_REASON="warmbuild deploy dev" pp run --env-file .env.pass -- pnpm exec alchemy deploy --stage dev
```
