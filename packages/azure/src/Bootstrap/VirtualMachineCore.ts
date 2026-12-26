/**
 * Shared process setup for programs on an `Azure.Compute.VirtualMachine`.
 * No Effect: the async entry imports it too.
 *
 * The VM's systemd unit starts Node.js in the release directory, which holds
 * the bundle and `env.json` (the program's env, written by the deploy). The
 * env is loaded into `process.env` before the program's module is imported.
 */
import { existsSync, readFileSync } from "node:fs";

/** Copy `env.json` (or `$ALCHEMY_ENV_FILE`) into `process.env`. */
export const loadEnv = (): void => {
  // oxlint-disable-next-line node/no-process-env -- bootstrap: loads the VM's env.json into the environment the program's ConfigProvider reads
  const file = process.env.ALCHEMY_ENV_FILE ?? "env.json";
  if (!existsSync(file)) return;
  const env = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
  for (const [key, value] of Object.entries(env)) {
    // oxlint-disable-next-line node/no-process-env -- bootstrap: loads the VM's env.json into the environment the program's ConfigProvider reads
    if (typeof value === "string") process.env[key] = value;
  }
};
