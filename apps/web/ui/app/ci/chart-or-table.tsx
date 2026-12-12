import { useState } from "react";
import { Stack, TabPanel, Tabs } from "../../primitives/index.ts";

export function ChartOrTable({
  id,
  chart,
  table,
}: {
  readonly id: string;
  readonly chart: React.ReactNode;
  readonly table: React.ReactNode;
}) {
  const [view, setView] = useState("chart");
  return (
    <Stack gap={3}>
      <Tabs
        label="View"
        idBase={id}
        size="sm"
        value={view}
        onChange={setView}
        items={[
          { id: "chart", label: "Chart" },
          { id: "table", label: "Table" },
        ]}
      />
      <TabPanel idBase={id} id={view}>
        {view === "chart" ? chart : table}
      </TabPanel>
    </Stack>
  );
}
