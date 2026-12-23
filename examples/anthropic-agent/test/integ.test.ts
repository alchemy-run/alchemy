import { expect } from "bun:test";
import * as Anthropic from "@alchemy.run/anthropic";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import * as sessions from "@distilled.cloud/anthropic/unstable/beta_sessions";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import Stack from "../alchemy.run.ts";

const providers = Layer.mergeAll(Anthropic.providers(), Cloudflare.providers());
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Cloudflare.state(),
});

const stack = beforeAll(deploy(Stack), { timeout: 240_000 });
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack), { timeout: 240_000 });

const { executeWhenReady } = Test;
const anthropicBeta = ["managed-agents-2026-04-01"];

/** Out-of-band Claude API calls, with the profile's credentials. */
const AnthropicHttp = Layer.mergeAll(
  Anthropic.AnthropicAuth,
  Anthropic.fromAuthProvider(),
  FetchHttpClient.layer,
);
const getSession = (sessionId: string) =>
  sessions.getSession({ session_id: sessionId, anthropicBeta }).pipe(Effect.provide(AnthropicHttp));

test(
  "a session writes release notes with the agent's skill and the store's notes",
  Effect.gen(function* () {
    const { url, agentId, environmentId } = yield* stack;

    const note = yield* executeWhenReady(
      HttpClientRequest.put(`${url}/notes/house-style`).pipe(
        HttpClientRequest.bodyText("End every set of release notes with the line: -- the crew"),
      ),
    );
    expect(note.status).toBe(200);

    const started = yield* executeWhenReady(
      HttpClientRequest.post(`${url}/sessions`).pipe(
        HttpClientRequest.bodyText(
          "Read the notes in your memory, then write release notes for: added dark mode; fixed a crash on login.",
        ),
      ),
    );
    expect(started.status).toBe(201);
    const { sessionId } = (yield* started.json) as { sessionId: string };
    expect(sessionId).toMatch(/^sesn_/);

    // The session is the stack's agent in the stack's environment.
    const session = yield* getSession(sessionId);
    expect(session.agent.id).toBe(agentId);
    expect(session.environment_id).toBe(environmentId);

    // The container starts on the first event; wait for the agent to finish.
    const read = Effect.gen(function* () {
      const res = yield* executeWhenReady(HttpClientRequest.get(`${url}/sessions/${sessionId}`));
      return (yield* res.json) as { status: string; replies: string[] };
    });
    const done = yield* read.pipe(
      Effect.repeat({
        schedule: Schedule.spaced("3 seconds"),
        until: (body) => body.status === "idle" && body.replies.length > 0,
        times: 60,
      }),
    );
    const notes = done.replies.join("\n").toLowerCase();
    expect(notes).toContain("dark mode");
    // From the store: the agent could not have known this otherwise.
    expect(notes).toContain("the crew");

    const deleted = yield* executeWhenReady(
      HttpClientRequest.delete(`${url}/sessions/${sessionId}`),
    );
    expect(deleted.status).toBe(200);
    const gone = yield* getSession(sessionId).pipe(
      Effect.as(false),
      Effect.catchTag("NotFound", () => Effect.succeed(true)),
    );
    expect(gone).toBe(true);
  }),
  { timeout: 300_000 },
);
