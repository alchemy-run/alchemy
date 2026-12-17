import { type App, Split } from "nanocode-ts/cloudflare";

export { Remote } from "nanocode-ts";
export { Forward } from "nanocode-ts/cloudflare";

export type RunnerEnv = App.Env;

/**
 * Configure the Worker entrypoints used by Cloudflare.Split. Import this
 * module only from the runner Worker. authenticate must map each request
 * to its account or return null, and egress must enforce model access.
 */
export const createRunner = <E extends RunnerEnv>(
  options: Omit<
    Split.create.Options<E>,
    "active" | "activeCacheMs" | "chaos" | "hands" | "valueLimit"
  >,
): Pick<Split.create.ReturnType<E>, "fetch" | "SessionRunner"> => {
  const app = Split.create<E>({ ...options, hands: "attached" });
  return { fetch: app.fetch.bind(app), SessionRunner: app.SessionRunner };
};
