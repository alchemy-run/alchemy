import type { TsqlModule } from "./internal.ts";

/**
 * Lazily load the `tedious` SQL Server driver (an optional peer dependency)
 * with a descriptive failure when it isn't installed.
 */
export const importTedious = (): Promise<TsqlModule> =>
  import("tedious")
    .then((mod) =>
      (mod as { default?: { Connection?: unknown } }).default?.Connection !== undefined
        ? (mod as unknown as { default: TsqlModule }).default
        : mod,
    )
    .catch((cause) => {
      throw new Error(
        "Failed to load the 'tedious' driver. Install the optional peer dependency 'tedious' to connect to SQL Server or Azure SQL.",
        { cause },
      );
    });
