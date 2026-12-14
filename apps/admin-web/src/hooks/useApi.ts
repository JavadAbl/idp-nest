import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * useApi — the tiny shared data-fetch hook (docs/15 §3): one loading /
 * error / data / refresh contract for every page instead of each page
 * hand-rolling useState + useEffect + setError. No library — the console
 * keeps local state, this just removes the triple-duplicated boilerplate.
 *
 * `fetcher` runs on mount and whenever `deps` change; `refresh()` re-runs
 * it (e.g. after a mutation) keeping the last data visible while it
 * flies. Errors surface as `error` — the caller renders the shared
 * .error alert — and never clobber data already on screen.
 */
export function useApi<T>(fetcher: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const alive = useRef(true);
  // keep the latest fetcher without re-running on every render
  const fn = useRef(fetcher);
  fn.current = fetcher;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(async (keepStale: boolean) => {
    setBusy(true);
    if (!keepStale) setData(null);
    setError(null);
    try {
      const result = await fn.current();
      if (alive.current) setData(result);
    } catch (err) {
      if (alive.current) setError((err as Error).message || 'request failed');
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  const refresh = useCallback(() => load(true), [load]);

  return { data, error, busy, refresh, setData };
}
