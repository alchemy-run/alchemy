import * as Cloudflare from "@alchemy.run/cloudflare";
import type { Api } from "./entrypoint-target-worker.ts";

/**
 * The plain Worker exporting the named `Api` and `Admin` entrypoints. Its own
 * module (no `pathe`, no `import.meta.dirname`) so the Effect caller's bundle
 * can import it.
 */
export const Target = () =>
  Cloudflare.Worker("EntrypointTarget", {
    main: new URL("./entrypoint-target-worker.ts", import.meta.url).pathname,
    env: {
      SELF: Cloudflare.WorkerEntrypoint<Api>({
        entrypoint: "Api",
        props: { tenant: "self" },
      }),
      SELF_DEFAULT: Cloudflare.WorkerEntrypoint(),
    },
  });
