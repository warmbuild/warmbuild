import { Schema } from "effect";

// Which compile tasks could use the compilation cache, and why the others could not.
// With caching on, every cacheable compile task prints `Cache hit` or `Cache miss`; one that prints
// neither ran without the cache. Xcode says why while it plans the build (swift-build's warnings,
// one per target), and clang says so for options it cannot cache. Each reason names the target, the
// exact setting or flag, and the fix.

const Name = Schema.String.check(Schema.isMaxLength(300));

// The compile tasks the cache can serve; planning, merging headers and Metal never print a result.
export const CACHEABLE_RULES: ReadonlySet<string> = new Set([
  "SwiftCompile",
  "SwiftEmitModule",
  "CompileC",
  "PrecompileModule",
  "SwiftExplicitDependencyGeneratePcm",
  "SwiftExplicitDependencyCompileModuleFromInterface",
]);

export const ReasonKind = Schema.Literals(["setting", "flag", "script", "toolchain", "other"]);
export type ReasonKind = typeof ReasonKind.Type;

export const CacheabilityReason = Schema.Struct({
  kind: ReasonKind,
  target: Name,
  // The build setting or flag, e.g. `SWIFT_ENABLE_EXPLICIT_MODULES = NO`, `-fmodules`.
  what: Name,
  fix: Schema.String.check(Schema.isMaxLength(600)),
  // What Xcode or the compiler printed, shortened.
  message: Name,
  // Compile tasks of the target that ran without the cache.
  tasks: Schema.Int,
});
export type CacheabilityReason = typeof CacheabilityReason.Type;

export const BuildCacheability = Schema.Struct({
  cacheable: Schema.Int,
  uncacheable: Schema.Int,
  // Targets with tasks that ran without the cache.
  targets: Schema.Array(Schema.Struct({ target: Name, cacheable: Schema.Int, uncacheable: Schema.Int })).check(Schema.isMaxLength(60)),
  reasons: Schema.Array(CacheabilityReason).check(Schema.isMaxLength(40)),
  // Targets whose compile tasks all missed after a Run Script phase of theirs, in a build that
  // otherwise mostly hit: a script that rewrites a source file on every build is the usual cause.
  scriptTargets: Schema.optional(Schema.Array(Name).check(Schema.isMaxLength(20))),
});
export type BuildCacheability = typeof BuildCacheability.Type;

// A message about caching, worth keeping from the log.
export const CACHING_NOTE = /cach(e|ing)\b.*\b(not supported|requires|disabled|unsupported)|incompatible option '[^']+' with '-fcas-include-tree'|Explicit modules is (not supported with C_COMPILER_LAUNCHER|enabled but the compiler was not recognized)/i;

export const TARGET_IN = /\(in target '([^']{1,200})' from project '[^']{0,200}'\)/;

const short = (s: string) => s.replace(/\s+/g, " ").replace(TARGET_IN, "").trim().slice(0, 300);

// What a caching message means: the setting or flag, and the fix. Null for other messages.
export const classifyNote = (message: string): Omit<CacheabilityReason, "target" | "tasks"> | null => {
  const m = short(message);
  const base = { message: m };
  if (/swift compiler caching requires explicit module build/i.test(m))
    return {
      ...base,
      kind: "setting",
      what: "SWIFT_ENABLE_EXPLICIT_MODULES = NO",
      fix: "Swift caches only with explicit modules: set SWIFT_ENABLE_EXPLICIT_MODULES = YES for this target. React Native below 0.87 turns it off for every pod target (react_native_pods.rb); 0.87 no longer does.",
    };
  if (/swift compiler caching requires integrated driver/i.test(m))
    return { ...base, kind: "setting", what: "SWIFT_USE_INTEGRATED_DRIVER = NO", fix: "Set SWIFT_USE_INTEGRATED_DRIVER = YES (the default) for this target." };
  if (/swift compiler caching is not supported by toolchain/i.test(m))
    return { ...base, kind: "toolchain", what: "a Swift toolchain without caching (TOOLCHAINS)", fix: "Build with the Swift toolchain that ships with Xcode 26 or later; unset TOOLCHAINS." };
  if (/compile caching is not supported with implicit modules/i.test(m))
    return { ...base, kind: "setting", what: "CLANG_ENABLE_EXPLICIT_MODULES = NO", fix: "clang caches only with explicit modules: set CLANG_ENABLE_EXPLICIT_MODULES = YES for this target." };
  const flag = /incompatible option '([^']+)' with '-fcas-include-tree'/i.exec(m);
  if (flag)
    return { ...base, kind: "flag", what: flag[1]!, fix: `clang cannot cache a compile with ${flag[1]}: remove it from OTHER_CFLAGS / OTHER_CPLUSPLUSFLAGS (or the file's own compiler flags) of this target.` };
  if (/Explicit modules is not supported with C_COMPILER_LAUNCHER/i.test(m))
    return { ...base, kind: "setting", what: "C_COMPILER_LAUNCHER", fix: "A compiler launcher (ccache, sccache) turns explicit modules off, and caching with them: remove C_COMPILER_LAUNCHER, or set CLANG_ENABLE_EXPLICIT_MODULES_WITH_COMPILER_LAUNCHER = YES for a launcher that passes clang's options through." };
  if (/Explicit modules is enabled but the compiler was not recognized/i.test(m))
    return { ...base, kind: "setting", what: "CC (a compiler other than clang)", fix: "Build with Xcode's clang: remove the CC / CPLUSPLUS override for this target." };
  const because = /caching disabled because (.+)$/i.exec(m);
  if (because) {
    const why = because[1]!.trim();
    if (/-fmodules is enabled/.test(why)) return { ...base, kind: "flag", what: "-fmodules", fix: "Remove -fmodules from the target's compiler flags; CLANG_ENABLE_MODULES with explicit modules is what caching works with." };
    if (/assembler/.test(why)) return { ...base, kind: "other", what: "assembly sources", fix: "Assembly files are not cached; nothing to change." };
    if (/AS_SECURE_LOG_FILE/.test(why)) return { ...base, kind: "setting", what: "AS_SECURE_LOG_FILE", fix: "Unset AS_SECURE_LOG_FILE in the build's environment." };
    if (/analyzer/.test(why)) return { ...base, kind: "setting", what: "RUN_CLANG_STATIC_ANALYZER = YES", fix: "The static analyzer's output is not cached: run the analyzer in a job of its own, not in every build." };
    return { ...base, kind: "other", what: why.slice(0, 300), fix: "This compile cannot be cached for the reason clang gives." };
  }
  if (CACHING_NOTE.test(m)) return { ...base, kind: "other", what: m, fix: "Xcode named this reason; see its message." };
  return null;
};

// Over a report's builds: the job's total, for the trend and the summary.
export const jobCacheability = (builds: ReadonlyArray<{ readonly cacheability?: BuildCacheability | undefined }>) => {
  const all = builds.flatMap((b) => (b.cacheability ? [b.cacheability] : []));
  if (all.length === 0) return null;
  const reasons = new Map<string, CacheabilityReason>();
  for (const c of all)
    for (const r of c.reasons) {
      const key = `${r.target}\n${r.what}`;
      const had = reasons.get(key);
      reasons.set(key, had ? { ...had, tasks: Math.max(had.tasks, r.tasks) } : r);
    }
  return {
    cacheable: all.reduce((a, c) => a + c.cacheable, 0),
    uncacheable: all.reduce((a, c) => a + c.uncacheable, 0),
    reasons: [...reasons.values()].sort((a, b) => b.tasks - a.tasks),
    scriptTargets: [...new Set(all.flatMap((c) => c.scriptTargets ?? []))],
  };
};

// The same reason in several targets, for a summary: what, its fix, and the targets by tasks.
export const groupReasons = (reasons: ReadonlyArray<CacheabilityReason>) => {
  const groups = new Map<string, { kind: ReasonKind; what: string; fix: string; tasks: number; targets: Array<string> }>();
  for (const r of reasons) {
    const g = groups.get(r.what) ?? { kind: r.kind, what: r.what, fix: r.fix, tasks: 0, targets: [] };
    g.tasks += r.tasks;
    g.targets.push(r.target);
    groups.set(r.what, g);
  }
  return [...groups.values()].sort((a, b) => b.tasks - a.tasks);
};

// The job's Swift packages: how long Xcode took to resolve them, the part of it fetching, and how
// many come from a remote repository (only those a package cache would spare).
export const PackageResolution = Schema.Struct({
  resolveMs: Schema.NullOr(Schema.Number),
  fetchMs: Schema.NullOr(Schema.Number),
  remotePins: Schema.NullOr(Schema.Int),
});
export type PackageResolution = typeof PackageResolution.Type;
