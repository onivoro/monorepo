/** Run `fn` over `items` with at most `limit` in flight. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}

/** Compact JSON for tool output: drops undefined/null/empty values. */
export function out(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v === null || v === '' || (Array.isArray(v) && v.length === 0)
      ? undefined
      : v,
  );
}

export const enc = encodeURIComponent;

export const RO = { readOnlyHint: true, openWorldHint: true };
export const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  openWorldHint: true,
};
export const DESTRUCTIVE = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: true,
};
