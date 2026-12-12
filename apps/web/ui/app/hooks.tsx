import { useCallback, useEffect, useState } from "react";
import { Button, Callout, Stack } from "../primitives/index.ts";
import type { ApiError } from "./api.ts";

export const useHash = () => {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash.replace(/^#\/?/, "").split("/").filter(Boolean);
};

export const useLoad = <A,>(load: () => Promise<A>, deps: ReadonlyArray<unknown>) => {
  const [state, setState] = useState<{ data?: A; error?: ApiError }>({});
  const reload = useCallback(() => {
    load().then(
      (data) => setState({ data }),
      (error: ApiError) => setState({ error }),
    );
    // oxlint-disable-next-line react/use-memo react-hooks/exhaustive-deps -- useLoad forwards its caller's deps
  }, deps);
  useEffect(reload, [reload]);
  return { ...state, reload };
};

/** A failed load: what went wrong, and a way to try again when there is one. */
export const Problem = ({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry?: (() => void) | undefined;
}) => (
  <Callout tone="error">
    <Stack direction="row" gap={3} justify="between" wrap>
      <span>{error instanceof Error ? error.message : String(error)}</span>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Stack>
  </Callout>
);
