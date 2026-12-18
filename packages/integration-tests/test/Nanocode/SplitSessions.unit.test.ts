import * as AI from "@alchemy.run/ai";
import { Worker, WorkerEnvironment } from "@alchemy.run/cloudflare/Workers/Worker";
import { SplitSessions } from "@alchemy.run/nanocode/Cloudflare/SplitSessions";
import { describe, expect, test } from "@alchemy.run/test";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

class Notes extends AI.Process<Notes>()("team-notes.v1", {}) {}

describe("SplitSessions", { tags: ["unit", "provider:nanocode"] }, () => {
  test.effect("only the runner binding normalizes punctuation in a process name", () => {
    let bound: unknown;
    let path: string | undefined;
    const host = {
      workerName: Output.literal("runner"),
      bind: () => (binding: unknown) =>
        Effect.sync(() => {
          bound = binding;
        }),
    };
    const worker = Layer.succeed(Context.Service<Worker, typeof host>(Worker.Self.key), host);
    return Effect.gen(function* () {
      expect(bound).toMatchObject({
        bindings: [{ type: "service", name: "team_notes_v1NanocodeRunner" }],
      });
      yield* (yield* Notes).get("first").send("hello");
      expect(path).toBe("/sessions/team-notes.v1%2Ffirst/turns");
    }).pipe(
      Effect.provide(
        SplitSessions(Notes, { runner: Worker, provider: "claude", model: "claude-sonnet-5-5" }),
      ),
      Effect.provideService(WorkerEnvironment, {
        team_notes_v1NanocodeRunner: {
          async fetch(request: Request) {
            path = new URL(request.url).pathname;
            return Response.json({ status: "queued" }, { status: 202 });
          },
        },
      }),
      Effect.provide([worker, RuntimeContext.phantom]),
    );
  });
});
