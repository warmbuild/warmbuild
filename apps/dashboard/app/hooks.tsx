import { useCallback, useEffect, useState } from "react";
import { Button, Callout, Stack } from "@warmbuild/ui";
import { type ApiError, errorMessage } from "./api.ts";
import { takeStarted } from "./first-screen.ts";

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

/** The last answer for each key, so a screen that mounts again (a tab opened a second time)
 * starts from what it showed before instead of from a skeleton, and refreshes behind it. */
const lastAnswers = new Map<string, unknown>();

/** `key` names the request. A screen that mounts again starts from the answer it last got under
 * the key. The first load takes the request the page started before the screen mounted, if there
 * is one, and every later load asks the server again. Without a key nothing is remembered. */
export const useLoad = <A,>(load: () => Promise<A>, deps: ReadonlyArray<unknown>, key?: string) => {
  const [state, setState] = useState<{ data?: A; error?: ApiError }>(() => {
    const remembered = key === undefined ? undefined : (lastAnswers.get(key) as A | undefined);
    return remembered === undefined ? {} : { data: remembered };
  });
  const reload = useCallback(() => {
    const started = key === undefined ? undefined : takeStarted<A>(key);
    (started ?? load()).then(
      (data) => {
        if (key !== undefined) lastAnswers.set(key, data);
        setState({ data });
      },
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
