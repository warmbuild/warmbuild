import { CiReports } from "@warmbuild/backend/ci-reports";
import { Layer } from "effect";
import { Access } from "./access.ts";
import { McpConfig } from "./config.ts";
import { OAuthStore } from "./oauth/store.ts";

// Built once per isolate from the Worker's config and its D1 binding (worker.ts).
export const AppServices = Layer.mergeAll(
  McpConfig.layer,
  Access.layer,
  CiReports.layer,
  OAuthStore.layer,
);
