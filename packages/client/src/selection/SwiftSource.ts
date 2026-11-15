// What test selection needs from one Swift file, read with a scanner rather than a parser: the
// types it declares or extends at the top level, the type names it mentions, and its tests.

export interface SwiftFacts {
  // Types declared at the top level (class, struct, enum, protocol, actor, typealias).
  readonly declares: ReadonlyArray<string>;
  // Types extended at the top level.
  readonly extends: ReadonlyArray<string>;
  // Every capitalised identifier outside comments and string literals.
  readonly mentions: ReadonlyArray<string>;
  // Top-level types that hold tests (XCTest methods or Swift Testing `@Test` functions, at any
  // depth inside them), and free `@Test` functions as `name()`.
  readonly suites: ReadonlyArray<string>;
  readonly tests: number;
  // The file uses XCUIApplication: a UI test, which static references cannot select.
  readonly ui: boolean;
}

const blank = (text: string) => text.replace(/[^\n]/g, " ");

// Where a `//` comment starting at `start` ends: at its line break, which stays.
const lineCommentEnd = (text: string, start: number) => {
  const end = text.indexOf("\n", start);
  return end < 0 ? text.length : end;
};

// Where a `/* … */` comment starting at `start` ends. Swift block comments nest.
const blockCommentEnd = (text: string, start: number) => {
  let depth = 1;
  let at = start + 2;
  while (at < text.length && depth > 0) {
    if (text.startsWith("/*", at)) {
      depth += 1;
      at += 2;
    } else if (text.startsWith("*/", at)) {
      depth -= 1;
      at += 2;
    } else {
      at += 1;
    }
  }
  return at;
};

const RAW_STRING_START = /^#+"/;
// Raw strings open with a few `#`; looking this far ahead is enough to tell.
const RAW_STRING_LOOKAHEAD = 8;

const startsString = (text: string, at: number) =>
  text[at] === '"' ||
  (text[at] === "#" && RAW_STRING_START.test(text.slice(at, at + RAW_STRING_LOOKAHEAD)));

// Where a string literal starting at `start` ends: `"…"`, `"""…"""` or a raw `#"…"#`. An
// unterminated single-line string ends at its line break.
const stringEnd = (text: string, start: number) => {
  const hashes = text[start] === "#" ? /^#+/.exec(text.slice(start))![0] : "";
  const quote = start + hashes.length;
  const multiline = text.startsWith('"""', quote);
  const close = (multiline ? '"""' : '"') + hashes;
  let at = quote + (multiline ? 3 : 1);
  while (at < text.length) {
    if (!hashes && text[at] === "\\") {
      at += 2;
      continue;
    }
    if (!multiline && text[at] === "\n") return at;
    if (text.startsWith(close, at)) return at + close.length;
    at += 1;
  }
  return at;
};

// A blanked string literal keeps its opening quote and, when it has one, its closing one.
const blankString = (literal: string) => {
  const inside = blank(literal.slice(1, -1));
  return `"${inside}${literal.length > 1 ? '"' : ""}`;
};

// Blanks out comments and string literals, keeping line breaks and every other character in place.
export const stripSwift = (text: string): string => {
  let out = "";
  let at = 0;
  while (at < text.length) {
    if (text.startsWith("//", at)) {
      const end = lineCommentEnd(text, at);
      out += blank(text.slice(at, end));
      at = end;
    } else if (text.startsWith("/*", at)) {
      const end = blockCommentEnd(text, at);
      out += blank(text.slice(at, end));
      at = end;
    } else if (startsString(text, at)) {
      const end = stringEnd(text, at);
      out += blankString(text.slice(at, end));
      at = end;
    } else {
      out += text[at];
      at += 1;
    }
  }
  return out;
};

const MODIFIER = [
  "public",
  "internal",
  "private",
  "fileprivate",
  "package",
  "open",
  "final",
  "indirect",
  "nonisolated",
  String.raw`@\w+(?:\([^)\n]*\))?`,
].join("|");
const MODIFIERS = String.raw`(?:(?:${MODIFIER})\s+)*`;
const DECLARATION_KIND = "class|struct|enum|protocol|actor|typealias|extension";
const DECL = new RegExp(String.raw`^\s*${MODIFIERS}(${DECLARATION_KIND})\s+([A-Z]\w*)`);
const TEST_ATTRIBUTE = /@Test\b/;
const FUNC = /\bfunc\s+(\w+)\s*[(<]/;
const XCTEST_METHOD = /\bfunc\s+(test\w*)\s*\(\s*\)/;

export const scanSwift = (source: string): SwiftFacts => {
  const text = stripSwift(source);
  const declares = new Set<string>();
  const extended = new Set<string>();
  const suites = new Set<string>();
  const usesXCTest = /\bimport\s+XCTest\b/.test(text);
  let tests = 0;
  let depth = 0;
  // The top-level type the current line is inside, and whether a `@Test` attribute is pending.
  let top: string | null = null;
  let pendingTest = false;
  for (const line of text.split("\n")) {
    if (depth === 0) {
      const decl = DECL.exec(line);
      if (decl) {
        top = decl[2]!;
        if (decl[1] === "extension") extended.add(top);
        else declares.add(top);
      } else if (line.trim() && !line.trim().startsWith("@") && !line.trim().startsWith("import")) {
        top = null;
      }
    }
    if (TEST_ATTRIBUTE.test(line)) pendingTest = true;
    const fn = FUNC.exec(line);
    if (fn) {
      const swiftTesting = pendingTest;
      const xctest = usesXCTest && depth >= 1 && XCTEST_METHOD.test(line);
      if (swiftTesting || xctest) {
        tests++;
        if (depth === 0) suites.add(`${fn[1]}()`);
        else if (top) suites.add(top);
      }
      pendingTest = false;
    }
    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
    if (depth === 0 && line.includes("}")) top = null;
  }
  const mentions = new Set<string>();
  for (const m of text.matchAll(/\b[A-Z]\w*\b/g)) mentions.add(m[0]);
  return {
    declares: [...declares],
    extends: [...extended],
    mentions: [...mentions],
    suites: [...suites],
    tests,
    ui: /\bXCUIApplication\b/.test(text),
  };
};
