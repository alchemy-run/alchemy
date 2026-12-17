# @alchemy.run/nanocode

Run [Nanocode 1.0](https://nanocode.xyz/) in an Alchemy process. The npm package includes
the [pinned SDK and WebAssembly runtime](https://github.com/nanocodexyz/nanocode-ts/releases/tag/build-a4c8bfd)
and its licenses. Consumers install the SDK from the package itself.

```sh
pnpm add @alchemy.run/nanocode @alchemy.run/ai alchemy effect
```

```ts
import { HarnessLive } from "@alchemy.run/nanocode";
import { SqliteStorage } from "@alchemy.run/nanocode/Bun";
import * as Layer from "effect/Layer";

export const Live = HarnessLive.pipe(Layer.provide(SqliteStorage("./agents.sqlite")));
```

Provide this layer alongside your process's default model and tools. Use
`@alchemy.run/nanocode/Node` for Node SQLite or `DurableObjectStorage()` from
`@alchemy.run/nanocode/Cloudflare` inside a Cloudflare Durable Object.
Use a single writer per database. The Node adapter needs `node:sqlite`.
Use Node 22.13+ or enable `--experimental-sqlite` on Node 22.5 through 22.12.

See the [guide](https://alchemy.run/ai/nanocode) for model dispatch, session
recovery and native SDK access through `open`, or deploy the
[Workers AI example](https://github.com/alchemy-run/alchemy/tree/main/examples/cloudflare-nanocode).

For a native HTTP and WebSocket API, [deploy the split Workers](https://github.com/alchemy-run/alchemy/blob/main/packages/nanocode/SPLIT.md).
The runner executes WebAssembly and owns model credentials. A private Worker stores
the sessions in SQLite Durable Objects.
