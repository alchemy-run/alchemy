import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as AIModal from "@alchemy.run/ai/Modal";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as Modal from "@alchemy.run/modal";
import * as OpenCode from "@alchemy.run/opencode";
import * as OpenCodeCloudflare from "@alchemy.run/opencode/Cloudflare";
import * as Gateway from "alchemy/Gateway";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Repo } from "./e2b-git.ts";

export const AIGateway = Cloudflare.AI.Gateway("GatewayHarnessAIGateway", { collectLogs: true });

class Fast extends AI.Model<Fast>()("fast") {}

const FastLive = AICloudflare.Model(Fast, {
  gateway: AIGateway,
  model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  parameters: { temperature: 0, maxTokens: 1024 },
});

/**
 * A tool handled in the harness (the Durable Object) whose work happens in
 * the session's sandbox: `git push` runs there. The remote the handler
 * gives git is the gateway, so the GitHub token never enters the sandbox.
 */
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

const PushLive = Push.make(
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
                "rm -rf pushed",
                `git clone -q --depth 1 "$REMOTE" pushed`,
                "cd pushed",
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
          .exec(["sh", "-c", "env; cat pushed/.git/config ~/.gitconfig 2>/dev/null"], { env })
          .pipe(Effect.orDie);
        return {
          exitCode: pushed.exitCode,
          sha: pushed.stdout.trim().split("\n").at(-1) ?? "",
          stderr: pushed.stderr,
          remote: new URL(url).host,
          token: /gh[opsu]_|github_pat_|x-access-token/.test(seen.stdout),
        };
        // A failure is the tool's answer, so the test can say what went wrong.
      },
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

/** Pushes through a tool: the handler gives git the remote for its one command. */
export class Pusher extends (AI.Process<Pusher>()("Pusher", {
  description: "Push a commit to a branch with a tool.",
})`
  Call ${Push} with the branch you are given, then say which commit it pushed.
`) {}

/**
 * Pushes with git itself. Mentioning the binding gives every command of the
 * session's sandbox the repository, through the gateway: the model runs
 * `git clone` and `git push` with the repository's own GitHub URL.
 */
export class Engineer extends (AI.Process<Engineer>()("Engineer", {
  description: "Commit a file and push it to a branch with git.",
})`
  You work in a sandbox with ${AI.Bash}. It may run ${GitHub.PushRepository(Repo)}:
  clone that repository and push to it with plain git commands, with no
  credentials of your own. Do exactly what you are asked and nothing else.
`) {}

/**
 * The object's gateway, for `GitHub.PushRepository` alone: the model and
 * the sandboxes keep their bindings on the Worker. Provided beneath every
 * other Layer, so each binding is built knowing which side it is on.
 */
const GatewayLive = Gateway.only(GitHub.PushRepository).pipe(
  Layer.provide(Cloudflare.Workers.SandboxGateway),
);

const Base = Effect.gen(function* () {
  const app = yield* Modal.App("GatewayHarnessApp", {});
  return yield* Modal.Image("GatewayHarnessBase", { app, image: "node:22-bookworm" });
});

/** Every sandbox a session opened, so a test can delete them. */
const opened = new Set<string>();

/** `AIModal.Sandboxes`, remembering each key it opened. */
const Sandboxes = Layer.effect(
  AI.Sandboxes,
  Effect.map(AI.Sandboxes, (sandboxes) => ({
    ...sandboxes,
    open: (key: string) =>
      Effect.tap(sandboxes.open(key), () => Effect.sync(() => opened.add(key))),
  })),
).pipe(Layer.provide(AIModal.Sandboxes(Base)));

const AgentsLive = Layer.mergeAll(
  OpenCode.HarnessLive,
  PushLive,
  OpenCode.CodingTools,
  AI.DefaultModel(Fast),
).pipe(
  Layer.provideMerge(Layer.mergeAll(FastLive, Sandboxes, OpenCodeCloudflare.DurableObjectStorage)),
  Layer.provideMerge(GitHub.PushRepositoryHttp),
  Layer.provide(GatewayLive),
);

export class HarnessSession extends Cloudflare.DurableObject<HarnessSession>()(
  "GatewayHarnessSession",
  Effect.gen(function* () {
    const processes: Record<string, AI.ProcessClient> = {
      Pusher: yield* Pusher,
      Engineer: yield* Engineer,
    };
    // Outside any process: what a sandbox is handed, for the test to try by hand.
    const repo = yield* GitHub.PushRepository(Repo);
    const sandboxes = yield* AI.Sandboxes;

    return Effect.succeed({
      prompt: Effect.fn(function* (process: string, key: string, text: string) {
        const reply = yield* processes[process]!.get(key).prompt(text, { requestId: "first" });
        return reply.text;
      }),
      /** Every tool call the session made: its name, and what it answered. */
      toolsUsed: Effect.fn(function* (process: string, key: string) {
        const page = yield* processes[process]!.get(key).history({ take: 200 });
        return page.items.flatMap(({ item }) =>
          item.type === "tool"
            ? [
                {
                  tool: item.name,
                  status: item.isError ? "error" : "completed",
                  output: item.output,
                },
              ]
            : [],
        );
      }),
      /** The remote a command is given: the gateway's URL and a token for this repository. */
      remote: () => repo.remote,
      kill: Effect.fn(function* () {
        yield* Effect.forEach([...opened], (key) => Effect.ignore(sandboxes.remove(key)));
        opened.clear();
      }),
    });
  }).pipe(Effect.provide(AgentsLive)),
) {}

export default class HarnessWorker extends Cloudflare.Worker<HarnessWorker>()(
  "GatewayHarnessWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const sessions = yield* HarnessSession;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const [, process, key, action] = new URL(request.url, "http://api").pathname.split("/");
        const session = sessions.getByName("main");
        switch (action) {
          case "prompt": {
            const body = (yield* request.json) as { text: string };
            return yield* HttpServerResponse.json({
              text: yield* session.prompt(process!, key!, body.text),
            });
          }
          case "tools":
            return yield* HttpServerResponse.json(yield* session.toolsUsed(process!, key!));
          case "remote":
            return yield* HttpServerResponse.json(yield* session.remote());
          case "kill":
            yield* session.kill();
            return yield* HttpServerResponse.json({ ok: true });
          default:
            return HttpServerResponse.text("not found", { status: 404 });
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }),
) {}
