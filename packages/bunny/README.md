# @alchemy.run/bunny

[bunny.net](https://bunny.net) for [Alchemy](https://alchemy.run). Declare storage zones, pull zones, DNS, databases, Shield and Stream, run Effect programs on Edge Scripts and Magic Containers, and deploy framework websites to bunny's CDN, all in one TypeScript program.

```sh
npm install alchemy @alchemy.run/bunny effect
```

An Edge Script that stores and serves files in a storage zone:

```typescript
// src/Api.ts
import * as Bunny from "@alchemy.run/bunny";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Stream from "effect/Stream";

export const Files = Bunny.Storage.StorageZone("Files", {});

// The script is served through a pull zone: nothing it answers is cached.
const headers = { "cache-control": "no-store" };

export default class Api extends Bunny.Scripting.EdgeScript<Api>()(
  "Api",
  { main: import.meta.url },
  Effect.gen(function* () {
    // Construction: binds the zone's password into the script as a secret.
    const zone = yield* Files;
    const files = yield* Bunny.Storage.ReadWriteZone(zone);

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const { pathname } = new URL(request.url, "http://script");
        if (!pathname.startsWith("/files/") || pathname.endsWith("/")) {
          return HttpServerResponse.text("PUT or GET /files/<name>", { headers });
        }
        const path = pathname.slice("/files/".length);

        if (request.method === "PUT") {
          const body = yield* request.text;
          yield* files.uploadFile(path, body);
          return yield* HttpServerResponse.json(
            { path, bytes: body.length },
            { status: 201, headers },
          );
        }

        return yield* files.downloadFile(path).pipe(
          Effect.flatMap((file) => Stream.mkString(Stream.decodeText(file.body))),
          Effect.map((text) => HttpServerResponse.text(text, { headers })),
          Effect.catchTag("ObjectNotFound", () =>
            Effect.succeed(HttpServerResponse.text("not found", { status: 404, headers })),
          ),
        );
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Bunny.Storage.ReadWriteZoneHttp)),
) {}
```

```typescript
// alchemy.run.ts
import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import Api from "./src/Api.ts";

export default Alchemy.Stack(
  "MyApp",
  { providers: Bunny.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    const api = yield* Api;
    return { url: api.url };
  }),
);
```

Set `BUNNYNET_API_KEY` to your account API key, or store it with `alchemy profile edit`. `alchemy deploy` creates the storage zone, publishes the script, and binds the zone's password into it as a secret.

## Learn more

- [bunny.net on alchemy.run](https://alchemy.run/bunny)
- [Setup](https://alchemy.run/bunny/setup)
- [Tutorial](https://alchemy.run/bunny/tutorial/part-1)
- [API reference](https://alchemy.run/providers)
