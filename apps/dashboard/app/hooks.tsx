import { useCallback, useEffect, useState } from "react";
import { Button, Callout, Stack } from "@warmbuild/ui";
import { type ApiError, errorMessage } from "./api.ts";
import { type OpeningLoad, takeStarted } from "./first-screen.ts";

export const routeOf = (hash: string) => hash.replace(/^#\/?/, "").split("/").filter(Boolean);

export const useHash = () => {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return routeOf(hash);
};

/** `opening` names a request the page started before this screen mounted: the first load reads
 * it, and every later load asks the server again. */
export const useLoad = <A,>(
  load: () => Promise<A>,
  deps: ReadonlyArray<unknown>,
  opening?: OpeningLoad | undefined,
) => {
  const [state, setState] = useState<{ data?: A; error?: ApiError }>({});
  const reload = useCallback(() => {
    const started = opening === undefined ? undefined : takeStarted<A>(opening);
    (started ?? load()).then(
      (data) => setState({ data }),
      (error: ApiError) => setState({ error }),
    );
    // oxlint-disable-next-line react/use-memo react-hooks/exhaustive-deps -- useLoad forwards its caller's deps
  }, deps);
  useEffect(reload, [reload]);
  return { ...state, reload };
};

export const Problem = ({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry?: (() => void) | undefined;
}) => (
  <Callout tone="error">
    <Stack direction="row" gap={3} justify="between" wrap>
      <span>{errorMessage(error)}</span>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Stack>
  </Callout>
);
