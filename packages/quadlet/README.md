# @alchemy.run/quadlet

Podman [Quadlet](https://docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html) units for [Alchemy](https://alchemy.run). Alchemy owns the `.container` file and observes the service systemd generates from it, so the container starts at boot, restarts under systemd's policy, and orders against other units.

```sh
npm install alchemy @alchemy.run/quadlet effect
```

```typescript
// alchemy.run.ts
import * as Alchemy from "alchemy";
import * as Quadlet from "@alchemy.run/quadlet";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "MyApp",
  { providers: Quadlet.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* Quadlet.Unit("Postgres", {
      name: "postgres",
      image: "docker.io/library/postgres:17",
      container: { Environment: ["POSTGRES_PASSWORD=secret"], PublishPort: "5432:5432" },
      service: { Restart: "always" },
    });
  }),
);
```

`foo.container` becomes `foo.service`. Boot enablement is the `[Install]` section the resource renders: Quadlet units are generated, so `systemctl enable` does not apply to them. Set `scope: "user"` for rootless units under `systemctl --user`.

Units are written to, and observed on, the machine that runs the deploy.
