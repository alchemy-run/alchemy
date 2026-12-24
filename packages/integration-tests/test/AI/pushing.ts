/**
 * The cases every AWS harness must pass for a sandbox's gateway: the suite
 * gives `call` for its deployed fixture (see `fixtures/pushing.ts`).
 */
import type * as AI from "@alchemy.run/ai";
import * as GitHub from "@alchemy.run/github";
import { expect } from "@alchemy.run/test";
import * as Git from "@distilled.cloud/github/git";
import * as Effect from "effect/Effect";
import { owner, repository } from "./fixtures/pushing.ts";

/** Distilled GitHub calls with the provider's credentials. */
const gh = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(GitHub.providers({ baseUrl: "github.com" })));

const TOKEN = /gh[opsu]_|github_pat_|x-access-token/;

interface Pushed {
  readonly exitCode: number;
  readonly sha: string;
  readonly stderr: string;
  readonly remote: string;
  readonly token: boolean;
}

/** What each of a session's tool calls answered, newest last. */
const toolOutputs = (page: AI.SessionPage) =>
  page.items.flatMap(({ item }) => (item.type === "tool" ? [item] : []));

export const pushingCases = (options: {
  readonly test: (
    name: string,
    body: Effect.Effect<void, any, any>,
    options: { readonly timeout: number; readonly tags: ReadonlyArray<string> },
  ) => void;
  /** GET a route of the fixture with `session` and the rest of `query`. */
  readonly call: (path: string, query: Record<string, string>) => Effect.Effect<unknown, any, any>;
  /** A name no other suite uses: it names the branches and sessions. */
  readonly run: string;
  /** Whether the harness's own shell runs the commands the process was granted. */
  readonly grantsReachItsShell: boolean;
}) => {
  const { test, call, run } = options;
  const branch = (suffix: string) =>
    `${run}-${process.env.USER ?? "ci"}-${suffix}`.replaceAll(/[^a-zA-Z0-9-]/g, "-");
  const refOf = (name: string) => ({ owner, repo: repository, ref: `heads/${name}` });
  const deleteRef = (name: string) =>
    gh(Git.deleteRef(refOf(name))).pipe(
      Effect.catchTag(["NotFound", "UnprocessableEntity"], () => Effect.void),
    );

  test(
    "a tool pushes to GitHub from the session's sandbox, through a gateway Lambda that holds the token",
    Effect.gen(function* () {
      const session = `${run}-push`;
      const name = branch("tool");
      yield* deleteRef(name);
      yield* call("Pusher/delete", { session });

      yield* call("Pusher/prompt", {
        session,
        text: `Push to the branch "${name}", then tell me the commit it pushed.`,
      });
      const outputs = toolOutputs((yield* call("Pusher/history", { session })) as AI.SessionPage);
      const answered = outputs.findLast((each) => each.name.endsWith("push") && !each.isError);
      const pushed = JSON.parse(answered?.output ?? "null") as Pushed | null;
      if (pushed === null || pushed.exitCode !== 0) {
        return yield* Effect.fail(new Error(`push never completed: ${JSON.stringify(outputs)}`));
      }
      // git in the sandbox was given the gateway Lambda, and no GitHub token.
      expect(pushed.remote).toContain(".lambda-web.");
      expect(pushed.token).toBe(false);
      // GitHub has the commit the sandbox made.
      expect((yield* gh(Git.getRef(refOf(name)))).object.sha).toBe(pushed.sha);

      yield* deleteRef(name);
      yield* call("Pusher/delete", { session });
    }),
    { timeout: 300_000, tags: ["live"] },
  );

  if (!options.grantsReachItsShell) return;

  test(
    "the agent pushes with git itself, by the repository's GitHub URL, when its process mentions the binding",
    Effect.gen(function* () {
      const session = `${run}-git`;
      const name = branch("git");
      yield* deleteRef(name);
      yield* call("Gitter/delete", { session });

      const github = `https://github.com/${owner}/${repository}`;
      yield* call("Gitter/prompt", {
        session,
        text: [
          "Run exactly this one command with your bash tool, then reply with its last line:",
          "",
          [
            "rm -rf /tmp/repo",
            `git clone -q --depth 1 ${github} /tmp/repo`,
            "cd /tmp/repo",
            "echo hello > from-the-agent.txt",
            "git add from-the-agent.txt",
            'git -c user.name=alchemy -c user.email=alchemy@example.com commit -q -m "pushed by the agent"',
            `git push -q --force origin HEAD:refs/heads/${name}`,
            "git remote get-url origin",
            "git rev-parse HEAD",
          ].join(" && "),
        ].join("\n"),
      });
      const outputs = toolOutputs((yield* call("Gitter/history", { session })) as AI.SessionPage);
      const head = yield* gh(Git.getRef(refOf(name))).pipe(
        Effect.catchTag("NotFound", () =>
          Effect.fail(new Error(`the agent never pushed: ${JSON.stringify(outputs)}`)),
        ),
      );
      const output = outputs.map((each) => each.output).join("\n");
      // GitHub has the commit the agent made in its sandbox.
      expect(output).toContain(head.object.sha);
      // The checkout's remote is the URL the agent typed: nothing was written to it.
      expect(output).toContain(github);
      // Nothing the agent ran showed it a GitHub token.
      expect(output).not.toMatch(TOKEN);

      yield* deleteRef(name);
      yield* call("Gitter/delete", { session });
    }),
    { timeout: 300_000, tags: ["live"] },
  );
};
