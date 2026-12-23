import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { BindingAgent, BindingEnvironment, BindingMemory } from "./fixtures/resources.ts";
import AnthropicWorker from "./fixtures/worker.ts";

const providers = Layer.mergeAll(Anthropic.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });

const Stack = Alchemy.Stack(
  "AnthropicBindingsStack",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const agent = yield* BindingAgent;
    const environment = yield* BindingEnvironment;
    yield* BindingMemory;
    const worker = yield* AnthropicWorker;
    return {
      url: worker.url.as<string>(),
      agentId: agent.agentId,
      environmentId: environment.environmentId,
    };
  }),
);

const stack = beforeAll(deploy(Stack));
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const tags = ["provider:anthropic", "provider:cloudflare", "provider:cloudflare:worker", "live"];

const get = <A>(path: string) =>
  Effect.gen(function* () {
    const { url } = yield* stack;
    // A fresh workers.dev URL answers 404 until it propagates.
    const client = HttpClient.filterStatus(
      yield* HttpClient.HttpClient,
      (status) => status !== 404,
    );
    const res = yield* client
      .get(`${url}${path}`)
      .pipe(Effect.retry({ schedule: Schedule.exponential("500 millis"), times: 8 }));
    const body = (yield* res.json) as A & { error?: string; detail?: string };
    expect(body.detail).toBeUndefined();
    expect(res.status).toBe(200);
    return body;
  });

describe("CreateMessage", () => {
  test(
    "sends a message with the key bound into the host",
    Effect.gen(function* () {
      const body = yield* get<{ role: string; stopReason: string; text: string[] }>("/message");
      expect(body.role).toBe("assistant");
      expect(body.text.join("").toLowerCase()).toContain("pong");
    }),
    { tags, timeout: 120_000 },
  );
});

describe("CreateSession", () => {
  test(
    "starts a session of the bound agent, talks to it, lists it, and deletes it",
    Effect.gen(function* () {
      const { agentId, environmentId } = yield* stack;
      const created = yield* get<{
        sessionId: string;
        agentId: string;
        environmentId: string;
        metadata: Record<string, string>;
      }>("/session/create?title=bindings");
      expect(created.sessionId).toMatch(/^sesn_/);
      expect(created.agentId).toBe(agentId);
      expect(created.environmentId).toBe(environmentId);
      // Tagged with the host that started it, under the caller's metadata.
      expect(created.metadata.purpose).toBe("bindings-test");
      expect(created.metadata["alchemy::id"]).toBe("AnthropicWorker");

      const listed = yield* get<{ ids: string[] }>("/session/list");
      expect(listed.ids).toContain(created.sessionId);

      yield* get<{ sent: boolean }>(`/session/send?id=${created.sessionId}`);
      // The container is provisioned on the first event; wait for the reply.
      const events = yield* get<{ status: string; types: string[]; replies: string[] }>(
        `/session/events?id=${created.sessionId}`,
      ).pipe(
        Effect.repeat({
          schedule: Schedule.spaced("3 seconds"),
          until: (body) => body.replies.length > 0,
          times: 30,
        }),
      );
      expect(events.types).toContain("user.message");
      expect(events.replies.join("").toLowerCase()).toContain("pong");

      const deleted = yield* get<{ archivedAt: string | null; gone: boolean }>(
        `/session/delete?id=${created.sessionId}`,
      );
      expect(deleted.archivedAt).not.toBeNull();
      expect(deleted.gone).toBe(true);
    }),
    { tags, timeout: 240_000 },
  );
});

describe("ReadMemoryStore, WriteMemoryStore, ReadWriteMemoryStore", () => {
  test(
    "writes, replaces, reads, lists and deletes documents in the bound store",
    Effect.gen(function* () {
      const body = yield* get<{
        missing: boolean;
        sameMemory: boolean;
        read: string;
        listed: string[];
        after: number;
      }>("/memory?run=bindings");
      expect(body.missing).toBe(true);
      expect(body.sameMemory).toBe(true);
      expect(body.read).toBe("second");
      expect(body.listed).toEqual(["/bindings/a.md", "/bindings/b.md"]);
      expect(body.after).toBe(0);
    }),
    { tags, timeout: 120_000 },
  );
});
