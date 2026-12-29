import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const adapter = resolve(import.meta.dirname, "../src/Bun.ts");
const effect = import.meta.resolve("effect/Effect");
const layer = import.meta.resolve("effect/Layer");

// A `beforeAll` that outlives bun's hook timeout is interrupted before bun
// gives up on it, so its finalizers run before `afterAll`, the way a deploy
// must record what it created before the file's destroy runs.
test("a hook that outlives its timeout is interrupted before afterAll runs", () => {
  const root = mkdtempSync(join(tmpdir(), "alchemy-test-bun-deadline-"));
  try {
    writeFileSync(
      join(root, "deadline.test.ts"),
      `
      import * as Test from ${JSON.stringify(adapter)};
      import * as Effect from ${JSON.stringify(effect)};
      const { beforeAll, afterAll } = Test.make({ providers: [] as any });
      let interrupted = false;
      beforeAll(
        Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => { interrupted = true; }))),
        { timeout: 12_000 },
      );
      afterAll(Effect.sync(() => console.log("INTERRUPTED_BEFORE_AFTERALL=" + interrupted)));
    `,
    );
    const result = spawnSync(process.execPath, ["test", "deadline.test.ts"], {
      cwd: root,
      encoding: "utf8",
      timeout: 40_000,
    });
    expect(result.stdout + result.stderr).toContain("INTERRUPTED_BEFORE_AFTERALL=true");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45_000);

test("test and test.provider close their own scopes when each test finishes while beforeAll stays open", () => {
  const root = mkdtempSync(join(tmpdir(), "alchemy-test-bun-scope-"));
  try {
    writeFileSync(
      join(root, "scope.test.ts"),
      `
      import * as Test from ${JSON.stringify(adapter)};
      import * as Effect from ${JSON.stringify(effect)};
      import * as Layer from ${JSON.stringify(layer)};
      const events: Array<string> = [];
      const providers = Layer.effectDiscard(
        Effect.addFinalizer(() => Effect.sync(() => { events.push("providers"); })),
      );
      const { beforeAll, test } = Test.make({ providers });
      beforeAll(Effect.addFinalizer(() => Effect.sync(() => { events.push("beforeAll"); })));
      test("first", Effect.addFinalizer(() => Effect.sync(() => { events.push("test"); })));
      test.provider("provider", () => Effect.addFinalizer(() => Effect.sync(() => { events.push("provider"); })));
      test("observes prior test scopes closed", Effect.sync(() => {
        console.log("SCOPE_EVENTS=" + events.join(","));
      }));
    `,
    );
    const result = spawnSync(process.execPath, ["test", "scope.test.ts"], {
      cwd: root,
      encoding: "utf8",
      timeout: 40_000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout + result.stderr).toMatch(/^SCOPE_EVENTS=test,provider,providers$/m);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 45_000);
