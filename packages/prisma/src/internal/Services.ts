import { getServices } from "@distilled.cloud/prisma/unstable/management";
import * as Effect from "effect/Effect";
import { PrismaPaginationError } from "./Pagination.ts";

/** Every app (Prisma service) the credentials can see. */
export const listAllApps = Effect.gen(function* () {
  const apps: { readonly id: string }[] = [];
  let cursor: string | undefined;
  while (true) {
    const page = yield* getServices({ limit: 100, ...(cursor === undefined ? {} : { cursor }) });
    apps.push(...page.data);
    if (!page.pagination.hasMore) return apps;
    if (page.pagination.nextCursor === null) {
      return yield* new PrismaPaginationError({
        message: "Prisma listed more apps without a next cursor.",
      });
    }
    cursor = page.pagination.nextCursor;
  }
});
