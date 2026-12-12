// appintentsmetadataprocessor writes the same metadata with sets in any order. The metadata comes
// from the compiled Swift code, so order carries nothing the binary does not.

const compareJson = (a: unknown, b: unknown) => {
  const left = JSON.stringify(a);
  const right = JSON.stringify(b);
  if (left < right) return -1;
  return left > right ? 1 : 0;
};

const canonical = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonical).sort(compareJson);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return Object.fromEntries(keys.map((key) => [key, canonical(record[key])]));
  }
  return value;
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

export const appIntentsMetadata = (data: Buffer): Buffer => {
  const json = parseJson(data.toString("utf8"));
  if (json === undefined) return data;
  return Buffer.from(JSON.stringify(canonical(json)));
};
