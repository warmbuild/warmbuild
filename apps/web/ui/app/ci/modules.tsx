import type { ModulesView } from "@warmbuild/api/ci-report/modules";
import { Card, Stack, Table, Text, TwoLine } from "../../primitives/index.ts";
import { ModuleSplitAdvice } from "./module-splits.tsx";
import { count, duration } from "../format.ts";

export function Modules({ m }: { readonly m: ModulesView }) {
  const rows = m.modules.slice(0, 8);
  return (
    <Card
      title="Modules"
      description="Which targets recompile most, from the build logs: a change to any file of a module recompiles all of it, and the targets that depend on it with it."
    >
      <Stack gap={4}>
        <Table
          caption="Targets by compile time spent on misses"
          rows={rows}
          rowKey={(r) => r.target}
          columns={[
            {
              key: "target",
              header: "Target",
              truncate: true,
              cell: (r) => (
                <TwoLine
                  top={
                    <Text as="span" weight="medium">
                      {r.target}
                    </Text>
                  }
                  bottom={
                    r.pulls.length
                      ? `with ${r.pulls
                          .slice(0, 3)
                          .map((p) => p.target)
                          .join(", ")}`
                      : ""
                  }
                />
              ),
            },
            {
              key: "miss",
              header: "Missed in",
              numeric: true,
              cell: (r) => `${count(r.missJobs)} of ${count(r.jobs)} jobs`,
            },
            {
              key: "prs",
              header: "PRs",
              numeric: true,
              hideOnMobile: true,
              cell: (r) => count(r.prs),
            },
            {
              key: "per",
              header: "Per miss",
              numeric: true,
              hideOnMobile: true,
              cell: (r) => duration(r.compileMs),
            },
            { key: "total", header: "Total", numeric: true, cell: (r) => duration(r.totalMs) },
          ]}
        />
        {m.advice.map((a) => (
          <ModuleSplitAdvice key={a.target} advice={a} />
        ))}
      </Stack>
    </Card>
  );
}
