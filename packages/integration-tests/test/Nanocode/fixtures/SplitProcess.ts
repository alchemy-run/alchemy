import * as AI from "@alchemy.run/ai";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import { Agent } from "@alchemy.run/nanocode/Cloudflare/Agent";
import { SplitSessions } from "@alchemy.run/nanocode/Cloudflare/SplitSessions";
import { AuthorizationError } from "@alchemy.run/nanocode/Errors";
import { Models } from "@alchemy.run/nanocode/Models";
import * as RequestContext from "alchemy/RequestContext";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import declared, { Interview, Owner, Restricted } from "./Declared.ts";
import { Revision } from "./Revision.ts";
import revision from "./RevisionOne.ts";

export const token = Redacted.make(globalThis.__ALCHEMY_RUNTIME__ ? "" : crypto.randomUUID());

class Notes extends AI.Process<Notes>()("SplitNotes", {}) {}

class Access extends RequestContext.make<Access>()("Test/Access", Schema.String) {}
class Dynamic extends AI.Process<Dynamic>()("Dynamic", {}) {}
class Other extends AI.Model<Other>()("claude-sonnet-4-6") {}
class First extends AI.Model<First>()("claude-haiku-5-5") {}
class Denied extends AI.Model<Denied>()("unlisted") {}
class Count extends AI.ThreadState("count", { schema: Schema.Number, initial: 0 }) {}
class Chat extends AI.Process<Chat>()("Chat", {}) {}
export const assistant = Agent("Assistant", {
  token,
  model: Models.claude["claude-haiku-5-5"],
  thinking: "low",
  models: [Models.claude["claude-sonnet-4-6"]],
  deleteSessions: true,
  workersDev: true,
  egress: { type: "service", worker: Worker.ref("Model") },
});
const ChatLive = assistant.sessions(Chat, { turn: { claude_orchestration: "direct" } });

const DynamicLive = assistant.sessions(Dynamic, {
  credential: Effect.flatMap(Effect.serviceOption(Access), (access) =>
    access._tag === "Some"
      ? Effect.succeed(Redacted.make(access.value))
      : Effect.fail(new AuthorizationError({ message: "Missing access" })),
  ),
  turn: { claude_orchestration: "direct" },
});
const Sessions = SplitSessions(Notes, {
  runner: Worker.ref("Agent"),
  provider: "claude",
  model: "claude-haiku-5-5",
  instructions: "Answer in one sentence.",
  token: Config.Redacted("SPLIT_PROCESS_TOKEN"),
  turn: { claude_orchestration: "direct" },
  timeout: "30 seconds",
});

export default class SplitProcess extends Worker<SplitProcess>()(
  "SplitProcess",
  { main: import.meta.url, env: { SPLIT_PROCESS_TOKEN: token } },
  Effect.gen(function* () {
    const interview = yield* Interview;
    const notes = yield* Notes;
    const chat = yield* Chat;
    const revised = yield* Revision;
    const dynamic = yield* Dynamic;
    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const path = new URL(request.url, "http://client").pathname;
        if (path === "/unauthorized") return yield* dynamic.get("socket").serve(request);
        if (path === "/socket" || path === "/replaced-socket" || path === "/watch")
          return yield* chat.get(path === "/replaced-socket" ? "moved" : "socket").serve(request, {
            allow: path === "/watch" ? [] : ["send"],
            origins: ["https://example.com"],
          });
        if (path === "/declared") {
          const key = crypto.randomUUID();
          const session = interview.get(key);
          return yield* Effect.gen(function* () {
            const missing = yield* Effect.flip(session.prompt("too early"));
            const absent = { ...(yield* session.history()), ...(yield* session.status) };
            yield* interview.start(key, { as: Owner.context("alice") });
            yield* interview.start(key, { as: Owner.context("alice") });
            const conflict = yield* Effect.flip(interview.start(key, { as: Owner.context("bob") }));
            const reply = yield* session.prompt("who");
            const switched = yield* Effect.result(session.prompt("again", { model: Restricted }));
            const previous = yield* session.history();
            const follower = yield* session
              .events()
              .pipe(Stream.runDrain, Effect.flip, Effect.timeout("20 seconds"), Effect.forkChild);
            yield* Effect.sleep("2 seconds");
            yield* interview.delete(key);
            const { cause } = yield* Fiber.join(follower);
            yield* interview.start(key, { as: Owner.context("bob") });
            const fresh = yield* session.history();
            const other = crypto.randomUUID();
            yield* interview.start(other, { as: Owner.context("blocked") });
            const denied = yield* Effect.result(interview.get(other).prompt("who"));
            return yield* HttpServerResponse.json({
              missing: missing._tag,
              absent,
              conflict: conflict._tag,
              reply: reply.text,
              denied: denied._tag,
              switched: switched._tag,
              followed: (cause as { _tag?: string } | undefined)?._tag,
              cleared: previous.items.length > 0 && fresh.items.length === 0,
            });
          }).pipe(Effect.catch((error) => HttpServerResponse.json({ error: String(error) })));
        }
        if (path === "/state") {
          const bearer = yield* Config.Redacted("SPLIT_PROCESS_TOKEN");
          const key = crypto.randomUUID();
          const session = dynamic.get(key);
          const count = session.state(Count);
          const authorized = Effect.provideService(Access, Redacted.value(bearer));
          const denied = yield* count.pipe(Effect.provideService(Access, "wrong"), Effect.flip);
          const missing = yield* count.pipe(Effect.flip);
          const model = yield* dynamic.start(key, { model: Denied }).pipe(authorized, Effect.flip);
          yield* dynamic.start(key, { model: Other }).pipe(authorized);
          yield* dynamic.start(key).pipe(authorized);
          yield* Effect.all([count.update((n) => n + 1), count.update((n) => n + 1)], {
            concurrency: 2,
          }).pipe(authorized);
          yield* session.prompt("hello").pipe(authorized);
          const first = yield* session.history({ take: 1 }).pipe(authorized);
          yield* session.prompt("again").pipe(authorized);
          const second = yield* session.history({ after: first.next, take: 2 }).pipe(authorized);
          const last = yield* session.history({ order: "desc", take: 1 }).pipe(authorized);
          const status = yield* session.status.pipe(authorized);
          return yield* HttpServerResponse.json({
            full: (yield* session.history().pipe(authorized)).items.map(({ item }) =>
              "text" in item ? item.text : item.type,
            ),
            pages: [first, second, last].map((page) => page.items.map((entry) => entry.seq)),
            count: yield* count.pipe(authorized),
            size: status.usage?.size,
            tags: [denied, missing, model].map((error) => (error.cause as { _tag: string })._tag),
          });
        }
        if (path === "/lifecycle") {
          const bearer = yield* Config.Redacted("SPLIT_PROCESS_TOKEN");
          const key = crypto.randomUUID();
          const session = dynamic.get(key);
          return yield* Effect.gen(function* () {
            yield* session.prompt("one", { requestId: "a", model: Other });
            const changed = yield* Effect.flip(session.prompt("two", { model: First }));
            yield* session.prompt("three");
            const before = (yield* session.history()).items.length;
            yield* dynamic.delete(key);
            const after = { ...(yield* session.history()), ...(yield* session.status) };
            yield* session.prompt("fresh", { requestId: "a", model: First });
            const { items } = yield* session.history();
            return yield* HttpServerResponse.json({
              changed: (changed.cause as { _tag: string })._tag,
              before,
              after,
              reused: items.map(({ item }) => ("text" in item ? item.text : item.type)),
            });
          }).pipe(Effect.provideService(Access, Redacted.value(bearer)));
        }
        if (path === "/native") {
          // The test started this session through the runner's own API, with Sonnet.
          const session = chat.get("native");
          const reply = yield* session.prompt("two", { requestId: "two" });
          const same = yield* session.prompt("three", { requestId: "three", model: Other });
          const changed = yield* Effect.flip(session.prompt("four", { model: First }));
          return yield* HttpServerResponse.json({
            replies: [reply.text, same.text],
            changed: (changed.cause as { _tag: string })._tag,
            size: (yield* session.status).usage?.size,
          });
        }
        if (path === "/implicit") {
          // This one's first turn named no model, so it runs on the agent's default.
          const session = chat.get("implicit");
          const reply = yield* session.prompt("two", { requestId: "two" });
          const same = yield* session.prompt("three", { requestId: "three", model: First });
          const changed = yield* Effect.flip(session.prompt("four", { model: Other }));
          return yield* HttpServerResponse.json({
            replies: [reply.text, same.text],
            changed: (changed.cause as { _tag: string })._tag,
          });
        }
        if (path === "/followed") {
          const key = crypto.randomUUID();
          const session = chat.get(key);
          yield* session.prompt("before", { requestId: "one" });
          const seen: string[] = [];
          const follower = yield* session.events().pipe(
            Stream.runForEach((event) =>
              Effect.sync(() => {
                if (event.type === "item" && "text" in event.item) seen.push(event.item.text);
              }),
            ),
            Effect.flip,
            Effect.timeout("40 seconds"),
            Effect.forkChild,
          );
          yield* Effect.sleep("3 seconds");
          yield* chat.delete(key);
          yield* session.prompt("after", { requestId: "one" });
          const { cause } = yield* Fiber.join(follower);
          return yield* HttpServerResponse.json({ seen, cause: (cause as { _tag: string })._tag });
        }
        if (path === "/native-orchestration") {
          const reply = yield* revised.get("native").prompt("two", { requestId: "two" });
          return HttpServerResponse.text(reply.text);
        }
        if (path === "/started") {
          // What AI.Self's send tool asks before it sends to a session it was given.
          const exists = revised["~exists"]!;
          const key = crypto.randomUUID();
          const before = yield* exists(key);
          yield* revised.start(key);
          return yield* HttpServerResponse.json({ before, after: yield* exists(key) });
        }
        if (path === "/control") {
          const session = notes.get("control");
          // The second turn is followed from where the first one ended.
          const follow = Effect.fn(function* (requestId: string, after: number) {
            const stream = yield* session.events({ after }).pipe(
              Stream.takeUntil((event) => event.type === "live" && event.text === "split-ok"),
              Stream.runCollect,
              Effect.timeout("12 seconds"),
              Effect.forkChild,
            );
            yield* Effect.sleep("900 millis");
            const reply = yield* session
              .prompt("hold-for-interrupt", { requestId })
              .pipe(Effect.result, Effect.forkChild);
            const events = yield* Fiber.join(stream);
            const items = events.filter((event) => event.type === "item");
            const state = yield* session.status;
            yield* session.interrupt;
            const outcome = yield* Fiber.join(reply);
            return {
              items,
              state,
              outcome: outcome._tag,
              reason: outcome._tag === "Failure" ? outcome.failure.message : undefined,
            };
          });
          const first = yield* follow("stop-me", 0);
          const { items } = yield* session.history();
          const second = yield* follow("stop-me-too", items.at(-1)!.seq);
          const history = yield* session.history();
          return yield* HttpServerResponse.json({ turns: [first, second], items: history.items });
        }
        if (path === "/stops") {
          // Each message follows the interrupt of the one before at once, on the session the runner holds.
          const session = notes.get("stops");
          const reasons = yield* Effect.forEach([1, 2, 3, 4], () =>
            Effect.gen(function* () {
              const { items } = yield* session.history();
              yield* session.send("hold-for-interrupt");
              yield* session.events({ after: items.at(-1)?.seq ?? 0 }).pipe(
                Stream.takeUntil((event) => event.type === "live" && event.text === "split-ok"),
                Stream.runDrain,
                Effect.timeout("12 seconds"),
              );
              yield* session.interrupt;
              return (yield* session.status).stopReason;
            }),
          );
          const { items } = yield* session.history();
          return yield* HttpServerResponse.json({
            reasons,
            sent: items.filter((e) => e.item.type === "user").length,
          });
        }
        const session = notes.get("process");
        const reply = yield* session.prompt("Hello", { requestId: "process-first" });
        yield* session.steer("Again", { requestId: "process-next" });
        const { items } = yield* session.history().pipe(
          Effect.repeat({
            until: (page) => page.items.length >= 4,
            schedule: Schedule.spaced("500 millis"),
            times: 8,
          }),
        );
        return yield* HttpServerResponse.json({ text: reply.text, items });
      }).pipe(Effect.orDie),
    };
  }).pipe(
    Effect.provide([
      Sessions,
      ChatLive,
      DynamicLive,
      declared.sessions({ turn: { claude_orchestration: "direct" } }),
      revision.sessions(),
    ]),
  ),
) {}
