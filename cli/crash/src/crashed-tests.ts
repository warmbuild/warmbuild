import type { TestNode } from "@warmbuild/xcode/xcresult";

const CRASH_MESSAGE = /crash|unexpected exit|lost connection to the test/i;
const FIELD_CHARS = 300;

export interface CrashedTest {
  readonly id: string;
  readonly nodeIdentifier: string;
  readonly messages: ReadonlyArray<string>;
}

const isTestBundle = (node: TestNode) =>
  node.nodeType === "Unit test bundle" || node.nodeType === "UI test bundle";

const failureMessages = (nodes: ReadonlyArray<TestNode>): Array<string> =>
  nodes.flatMap((node) => [
    ...(node.nodeType === "Failure Message" && node.name ? [node.name] : []),
    ...failureMessages(node.children ?? []),
  ]);

const crashedTest = (node: TestNode, bundle: string): Array<CrashedTest> => {
  const messages = failureMessages(node.children ?? []);
  if (node.result === "Passed" || !messages.some((message) => CRASH_MESSAGE.test(message))) {
    return [];
  }
  const nodeIdentifier = node.nodeIdentifier ?? node.name ?? "";
  const name = nodeIdentifier.replace(/\(\)$/, "");
  const id = (bundle ? `${bundle}/${name}` : name).slice(0, FIELD_CHARS);
  return [{ id, nodeIdentifier, messages }];
};

const crashedIn = (nodes: ReadonlyArray<TestNode>, bundle: string): Array<CrashedTest> =>
  nodes.flatMap((node) => {
    if (isTestBundle(node)) return crashedIn(node.children ?? [], node.name ?? "");
    if (node.nodeType === "Test Case") return crashedTest(node, bundle);
    return crashedIn(node.children ?? [], bundle);
  });

export const crashedTests = (nodes: ReadonlyArray<TestNode>): Array<CrashedTest> =>
  crashedIn(nodes, "");
