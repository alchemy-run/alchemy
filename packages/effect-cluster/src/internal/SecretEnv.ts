/**
 * Where a runner reads every secret bound into its environment besides the
 * database URL and the gateway token, for hosts that keep secrets in a
 * secret store: one JSON object of env names to values, loaded into
 * `process.env` before the runner starts.
 *
 * @internal
 */
export const SECRET_ENV = "CLUSTER_SECRET_ENV";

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
