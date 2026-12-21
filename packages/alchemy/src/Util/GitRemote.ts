/** What `git` needs to reach a repository. */
export interface GitRemote {
  /** The remote's URL: `git clone <url>`, `git push <url> HEAD:main`. */
  readonly url: string;
  /**
   * Environment for the `git` process. It carries the remote's credential as
   * an `http.extraHeader`, so nothing is written to a config file or a URL.
   */
  readonly env: Readonly<Record<string, string>>;
}

/**
 * `env` with the entries added to git's configuration. git reads it from
 * numbered variables (`GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n`,
 * `GIT_CONFIG_VALUE_n`), so entries already there keep their numbers and
 * these follow them. A key may repeat.
 */
export const gitConfig = (
  entries: ReadonlyArray<readonly [key: string, value: string]>,
  env: Readonly<Record<string, string>> = {},
): Record<string, string> => {
  const count = Number(env.GIT_CONFIG_COUNT ?? 0);
  return {
    ...env,
    GIT_CONFIG_COUNT: String(count + entries.length),
    ...Object.fromEntries(
      entries.flatMap(([key, value], index) => [
        [`GIT_CONFIG_KEY_${count + index}`, key],
        [`GIT_CONFIG_VALUE_${count + index}`, value],
      ]),
    ),
    // Never fall back to asking for a password.
    GIT_TERMINAL_PROMPT: "0",
  };
};

/** The git configuration entries that send `headers` to `url` only. */
export const gitHeaderEntries = (url: string, headers: Readonly<Record<string, string>>) =>
  Object.entries(headers).map(
    ([name, value]) => [`http.${url}.extraHeader`, `${name}: ${value}`] as const,
  );

/** The git configuration entries that send git to `url` when it is given one of `written`. */
export const gitInsteadOfEntries = (url: string, written: ReadonlyArray<string>) =>
  written.map((spelling) => [`url.${url}.insteadOf`, spelling] as const);

/** Whether a request is git's smart HTTP protocol: what a clone, a fetch and a push send. */
export const isGitRequest = (request: {
  readonly method: string;
  readonly path: string;
  readonly search: string;
}): boolean => {
  const service = new URLSearchParams(request.search).get("service");
  return request.method === "GET"
    ? request.path === "info/refs" &&
        (service === "git-upload-pack" || service === "git-receive-pack")
    : request.method === "POST" &&
        (request.path === "git-upload-pack" || request.path === "git-receive-pack");
};
