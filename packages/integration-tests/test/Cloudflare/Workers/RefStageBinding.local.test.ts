import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Alchemy";
import { refStageBindings } from "./fixtures/ref-stage-bindings/suite.ts";

const { test } = Test.make({ providers: Cloudflare.providers(), dev: true });

test.provider(
  "local: a resource and its ref from another stage keep separate bindings",
  (scratch) => refStageBindings(scratch, { dev: true }),
  {
    tags: ["provider:cloudflare", "provider:cloudflare:worker", "local"],
    timeout: 180_000,
  },
);
