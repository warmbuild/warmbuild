import type { FindingView } from "@warmbuild/api";
import { Badge, Card, EmptyState, Stack, Table, Text, Truncate } from "../../primitives/index.ts";
import { duration } from "../format.ts";

function Finding({ f }: { readonly f: FindingView }) {
  return (
    <Stack gap={2} as="article">
      <Stack direction="row" gap={3} align="baseline" justify="between" wrap>
        <Text as="h3" size="md" weight="semibold">
          {f.title}
        </Text>
        {f.saveMs !== null && f.saveMs > 0 && (
          <Badge tone="accent">~{duration(f.saveMs)} per build</Badge>
        )}
      </Stack>
      <Text tone="muted">{f.detail}</Text>
      <Text>
        <Text as="span" weight="medium">
          Fix:{" "}
        </Text>
        {f.fix}
      </Text>
      {f.items.length > 0 && (
        <Card flush>
          <Table
            caption={f.title}
            dense
            rows={f.items}
            rowKey={(i) => i.name}
            columns={[
              {
                key: "name",
                header: "Item",
                truncate: true,
                cell: (i) => <Truncate text={i.name} mono />,
              },
              { key: "value", header: "Value", numeric: true, cell: (i) => i.value },
            ]}
          />
        </Card>
      )}
    </Stack>
  );
}

export function Findings({ findings }: { readonly findings: ReadonlyArray<FindingView> }) {
  return (
    <Card
      title="Findings"
      description="From the recent jobs of every workflow in this repository, biggest saving first. Each estimate says what it assumes."
    >
      {findings.length === 0 ? (
        <EmptyState
          title="Nothing stands out yet"
          description="Findings appear when a pattern repeats across jobs."
        />
      ) : (
        <Stack gap={5} divided>
          {findings.map((f) => (
            <Finding key={f.kind} f={f} />
          ))}
        </Stack>
      )}
    </Card>
  );
}
