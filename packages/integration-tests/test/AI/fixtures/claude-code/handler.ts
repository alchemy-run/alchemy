import * as AI from "@alchemy.run/ai";
import * as AIAWS from "@alchemy.run/ai/AWS";
import * as ClaudeCode from "@alchemy.run/ai/ClaudeCode";
import * as Bedrock from "@alchemy.run/aws/Bedrock";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "handler.ts");

/**
 * A sandbox with Claude Code in it, whose role may call Claude on Bedrock.
 * Its working directory is on session storage, where Claude Code keeps its
 * own session file.
 */
const Base = Bedrock.ToolRunner("ClaudeCodeBase", {
  packages: ["nodejs", "npm", "git"],
  setup: ["npm install -g @anthropic-ai/claude-code"],
  filesystemConfigurations: [{ sessionStorage: { mountPath: "/mnt/workspace" } }],
  policyStatements: [
    {
      Effect: "Allow",
      Action: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
      Resource: [
        "arn:aws:bedrock:*:*:inference-profile/*.anthropic.*",
        "arn:aws:bedrock:*::foundation-model/anthropic.*",
      ],
    },
  ],
});

// The cheapest Claude the testing account is subscribed to.
class Fast extends AI.Model<Fast>()("fast") {}

class Coder extends AI.Process<Coder>()("Coder", {}) {}

const CoderLive = Coder.toLayer({
  description: "Run commands.",
})`
  When asked to run a command, run it with ${AI.Bash} and reply with exactly
  what it printed, and nothing else.
`;

const Live = CoderLive.pipe(
  Layer.provide(
    Layer.mergeAll(ClaudeCode.Harness(), ClaudeCode.CodingTools, AI.DefaultModel(Fast)).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          AIAWS.Sandboxes(Base, { persistent: true }),
          AIAWS.Model(Fast, { model: "us.anthropic.claude-haiku-5-5" }),
        ),
      ),
    ),
  ),
);

export class ClaudeCodeFunction extends Lambda.Function<Lambda.Function>()("ClaudeCodeFunction") {}

export default ClaudeCodeFunction.make(
  {
    main,
    functionUrl: true,
    // One request waits for a whole turn of Claude Code.
    timeout: Duration.minutes(5),
  },
  Effect.gen(function* () {
    const coder = yield* Coder;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        if (url.pathname === "/ping") return yield* HttpServerResponse.json({ ok: true });
        const key = url.searchParams.get("session") ?? "";
        const session = coder.get(key);

        if (url.pathname === "/prompt") {
          return yield* HttpServerResponse.json(
            yield* session.prompt(url.searchParams.get("text")!),
          );
        }
        if (url.pathname === "/history") {
          return yield* HttpServerResponse.json(yield* session.history({ take: 200 }));
        }
        if (url.pathname === "/delete") {
          yield* coder.delete(key);
          return yield* HttpServerResponse.json(yield* session.history());
        }
        return HttpServerResponse.text("not found", { status: 404 });
      }).pipe(
        Effect.catchTag("HarnessError", (error) =>
          HttpServerResponse.json({ error: error.message }, { status: 502 }),
        ),
        Effect.orDie,
      ),
    };
  }).pipe(Effect.provide(Live)),
);
