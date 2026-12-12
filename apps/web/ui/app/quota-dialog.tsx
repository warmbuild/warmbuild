import { useState } from "react";
import { Button, Dialog, Input, Stack, Text } from "../primitives/index.ts";
import type { AdminTenant } from "./admin-tenants.tsx";
import { call } from "./api.ts";
import { bytes, count } from "./format.ts";

const GB = 1e9;
const MILLION = 1e6;

export function QuotaDialog({
  tenant,
  onClose,
  onSaved,
}: {
  readonly tenant: AdminTenant;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}) {
  const [storage, setStorage] = useState(String(tenant.quotas.storageBytes / GB));
  const [egress, setEgress] = useState(String(tenant.quotas.egressBytes / GB));
  const [ops, setOps] = useState(String(tenant.quotas.ops / MILLION));
  const [error, setError] = useState<string>();
  const save = async () => {
    try {
      await call((c) =>
        c.admin.setQuotas({
          params: { tenantId: tenant.id },
          payload: {
            storageBytes: Number(storage) * GB,
            egressBytes: Number(egress) * GB,
            ops: Math.round(Number(ops) * MILLION),
          },
        }),
      );
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      onSubmit={save}
      title={`Quotas for ${tenant.login}`}
      description="Limits apply from the next usage sweep."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary">
            Save quotas
          </Button>
        </>
      }
    >
      <Stack gap={3}>
        <Input
          label="Storage, GB"
          inputMode="decimal"
          value={storage}
          onChange={(e) => setStorage(e.target.value)}
          hint={`Using ${bytes(tenant.usage.storageBytes)}`}
        />
        <Input
          label="Downloads per month, GB"
          inputMode="decimal"
          value={egress}
          onChange={(e) => setEgress(e.target.value)}
          hint={`Using ${bytes(tenant.usage.egressBytes)}`}
        />
        <Input
          label="Operations per month, millions"
          inputMode="decimal"
          value={ops}
          onChange={(e) => setOps(e.target.value)}
          hint={`Using ${count(tenant.usage.ops)}`}
        />
        {error && (
          <Text tone="error" size="sm">
            {error}
          </Text>
        )}
      </Stack>
    </Dialog>
  );
}
