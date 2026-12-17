import * as Convex from "@alchemy.run/convex";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as deployments from "@distilled.cloud/convex/deployment";
import * as management from "@distilled.cloud/convex/management";
import { adopt } from "alchemy/AdoptPolicy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { ConvexHttpClient } from "convex/browser";
import { anyApi } from "convex/server";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { onDeployment, scratchApp, testName } from "./support.ts";

const { test } = Test.make({ providers: Convex.providers() });
const options = {
  tags: ["provider:convex", "provider:convex:functions", "live"],
  timeout: 300_000,
};

const app = (
  name: string,
  rootDir: string,
  env?: Record<string, string | Redacted.Redacted<string>>,
  deployment: Omit<Convex.DeploymentProps, "project"> = { type: "preview" },
  adopting = false,
) =>
  Effect.gen(function* () {
    const project = yield* Convex.Project("App", { name }).pipe(RemovalPolicy.destroy());
    const target = yield* Convex.Deployment("Deployment", { project, ...deployment });
    yield* Convex.Functions("Functions", { deployment: target, rootDir, env }).pipe(
      adopt(adopting),
    );
    return { deployment: target };
  });

/** The deployment's variables, read with the test's team token. */
const variables = (url: string) =>
  onDeployment(url, deployments.listEnvironmentVariables({})).pipe(
    Effect.map((response) => response.environmentVariables),
  );

const READS_AUTH_DOMAIN = `export default { providers: [{ domain: process.env.AUTH_DOMAIN, applicationID: "convex" }] };\n`;

/** Makes Convex refuse the app, with an error that repeats the value of TOKEN. */
const breakApp = Effect.fn(function* (rootDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const file = path.join(rootDir, "convex/hello.ts");
  yield* fs.writeFileString(
    file,
    `${yield* fs.readFileString(file)}throw new Error("refused with " + process.env.TOKEN);\n`,
  );
});

const client = (url: string) => new ConvexHttpClient(url);

const hello = (url: string) => Effect.tryPromise(() => client(url).query(anyApi.hello!.get!, {}));

const pushAction = (plan: { resources: Record<string, any> }) =>
  Object.values(plan.resources).find((entry) => entry.resource.Type === "Convex.Functions")?.action;

test.provider(
  "pushes functions and a query returns data",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-push");
      const rootDir = yield* scratchApp("functions-push");
      const { deployment } = yield* stack.deploy(app(name, rootDir));
      expect(yield* hello(deployment.url)).toBe("hello from the fixture");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "env is set before push",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-env");
      const rootDir = yield* scratchApp("functions-env");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(
        path.join(rootDir, "convex/auth.config.ts"),
        `export default { providers: [{ domain: process.env.AUTH_DOMAIN, applicationID: "convex" }] };\n`,
      );

      const missing = yield* stack.deploy(app(name, rootDir)).pipe(Effect.result);
      expect(Result.isFailure(missing)).toBe(true);

      const { deployment } = yield* stack.deploy(
        app(name, rootDir, { AUTH_DOMAIN: "https://accounts.google.com" }),
      );
      expect(yield* hello(deployment.url)).toBe("hello from the fixture");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "authKit in convex.json applies to its type of deployment and needs the WorkOS variables",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-authkit");
      const rootDir = yield* scratchApp("functions-authkit");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const authKitFor = (type: string) =>
        fs.writeFileString(
          path.join(rootDir, "convex.json"),
          JSON.stringify({
            authKit: { [type]: { configure: { corsOrigins: ["https://example.com"] } } },
          }),
        );
      yield* authKitFor("preview");
      const failure = yield* stack.deploy(app(name, rootDir)).pipe(Effect.flip);
      expect(String(failure)).toContain("AuthKit needs WORKOS_CLIENT_ID and WORKOS_API_KEY");

      yield* authKitFor("prod");
      const { deployment } = yield* stack.deploy(app(name, rootDir));
      expect(yield* hello(deployment.url)).toBe("hello from the fixture");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a refused removal is retried after the auth config stops reading the variable",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-auth");
      const rootDir = yield* scratchApp("functions-auth");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(
        path.join(rootDir, "convex/auth.config.ts"),
        `export default { providers: [{ domain: process.env.AUTH_DOMAIN, applicationID: "convex" }] };\n`,
      );
      yield* stack.deploy(app(name, rootDir, { AUTH_DOMAIN: "https://accounts.google.com" }));

      const deploy = app(name, rootDir);
      const { deployment } = yield* stack.deploy(deploy);
      expect((yield* variables(deployment.url)).AUTH_DOMAIN).toBe("https://accounts.google.com");
      expect(pushAction(yield* stack.plan(deploy))).toBe("update");

      yield* fs.writeFileString(
        path.join(rootDir, "convex/auth.config.ts"),
        "export default { providers: [] };\n",
      );
      yield* stack.deploy(deploy);
      expect(yield* variables(deployment.url)).not.toHaveProperty("AUTH_DOMAIN");
      expect(pushAction(yield* stack.plan(deploy))).toBe("noop");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "unchanged folder does not redeploy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-memo");
      const rootDir = yield* scratchApp("functions-memo");
      yield* stack.deploy(app(name, rootDir));
      expect(pushAction(yield* stack.plan(app(name, rootDir)))).toBe("noop");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "changing a file redeploys",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-change");
      const rootDir = yield* scratchApp("functions-change");
      yield* stack.deploy(app(name, rootDir));

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(
        path.join(rootDir, "convex/hello.ts"),
        `import { queryGeneric } from "convex/server";\n\nexport const get = queryGeneric({ args: {}, handler: async () => "changed" });\n`,
      );
      expect(pushAction(yield* stack.plan(app(name, rootDir)))).toBe("update");

      const { deployment } = yield* stack.deploy(app(name, rootDir));
      expect(yield* hello(deployment.url)).toBe("changed");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "expired preview is re-pushed",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-expired");
      const rootDir = yield* scratchApp("functions-expired");
      const first = yield* stack.deploy(app(name, rootDir));
      yield* management.deleteDeployment({ deploymentName: first.deployment.deploymentName });

      const second = yield* stack.deploy(app(name, rootDir));
      expect(second.deployment.url).not.toBe(first.deployment.url);
      expect(yield* hello(second.deployment.url)).toBe("hello from the fixture");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a failed push keeps the key out of the error",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-broken");
      const rootDir = yield* scratchApp("functions-broken");
      yield* breakApp(rootDir);
      const secret = "s3cr3t-value-123";
      const failed = yield* stack
        .deploy(app(name, rootDir, { TOKEN: Redacted.make(secret) }))
        .pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "CodePushFailed", step: "startPush" });
      const text = `${String(failed)} ${JSON.stringify(failed)}`;
      expect(text).toContain("refused with [REDACTED]");
      expect(text).not.toMatch(/\|ey[A-Za-z0-9_-]{10,}/);
      expect(text).not.toContain(secret);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a paused deployment refuses a call, and resuming keeps the data",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-pause");
      const rootDir = yield* scratchApp("functions-pause");
      const { deployment } = yield* stack.deploy(app(name, rootDir));
      const url = deployment.url;
      yield* Effect.tryPromise(() => client(url).mutation(anyApi.messages!.add!, { body: "kept" }));

      yield* stack.deploy(app(name, rootDir, undefined, { type: "preview", paused: true }));
      const refused = yield* hello(url).pipe(Effect.result);
      expect(Result.isFailure(refused)).toBe(true);

      yield* stack.deploy(app(name, rootDir, undefined, { type: "preview", paused: false }));
      const rows = yield* Effect.tryPromise(() => client(url).query(anyApi.messages!.list!, {}));
      expect(rows.map((row: { body: string }) => row.body)).toEqual(["kept"]);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a transfer keeps stored rows",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-move");
      const rootDir = yield* scratchApp("functions-move");
      const moved = (target: "A" | "B") =>
        Effect.gen(function* () {
          const a = yield* Convex.Project("A", { name: `${name}-a` }).pipe(RemovalPolicy.destroy());
          const b = yield* Convex.Project("B", { name: `${name}-b` }).pipe(RemovalPolicy.destroy());
          const deployment = yield* Convex.Deployment("Deployment", {
            project: target === "A" ? a : b,
            type: "dev",
          });
          yield* Convex.Functions("Functions", { deployment, rootDir });
          return { b, deployment };
        });

      const before = yield* stack.deploy(moved("A"));
      yield* Effect.tryPromise(() =>
        client(before.deployment.url).mutation(anyApi.messages!.add!, { body: "kept" }),
      );

      const after = yield* stack.deploy(moved("B"));
      expect(after.deployment.projectId).toBe(after.b.projectId);
      const rows = yield* Effect.tryPromise(() =>
        client(after.deployment.url).query(anyApi.messages!.list!, {}),
      );
      expect(rows.map((row: { body: string }) => row.body)).toEqual(["kept"]);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a missing convex package fails at the push, not at plan",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-no-cli");
      const fs = yield* FileSystem.FileSystem;
      const rootDir = yield* fs.makeTempDirectoryScoped({ prefix: "convex-no-package-" });
      yield* stack.plan(app(name, rootDir));
      const failed = yield* stack.deploy(app(name, rootDir)).pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "ConvexPackageNotFound" });
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "one deploy stops reading a variable and drops it",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-drop");
      const rootDir = yield* scratchApp("functions-drop");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const authConfig = path.join(rootDir, "convex/auth.config.ts");
      yield* fs.writeFileString(authConfig, READS_AUTH_DOMAIN);
      yield* stack.deploy(app(name, rootDir, { AUTH_DOMAIN: "https://accounts.google.com" }));

      yield* fs.writeFileString(authConfig, "export default { providers: [] };\n");
      const { deployment } = yield* stack.deploy(app(name, rootDir));
      expect(yield* variables(deployment.url)).not.toHaveProperty("AUTH_DOMAIN");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a failed push puts the variables back",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-rollback");
      const rootDir = yield* scratchApp("functions-rollback");
      const { deployment } = yield* stack.deploy(app(name, rootDir, { MODE: "one" }));

      yield* breakApp(rootDir);
      const failed = yield* stack.deploy(app(name, rootDir, { MODE: "two" })).pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "CodePushFailed", step: "startPush" });
      expect((yield* variables(deployment.url)).MODE).toBe("one");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a variable set by hand is not overwritten without adopt",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-foreign");
      const rootDir = yield* scratchApp("functions-foreign");
      const { deployment } = yield* stack.deploy(app(name, rootDir));
      yield* onDeployment(
        deployment.url,
        deployments.updateEnvironmentVariables({ changes: [{ name: "HAND", value: "theirs" }] }),
      );

      const refused = yield* stack.deploy(app(name, rootDir, { HAND: "ours" })).pipe(Effect.flip);
      expect(refused).toMatchObject({ _tag: "VariablesOwnedBySomeoneElse", names: ["HAND"] });
      expect((yield* variables(deployment.url)).HAND).toBe("theirs");

      yield* stack.deploy(app(name, rootDir, { HAND: "ours" }, undefined, true));
      expect((yield* variables(deployment.url)).HAND).toBe("ours");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "the push key is gone after the push, and no key is kept in state",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-key");
      const rootDir = yield* scratchApp("functions-key");
      const pushKeys = (deploymentName: string) =>
        management
          .listDeployKeys({ deploymentName })
          .pipe(Effect.map((keys) => keys.filter((key) => key.name.startsWith("alchemy-push-"))));

      const { deployment } = yield* stack.deploy(app(name, rootDir));
      expect(yield* pushKeys(deployment.deploymentName)).toEqual([]);
      const plan = yield* stack.plan(app(name, rootDir));
      expect(
        Object.values(plan.resources).some(
          (entry: any) => entry.resource.Type === "Convex.DeployKey",
        ),
      ).toBe(false);

      yield* breakApp(rootDir);
      const failed = yield* stack.deploy(app(name, rootDir)).pipe(Effect.flip);
      expect(failed).toMatchObject({ _tag: "CodePushFailed", step: "startPush" });
      expect(yield* pushKeys(deployment.deploymentName)).toEqual([]);
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a .env.local selecting another deployment does not redirect the push",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-env-local");
      const rootDir = yield* scratchApp("functions-env-local");
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.writeFileString(
        path.join(rootDir, ".env.local"),
        "CONVEX_DEPLOYMENT=dev:nonexistent-otter-123\n",
      );
      const { deployment } = yield* stack.deploy(app(name, rootDir));
      expect(yield* hello(deployment.url)).toBe("hello from the fixture");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "a value the deployment took from the project defaults is not someone else's",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-defaults");
      const rootDir = yield* scratchApp("functions-defaults");
      const program = (withDeployment: boolean) =>
        Effect.gen(function* () {
          const project = yield* Convex.Project("App", { name }).pipe(RemovalPolicy.destroy());
          yield* Convex.DefaultEnvironmentVariables("Defaults", {
            project,
            deploymentTypes: ["preview"],
            env: { API_URL: "https://default.example.com" },
          });
          if (!withDeployment) return undefined;
          const target = yield* Convex.Deployment("Deployment", { project, type: "preview" });
          yield* Convex.Functions("Functions", {
            deployment: target,
            rootDir,
            env: { API_URL: "https://mine.example.com" },
          });
          return target;
        });
      // The defaults first, so the deployment starts with API_URL.
      yield* stack.deploy(program(false));
      const deployment = yield* stack.deploy(program(true));
      expect((yield* variables(deployment!.url)).API_URL).toBe("https://mine.example.com");
      yield* stack.destroy();
    }),
  options,
);

test.provider(
  "runs a push strategy and stops on a failed push",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();
      const name = yield* testName("functions-strategy");
      const rootDir = yield* scratchApp("functions-strategy");
      const events: string[] = [];
      const deploy = (revision: string) =>
        Effect.gen(function* () {
          const project = yield* Convex.Project("App", { name }).pipe(RemovalPolicy.destroy());
          const deployment = yield* Convex.Deployment("Deployment", { project, type: "preview" });
          yield* Convex.Functions("Functions", {
            deployment,
            rootDir,
            env: { APP_KEY: "managed" },
          }).pipe(
            Convex.withPushStrategy({
              inputKey: () => Effect.succeed(revision),
              run: Effect.fn(function* (push, target) {
                expect(target.rootDir).toBe(rootDir);
                events.push("prepare");
                yield* push;
                if (revision === "install") {
                  events.push("installed");
                  yield* push;
                }
                events.push("served");
              }),
            }),
          );
          return { deployment };
        });
      const { deployment } = yield* stack.deploy(deploy("install"));
      expect(events).toEqual(["prepare", "installed", "served"]);
      expect(pushAction(yield* stack.plan(deploy("install")))).toBe("noop");
      expect(pushAction(yield* stack.plan(deploy("update")))).toBe("update");
      events.length = 0;
      yield* stack.deploy(deploy("update"));
      expect(events).toEqual(["prepare", "served"]);
      yield* breakApp(rootDir);
      const failed = yield* stack.deploy(deploy("broken")).pipe(Effect.result);
      expect(Result.isFailure(failed)).toBe(true);
      expect(events).toEqual(["prepare", "served", "prepare"]);
      expect((yield* variables(deployment.url)).APP_KEY).toBe("managed");
      yield* stack.destroy();
    }),
  options,
);
