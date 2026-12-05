import * as Redacted from "effect/Redacted";

/** Unwrap downloaded values only for the environment-backed ConfigProvider. */
export const toSecretEnv = (
  secrets: Readonly<Record<string, string | Redacted.Redacted<string> | undefined>>,
): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(secrets)) {
    if (value !== undefined) env[key] = typeof value === "string" ? value : Redacted.value(value);
  }
  return env;
};
