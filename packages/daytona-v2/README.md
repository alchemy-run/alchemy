# @alchemy.run/daytona-v2

[Daytona v2](https://www.daytona.io) sandboxes, images, snapshots, volumes, secrets, projects, and the in-sandbox toolbox for [Alchemy](https://alchemy.run) — built on [`@distilled.cloud/daytona-v2`](https://github.com/alchemy-run/distilled).

Ships side-by-side alongside `@alchemy.run/daytona` (v0) so existing v0 stacks stay unaffected while new stacks can target Daytona's v2 project-scoped API (`https://api.daytona.com`).

## Install

```bash
pnpm add alchemy @alchemy.run/daytona-v2 effect
```

## Quick start

```typescript
import * as DaytonaV2 from "@alchemy.run/daytona-v2";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "DevEnv",
  { providers: DaytonaV2.providers() },
  Effect.gen(function* () {
    const base = yield* DaytonaV2.Image("Base", {
      image: "node:22-bookworm",
    });

    const cache = yield* DaytonaV2.Volume("Cache", {
      type: "disk",
      sizeGib: 20,
    });

    const box = yield* DaytonaV2.Sandbox("DevBox", {
      image: base,
      persistent: true,
      mounts: [{ volume: cache, path: "/cache" }],
    });

    return { sandboxId: box.sandboxId, name: box.name };
  }),
);
```

## Documentation

See the [Alchemy documentation](https://alchemy.run) and the generated [DaytonaV2 API reference](https://alchemy.run/providers/daytonav2/reference/sandbox).
