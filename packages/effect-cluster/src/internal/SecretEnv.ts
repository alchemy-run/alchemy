/**
 * Where a runner reads every secret bound into its environment besides the
 * database URL and the gateway token, for hosts that keep secrets in a
 * secret store: one JSON object of env names to values, loaded into
 * `process.env` before the runner starts.
 *
 * @internal
 */
import { envStrings } from "alchemy/RuntimeContext";
import * as Redacted from "effect/Redacted";

export const SECRET_ENV = "CLUSTER_SECRET_ENV";

/** Unwrap the packed values only inside the secret that carries them together. */
export const secretEnvironment = (env: Record<string, unknown>) =>
  Redacted.make(JSON.stringify(envStrings(env)));

/**
 * Load {@link SECRET_ENV} into `process.env`, and drop it. It writes the
 * environment the runner's `Config` then reads, so it can't be a `Config`.
 */
export const loadSecretEnv = (): void => {
  // oxlint-disable-next-line node/no-process-env -- bootstrap: moves the secret blob into the environment the runner's ConfigProvider then reads
  const blob = process.env[SECRET_ENV];
  if (blob === undefined) return;
  // oxlint-disable-next-line node/no-process-env -- bootstrap: moves the secret blob into the environment the runner's ConfigProvider then reads
  delete process.env[SECRET_ENV];
  for (const [key, value] of Object.entries(JSON.parse(blob) as Record<string, string>)) {
    // oxlint-disable-next-line node/no-process-env -- bootstrap: moves the secret blob into the environment the runner's ConfigProvider then reads
    process.env[key] = value;
  }
};
