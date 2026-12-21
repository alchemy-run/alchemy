import * as Cloudflare from "@alchemy.run/cloudflare";
import { Agent } from "@alchemy.run/nanocode/Cloudflare";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as pathe from "pathe";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const token = "workspace-agent-token";

const Stack = Alchemy.Stack(
  "NanocodeWorkspaceAgentLocal",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const files = yield* Cloudflare.R2.Bucket("AgentWorkspaceFiles");
    const runner = yield* Cloudflare.Worker("AgentWorkspaceRunner", {
      main: pathe.resolve(import.meta.dirname, "fixtures/WorkspaceRunner.ts"),
      env: { FILES: files },
    });
    const agent = yield* Agent("WorkspaceAgent", {
      token: Redacted.make(token),
      provider: "claude",
      model: "claude-haiku-5-5",
      egress: { type: "direct", apiKey: Redacted.make("unused") },
      workspace: { storage: "r2", bucket: files, runner },
      deleteSessions: true,
      workersDev: true,
    });
    const probe = yield* Cloudflare.Worker("AgentWorkspaceProbe", {
      main: pathe.resolve(import.meta.dirname, "fixtures/WorkspaceShell.ts"),
      env: {
        FILES: files,
        RUNNER: runner,
        SANDBOX: Cloudflare.WorkerEntrypoint(agent.sandbox!, "SandboxRunner"),
        SESSIONS: Cloudflare.DurableObject("AgentSession", {
          scriptName: agent.objects.workerName,
        }),
        SECRET: "unused",
      },
    });
    return { agent: agent.runner.url.as<string>(), probe: probe.url.as<string>() };
  }),
);

const send = (request: HttpClientRequest.HttpClientRequest) =>
  HttpClient.execute(request).pipe(
    Effect.flatMap((response) =>
      Effect.map(response.text, (text) => ({ status: response.status, text })),
    ),
  );

const stack = beforeAll(
  Effect.tap(Effect.andThen(destroy(Stack), deploy(Stack)), ({ probe }) =>
    send(
      HttpClientRequest.post(probe).pipe(
        HttpClientRequest.bodyJsonUnsafe({ op: "prefix", account: "warm", scope: [] }),
      ),
    ).pipe(
      Effect.repeat({
        until: ({ status }) => status === 200,
        schedule: Schedule.spaced("1 second"),
        times: 20,
      }),
    ),
  ),
  { timeout: 240_000 },
);
afterAll.skipIf(!!process.env.NO_DESTROY)(destroy(Stack));

const probe = (body: object) =>
  Effect.flatMap(stack, ({ probe }) =>
    send(HttpClientRequest.post(probe).pipe(HttpClientRequest.bodyJsonUnsafe(body))),
  ).pipe(
    Effect.map(({ status, text }) => {
      expect({ status, text }).toMatchObject({ status: 200 });
      return JSON.parse(text);
    }),
  );

const agent = (method: "GET" | "POST" | "DELETE", path: string) =>
  Effect.flatMap(stack, ({ agent }) =>
    send(
      HttpClientRequest.make(method)(agent + path).pipe(
        HttpClientRequest.bearerToken(token),
        method === "POST" ? HttpClientRequest.bodyText("upload") : (request) => request,
      ),
    ),
  );

describe(
  "Nanocode Agent with an R2 workspace",
  { tags: ["local", "provider:nanocode", "provider:cloudflare"] },
  () => {
    test(
      "the Agent's sandbox reads uploads, shares files with the client and drops a deleted session's files",
      Effect.gen(function* () {
        const prefix: string = yield* probe({
          op: "upload",
          account: "owner",
          name: "review",
          path: "/workspace/uploads/brief.txt",
          text: "brief",
        });
        const kept: string = yield* probe({
          op: "upload",
          account: "owner",
          name: "other",
          path: "/workspace/notes.txt",
          text: "notes",
        });
        const object: string = yield* probe({ op: "object", account: "owner", name: "review" });
        const call = { account: "owner", object, scope: "owner", epoch: 1 };
        expect(
          yield* probe({
            op: "sandbox",
            method: "run",
            call,
            args: [{ command: "cat uploads/brief.txt && python3 read uploads/brief.txt" }],
          }),
        ).toMatchObject({ exit_code: 0, stdout: "briefbrief" });

        const uploaded = yield* agent("POST", "/sessions/review/files?name=a.txt");
        expect(uploaded.status).toBe(200);
        expect(JSON.parse(uploaded.text)).toMatchObject({
          name: "a.txt",
          path: "/workspace/uploads/a.txt",
          size: 6,
        });
        expect(
          yield* probe({ op: "sandbox", method: "read", call, args: ["/workspace/uploads/a.txt"] }),
        ).toBe("upload");
        expect(yield* agent("GET", "/sessions/review/files/workspace/uploads/brief.txt")).toEqual({
          status: 200,
          text: "brief",
        });
        expect((yield* agent("GET", "/sessions/other/files/workspace/uploads/a.txt")).status).toBe(
          404,
        );
        expect(
          (yield* agent("GET", "/sessions/review/files/workspace/%2e%2e%2Fsecret")).status,
        ).toBe(400);
        const duplicate = yield* agent("POST", "/sessions/review/files?name=a.txt");
        expect(JSON.parse(duplicate.text).name).toBe("a-2.txt");
        const listing = yield* agent("GET", "/sessions/review/files/workspace/uploads?list");
        expect(
          JSON.parse(listing.text)
            .entries.map((entry: { name: string }) => entry.name)
            .sort(),
        ).toEqual(["a-2.txt", "a.txt", "brief.txt"]);

        expect((yield* agent("DELETE", "/sessions/review")).status).toBe(204);
        expect(yield* probe({ op: "keys", prefix: prefix + "/" })).toEqual([]);
        expect(yield* probe({ op: "keys", prefix: kept + "/" })).toEqual([kept + "/notes.txt"]);
        expect((yield* agent("DELETE", "/sessions/review")).status).toBe(204);
      }),
      { timeout: 120_000 },
    );
  },
);
