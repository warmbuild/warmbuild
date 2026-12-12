import { gzipSync } from "node:zlib";

export interface SlfTask {
  readonly signature: string;
  readonly text: string;
  readonly start?: number;
  readonly seconds?: number;
  readonly messages?: ReadonlyArray<string>;
}

export const slf = (
  tasks: ReadonlyArray<SlfTask>,
  buildMessages: ReadonlyArray<string> = [],
  options: { readonly projectLocation?: string } = {},
) => {
  let out = "SLF0" + "12#";
  const defined = new Set<string>();
  const ref = (name: string, index: number) => {
    if (defined.has(name)) return `${index}@`;
    defined.add(name);
    return `${name.length}%${name}${index}@`;
  };
  const str = (s: string) => `${Buffer.byteLength(s)}"${s}`;
  const dbl = (n: number) => {
    const b = Buffer.alloc(8);
    b.writeDoubleLE(n);
    return `${b.toString("hex")}^`;
  };
  // IDEActivityLogMessage fields in SLF order: title, shortTitle, timeEmitted, rangeEnd,
  // rangeStart, subMessages, severity, type, location, categoryIdent, secondaryLocations,
  // additionalDescription.
  const location = () =>
    options.projectLocation
      ? ref("Xcode3ProjectDocumentLocation", 3) + str(options.projectLocation) + dbl(800_000_000)
      : "-";
  const message = (title: string) =>
    [
      ref("IDEActivityLogMessage", 2),
      str(title),
      str(""),
      dbl(800_000_000),
      "0#",
      "0#",
      "-",
      "1#",
      str("com.apple.dt.IDE.diagnostic"),
      location(),
      str(""),
      "-",
      str(""),
    ].join("");
  const messages = (ms: ReadonlyArray<string>) =>
    ms.length ? `${ms.length}(${ms.map(message).join("")}` : "-";
  const section = (
    title: string,
    signature: string,
    text: string,
    subs: () => Array<string>,
    start: number,
    seconds: number,
    ms: ReadonlyArray<string>,
  ) => {
    const cls = ref("IDEActivityLogSection", 1);
    const children = subs();
    return [
      cls,
      "2#",
      str("Xcode.IDEActivityLogDomainType.target.product-type.target"),
      str(title),
      str(signature),
      dbl(start),
      dbl(start + seconds),
      children.length ? `${children.length}(${children.join("")}` : "-",
      str(text),
      messages(ms),
      "0#",
      "0#",
      "0#",
      "0#",
      str(""),
      "-",
      str(""),
      str(""),
      str(""),
      str(""),
      "-",
    ].join("");
  };
  out += section(
    "Build Fixture",
    "Build Fixture",
    "",
    () =>
      tasks.map((t, i) =>
        section(
          t.signature,
          t.signature,
          t.text,
          () => [],
          t.start ?? 800_000_000 + i,
          t.seconds ?? 1,
          t.messages ?? [],
        ),
      ),
    800_000_000,
    Math.max(1, tasks.length + 1),
    buildMessages,
  );
  return gzipSync(Buffer.from(out, "utf8"));
};
