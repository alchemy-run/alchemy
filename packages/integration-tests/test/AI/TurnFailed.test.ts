import * as AI from "@alchemy.run/ai";
import * as ClaudeCode from "@alchemy.run/ai/ClaudeCode";
import * as Pi from "@alchemy.run/pi";
import { describe, expect, it } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { PlatformServices } from "alchemy/Util/PlatformServices";
import { AiError, LanguageModel, type Response } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

class Smart extends AI.Model<Smart>()("smart") {}
class Helper extends (AI.Process<Helper>()("Helper", { description: "Help." })`Help.`) {}
class Hosted extends AI.Process<Hosted>()("Hosted", {}) {}

/** What a caller of `prompt` sees: the reply, or the failure's tag and fields. */
const seen = <R>(
  prompt: Effect.Effect<
    AI.Reply,
    AI.NotStarted | AI.TurnFailed | AI.TurnCancelled | AI.MaxTurnRequests | AI.HarnessError,
    R
  >,
) =>
  prompt.pipe(
    Effect.catchTags({
      TurnFailed: ({ _tag, process, key, message }) =>
        Effect.succeed({ _tag, process, key, message }),
      TurnCancelled: ({ _tag, process, key, message }) =>
        Effect.succeed({ _tag, process, key, message }),
      MaxTurnRequests: ({ _tag, process, key, message }) =>
        Effect.succeed({ _tag, process, key, message }),
      HarnessError: ({ _tag, message }) => Effect.succeed({ _tag, message }),
    }),
  );

/** Wait until the session is working on a turn. */
const working = (session: AI.Session) =>
  session.status.pipe(
    Effect.repeat({
      schedule: Schedule.spaced("20 millis"),
      until: (state) => state.status === "working",
      times: 200,
    }),
  );

type Round = Stream.Stream<Response.StreamPartEncoded, AiError.AiError>;

const says = (text: string, reason: Response.FinishReason = "stop"): Round =>
  Stream.fromIterable<Response.StreamPartEncoded>([
    { type: "text-start", id: "t" },
    { type: "text-delta", id: "t", delta: text },
    { type: "text-end", id: "t" },
    { type: "finish", reason, usage: { inputTokens: {}, outputTokens: {} } },
  ]);

const fails: Round = Stream.fail(
  AiError.make({
    module: "test",
    method: "streamText",
    reason: new AiError.AuthenticationError({ kind: "InvalidKey" }),
  }),
);

/** Pi, on a model that answers its rounds with `rounds` in order. */
const pi = (...rounds: ReadonlyArray<Round>) => {
  let asked = 0;
  const model = Layer.effect(
    LanguageModel.LanguageModel,
    LanguageModel.make({
      generateText: () => Effect.succeed([]),
      streamText: () => rounds[asked++] ?? says("nothing more"),
    }),
  );
  return Layer.mergeAll(Pi.HarnessLive, AI.DefaultModel(Smart), RuntimeContext.phantom).pipe(
    Layer.provide(Pi.MemoryStorage),
    Layer.provideMerge(Smart.layer(model)),
  );
};

describe("AI: how a prompt's turn ends, on Pi", { tags: ["unit", "provider:pi"] }, () => {
  it.live("a model that fails fails the prompt, and never answers with an earlier turn", () =>
    Effect.gen(function* () {
      const session = (yield* Helper).get("a");
      expect(yield* seen(session.prompt("One"))).toEqual({ text: "first", stopReason: "end_turn" });

      const failed = yield* seen(session.prompt("Two", { requestId: "two" }));
      expect(failed).toMatchObject({
        _tag: "TurnFailed",
        process: "Helper",
        key: "a",
      });
      const { stopReason, error } = yield* session.status;
      expect({ stopReason, message: error }).toEqual({
        stopReason: "error",
        message: (failed as AI.TurnFailed).message,
      });
      // A retry under the same id is not run again: it has the same outcome.
      expect(yield* seen(session.prompt("Two", { requestId: "two" }))).toEqual(failed);

      // The session goes on.
      expect(yield* seen(session.prompt("Three"))).toEqual({
        text: "third",
        stopReason: "end_turn",
      });
    }).pipe(Effect.provide(pi(says("first"), fails, says("third")))),
  );

  it.live("an answer cut short and a refusal are replies that say so", () =>
    Effect.gen(function* () {
      const session = (yield* Helper).get("a");
      expect(yield* seen(session.prompt("One"))).toEqual({
        text: "Once upon",
        stopReason: "max_tokens",
      });
      expect(yield* seen(session.prompt("Two"))).toEqual({
        text: "I can't",
        stopReason: "refusal",
      });
    }).pipe(Effect.provide(pi(says("Once upon", "length"), says("I can't", "content-filter")))),
  );

  it.live("interrupting a turn fails the prompt that waits for it", () =>
    Effect.gen(function* () {
      const session = (yield* Helper).get("a");
      const waiting = yield* Effect.forkChild(seen(session.prompt("One")));
      yield* working(session);
      yield* session.interrupt;
      expect(yield* Fiber.join(waiting)).toEqual({
        _tag: "TurnCancelled",
        process: "Helper",
        key: "a",
        message: "The turn was interrupted.",
      });
    }).pipe(Effect.provide(pi(Stream.never))),
  );

  it.live("each prompt has the answer to its own message", () =>
    Effect.gen(function* () {
      const session = (yield* Helper).get("a");
      const first = yield* Effect.forkChild(seen(session.prompt("One")));
      yield* working(session);
      const second = yield* Effect.forkChild(seen(session.prompt("Two")));
      expect(yield* Fiber.join(first)).toMatchObject({ text: "first" });
      expect(yield* Fiber.join(second)).toMatchObject({ _tag: "TurnFailed" });
    }).pipe(
      Effect.provide(
        pi(Stream.unwrap(Effect.as(Effect.sleep("300 millis"), says("first"))), fails),
      ),
    ),
  );

  it.live("a caller outside the session's instance gets the same reply and failure", () =>
    Effect.gen(function* () {
      const session = (yield* Hosted).get("a");
      expect(yield* seen(session.prompt("One"))).toEqual({
        text: "Once upon",
        stopReason: "max_tokens",
      });
      const failed = yield* Effect.flip(session.prompt("Two"));
      expect(failed).toBeInstanceOf(AI.TurnFailed);
      expect(failed).toMatchObject({ process: "Hosted", key: "a" });
      expect((failed as AI.TurnFailed).message).toBe((yield* session.status).error!);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          AI.MemorySessions(
            Hosted.toLayer({ description: "Help." })`Help.`.pipe(
              Layer.provide(pi(says("Once upon", "length"), fails)),
            ),
          ),
          RuntimeContext.phantom,
        ),
      ),
    ),
  );
});

describe("AI: how a prompt's turn ends, on Claude Code", { tags: ["unit"] }, () => {
  /**
   * Claude Code, played by a script that does `body`: the harness reads
   * only what the command prints and how it exits.
   */
  const claude = (body: string) =>
    Layer.unwrap(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "claude-code-" });
        const command = path.join(dir, "claude");
        yield* fs.writeFileString(command, `#!/bin/sh\n${body}\n`);
        yield* fs.chmod(command, 0o755);
        // A sandbox's image need not have `pkill`: AgentCore's has none.
        const bin = path.join(dir, "bin");
        yield* fs.makeDirectory(bin);
        yield* fs.writeFileString(path.join(bin, "pkill"), "#!/bin/sh\nexit 127\n");
        yield* fs.chmod(path.join(bin, "pkill"), 0o755);
        const model = Layer.succeed(LanguageModel.LanguageModel, undefined as never);
        return Layer.mergeAll(
          ClaudeCode.Harness({ command, env: { PATH: `${bin}:/usr/bin:/bin` } }).pipe(
            Layer.provide(AI.LocalSandboxes()),
            Layer.provide(AI.DirectoryWorkspaces(path.join(dir, "sandboxes"), { lasting: false })),
          ),
          AI.DefaultModel(Smart),
          RuntimeContext.phantom,
        ).pipe(Layer.provideMerge(Smart.layer(model, { id: "smart" })));
      }),
    ).pipe(Layer.provideMerge(PlatformServices));
  const prints = (result: object) => `printf '%s\\n' '${JSON.stringify(result)}'`;
  const prompted = (body: string) =>
    Effect.gen(function* () {
      return yield* seen((yield* Helper).get("a").prompt("Hello"));
    }).pipe(Effect.provide(claude(body)));

  it.live("an answer says whether it is whole", () =>
    Effect.gen(function* () {
      const answer = { type: "result", subtype: "success", is_error: false, result: "Hi" };
      expect(yield* prompted(prints({ ...answer, stop_reason: "end_turn" }))).toEqual({
        text: "Hi",
        stopReason: "end_turn",
      });
      expect(yield* prompted(prints({ ...answer, stop_reason: "max_tokens" }))).toEqual({
        text: "Hi",
        stopReason: "max_tokens",
      });
    }),
  );

  it.live("a model that fails, and a turn out of rounds, fail the prompt", () =>
    Effect.gen(function* () {
      // As Claude Code 2.1 prints it when it can't reach the API.
      const failed = {
        type: "result",
        subtype: "success",
        is_error: true,
        stop_reason: "stop_sequence",
        result: "API Error: Connection refused",
      };
      expect(yield* prompted(`${prints(failed)}; exit 1`)).toEqual({
        _tag: "TurnFailed",
        process: "Helper",
        key: "a",
        message: "Claude Code: API Error: Connection refused",
      });
      expect(
        yield* prompted(prints({ type: "result", subtype: "error_max_turns", is_error: true })),
      ).toMatchObject({ _tag: "MaxTurnRequests" });
    }),
  );

  it.live("a Claude Code that can't run is the harness's error, not the turn's", () =>
    Effect.gen(function* () {
      const failed = yield* prompted("echo 'no such option' >&2; exit 2");
      expect(failed).toEqual({
        _tag: "HarnessError",
        message: "Claude Code exited 2: no such option\n",
      });
    }),
  );

  it.live("interrupting a turn fails the prompt that waits for it", () =>
    Effect.gen(function* () {
      const session = (yield* Helper).get("a");
      const waiting = yield* Effect.forkChild(seen(session.prompt("Hello")));
      // The turn has started. Its command may not have: it is stopped even so.
      yield* Effect.sleep("200 millis");
      yield* session.interrupt;
      expect(yield* Fiber.join(waiting)).toMatchObject({
        _tag: "TurnCancelled",
      });
    }).pipe(
      Effect.provide(
        claude(
          // It answers when nothing stops it.
          `sleep 20 >/dev/null 2>&1; ${prints({ type: "result", subtype: "success", result: "Hi" })}`,
        ),
      ),
    ),
  );

  it.live("a session's first turn is in its history as it runs, and is resumed once stopped", () =>
    Effect.gen(function* () {
      const session = (yield* Helper).get("a");
      const waiting = yield* Effect.forkChild(seen(session.prompt("Hello")));
      // The turn began before Claude Code had written anything.
      const { items } = yield* session.history().pipe(
        Effect.repeat({
          schedule: Schedule.spaced("50 millis"),
          until: ({ items }) => items.length > 0,
          times: 60,
        }),
      );
      expect(items.map(({ item }) => item)).toMatchObject([
        { type: "assistant", toolCalls: [{ name: "Bash" }] },
      ]);
      yield* session.interrupt;
      expect(yield* Fiber.join(waiting)).toMatchObject({ _tag: "TurnCancelled" });
      expect(yield* seen(session.prompt("Go on"))).toEqual({
        text: "resumed",
        stopReason: "end_turn",
      });
    }).pipe(
      Effect.provide(
        claude(
          // Claude Code refuses to start a session it already has: it must be resumed.
          `while [ $# -gt 0 ]; do
  case "$1" in
    --resume) ${prints({ type: "result", subtype: "success", result: "resumed" })}; exit 0 ;;
    --session-id) id="$2" ;;
  esac
  shift
done
sleep 1
mkdir -p "$CLAUDE_CONFIG_DIR/projects/p"
if [ -e "$CLAUDE_CONFIG_DIR/projects/p/$id.jsonl" ]; then echo "Session ID is already in use" >&2; exit 1; fi
${prints({
  type: "assistant",
  message: {
    role: "assistant",
    content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "sleep 45" } }],
  },
})} > "$CLAUDE_CONFIG_DIR/projects/p/$id.jsonl"
exec sleep 20 >/dev/null 2>&1`,
        ),
      ),
    ),
  );
});
