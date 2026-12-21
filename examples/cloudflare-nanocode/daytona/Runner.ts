import * as CF from "@alchemy.run/cloudflare";
import * as Daytona from "@alchemy.run/daytona";
import { PythonCommand } from "@alchemy.run/nanocode/Cloudflare/PythonCommand";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { resources } from "./resources.ts";

export default class Runner extends CF.Worker<Runner>()(
  "Runner",
  {
    main: import.meta.url,
    workersDev: { enabled: false, previewsEnabled: false },
    compatibility: { date: "2026-10-01", flags: ["nodejs_compat"] },
  },
  Effect.gen(function* () {
    const { image, volume } = yield* resources;
    const boxes = yield* Daytona.CreateSandbox(image, { prefix: "nanocode-python-" });
    const mount = yield* Daytona.MountVolume(volume, { path: "/workspace" });
    return {
      fetch: PythonCommand((session, network) =>
        Effect.acquireRelease(
          boxes.create({
            mounts: [{ ...mount, subpath: session + "/" }],
            cpu: 1,
            memoryMib: 4096,
            networkPolicy: { blockAll: !network },
            lifecyclePolicy: { timeout: "2 minutes", onTimeout: "delete" },
          }),
          (job) => boxes.delete(job.sandboxId).pipe(Effect.orDie),
        ),
      ),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Daytona.CreateSandboxHttp, Daytona.MountVolumeLive))),
) {}
