import { useCallback, useEffect, useState } from "react";
import { Callout } from "../primitives/index.ts";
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
  }, deps);
  useEffect(reload, [reload]);
  return { ...state, reload };
};

export const Problem = ({ error }: { readonly error: unknown }) => (
  <Callout tone="error">{error instanceof Error ? error.message : String(error)}</Callout>
);
