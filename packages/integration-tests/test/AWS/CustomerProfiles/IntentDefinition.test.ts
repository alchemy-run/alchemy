import * as AWS from "@alchemy.run/aws";
import { Domain, IntentDefinition } from "@alchemy.run/aws/CustomerProfiles";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as customerProfiles from "@distilled.cloud/aws/customer-profiles";
import * as Effect from "effect/Effect";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:customerprofiles", "live"];

// `type -> enabled`, in a stable order: the API returns the configurations in
// its own order.
const enabledByType = (intents: customerProfiles.IntentConfig[]) =>
  Object.fromEntries(
    intents.flatMap((config) =>
      Object.entries(config).flatMap(([type, value]) =>
        value === undefined ? [] : [[type, value.Enabled] as const],
      ),
    ),
  );

const getDefinition = (domainName: string, intentDomain = "DEFAULT") =>
  customerProfiles.getIntentDefinition({ DomainName: domainName, IntentDomain: intentDomain });

const definitionGone = (domainName: string) =>
  getDefinition(domainName).pipe(
    Effect.map(() => false),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(true)),
  );

const domainGone = (domainName: string) =>
  customerProfiles.getDomain({ DomainName: domainName }).pipe(
    Effect.map(() => false),
    Effect.catchTag("ResourceNotFoundException", () => Effect.succeed(true)),
  );

const tagsOf = (resourceArn: string) =>
  customerProfiles
    .listTagsForResource({ resourceArn })
    .pipe(Effect.map((response) => response.tags ?? {}));

test.provider(
  "create, replace the intent set, update tags, remove, destroy",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const program = (props: {
        intents: customerProfiles.IntentConfig[];
        tags?: Record<string, string>;
      }) =>
        Effect.gen(function* () {
          const domain = yield* Domain("Customers", { defaultExpirationDays: 30 });
          const intents = yield* IntentDefinition("Intents", {
            domainName: domain.domainName,
            ...props,
          });
          return { domain, intents };
        });

      // Create: one enabled type, one listed but turned off.
      const first = yield* stack.deploy(
        program({
          intents: [
            { PriceSensitivityConfig: { Enabled: true } },
            { LastSearchIntentConfig: { Enabled: false } },
          ],
          tags: { env: "test" },
        }),
      );
      const domainName = first.domain.domainName;
      expect(first.intents.domainName).toBe(domainName);
      expect(first.intents.intentDomain).toBe("DEFAULT");
      expect(first.intents.intentDefinitionArn).toBe(`${first.domain.domainArn}/intents/DEFAULT`);

      const created = yield* getDefinition(domainName);
      expect(enabledByType(created.Intents)).toEqual({
        PriceSensitivityConfig: true,
        LastSearchIntentConfig: false,
      });
      const createdTags = yield* tagsOf(first.intents.intentDefinitionArn);
      expect(createdTags.env).toBe("test");
      expect(Object.keys(createdTags).some((key) => key.startsWith("alchemy:"))).toBe(true);

      // The domain itself: settings and ownership tags.
      const liveDomain = yield* customerProfiles.getDomain({ DomainName: domainName });
      expect(liveDomain.DefaultExpirationDays).toBe(30);
      expect(Object.keys(liveDomain.Tags ?? {}).some((key) => key.startsWith("alchemy:"))).toBe(
        true,
      );

      // Unchanged props plan no update, even though the API reorders intents.
      const plan = yield* stack.plan(
        program({
          intents: [
            { PriceSensitivityConfig: { Enabled: true } },
            { LastSearchIntentConfig: { Enabled: false } },
          ],
          tags: { env: "test" },
        }),
      );
      expect(plan.resources.Intents?.action).toBe("noop");
      expect(plan.resources.Customers?.action).toBe("noop");

      // Update: the new list replaces the whole set, and tags change in place.
      const second = yield* stack.deploy(
        program({
          intents: [
            { WebSessionSummaryConfig: { Enabled: true } },
            { UpgradeUpsellPropensityConfig: { Enabled: true } },
          ],
          tags: { env: "prod", team: "growth" },
        }),
      );
      expect(second.intents.intentDefinitionArn).toBe(first.intents.intentDefinitionArn);
      const updated = yield* getDefinition(domainName);
      expect(enabledByType(updated.Intents)).toEqual({
        WebSessionSummaryConfig: true,
        UpgradeUpsellPropensityConfig: true,
      });
      expect(updated.CreatedAt.getTime()).toBe(created.CreatedAt.getTime());
      const updatedTags = yield* tagsOf(second.intents.intentDefinitionArn);
      expect(updatedTags.env).toBe("prod");
      expect(updatedTags.team).toBe("growth");

      // Removing the definition from the stack deletes it and keeps the domain.
      yield* stack.deploy(
        Effect.gen(function* () {
          const domain = yield* Domain("Customers", { defaultExpirationDays: 30 });
          return { domain };
        }),
      );
      expect(yield* definitionGone(domainName)).toBe(true);
      expect(yield* domainGone(domainName)).toBe(false);

      yield* stack.destroy();
      expect(yield* domainGone(domainName)).toBe(true);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "domain settings update in place and a rename replaces the domain",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const first = yield* stack.deploy(
        Effect.gen(function* () {
          const domain = yield* Domain("Customers", { tags: { env: "test" } });
          return { domain };
        }),
      );
      expect(first.domain.defaultExpirationDays).toBe(365);
      const created = yield* customerProfiles.getDomain({ DomainName: first.domain.domainName });
      expect(created.DefaultExpirationDays).toBe(365);
      expect(created.Tags?.env).toBe("test");

      const second = yield* stack.deploy(
        Effect.gen(function* () {
          const domain = yield* Domain("Customers", {
            defaultExpirationDays: 60,
            tags: { env: "prod" },
          });
          return { domain };
        }),
      );
      expect(second.domain.domainName).toBe(first.domain.domainName);
      const updated = yield* customerProfiles.getDomain({ DomainName: first.domain.domainName });
      expect(updated.DefaultExpirationDays).toBe(60);
      expect(updated.Tags?.env).toBe("prod");
      expect(updated.CreatedAt.getTime()).toBe(created.CreatedAt.getTime());

      // A domain can't be renamed: an explicit name replaces it.
      // Unique per stage, and within the 64 characters a domain name allows.
      const renamed = `cp-renamed-${stack.stage}`.slice(0, 64);
      const third = yield* stack.deploy(
        Effect.gen(function* () {
          const domain = yield* Domain("Customers", {
            domainName: renamed,
            defaultExpirationDays: 60,
          });
          return { domain };
        }),
      );
      expect(third.domain.domainName).toBe(renamed);
      expect(yield* domainGone(first.domain.domainName)).toBe(true);

      yield* stack.destroy();
      expect(yield* domainGone(renamed)).toBe(true);
    }),
  { tags, timeout: 120_000 },
);

test.provider(
  "a name the API rejects fails the deploy and leaves the stack destroyable",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const failure = yield* stack
        .deploy(
          Effect.gen(function* () {
            const domain = yield* Domain("Customers", { domainName: "x".repeat(65) });
            return { domain };
          }),
        )
        .pipe(Effect.flip);
      expect(String(failure)).toContain("domainName");

      yield* stack.destroy();
    }),
  { tags, timeout: 60_000 },
);
