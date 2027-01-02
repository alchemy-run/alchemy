# @alchemy.run/daytona

[Daytona](https://www.daytona.io) for [Alchemy](https://alchemy.run): sandboxes, images, memory snapshots, volumes, secrets, registries, projects and organizations on Daytona's project-scoped API (`https://api.daytona.com`), built on [`@distilled.cloud/daytona`](https://github.com/alchemy-run/distilled). Create, drive and delete sandboxes from any Worker or Lambda, or run your own program in one.

```sh
pnpm add alchemy @alchemy.run/daytona effect
```

```typescript
import * as Daytona from "@alchemy.run/daytona";

// built at deploy
export const Base = Daytona.Image("Base", { image: "node:22-bookworm" });

// in a Worker, Lambda or container
const sandboxes = yield* Daytona.CreateSandbox(Base);
const sandbox = yield* sandboxes.getOrCreate(`dev-${user}`, { persistent: true });
const { stdout } = yield* sandbox.exec("node --version");
```

Docs: [alchemy.run/daytona](https://alchemy.run/daytona) · [Projects and API keys](https://alchemy.run/daytona/projects-and-keys) · [Images and sandboxes](https://alchemy.run/daytona/sandboxes) · [Toolbox](https://alchemy.run/daytona/toolbox). Reference: [alchemy.run/providers](https://alchemy.run/providers).
