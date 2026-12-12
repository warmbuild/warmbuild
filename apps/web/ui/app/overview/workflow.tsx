import { CodeBlock, Stack, Text } from "../../primitives/index.ts";

export function Workflow({
  actionRef,
  tenantId,
}: {
  readonly actionRef: string;
  readonly tenantId: string;
}) {
  return (
    <Stack gap={3}>
      <CodeBlock
        name=".github/workflows/build.yml"
        added={[2, 6]}
        copyLabel="Copy workflow"
        code={`permissions:
  id-token: write
  contents: read
steps:
  - uses: actions/checkout@v5
  - uses: ${actionRef}
  - run: xcodebuild build -scheme App -destination 'generic/platform=iOS Simulator'`}
      />
      <Text size="sm" tone="muted">
        By default, pushes to each repository’s default branch write to the cache and everything
        else only reads. Change that under <a href={`#/t/${tenantId}/rules`}>Write rules</a>. More
        in the <a href="/docs/">docs</a>.
      </Text>
    </Stack>
  );
}
