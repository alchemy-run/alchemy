import * as Cloudflare from "@alchemy.run/cloudflare";
import { PdfPages } from "@alchemy.run/nanocode/Cloudflare";
import { expect } from "@alchemy.run/test";
import type * as Test from "@alchemy.run/test/Alchemy";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Schedule from "effect/Schedule";
import { report } from "./Pdf.ts";
import { serving } from "./serving.ts";

const post = (url: string, body: Uint8Array) =>
  HttpClient.execute(HttpClientRequest.post(url).pipe(HttpClientRequest.bodyUint8Array(body))).pipe(
    Effect.flatMap((response) =>
      Effect.map(response.json, (json) => ({ status: response.status, json })),
    ),
  );

/** Deploy PdfPages behind a public caller and convert the report with and without images, then junk. */
export const convertsReport = (stack: Test.ScratchStack, url: RegExp) =>
  Effect.gen(function* () {
    yield* stack.destroy();
    const deployed = yield* stack.deploy(
      Effect.gen(function* () {
        const converter = yield* PdfPages("PdfPages");
        const caller = yield* Cloudflare.Worker("PdfPagesCaller", {
          main: new URL("./PdfPagesCaller.ts", import.meta.url).pathname,
          env: { PDF: converter },
        });
        return { url: caller.url.as<string>() };
      }),
    );
    expect(deployed.url).toMatch(url);
    yield* serving(deployed.url);

    const [elapsed, converted] = yield* post(deployed.url + "/?images=1", report).pipe(
      Effect.repeat({
        until: ({ status }) => status === 200,
        schedule: Schedule.min([Schedule.exponential("500 millis"), Schedule.spaced("5 seconds")]),
        times: 10,
      }),
      Effect.timed,
    );
    yield* Effect.log(`PdfPages converted 2 pages with images in ${Duration.format(elapsed)}`);
    const { pageCount, pages } = converted.json as {
      pageCount: number;
      pages: { text: string; image?: string }[];
    };
    expect(pageCount).toBe(2);
    expect(pages[0]!.text).toContain("Revenue: 4,210,000 SEK");
    expect(pages[0]!.text).toContain("Margin: 31.5 percent");
    expect(pages[1]!.text).toContain("Invoice 2026-1187 is overdue");
    for (const { image } of pages) expect(image).toMatch(/^iVBORw0KGgo/);

    const textOnly = yield* post(deployed.url, report);
    expect(textOnly.json).toEqual({ pageCount: 2, pages: pages.map(({ text }) => ({ text })) });

    const broken = yield* post(deployed.url, new TextEncoder().encode("not a pdf"));
    expect(broken.status).toBe(400);
    expect(broken.json).toMatchObject({ error: expect.stringContaining("unreadable PDF") });

    // Opens and counts one page, which its page tree points to and the file doesn't have.
    const missingPage = yield* post(
      deployed.url,
      new TextEncoder().encode(
        "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count 1 /Kids [3 0 R] >>\nendobj\ntrailer\n<< /Root 1 0 R /Size 3 >>\n%%EOF\n",
      ),
    );
    expect(missingPage.status).toBe(400);
    expect(missingPage.json).toEqual({ error: "unreadable PDF: Failed to load text page" });

    const oversized = yield* post(
      deployed.url + "/?bytes=" + (10 * 1024 * 1024 + 1),
      new Uint8Array(),
    );
    expect(oversized.status).toBe(413);
    expect(oversized.json).toMatchObject({ error: expect.stringContaining("PDF is larger than") });

    yield* stack.destroy();
  });
