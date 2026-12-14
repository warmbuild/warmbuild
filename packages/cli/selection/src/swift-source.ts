export interface SwiftFacts {
  readonly declares: ReadonlyArray<string>;
  readonly extends: ReadonlyArray<string>;
  readonly mentions: ReadonlyArray<string>;
  // Free `@Test` functions appear as `name()`.
  readonly suites: ReadonlyArray<string>;
  readonly tests: number;
  readonly ui: boolean;
}

const blank = (text: string) => text.replace(/[^\n]/g, " ");

const lineCommentEnd = (text: string, start: number) => {
  const end = text.indexOf("\n", start);
  return end < 0 ? text.length : end;
};

// Swift block comments nest.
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
const RAW_STRING_LOOKAHEAD = 8;

const startsString = (text: string, at: number) =>
  text[at] === '"' ||
  (text[at] === "#" && RAW_STRING_START.test(text.slice(at, at + RAW_STRING_LOOKAHEAD)));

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

const blankString = (literal: string) => {
  const inside = blank(literal.slice(1, -1));
  return `"${inside}${literal.length > 1 ? '"' : ""}`;
};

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

interface ScanState {
  readonly usesXCTest: boolean;
  readonly declares: Set<string>;
  readonly extended: Set<string>;
  readonly suites: Set<string>;
  tests: number;
  depth: number;
  top: string | null;
  pendingTest: boolean;
}

const startScan = (text: string): ScanState => ({
  usesXCTest: /\bimport\s+XCTest\b/.test(text),
  declares: new Set(),
  extended: new Set(),
  suites: new Set(),
  tests: 0,
  depth: 0,
  top: null,
  pendingTest: false,
});

const isTopLevelCode = (line: string) => {
  const trimmed = line.trim();
  return trimmed !== "" && !trimmed.startsWith("@") && !trimmed.startsWith("import");
};

const trackTopLevelDeclaration = (state: ScanState, line: string) => {
  if (state.depth !== 0) return;
  const declaration = DECL.exec(line);
  if (!declaration) {
    if (isTopLevelCode(line)) state.top = null;
    return;
  }
  const name = declaration[2]!;
  state.top = name;
  if (declaration[1] === "extension") state.extended.add(name);
  else state.declares.add(name);
};

const isXCTestMethod = (state: ScanState, line: string) =>
  state.usesXCTest && state.depth >= 1 && XCTEST_METHOD.test(line);

const recordTest = (state: ScanState, functionName: string) => {
  state.tests += 1;
  if (state.depth === 0) state.suites.add(`${functionName}()`);
  else if (state.top) state.suites.add(state.top);
};

const trackTests = (state: ScanState, line: string) => {
  if (TEST_ATTRIBUTE.test(line)) state.pendingTest = true;
  const func = FUNC.exec(line);
  if (!func) return;
  if (state.pendingTest || isXCTestMethod(state, line)) recordTest(state, func[1]!);
  state.pendingTest = false;
};

const trackBraces = (state: ScanState, line: string) => {
  for (const character of line) {
    if (character === "{") state.depth += 1;
    else if (character === "}") state.depth = Math.max(0, state.depth - 1);
  }
  if (state.depth === 0 && line.includes("}")) state.top = null;
};

const typeMentions = (text: string) =>
  new Set(Array.from(text.matchAll(/\b[A-Z]\w*\b/g), (match) => match[0]));

export const scanSwift = (source: string): SwiftFacts => {
  const text = stripSwift(source);
  const state = startScan(text);
  for (const line of text.split("\n")) {
    trackTopLevelDeclaration(state, line);
    trackTests(state, line);
    trackBraces(state, line);
  }
  return {
    declares: [...state.declares],
    extends: [...state.extended],
    mentions: [...typeMentions(text)],
    suites: [...state.suites],
    tests: state.tests,
    ui: /\bXCUIApplication\b/.test(text),
  };
};
