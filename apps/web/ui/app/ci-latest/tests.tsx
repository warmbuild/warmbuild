import type { CiReport } from "@warmbuild/api";
import { Badge, CopyButton, Table, Text, Tooltip, TwoLine } from "../../primitives/index.ts";
import { duration } from "../format.ts";

type TestCase = CiReport["tests"][number]["cases"][number];

const splitTestId = (id: string) => {
  const i = id.lastIndexOf("/");
  return i < 0 ? { name: id, suite: "" } : { name: id.slice(i + 1), suite: id.slice(0, i) };
};

export function SlowTestsTable({ tests }: { readonly tests: ReadonlyArray<TestCase> }) {
  return (
    <Table
      caption="Slowest tests"
      rows={tests}
      rowKey={(t) => t.id}
      columns={[
        {
          key: "id",
          header: "Test",
          truncate: true,
          cell: (t) => {
            const { name, suite } = splitTestId(t.id);
            return (
              <Tooltip content={<code>{t.id}</code>} block>
                <TwoLine
                  top={
                    <Text as="span" mono size="sm">
                      {name}
                    </Text>
                  }
                  bottom={suite}
                />
              </Tooltip>
            );
          },
        },
        {
          key: "result",
          header: "Result",
          shrink: true,
          cell: (t) =>
            t.failures > 0 ? (
              <Badge tone={t.result === "Passed" ? "warning" : "error"} dot>
                {t.result === "Passed" ? "Flaky" : "Failed"}
              </Badge>
            ) : (
              <Badge tone="success" dot>
                Passed
              </Badge>
            ),
        },
        { key: "time", header: "Time", numeric: true, cell: (t) => duration(t.ms) },
        {
          key: "copy",
          header: <span className="sr-only">Copy id</span>,
          shrink: true,
          cell: (t) => <CopyButton text={t.id} label={`Copy ${t.id}`} />,
        },
      ]}
    />
  );
}
