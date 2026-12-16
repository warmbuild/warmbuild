const COMMENT_LINE = /^\s*#.*$/gm;
const LINE_CONTINUATION = /\\\r?\n/g;

// `test` as a whole word: `-scheme test-flight` and `./test.sh` are not the action.
const XCODEBUILD_TEST = /\bxcodebuild\b[^\n]*(?<![\w./-])(?:test|test-without-building)(?![\w./-])/;
const SWIFT_TEST = /\bswift\s+test\b/;
const WARMBUILD = /warmbuild/;

const RUNNERS: ReadonlyArray<RegExp> = [XCODEBUILD_TEST, SWIFT_TEST, WARMBUILD];

export const runsTests = (workflow: string): boolean => {
  const commands = workflow.replace(COMMENT_LINE, "").replace(LINE_CONTINUATION, " ");
  return RUNNERS.some((runner) => runner.test(commands));
};
