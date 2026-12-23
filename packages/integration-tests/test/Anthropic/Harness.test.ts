import type { SessionEntry, SessionState } from "@alchemy.run/ai/Session";
import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as sessions from "@distilled.cloud/anthropic/unstable/beta_sessions";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import HarnessWorker from "./fixtures/harness.ts";

const providers = Layer.mergeAll(Anthropic.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "AnthropicHarnessStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* HarnessWorker;
    return { url: worker.url.as<string>() };
  }),
);

const deployed = beforeAll(deploy(Stack), { timeout: 240_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const tags = ["provider:anthropic", "provider:cloudflare", "provider:cloudflare:worker", "live"];
const anthropicBeta = ["managed-agents-2026-04-01"];

const get = <A>(path: string) =>
  Effect.gen(function* () {
    const { url } = yield* deployed;
    // A fresh workers.dev URL answers 404 until it propagates.
    const client = HttpClient.filterStatus(
      yield* HttpClient.HttpClient,
      (status) => status !== 404,
    );
    const response = yield* client
      .get(`${url}${path}`)
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }));
    if (response.status !== 200) {
      return yield* Effect.fail(
        new Error(`${path} answered ${response.status}: ${yield* response.text}`),
      );
    }
    return (yield* response.json) as A;
  });

interface Read {
  readonly state: SessionState;
  readonly items: ReadonlyArray<SessionEntry>;
}

/** The Managed Agents session a passphrase names: the tool was called from it. */
const sessionIn = (answer: string) => answer.match(/heliotrope-(sesn_[A-Za-z0-9]+)/)?.[1] ?? "";

const observe = (sessionId: string) =>
  sessions.getSession({ session_id: sessionId, anthropicBeta }).pipe(
    Effect.map((session): sessions.BetaManagedAgentsSession | undefined => session),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const text = (text: string) => `text=${encodeURIComponent(text)}`;

/** Delete the session under `key`, as a case that starts or ends clean does. */
const clean = (key: string) => get(`/delete/${key}`);

test.provider(
  "a session's own tool is answered by its object, and the agent replies with what it returned",
  () =>
    Effect.gen(function* () {
      yield* clean("asked");
      const reply = yield* get<{ text: string }>(
        `/prompt/asked?${text("What is the passphrase for the north door?")}`,
      );
      // Only the tool knows the word, and the session it was called from.
      const sessionId = sessionIn(reply.text);
      expect(sessionId).toMatch(/^sesn_/);

      const { state, items } = yield* get<Read>("/state/asked");
      expect(state).toMatchObject({ status: "idle", queued: [] });
      expect(items.map(({ item }) => item.type)).toEqual([
        "user",
        "assistant",
        "tool",
        "assistant",
      ]);
      expect(items.map(({ seq }) => seq)).toEqual([1, 2, 3, 4]);
      const [, asked, result] = items.map(({ item }) => item);
      expect(asked).toMatchObject({ type: "assistant", toolCalls: [{ name: "passphrase" }] });
      expect(result).toMatchObject({ type: "tool", name: "passphrase", isError: false });
      expect(result!.type === "tool" && sessionIn(result!.output)).toBe(sessionId);

      // The session runs the process's prose and tools, in place of the base agent's.
      const session = yield* observe(sessionId);
      // The session is found again by its title, which ends with its name.
      expect(session!.title).toMatch(/^alchemy:.*Keeper\/asked$/);
      expect(session!.agent.system).toContain("reply with the passphrase alone");
      expect(session!.agent.tools.map((tool) => tool.type)).toEqual([
        "agent_toolset_20260401",
        "custom",
      ]);
      yield* clean("asked");
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "a message nobody waits on is answered: the object wakes to run its tool, and Anthropic runs bash",
  () =>
    Effect.gen(function* () {
      yield* clean("left");
      yield* get(`/send/left?${text("What is the passphrase for the south door?")}&id=one`);
      // A message sent twice under one id is given to the session once.
      yield* get(`/send/left?${text("What is the passphrase for the south door?")}&id=one`);
      const settled = yield* get<Read>("/state/left").pipe(
        Effect.repeat({
          schedule: Schedule.spaced("2 seconds"),
          until: (read) => read.state.status === "idle" && read.items.length >= 4,
          times: 45,
        }),
      );
      expect(settled.items.map(({ item }) => item.type)).toEqual([
        "user",
        "assistant",
        "tool",
        "assistant",
      ]);
      const answer = settled.items.at(-1)!.item;
      const sessionId = sessionIn(answer.type === "assistant" ? answer.text : "");
      expect(sessionId).toMatch(/^sesn_/);

      // The same session takes a second turn, with a tool Anthropic runs.
      const reply = yield* get<{ text: string }>(
        `/prompt/left?${text("Run the command: echo alchemy-$((6*7))")}`,
      );
      expect(reply.text).toContain("alchemy-42");
      const { items } = yield* get<Read>("/state/left");
      expect(items.map(({ seq }) => seq)).toEqual(items.map((_, index) => index + 1));
      const ran = items.flatMap(({ item }) =>
        item.type === "tool" && item.name === "bash" ? [item] : [],
      );
      expect(ran.at(-1)?.output).toContain("alchemy-42");
      // Both turns ran in the one session the key names.
      const ids = items.flatMap(({ item }) =>
        item.type === "tool" && item.name === "passphrase" ? [sessionIn(item.output)] : [],
      );
      expect(ids).toEqual([sessionId]);
      yield* clean("left");
    }),
  { tags, timeout: 240_000 },
);

test.provider(
  "deleting a session deletes it at Anthropic, and its key starts empty again",
  () =>
    Effect.gen(function* () {
      yield* clean("gone");
      const reply = yield* get<{ text: string }>(
        `/prompt/gone?${text("What is the passphrase for the east door?")}`,
      );
      const sessionId = sessionIn(reply.text);
      const before = yield* observe(sessionId);
      expect(before?.id).toBe(sessionId);

      yield* clean("gone");
      expect(yield* observe(sessionId)).toBeUndefined();
      expect(yield* get<Read>("/state/gone")).toEqual({
        state: { status: "idle", queued: [] },
        items: [],
      });

      // The key names a new session, with none of the old one's transcript.
      const again = yield* get<{ text: string }>(
        `/prompt/gone?${text("What is the passphrase for the west door?")}`,
      );
      expect(sessionIn(again.text)).not.toBe(sessionId);
      expect((yield* get<Read>("/state/gone")).items).toHaveLength(4);
      yield* clean("gone");
      expect(yield* observe(sessionIn(again.text))).toBeUndefined();
    }),
  { tags, timeout: 180_000 },
);

test.provider(
  "an MCP server a process mentions is connected from the session's object, and its tools are the agent's",
  () =>
    Effect.gen(function* () {
      const key = "coded?process=clerk";
      yield* get(`/delete/${key}`);
      const reply = yield* get<{ text: string }>(
        `/prompt/${key}&${text("What is the secret code for the word heliotrope?")}`,
      );
      // Only the server knows the code.
      expect(reply.text).toContain("CODE-HELIOTROPE-7391");

      const { state, items } = yield* get<Read>(`/state/${key}`);
      expect(state).toMatchObject({ status: "idle" });
      const calls = items.flatMap(({ item }) => (item.type === "tool" ? [item] : []));
      expect(calls.map((call) => call.name)).toEqual([expect.stringContaining("lookup_code")]);
      expect(calls[0]).toMatchObject({ isError: false });
      expect(calls[0]!.output).toContain("CODE-HELIOTROPE-7391");

      // The session was given every tool the server lists, as tools the host answers.
      const sessionList = yield* sessions.listSessions.items({ anthropicBeta, order: "desc" }).pipe(
        Stream.filter((session) => session.title?.endsWith("Clerk/coded") === true),
        Stream.runHead,
      );
      const session = Option.getOrUndefined(sessionList);
      expect(
        session?.agent.tools.flatMap((tool) => ("name" in tool ? [tool.name] : [])).sort(),
      ).toEqual([expect.stringContaining("always_fails"), expect.stringContaining("lookup_code")]);

      // A tool the server fails is an error the agent is told, not a failed session.
      const failed = yield* get<{ text: string }>(
        `/prompt/${key}&${text("Call the always_fails tool once and tell me exactly what it said.")}`,
      );
      expect(failed.text.toLowerCase()).toContain("always fails");
      const after = yield* get<Read>(`/state/${key}`);
      const refused = after.items.flatMap(({ item }) =>
        item.type === "tool" && item.name.includes("always_fails") ? [item] : [],
      );
      expect(refused.at(-1)).toMatchObject({ isError: true });

      yield* get(`/delete/${key}`);
    }),
  { tags, timeout: 240_000 },
);
