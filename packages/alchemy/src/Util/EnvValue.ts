/**
 * Reading back an env var `packEnvValue` (in `alchemy/RuntimeContext`) wrote.
 *
 * This module imports nothing, so a bootstrap that ships without the Effect
 * runtime (an async handler's entry) can decode its environment with it.
 */

/**
 * The wire format `RuntimeContext.set`/`get` use to carry a `Redacted` value
 * through an environment variable. `JSON.stringify(Redacted)` emits the
 * literal string `"<redacted>"` and loses the value, so secrets are
 * serialized as this marker and the runtime `get` path rebuilds the wrapper.
 */
export interface RedactedMarker {
  readonly _tag: "Redacted";
  readonly value: unknown;
}

/**
 * Detect the (already JSON-parsed) {@link RedactedMarker} shape. After
 * `JSON.parse` the marker is a plain object — `Redacted.isRedacted` is
 * always `false` on it — so detection is structural.
 */
export const isRedactedMarker = (value: unknown): value is RedactedMarker =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  (value as { _tag?: unknown })._tag === "Redacted" &&
  "value" in value &&
  Object.keys(value).length === 2;

// Only JSON's four whitespace characters may precede a valid JSON value.
const possibleJson = /^[\x20\t\r\n]*["{[0-9tfn-]/;

/**
 * Parse an env-var string `packEnvValue` produced: JSON values come back as
 * themselves (a secret as its {@link RedactedMarker}), and anything that
 * isn't JSON as the raw string (a verbatim string, or a variable the user set
 * directly). `undefined` passes through.
 */
export const parseEnvValue = (raw: string | undefined): unknown => {
  if (raw === undefined) return raw;
  // An untyped runtime env can hand over a non-string; JSON.parse coerces it.
  if (typeof raw === "string" && !possibleJson.test(raw)) return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
};

/**
 * {@link parseEnvValue}, with a secret's value in place of its marker: what an
 * async handler's `env` holds, where secrets arrive as plain strings.
 */
export const revealEnvValue = (raw: string | undefined): unknown => {
  const value = parseEnvValue(raw);
  return isRedactedMarker(value) ? value.value : value;
};
