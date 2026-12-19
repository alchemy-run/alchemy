import { createHash } from "node:crypto";
import * as Bunny from "@alchemy.run/bunny";
import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

export default Alchemy.Stack(
  "BunnyWebsiteNextjsExample",
  {
    providers: Bunny.providers(),
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    // Next.js runs in a container, so its image needs a registry bunny.net
    // can pull from. ttl.sh is an anonymous registry that keeps an image for
    // a day: enough to try the example. For a site you keep, push to a
    // repository of your own (`push: { repository: "ghcr.io/<you>/web" }`).
    const { stage } = yield* Alchemy.Stack;
    const namespace = createHash("sha256")
      .update(`bunny-website-nextjs:${stage}`)
      .digest("hex")
      .slice(0, 24);
    // Not yielded here: the site declares it with its container, so
    // `alchemy dev` creates nothing on bunny.net.
    const images = Bunny.Containers.Registry("Images", {
      type: "oci",
      hostName: "ttl.sh",
      userName: "alchemy",
      password: Redacted.make("anonymous"),
    });

    const site = yield* Bunny.Website.Nextjs("Nextjs", {
      push: { repository: `ttl.sh/alchemy-${namespace}/web` },
      registry: images,
      // Only hash the files that affect the build, so unchanged sources
      // skip the build (and the rollout) entirely.
      memo: {
        include: [
          "app/**",
          "public/**",
          "package.json",
          "next.config.mjs",
          "postcss.config.mjs",
          "tsconfig.json",
        ],
      },
      env: {
        GREETING: "Hello from Next.js on bunny.net!",
      },
    });

    return {
      url: site.url,
      applicationId: site.application?.applicationId,
    };
  }),
);
