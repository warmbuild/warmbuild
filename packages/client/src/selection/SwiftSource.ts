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

// Blanks out comments and string literals, keeping line breaks and every other character in place.
export const stripSwift = (text: string): string => {
  let out = "";
  let i = 0;
  const n = text.length;
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  while (i < n) {
    const c = text[i]!;
    const next = text[i + 1];
    if (c === "/" && next === "/") {
      const end = text.indexOf("\n", i);
      const stop = end < 0 ? n : end;
      out += blank(text.slice(i, stop));
      i = stop;
    } else if (c === "/" && next === "*") {
      // Swift block comments nest.
      let depth = 1;
      let j = i + 2;
      while (j < n && depth > 0) {
        if (text[j] === "/" && text[j + 1] === "*") (depth++, (j += 2));
        else if (text[j] === "*" && text[j + 1] === "/") (depth--, (j += 2));
        else j++;
      }
      out += blank(text.slice(i, j));
      i = j;
    } else if (c === '"' || (c === "#" && /^#+"/.test(text.slice(i, i + 8)))) {
      const hashes = c === "#" ? /^#+/.exec(text.slice(i))![0] : "";
      const start = i + hashes.length;
      const multi = text.startsWith('"""', start);
      const close = (multi ? '"""' : '"') + hashes;
      let j = start + (multi ? 3 : 1);
      while (j < n) {
        if (!hashes && text[j] === "\\") {
          j += 2;
          continue;
        }
        if (!multi && text[j] === "\n") break;
        if (text.startsWith(close, j)) {
          j += close.length;
          break;
        }
        j++;
      }
      out += '"' + blank(text.slice(i + 1, j - 1)) + (j - 1 > i ? '"' : "");
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
};

const MODIFIERS = String.raw`(?:(?:public|internal|private|fileprivate|package|open|final|indirect|nonisolated|@\w+(?:\([^)\n]*\))?)\s+)*`;
const DECL = new RegExp(String.raw`^\s*${MODIFIERS}(class|struct|enum|protocol|actor|typealias|extension)\s+([A-Z]\w*)`);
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
