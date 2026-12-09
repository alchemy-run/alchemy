# @alchemy.run/quadlet

Podman [Quadlet](https://docs.podman.io/en/latest/markdown/podman-systemd.unit.5.html) files for [Alchemy](https://alchemy.run). Alchemy owns the `.container`, `.pod`, `.network` and `.volume` files and observes the services systemd generates from them, so containers start at boot, restart under systemd's policy, and order against other units.

```sh
npm install alchemy @alchemy.run/quadlet effect
```

```typescript
// alchemy.run.ts
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as Quadlet from "@alchemy.run/quadlet";
import * as Effect from "effect/Effect";

export default Alchemy.Stack(
  "MyApp",
  { providers: Quadlet.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const data = yield* Quadlet.Volume("Data", { name: "pg-data" });
    const net = yield* Quadlet.Network("Backend", { name: "backend" });
    yield* Quadlet.Container("Postgres", {
      name: "postgres",
      image: "docker.io/library/postgres:17",
      container: {
        Environment: ["POSTGRES_PASSWORD=secret"],
        Volume: [Output.interpolate`${data.ref}:/var/lib/postgresql/data`],
        Network: net.ref,
      },
      service: { Restart: "always" },
    });
  }),
);
```

| Resource           | File         | Generated unit            |
| ------------------ | ------------ | ------------------------- |
| `Quadlet.Container` | `x.container` | `x.service`               |
| `Quadlet.Pod`       | `x.pod`       | `x-pod.service`           |
| `Quadlet.Network`   | `x.network`   | `x-network.service`       |
| `Quadlet.Volume`    | `x.volume`    | `x-volume.service`        |

`name` is optional: leave it out and Alchemy generates one from the stack, stage and logical id (lowercase, at most 63 characters), which stays stable across redeploys. Set it when something outside the stack refers to the file by name.

`Quadlet.Container.lookup({ name })` (and the same on `Pod`, `Network` and `Volume`) references a file the stack does not manage, read-only.

`ServiceName=` renames a unit. Boot enablement is the `[Install]` section the resource renders: Quadlet units are generated, so `systemctl enable` does not apply to them. Another file refers to a resource by its `ref` (`x.volume`), which also orders the units.

## Remote hosts

Every resource takes a `host`. Leave it out for the machine that runs the deploy, or name a machine reached with the system `ssh`:

```typescript
yield* Quadlet.Container("Web", {
  name: "web",
  image: "docker.io/library/nginx:1",
  host: "ssh://deploy@example.com",
});
```

`host` is connection metadata only. Authentication comes from your SSH agent and `~/.ssh/config`; there is no key or password prop. Use the object form to pin the host key or point at an `ssh_config`:

```typescript
host: {
  address: "example.com",
  user: "deploy",
  port: 2222,
  knownHosts: "[example.com]:2222 ssh-ed25519 AAAA...",
  configFile: "./ssh_config",
}
```

Without `knownHosts`, `ssh` uses your own `known_hosts` and trusts a new host on first use. Changing the host, `name`, `scope` or `directory` replaces the resource.

### Rootless units

`scope: "user"` runs `systemctl --user` for the login user. A user manager stops when the user's last session ends, which for a deploy is the SSH connection, and does not start at boot. Deploying a `user` unit to a remote host therefore fails unless the user lingers. Set `linger: true` to have Alchemy run `loginctl enable-linger` (it is not undone on destroy, since other units share it), or enable it yourself.

## Changing a network or a volume

Quadlet creates volumes and networks with `--ignore`, so a changed file cannot alter the object that exists. A changed `Quadlet.Network` is replaced. A changed `Quadlet.Volume` fails the plan with `QuadletVolumeChangeError`, because replacing it would delete its data: rename it, or set `VolumeName=`, to get a new one. Destroying a volume removes it and its data.

## Requirements

Podman with its Quadlet generator, and systemd, on the target host. A container on a custom bridge network also needs the `veth` kernel module loaded.
