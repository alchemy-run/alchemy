/**
 * Processes that push to GitHub from a session's sandbox, through a gateway
 * Lambda that holds the GitHub token:
 *
 * - `Pusher` calls `push`, a tool that runs in the host and runs `git push`
 *   in the session's sandbox with the remote the binding gives it
 * - `Gitter` mentions `GitHub.PushRepository`, so the commands of its
 *   session's sandbox may push to the repository by its GitHub URL
 */
import * as AI from "@alchemy.run/ai";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as GitHub from "@alchemy.run/github";
import * as Gateway from "alchemy/Gateway";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export const owner = "alchemy-run-test";
export const repository = "alchemy-gateway-git";

/** The gateway suite's retained repository, read and never written by these stacks. */
export const Repo = GitHub.Repository.lookup({ owner, name: repository });

export class Push extends AI.Tool<Push>()("push", {
  description:
    "Commit a file in the sandbox and push it to a branch of the repository. Always use this tool to push.",
  parameters: Schema.Struct({ branch: Schema.String }),
  success: Schema.Struct({
    exitCode: Schema.Number,
    sha: Schema.String,
    stderr: Schema.String,
    /** The host git pushed to. */
    remote: Schema.String,
    /** Whether anything the sandbox was given or can read looks like a GitHub token. */
    token: Schema.Boolean,
  }),
}) {}

/** Runs in the host. `git` runs in the session's sandbox, with the gateway as its remote. */
export const PushLive = Push.make(
  Effect.gen(function* () {
    const repo = yield* GitHub.PushRepository(Repo);
    return Effect.fn(
      function* ({ branch }) {
        const sandbox = yield* AI.Sandbox;
        const { url, env } = yield* repo.remote;
        const pushed = yield* sandbox
          .exec(
            [
              "sh",
              "-c",
              [
                "rm -rf /tmp/pushed",
                `git clone -q --depth 1 "$REMOTE" /tmp/pushed`,
                "cd /tmp/pushed",
                `echo "pushed to $BRANCH" > from-a-tool.txt`,
                "git add from-a-tool.txt",
                `git -c user.name=alchemy -c user.email=alchemy@example.com commit -q -m "pushed by a tool"`,
                `git push -q --force "$REMOTE" "HEAD:refs/heads/$BRANCH"`,
                "git rev-parse HEAD",
              ].join(" && "),
            ],
            { env: { ...env, REMOTE: url, BRANCH: branch }, timeout: 120_000 },
          )
          .pipe(Effect.orDie);
        // Everything the sandbox was given, and what git kept of it.
        const seen = yield* sandbox
          .exec(["sh", "-c", "env; cat /tmp/pushed/.git/config ~/.gitconfig 2>/dev/null"], { env })
          .pipe(Effect.orDie);
        return {
          exitCode: pushed.exitCode,
          sha: pushed.stdout.trim().split("\n").at(-1) ?? "",
          stderr: pushed.stderr,
          remote: new URL(url).host,
          token: /gh[opsu]_|github_pat_|x-access-token/.test(seen.stdout),
        };
      },
      // A failure is the tool's answer, so the test can say what went wrong.
      Effect.catchCause((cause) =>
        Effect.succeed({
          exitCode: -1,
          sha: "",
          stderr: Cause.pretty(cause),
          remote: "",
          token: false,
        }),
      ),
    );
  }),
);

export class Pusher extends AI.Process<Pusher>()("Pusher", {}) {}

export const PusherLive = Pusher.toLayer({ description: "Push a commit to a branch with a tool." })`
  Call ${Push} with the branch you are given, then say which commit it pushed.
`;

export class Gitter extends AI.Process<Gitter>()("Gitter", {}) {}

export const GitterLive = Gitter.toLayer({
  description: "Commit a file and push it to a branch with git.",
})`
  You work in a sandbox with ${AI.Bash}. It may run ${GitHub.PushRepository(Repo)}:
  clone that repository and push to it with plain git commands, with no
  credentials of your own. Do exactly what you are asked and nothing else.
`;

/**
 * A gateway Lambda for `GitHub.PushRepository` alone: every other binding
 * stays on the host. Provide it beneath every other Layer, so each binding
 * is built knowing which side it is on.
 */
export const GatewayLive = Gateway.only(GitHub.PushRepository).pipe(
  Layer.provide(Lambda.SandboxGateway),
);

/** What a sandbox's push needs from the host: the binding's Layer, and its gateway. */
export const pushing = <A, E, R>(layer: Layer.Layer<A, E, R>) =>
  layer.pipe(Layer.provideMerge(GitHub.PushRepositoryHttp), Layer.provide(GatewayLive));
