import * as zeroTrust from "@distilled.cloud/cloudflare/zero-trust";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";
import { CloudflareEnvironment } from "../CloudflareEnvironment.ts";
import type { Providers } from "../Providers.ts";

export class CustomPageUnexpectedResponse extends Data.TaggedError("CustomPageUnexpectedResponse")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

export type CustomPageType = "login" | "identity_denied" | "forbidden" | "interstitial";

export type CustomPageProps = {
  /**
   * Display name for the custom page. Used as a stable identifier so the
   * provider can locate the page during adoption / state recovery. If
   * omitted, a unique name is generated from the stack/stage/logical id.
   *
   * @default ${app}-${stage}-${id}
   */
  name?: string;
  /**
   * The Access page this template replaces:
   * - `login` — the sign-in page. Must contain exactly one
   *   `<cf-access-authbox></cf-access-authbox>`.
   * - `identity_denied` — shown when a signed-in user fails an identity rule.
   * - `forbidden` — shown when a request fails a non-identity rule (e.g. a
   *   service-auth policy).
   * - `interstitial` — approves or denies a command-line login. Must contain
   *   exactly one `<cf-access-cli-approval></cf-access-cli-approval>`.
   *
   * Changing the type replaces the page.
   */
  type: CustomPageType;
  /**
   * The HTML served for the page. With `contractVersion` set, it is a Liquid
   * template. Each type gets its own variables: `app_name`, `app_domain`,
   * `org`, `idps` and `message` (login); `app`, `ray_id`, `user` and
   * `policy_evaluation` (denial pages); `app`, `requesting_tool` and `user`
   * (interstitial). Output is HTML-escaped, missing variables render empty,
   * and JavaScript is not allowed.
   */
  customHtml: string;
  /**
   * Version of the Liquid template contract `customHtml` is written against,
   * as reported by Cloudflare's template validator
   * (`cf zero-trust access custom-pages validate`). Set it (>= 1) to render
   * `customHtml` as a sanitized Liquid template; omit it to serve a legacy
   * page verbatim.
   */
  contractVersion?: number;
};

export type CustomPage = Resource<
  "Cloudflare.Access.CustomPage",
  CustomPageProps,
  {
    /** UUID of the custom page assigned by Cloudflare. */
    customPageId: string;
    /** Cloudflare account that owns the custom page. */
    accountId: string;
    /** Display name reported by Cloudflare. */
    name: string;
    /** The Access event type the page is shown for. */
    type: CustomPageType;
    /** Liquid template contract version, or `undefined` for a legacy page. */
    contractVersion: number | undefined;
  },
  never,
  Providers,
  CustomPageLookup
>;

/**
 * Props for {@link CustomPage.lookup}: find an Access custom page this stack
 * doesn't manage, by its id or its name.
 */
export type CustomPageLookup =
  | {
      /**
       * The UUID of the existing custom page.
       */
      customPageId: string;
    }
  | {
      /**
       * The name of the existing custom page. Names are not unique; the
       * first page with this exact name is used.
       */
      name: string;
    };

/**
 * A Cloudflare Zero Trust Access custom page. Replaces the built-in Access
 * login, block (`identity_denied` / `forbidden`) and command-line approval
 * (`interstitial`) pages with custom HTML or a Liquid template. Assign it to
 * an application with `Cloudflare.Access.Application`'s `customPages`.
 *
 * ### Creating a Custom Page
 * **Example:** Custom forbidden page
 * ```typescript
 * const page = yield* Cloudflare.Access.CustomPage("Forbidden", {
 *   type: "forbidden",
 *   customHtml: "<html><body><h1>Access denied</h1></body></html>",
 * });
 * ```
 *
 * **Example:** Custom identity-denied page with an explicit name
 * ```typescript
 * const page = yield* Cloudflare.Access.CustomPage("Denied", {
 *   name: "corp-identity-denied",
 *   type: "identity_denied",
 *   customHtml: "<html><body><h1>Who are you?</h1></body></html>",
 * });
 * ```
 *
 * ### Liquid templates
 * **Example:** Branded login page
 * ```typescript
 * const login = yield* Cloudflare.Access.CustomPage("Login", {
 *   type: "login",
 *   contractVersion: 2,
 *   customHtml: `<html><body>
 *     <h1>Sign in to {{ app_name }}</h1>
 *     {% if message.text.size > 0 %}<p role="status">{{ message.text }}</p>{% endif %}
 *     <cf-access-authbox></cf-access-authbox>
 *   </body></html>`,
 * });
 * ```
 *
 * **Example:** Denial page that explains which checks failed
 * ```typescript
 * const denied = yield* Cloudflare.Access.CustomPage("Denied", {
 *   type: "identity_denied",
 *   contractVersion: 2,
 *   customHtml: `<html><body>
 *     <h1>You can't open {{ app.name }}</h1>
 *     {% if user.email %}<p>Signed in as {{ user.email }}.</p>{% endif %}
 *     {% if ray_id %}<p>Ray ID: {{ ray_id }}</p>{% endif %}
 *   </body></html>`,
 * });
 * ```
 *
 * ### Assigning to an Application
 * **Example:** Per-application login and denial pages
 * ```typescript
 * const app = yield* Cloudflare.Access.Application("Grafana", {
 *   type: "self_hosted",
 *   domain: "grafana.example.com",
 *   customPages: [login.customPageId, denied.customPageId],
 * });
 * ```
 *
 * ### Updating the HTML
 * **Example:** HTML and name converge in place
 * ```typescript
 * const page = yield* Cloudflare.Access.CustomPage("Forbidden", {
 *   type: "forbidden",
 *   customHtml: "<html><body><h1>Still denied</h1></body></html>",
 * });
 * ```
 *
 * ### Looking up an existing page
 * `CustomPage.lookup` references a page Alchemy doesn't manage (created in
 * the dashboard or by another stack), found by `customPageId` or `name`. It
 * is read during plan/deploy and never created, updated or deleted.
 *
 * **Example:** Show an existing page on the organization
 * ```typescript
 * const forbidden = Cloudflare.Access.CustomPage.lookup({ name: "Forbidden" });
 * yield* Cloudflare.Access.Organization("Org", {
 *   customPages: { forbidden: forbidden.customPageId },
 * });
 * ```
 *
 * @resource
 * @product Access
 * @category Cloudflare One (Zero Trust)
 */
export const CustomPage = Resource<CustomPage>("Cloudflare.Access.CustomPage");

export const isCustomPage = (value: unknown): value is CustomPage =>
  Predicate.hasProperty(value, "Type") && value.Type === "Cloudflare.Access.CustomPage";

export const CustomPageProvider = () =>
  Provider.succeed(CustomPage, {
    stables: ["customPageId", "accountId", "type"],
    // Account-scoped collection (pattern b). The list response items already
    // carry every Attribute field (uid/name/type) — read's Attributes don't
    // include customHtml — so no per-item get is needed to match the read shape.
    list: Effect.fn(function* () {
      const { accountId } = yield* yield* CloudflareEnvironment;
      return yield* zeroTrust.listAccessCustomPages.pages({ accountId }).pipe(
        Stream.runCollect,
        Effect.map((chunk) =>
          Array.from(chunk).flatMap((page) =>
            (page.result ?? [])
              .filter((p): p is typeof p & { uid: string } => p.uid != null)
              .map((p) => toAttrs(p, accountId)),
          ),
        ),
      );
    }),
    diff: Effect.fn(function* ({ news, output }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      if (!isResolved(news)) return undefined;
      if ((output?.accountId ?? accountId) !== accountId) {
        return { action: "replace" } as const;
      }
      // The page type cannot change in place.
      if (output && news.type !== output.type) {
        return { action: "replace" } as const;
      }
      // name/customHtml converge via PUT.
    }),
    lookup: Effect.fn(function* (props) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const customPageId =
        "customPageId" in props
          ? props.customPageId
          : (yield* findPageByName(accountId, props.name))?.uid;
      if (!customPageId) return undefined;
      const page = yield* zeroTrust
        .getAccessCustomPage({ accountId, customPageId })
        .pipe(Effect.catchTag("AccessCustomPageNotFound", () => Effect.undefined));
      return page?.uid ? toAttrs(page, accountId) : undefined;
    }),
    read: Effect.fn(function* ({ id, output, olds }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const acct = output?.accountId ?? accountId;
      if (output?.customPageId) {
        const direct = yield* zeroTrust
          .getAccessCustomPage({
            accountId: acct,
            customPageId: output.customPageId,
          })
          .pipe(Effect.catchTag("AccessCustomPageNotFound", () => Effect.undefined));
        if (direct && direct.uid) {
          return toAttrs(direct, acct);
        }
      }
      const name = yield* createPageName(id, olds?.name ?? output?.name);
      const existing = yield* findPageByName(acct, name);
      if (!existing || !existing.uid) return undefined;
      const full = yield* zeroTrust
        .getAccessCustomPage({ accountId: acct, customPageId: existing.uid })
        .pipe(Effect.catchTag("AccessCustomPageNotFound", () => Effect.undefined));
      if (!full || !full.uid) return undefined;
      return toAttrs(full, acct);
    }),
    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { accountId } = yield* yield* CloudflareEnvironment;
      const acct = output?.accountId ?? accountId;
      const name = yield* createPageName(id, news.name);

      // Observe — prefer the cached id, fall back to a name lookup so we
      // recover from out-of-band deletes and state-persistence failures.
      let observed: ObservedPage | undefined;
      if (output?.customPageId) {
        observed = yield* zeroTrust
          .getAccessCustomPage({
            accountId: acct,
            customPageId: output.customPageId,
          })
          .pipe(Effect.catchTag("AccessCustomPageNotFound", () => Effect.undefined));
      }
      if (!observed || !observed.uid) {
        const byName = yield* findPageByName(acct, name);
        if (byName?.uid) {
          observed = yield* zeroTrust
            .getAccessCustomPage({ accountId: acct, customPageId: byName.uid })
            .pipe(Effect.catchTag("AccessCustomPageNotFound", () => Effect.undefined));
        }
      }

      // Ensure — create the page when missing. Tolerate a same-named create
      // race by re-observing.
      if (!observed || !observed.uid) {
        const created = yield* zeroTrust
          .createAccessCustomPage({
            accountId: acct,
            name,
            type: news.type,
            customHtml: news.customHtml,
            contractVersion: news.contractVersion,
          })
          .pipe(
            Effect.catch((err) =>
              Effect.gen(function* () {
                const existing = yield* findPageByName(acct, name);
                if (existing && existing.uid) return existing;
                return yield* err;
              }),
            ),
          );
        if (!created.uid) {
          return yield* new CustomPageUnexpectedResponse({
            message: "CustomPage: created page missing uid",
          });
        }
        return toAttrs({ ...created, type: news.type }, acct);
      }

      // Sync — converge name/html via PUT only on a real delta. The GET
      // returns the full customHtml so the comparison is observed-vs-desired.
      if (
        observed.name !== name ||
        observed.type !== news.type ||
        observed.customHtml !== news.customHtml ||
        (observed.contractVersion ?? 0) !== (news.contractVersion ?? 0)
      ) {
        const updated = yield* zeroTrust.updateAccessCustomPage({
          accountId: acct,
          customPageId: observed.uid,
          name,
          type: news.type,
          customHtml: news.customHtml,
          contractVersion: news.contractVersion,
        });
        observed = {
          uid: updated.uid ?? observed.uid,
          name: updated.name ?? name,
          type: updated.type ?? news.type,
          contractVersion: updated.contractVersion ?? news.contractVersion,
        };
      }

      return toAttrs(observed, acct);
    }),
    delete: Effect.fn(function* ({ output }) {
      yield* zeroTrust
        .deleteAccessCustomPage({
          accountId: output.accountId,
          customPageId: output.customPageId,
        })
        .pipe(Effect.catchTag("AccessCustomPageNotFound", () => Effect.void));
    }),
  });

const createPageName = (id: string, name: string | undefined) =>
  Effect.gen(function* () {
    if (name) return name;
    return yield* createPhysicalName({ id });
  });

const findPageByName = (acct: string, name: string) =>
  zeroTrust.listAccessCustomPages.items({ accountId: acct }).pipe(
    Stream.filter((p) => p.name === name),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined),
  );

const toAttrs = (observed: ObservedPage, accountId: string) => ({
  customPageId: observed.uid!,
  accountId,
  name: observed.name ?? "",
  type: (observed.type ?? "forbidden") as CustomPageType,
  contractVersion: observed.contractVersion ?? undefined,
});

type ObservedPage = {
  uid?: string | null;
  name?: string | null;
  type?: string | null;
  customHtml?: string | null;
  contractVersion?: number | null;
};
