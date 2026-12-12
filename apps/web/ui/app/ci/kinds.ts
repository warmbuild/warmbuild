import { duration } from "../format.ts";

// In the order of the categorical palette; the rest of the split folds into Other.
const KINDS = [
  {
    key: "compile",
    label: "Compile",
    parts: ["compile"],
    hint: "Swift and C compilation, module builds",
  },
  {
    key: "cache",
    label: "Cache",
    parts: ["cache"],
    hint: "Replaying results from the compilation cache",
  },
  {
    key: "assets",
    label: "Asset catalogs",
    parts: ["assets"],
    hint: "Asset catalogs, storyboards, icons",
  },
  { key: "link", label: "Link", parts: ["link"], hint: "Linking, dSYMs, copying Swift libraries" },
  { key: "tests", label: "Tests", parts: ["tests"], hint: "From the first test to the last" },
  {
    key: "waiting",
    label: "Waiting",
    parts: ["waiting"],
    hint: "Simulator boot and launch before the tests, teardown after",
  },
  {
    key: "other",
    label: "Other",
    parts: ["scripts", "other", "outside"],
    hint: "Build planning, scripts, other tasks, job steps outside Xcode",
  },
] as const;

export const kindsOf = (split: Readonly<Record<string, number>>) =>
  KINDS.map((k) => ({ ...k, ms: k.parts.reduce((a, p) => a + (split[p] ?? 0), 0) }));

export const segments = (split: Readonly<Record<string, number>>) =>
  kindsOf(split).map((k) => ({ key: k.key, value: k.ms, label: `${k.label}: ${duration(k.ms)}` }));
