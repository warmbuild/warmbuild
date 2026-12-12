import type { Tenant } from "@warmbuild/api";
import { Card, Grid, Meter } from "../../primitives/index.ts";
import { bytes, count, dateTime } from "../format.ts";

export function Usage({ tenant }: { readonly tenant: Tenant }) {
  return (
    <Card
      title="Quotas"
      description={
        tenant.usageSweptAt
          ? `Updated ${dateTime(tenant.usageSweptAt)}.`
          : "Usage has not been measured yet."
      }
    >
      <Grid min={220} gap={6}>
        <Meter
          label="Storage (written, 14 days)"
          value={tenant.usage.storageBytes}
          max={tenant.quotas.storageBytes}
          format={bytes}
        />
        <Meter
          label="Downloads this month"
          value={tenant.usage.egressBytes}
          max={tenant.quotas.egressBytes}
          format={bytes}
        />
        <Meter
          label="Operations this month"
          value={tenant.usage.ops}
          max={tenant.quotas.ops}
          format={count}
        />
      </Grid>
    </Card>
  );
}
