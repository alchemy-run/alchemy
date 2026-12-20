import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Alchemy";
import { convertsReport } from "./fixtures/PdfPagesScenario.ts";

const { test } = Test.make({ providers: Cloudflare.providers() });

test.provider(
  "PdfPages turns a two-page PDF into page text and page PNGs",
  (stack) => convertsReport(stack, /^https:\/\/.+\.workers\.dev$/),
  { tags: ["provider:nanocode", "provider:cloudflare", "live"], timeout: 180_000 },
);
