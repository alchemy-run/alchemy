import * as Cloudflare from "@alchemy.run/cloudflare";
import * as GitHub from "@alchemy.run/github";
import * as Modal from "@alchemy.run/modal";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Git from "@distilled.cloud/github/git";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import { owner, Repo, repository } from "./fixtures/e2b-git.ts";
import HarnessWorker from "./fixtures/harness.ts";

const { test } = Test.make({
  providers: Layer.mergeAll(
    Cloudflare.providers(),
    Modal.providers(),
    // The Worker acts with the deployer's Modal token, which works on every plan.
    Modal.DeployerHostIdentity,
    GitHub.providers(),
  ),
});

/** Distilled GitHub calls with the provider's credentials. */
const gh = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(GitHub.providers({ baseUrl: "github.com" })));

type ToolUse = { readonly tool: string; readonly status: string; readonly output: string };

test.provider(
  "an agent pushes to GitHub from its sandbox through the gateway",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const branch = `harness-${stack.stage}`.replaceAll(/[^a-zA-Z0-9-]/g, "-");
      const ref = { owner, repo: repository, ref: `heads/${branch}` };
      // The branch the agent pushes with git itself.
      const gitBranch = `${branch}-git`;
      const gitRef = { ...ref, ref: `heads/${gitBranch}` };
      const deleteRef = (ref: typeof gitRef) =>
        gh(Git.deleteRef(ref)).pipe(
          Effect.catchTag(["NotFound", "UnprocessableEntity"], () => Effect.void),
        );
      yield* deleteRef(ref);
      yield* deleteRef(gitRef);
      const worker = yield* stack.deploy(
        Effect.gen(function* () {
          yield* Repo;
          return yield* HarnessWorker;
        }),
      );

      const client = yield* HttpClient.HttpClient;
      const call = (path: string, body?: unknown) =>
        Effect.gen(function* () {
          const request =
            body === undefined
              ? HttpClientRequest.get(`${worker.url}${path}`)
              : HttpClientRequest.post(`${worker.url}${path}`).pipe(
                  HttpClientRequest.bodyJsonUnsafe(body),
                );
          const response = yield* client.execute(request);
          if (response.status !== 200) {
            return yield* Effect.fail(
              new Error(`${path} returned ${response.status}: ${yield* response.text}`),
            );
          }
          return (yield* response.json) as any;
        });
      /** Prompt a session; a failure says what its tools reported. */
      const prompt = (session: string, text: string) =>
        call(`${session}/prompt`, { text }).pipe(
          // Some of Cloudflare's edge still answers with its placeholder.
          Effect.retry({
            while: (error) => error.message.includes("There is nothing here yet"),
            schedule: Schedule.spaced("3 seconds"),
            times: 10,
          }),
          Effect.timeout("5 minutes"),
          Effect.catch((error) =>
            Effect.flatMap(Effect.result(call(`${session}/tools`)), (tools) =>
              Effect.fail(new Error(`${error.message}\ntools: ${JSON.stringify(tools)}`)),
            ),
          ),
        );

      yield* Effect.gen(function* () {
        // A fresh workers.dev url takes a few seconds to serve.
        // Until then Cloudflare answers 404 with a page of its own.
        yield* client.get(`${worker.url}/`).pipe(
          Effect.flatMap((res) => res.text),
          Effect.flatMap((text) =>
            text === "not found" ? Effect.void : Effect.fail(new Error("not serving yet")),
          ),
          Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 10 }),
        );

        // A tool's handler runs git in the sandbox, with the remote it reads.
        yield* prompt(
          "/Pusher/tool",
          `Push to the branch "${branch}", then tell me the commit it pushed.`,
        );
        const uses = (yield* call("/Pusher/tool/tools")) as ReadonlyArray<ToolUse>;
        const pushed = JSON.parse(
          uses.findLast((use) => use.tool.endsWith("push") && use.status === "completed")?.output ??
            "null",
        ) as {
          exitCode: number;
          sha: string;
          stderr: string;
          remote: string;
          token: boolean;
        } | null;
        if (pushed === null || pushed.exitCode !== 0) {
          // Say what the tool reported when it never completed.
          return yield* Effect.fail(new Error(`push never completed: ${JSON.stringify(uses)}`));
        }
        expect(pushed.stderr).not.toContain("fatal");
        // git in the sandbox was given the gateway, and no GitHub token.
        expect(pushed.remote).toContain("workers.dev");
        expect(pushed.token).toBe(false);
        // GitHub has the commit the sandbox made.
        expect((yield* gh(Git.getRef(ref))).object.sha).toBe(pushed.sha);

        // The agent runs git itself, with the repository's GitHub URL: the
        // process mentions the binding, so its sandbox's commands have it.
        const github = `https://github.com/${owner}/${repository}`;
        yield* prompt(
          "/Engineer/git",
          [
            "Run exactly this one command with your bash tool, then reply with its last line:",
            "",
            [
              "rm -rf /tmp/repo",
              `git clone -q --depth 1 ${github} /tmp/repo`,
              "cd /tmp/repo",
              "echo hello > from-the-agent.txt",
              "git add from-the-agent.txt",
              'git -c user.name=alchemy -c user.email=alchemy@example.com commit -q -m "pushed by the agent"',
              `git push -q --force origin HEAD:refs/heads/${gitBranch}`,
              "git remote get-url origin",
              "git rev-parse HEAD",
            ].join(" && "),
          ].join("\n"),
        );
        const ran = (yield* call("/Engineer/git/tools")) as ReadonlyArray<ToolUse>;
        const head = yield* gh(Git.getRef(gitRef)).pipe(
          Effect.catchTag("NotFound", () =>
            Effect.fail(new Error(`the agent never pushed: ${JSON.stringify(ran)}`)),
          ),
        );
        const output = ran.map((use) => use.output).join("\n");
        // GitHub has the commit the agent made in its sandbox.
        expect(output).toContain(head.object.sha);
        // The checkout's remote is the URL the agent typed: nothing was written to it.
        expect(output).toContain(github);
        // Nothing the agent ran showed it a GitHub token.
        expect(output).not.toMatch(/gh[opsu]_|github_pat_|x-access-token/);

        // What a command is handed: the gateway's URL, and a token for this repository.
        const remote = (yield* call("/x/x/remote")) as {
          url: string;
          env: Record<string, string>;
        };
        const [name = "", token = ""] = (remote.env.GIT_CONFIG_VALUE_0 ?? "").split(": ");
        const status = (url: string, value = token, method: "GET" | "POST" = "GET") =>
          client
            .execute(
              HttpClientRequest.make(method)(url).pipe(HttpClientRequest.setHeader(name, value)),
            )
            .pipe(Effect.map((response) => response.status));
        // It reads the repository over git's protocol.
        expect(yield* status(`${remote.url}/info/refs?service=git-upload-pack`)).toBe(200);
        // It reaches nothing else of the repository's URL.
        expect(yield* status(`${remote.url}/pulls`)).toBe(403);
        // Changed, it opens nothing.
        expect(yield* status(`${remote.url}/info/refs?service=git-upload-pack`, `${token}x`)).toBe(
          403,
        );
        // It opens no other origin, and calls no binding the gateway holds.
        const gateway = new URL(remote.url).origin;
        expect(yield* status(`${gateway}/~proxy/Other/info/refs`)).toBe(403);
        expect(
          yield* status(
            `${gateway}/${encodeURIComponent("GitHub.PushRepository(GatewayGitRepo)")}`,
            token,
            "POST",
          ),
        ).toBe(403);
      }).pipe(Effect.ensuring(Effect.ignore(call("/x/x/kill", {}))));

      yield* gh(Git.deleteRef(ref));
      yield* gh(Git.deleteRef(gitRef));
      yield* stack.destroy();
    }),
  {
    tags: ["provider:cloudflare", "provider:opencode", "provider:modal", "provider:github", "live"],
    timeout: 900_000,
  },
);
