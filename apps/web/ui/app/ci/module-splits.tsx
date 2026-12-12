import { partFolders, type ModulesView } from "@warmbuild/api/ci-report/modules";
import { Stack, Table, Text, Tooltip, TwoLine } from "../../primitives/index.ts";
import { count, duration, percent } from "../format.ts";

export function ModuleSplitAdvice({ advice }: { readonly advice: ModulesView["advice"][number] }) {
  return (
    <Stack gap={2}>
      <Text as="h3" size="md" weight="semibold">
        Where {advice.target} could split
      </Text>
      <Text tone="muted" size="sm">
        {count(advice.fileCount)} files, {count(advice.lines)} lines; {count(advice.touched)} of{" "}
        {count(advice.changes)} pull requests changed it. Each part below needs nothing else from{" "}
        {advice.target}.
      </Text>
      <Table
        caption={`Parts of ${advice.target} that could move into a package`}
        dense
        rows={advice.splits}
        rowKey={(x) => x.folder}
        columns={[
          {
            key: "part",
            header: "Part",
            truncate: true,
            cell: (x) => (
              <Tooltip content={<code>{x.files.join("\n")}</code>} block>
                <TwoLine
                  top={
                    <Text as="span" mono size="sm">
                      {x.folder}
                    </Text>
                  }
                  bottom={partFolders(advice.root, x.files)
                    .slice(0, 4)
                    .map((f) => `${f.folder} (${f.files})`)
                    .join(", ")}
                />
              </Tooltip>
            ),
          },
          {
            key: "files",
            header: "Files",
            numeric: true,
            hideOnMobile: true,
            cell: (x) => count(x.fileCount),
          },
          {
            key: "spared",
            header: "PRs spared",
            numeric: true,
            cell: (x) => percent(x.spared, advice.touched),
          },
          {
            key: "save",
            header: "Saves",
            numeric: true,
            cell: (x) => (advice.compileMs !== null ? `~${duration(x.saveMs)}` : "–"),
          },
        ]}
      />
    </Stack>
  );
}
