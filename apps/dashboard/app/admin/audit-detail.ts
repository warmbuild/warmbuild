import { bytes, count } from "../format.ts";

const MILLION = 1_000_000;

interface QuotaChange {
  readonly storageBytes?: number;
  readonly egressBytes?: number;
  readonly ops?: number;
}

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const isQuotaChange = (value: unknown): value is QuotaChange =>
  typeof value === "object" &&
  value !== null &&
  ("storageBytes" in value || "egressBytes" in value || "ops" in value);

/** A quota change is stored as JSON and read in words: "storage 50 GB · downloads 500 GB · 10M
 * ops". Any other detail is shown as it was stored. */
export const auditDetailText = (detail: string): string => {
  const parsed = parseJson(detail);
  if (!isQuotaChange(parsed)) return detail;
  const parts = [
    parsed.storageBytes !== undefined && `storage ${bytes(parsed.storageBytes)}`,
    parsed.egressBytes !== undefined && `downloads ${bytes(parsed.egressBytes)}`,
    parsed.ops !== undefined && `${count(parsed.ops / MILLION)}M ops`,
  ];
  return parts.filter((part): part is string => typeof part === "string").join(" · ");
};
