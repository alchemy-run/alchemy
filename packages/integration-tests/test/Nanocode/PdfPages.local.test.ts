import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Alchemy";
import { convertsReport } from "./fixtures/PdfPagesScenario.ts";

const { test } = Test.make({ providers: Cloudflare.providers(), dev: true });

test.provider(
  "PdfPages turns a two-page PDF into page text and page PNGs",
  (stack) => convertsReport(stack, /^http:\/\/localhost:\d+$/),
  { tags: ["provider:nanocode", "provider:cloudflare", "local"], timeout: 180_000 },
);
