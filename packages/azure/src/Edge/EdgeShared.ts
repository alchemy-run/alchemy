import { sameJson } from "../internal/Json.ts";
export { sameJson }; /**
 * Shared helpers for `Microsoft.Edge` resources. Not exported from the
 * namespace barrel.
 */

/** The ARM `provisioningState` of a Microsoft.Edge resource. */
export const edgeState = (value: {
  readonly properties?: { readonly provisioningState?: string };
}) => value.properties?.provisioningState;

/** Lowercased ARM id comparison (ARM echoes ids with mixed casing). */
export const sameId = (a: string | undefined, b: string | undefined) =>
  (a ?? "").toLowerCase() === (b ?? "").toLowerCase();

/** Long-running Microsoft.Edge PUT/DELETE poll budget (~2 minutes). */
export const EDGE_WAIT = { interval: "3 seconds", times: 40 } as const;

/**
 * Version payloads (`value`, `configurations`, `values`) are YAML/JSON
 * documents that the API types as `unknown`; attributes keep them as text.
 */
export const payloadText = (value: unknown): string =>
  value === undefined || value === null
    ? ""
    : typeof value === "string"
      ? value
      : JSON.stringify(value);
