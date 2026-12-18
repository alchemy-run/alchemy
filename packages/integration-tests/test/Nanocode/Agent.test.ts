import * as Cloudflare from "@alchemy.run/cloudflare";
import { create, socket, type SocketFrame } from "@alchemy.run/nanocode/Client";
import { Agent } from "@alchemy.run/nanocode/Cloudflare";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import { requestWorker, waitUntilStable } from "../Cloudflare/Utils/WorkerRequest.ts";
const token = Redacted.make(crypto.randomUUID());

const providers = Cloudflare.providers();
const { test, beforeAll, afterAll, deploy, destroy } = Test.make({ providers });
const stack = Alchemy.Stack(
  "NanocodeAgent",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const worker = yield* Cloudflare.Worker("Model", {
      main: new URL("./fixtures/ModelWorker.ts", import.meta.url).href,
      workersDev: false,
    });
    const { runner } = yield* Agent("Assistant", {
      token,
      provider: "claude",
      model: "claude-haiku-5-5",
      workspace: true,
      subagents: true,
      workersDev: true,
      deleteSessions: true,
      egress: { type: "service", worker },
    });
    return { url: runner.url.as<string>() };
  }),
);
const deployed = beforeAll(Effect.andThen(destroy(stack), deploy(stack)), { timeout: 120_000 });
afterAll(destroy(stack));

test(
  "native agent authenticates sockets and deletes only authorized sessions",
  Effect.gen(function* () {
    const { url } = yield* deployed;
    const session = new URL("/sessions/one%2Ftwo", url).href;
    const remove = HttpClientRequest.delete(session);
    const read = HttpClientRequest.bearerToken(
      HttpClientRequest.get(session + "/turns/first"),
      token,
    );
    yield* waitUntilStable(
      "Nanocode runner",
      requestWorker(read).pipe(Effect.map((response) => response.status === 404)),
      { timeout: "20 seconds", consecutive: 2 },
    );
    const reply = yield* Effect.callback<SocketFrame, Error>((resume) => {
      const client = socket({
        url,
        session: "one/two",
        token: Redacted.value(token),
        onOpen: () =>
          client.turn({
            request_id: "first",
            prompt: "Hello",
            provider: "claude",
            model: "claude-haiku-5-5",
            claude_orchestration: "direct",
          }),
        onFrame(frame) {
          if (frame.type === "turn" || frame.type === "error") resume(Effect.succeed(frame));
        },
        onClose: () => resume(Effect.fail(new Error("Agent socket closed before reply"))),
      });
      return Effect.sync(() => client.close());
    }).pipe(Effect.timeout("20 seconds"));
    expect(reply).toMatchObject({ type: "turn", status: 200 });
    const transport = create({
      url,
      model: () => ({ provider: "claude", model: "claude-haiku-5-5" }),
      headers: () => ({ authorization: "Bearer " + Redacted.value(token) }),
      session: { load: () => ({ id: "one/two" }), save() {} },
    });
    yield* Effect.promise(async () => {
      const file = await transport.files!.upload(new Blob(["attachment"]), "note.txt");
      expect(await (await transport.files!.read(file.path)).text()).toBe("attachment");
      expect(await transport.hands()).toEqual([]);
      expect(Array.isArray(await transport.subagents!.agents())).toBe(true);
    });
    expect((yield* requestWorker(remove)).status).toBe(401);
    expect(yield* (yield* requestWorker(read)).json).toMatchObject({
      status: "completed",
      ok: { message: "split-ok" },
    });
    expect((yield* requestWorker(HttpClientRequest.bearerToken(remove, token))).status).toBe(204);
    expect((yield* requestWorker(read)).status).toBe(410);
  }),
  { timeout: 90000, tags: ["provider:cloudflare", "provider:nanocode", "live"] },
);
