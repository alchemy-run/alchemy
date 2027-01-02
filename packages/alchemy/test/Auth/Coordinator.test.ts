import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "@alchemy.run/test";
import * as Effect from "effect/Effect";
import { remoteVault } from "@/Auth/Coordinator.ts";
import { coordinatorDir, installedVersion } from "@/Util/GlobalInstall.ts";
import packageJson from "../../package.json" with { type: "json" };
import { fakeCoordinator, fakeInstall, inSandbox } from "../Util/fixtures/global/sandbox.ts";

const packageDir = fileURLToPath(new URL("../../", import.meta.url));
const vaultCaller = fileURLToPath(new URL("./fixtures/vault-caller.ts", import.meta.url));

/** The fake coordinator, installed as the global install's alchemy. */
const installFake = (
  home: string,
  version: string,
  stub: { readonly stubProfiles?: ReadonlyArray<number>; readonly stubNoGlobal?: boolean } = {},
) => fakeInstall(coordinatorDir(home), { version, ...stub }, readFileSync(fakeCoordinator, "utf8"));

const starts = (home: string) => {
  try {
    return readFileSync(join(home, "coordinator-starts"), "utf8").length;
  } catch {
    return 0;
  }
};

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const failure = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(Effect.flip(effect));

const sandboxed = { exclusive: true } as const;

describe("global services", { tags: ["unit", "local"] }, () => {
  it.live(
    "a project's copy reads and writes sealed profiles through the coordinator",
    () =>
      Effect.promise(() =>
        inSandbox(async ({ home }) => {
          // This checkout, installed as the coordinator.
          mkdirSync(dirname(coordinatorDir(home)), { recursive: true });
          symlinkSync(packageDir, coordinatorDir(home));
          const vault = remoteVault(home);
          const document = JSON.stringify({ token: "s3cret" });

          await run(vault.write("credentials/work/neon.json", document));
          expect(await run(vault.read("credentials/work/neon.json"))).toEqual({
            _tag: "Found",
            text: document,
          });
          expect(await run(vault.list("credentials"))).toEqual([
            expect.objectContaining({ name: "work", kind: "directory" }),
          ]);
          // The coordinator sealed it with the profile's own key.
          const sealed = readFileSync(join(home, "credentials/work/neon.sealed"), "utf8");
          expect(sealed).not.toContain("s3cret");
          expect(JSON.parse(sealed).format).toBe("alchemy.sealed/v1");
          expect(existsSync(join(home, "keys", "work.key"))).toBe(true);

          await run(vault.remove("credentials/work", { recursive: true }));
          expect(await run(vault.read("credentials/work/neon.json"))).toEqual({ _tag: "Missing" });
        }),
      ),
    { ...sandboxed, timeout: 60_000 },
  );

  it.live(
    "sets the coordinator up on first use",
    () =>
      Effect.promise(() =>
        inSandbox(async ({ home }) => {
          const vault = remoteVault(home);
          await run(vault.write("credentials/work/neon.json", "{}"));
          expect(installedVersion(home)).toBe(packageJson.version);
          expect(await run(vault.read("credentials/work/neon.json"))).toEqual({
            _tag: "Found",
            text: "{}",
          });
          expect(starts(home)).toBe(1);
        }),
      ),
    sandboxed,
  );

  it.live(
    "upgrades a coordinator that serves only an older version of a service",
    () =>
      Effect.promise(() =>
        inSandbox(async ({ home, npmCalls }) => {
          installFake(home, "0.0.1", { stubProfiles: [0] });
          await run(remoteVault(home).write("credentials/work/neon.json", "{}"));
          expect(installedVersion(home)).toBe(packageJson.version);
          expect(npmCalls()).toHaveLength(1);
          expect(starts(home)).toBe(2);
        }),
      ),
    sandboxed,
  );

  it.live(
    "upgrades a coordinator from before global services",
    () =>
      Effect.promise(() =>
        inSandbox(async ({ home, npmCalls }) => {
          installFake(home, "2.0.0-beta.1", { stubNoGlobal: true });
          await run(remoteVault(home).write("credentials/work/neon.json", "{}"));
          expect(installedVersion(home)).toBe(packageJson.version);
          expect(npmCalls()).toHaveLength(1);
          expect(starts(home)).toBe(2);
        }),
      ),
    sandboxed,
  );

  it.live(
    "lets the caller exit once its calls are answered",
    () =>
      Effect.promise(() =>
        inSandbox(async ({ home }) => {
          installFake(home, packageJson.version);
          const caller = spawnSync(process.execPath, [vaultCaller, home], {
            encoding: "utf8",
            timeout: 30_000,
          });
          expect(caller.signal).toBeNull();
          expect(caller.status).toBe(0);
          expect(caller.stdout.trim()).toBe(JSON.stringify({ _tag: "Found", text: "{}" }));
        }),
      ),
    { ...sandboxed, timeout: 60_000 },
  );

  it.live(
    "the coordinator answers, and exits once its caller's input ends",
    () =>
      Effect.promise(() =>
        inSandbox(({ home }) => {
          const hello = JSON.stringify({
            _tag: "Request",
            id: "0",
            tag: "alchemy/Global.hello",
            payload: { version: packageJson.version },
            headers: [],
          });
          const env: Record<string, string | undefined> = { ...process.env, ALCHEMY_HOME: home };
          delete env.CI;
          const served = spawnSync(
            process.execPath,
            [join(packageDir, "bin/cli.js"), "global", "serve", "--stdio"],
            { input: `${hello}\n`, env, encoding: "utf8", timeout: 30_000 },
          );
          expect(served.signal).toBeNull();
          expect(served.status).toBe(0);
          expect(JSON.parse(served.stdout)).toMatchObject({
            _tag: "Exit",
            requestId: "0",
            exit: { _tag: "Success", value: { services: { "alchemy/Profiles": [1] } } },
          });
        }),
      ),
    { ...sandboxed, timeout: 60_000 },
  );

  it.live(
    "asks to upgrade the project when the coordinator serves only a newer version",
    () =>
      Effect.promise(() =>
        inSandbox(async ({ home, npmCalls }) => {
          installFake(home, "99.0.0", { stubProfiles: [2] });
          const error = await failure(remoteVault(home).read("credentials/work/neon.json"));
          expect(error.message).toContain("serves alchemy/Profiles 2, this copy needs 1.");
          expect(error.message).toContain("Upgrade alchemy in this project to use it.");
          expect(installedVersion(home)).toBe("99.0.0");
          expect(npmCalls()).toEqual([]);
        }),
      ),
    sandboxed,
  );

  it.live(
    "passes the coordinator's errors on, and reconnects after it exits",
    () =>
      Effect.promise(() =>
        inSandbox(async ({ home }) => {
          installFake(home, packageJson.version);
          const vault = remoteVault(home);
          expect((await failure(vault.read("fail"))).message).toBe("the stub refused");

          const died = await failure(vault.read("die"));
          expect(died.message).toContain("The alchemy coordinator exited");
          expect(await run(vault.read("credentials/work/neon.json"))).toEqual({ _tag: "Missing" });
          expect(starts(home)).toBe(2);
        }),
      ),
    sandboxed,
  );

  it.live(
    "fails with the reason when the coordinator can't be set up",
    () =>
      Effect.promise(() =>
        inSandbox(async ({ home }) => {
          process.env.FAKE_NPM_FAIL = "1";
          const error = await failure(remoteVault(home).read("credentials/work/neon.json"));
          expect(error.message).toContain("Could not set up the alchemy coordinator");
          // The next call tries again.
          delete process.env.FAKE_NPM_FAIL;
          expect(await run(remoteVault(home).read("credentials/work/neon.json"))).toEqual({
            _tag: "Missing",
          });
        }),
      ),
    sandboxed,
  );
});
