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
import * as Redacted from "effect/Redacted";

export default Alchemy.Stack(
  "MyApp",
  { providers: Quadlet.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const data = yield* Quadlet.Volume("Data");
    const net = yield* Quadlet.Network("Backend");
    const password = yield* Quadlet.Secret("DbPassword", { value: Redacted.make("hunter2") });
    yield* Quadlet.Container("Postgres", {
      image: "docker.io/library/postgres:17",
      volumes: [{ source: data, target: "/var/lib/postgresql/data" }],
      networks: [net],
      secrets: [{ secret: password, type: "env", target: "POSTGRES_PASSWORD" }],
      restart: "always",
    });
  }),
);
```

| Resource            | File          | Generated unit      |
| ------------------- | ------------- | ------------------- |
| `Quadlet.Container` | `x.container` | `x.service`         |
| `Quadlet.Pod`       | `x.pod`       | `x-pod.service`     |
| `Quadlet.Network`   | `x.network`   | `x-network.service` |
| `Quadlet.Volume`    | `x.volume`    | `x-volume.service`  |
| `Quadlet.Image`     | `x.image`     | `x-image.service`   |
| `Quadlet.Build`     | `x.build`     | `x-build.service`   |
| `Quadlet.Kube`      | `x.kube`      | `x.service`         |
| `Quadlet.Artifact`  | `x.artifact`  | `x-artifact.service` |
| `Quadlet.Secret`    | none          | a Podman secret     |

`Quadlet.Build` builds a `context` and `dockerfile` on the host, as `Docker.Image` does: Alchemy copies the context (honoring `.dockerignore`) to `~/.local/share/alchemy/quadlet` (`/var/lib/alchemy/quadlet` for system units), and a changed file rebuilds the image. Pass the resource as a container's `image` and the container restarts on the rebuilt image. `Quadlet.Kube` stages its manifest the same way. Registry credentials go in `auth`: they are written to a `0600` `auth.json` and passed as `AuthFile=`, never to the unit file. `.artifact` files are experimental in Podman and need 5.7 or newer.

Typed props cover the common keys: `environment`, `secrets`, `ports`, `volumes`, `networks`, `pod`, `healthCheck`, `restart` and more. The `container`, `pod`, `unit` and `service` sections take any other Quadlet key, and a key set there replaces the typed one of the same name.

Never put a credential in `environment`: it is written to the unit file and shows in `systemctl show`. A `Quadlet.Secret` is stored by Podman and handed to the container at start, and a container that is given the whole secret restarts when its value is rotated.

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
