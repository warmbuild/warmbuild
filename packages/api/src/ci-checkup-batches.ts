const CONCURRENT_REQUESTS = 6;

export const inBatches = async <T, R>(items: ReadonlyArray<T>, task: (item: T) => Promise<R>) => {
  const results: Array<R> = [];
  for (let start = 0; start < items.length; start += CONCURRENT_REQUESTS) {
    const batch = items.slice(start, start + CONCURRENT_REQUESTS);
    results.push(...(await Promise.all(batch.map(task))));
  }
  return results;
};
