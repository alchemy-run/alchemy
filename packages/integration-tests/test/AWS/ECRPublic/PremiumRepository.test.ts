import * as AWS from "@alchemy.run/aws";
import { PremiumRepository, PublicRepository } from "@alchemy.run/aws/ECRPublic";
import { expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ecrpublic from "@distilled.cloud/aws/ecr-public";
import { Region } from "@distilled.cloud/aws/Region";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: AWS.providers() });

const tags = ["provider:aws", "provider:aws:ecrpublic", "live"];

// ECR Public is a global registry hosted only in us-east-1; every out-of-band
// verification call must target that region regardless of the stack region.
const pin = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provideService(Region, Effect.succeed("us-east-1")));

const findPremiumRepository = (repositoryName: string) =>
  pin(ecrpublic.describePremiumRepositories({ repositoryNames: [repositoryName] })).pipe(
    Effect.map((r) => r.repositories[0]),
    Effect.catchTag("RepositoryNotFoundException", () => Effect.succeed(undefined)),
  );

class PremiumRepositoryStillExists extends Data.TaggedError("PremiumRepositoryStillExists")<{
  readonly repositoryName: string;
}> {}

const assertPremiumRepositoryDeleted = (repositoryName: string) =>
  findPremiumRepository(repositoryName).pipe(
    Effect.flatMap((repo) =>
      repo === undefined
        ? Effect.void
        : Effect.fail(new PremiumRepositoryStillExists({ repositoryName })),
    ),
    Effect.retry({
      while: (e) => e._tag === "PremiumRepositoryStillExists",
      schedule: Schedule.max([Schedule.spaced("2 seconds"), Schedule.recurs(15)]),
    }),
  );

const readTags = (resourceArn: string) =>
  pin(ecrpublic.listTagsForResource({ resourceArn })).pipe(
    Effect.map((r) => Object.fromEntries((r.tags ?? []).map((t) => [t.Key, t.Value]))),
  );

// A well-formed AWS Marketplace product ID that belongs to no product.
const UNLISTED_PRODUCT = "prod-alchemytest00";

// Premium repositories need a verified registry with an approved custom alias
// and a real AWS Marketplace product to link to. Point
// AWS_TEST_ECR_PUBLIC_PREMIUM_PRODUCT at such a product's ID, in an account
// whose registry is enabled for premium, to run the lifecycle. The repository
// stays a draft, so nothing is listed.
const premiumProduct = process.env.AWS_TEST_ECR_PUBLIC_PREMIUM_PRODUCT;

test.provider(
  "the premium read APIs answer for an account that sells and buys nothing",
  () =>
    Effect.gen(function* () {
      // Publisher side: listing works whether or not the registry sells anything.
      yield* pin(ecrpublic.describePremiumRepositories.items({}).pipe(Stream.runCollect));
      const reports = yield* pin(ecrpublic.listPublisherReports({}));
      expect(Array.isArray(reports.reports)).toBe(true);
      const missingReport = yield* pin(
        ecrpublic.getDownloadUrlForPublisherReport({ reportId: "alchemymissingreport" }),
      ).pipe(Effect.flip);
      expect(missingReport._tag).toBe("PublisherReportNotFoundException");

      // Customer side: no purchase, no entitlement.
      yield* pin(ecrpublic.describeEntitledRepositories.items({}).pipe(Stream.runCollect));
      const images = yield* pin(
        ecrpublic.describeEntitledImages({ registryAlias: "docker", repositoryName: "library" }),
      ).pipe(Effect.flip);
      expect(images._tag).toBe("EntitlementNotFoundException");
      const imageTags = yield* pin(
        ecrpublic.describeEntitledImageTags({ registryAlias: "docker", repositoryName: "library" }),
      ).pipe(Effect.flip);
      expect(imageTags._tag).toBe("EntitlementNotFoundException");
    }),
  { tags, timeout: 60_000 },
);

// The registry of the testing account is unverified, so creation is refused:
// "Registry '…' is not enabled for premium operations. Request a custom
// registry alias and verified status, then retry."
test.provider.skipIf(!!premiumProduct)(
  "creating a premium repository in an unverified registry fails with ValidationException",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const failure = yield* stack
        .deploy(
          Effect.gen(function* () {
            return yield* PremiumRepository("ProbePremiumRepo", {
              marketplaceProducts: [UNLISTED_PRODUCT],
            });
          }),
        )
        .pipe(Effect.flip);
      expect(failure._tag).toBe("ValidationException");
      expect(failure.message).toContain("not enabled for premium operations");

      yield* stack.destroy();
    }),
  { tags, timeout: 120_000 },
);

test.provider.skipIf(!premiumProduct)(
  "create, update in place, delete premium repository",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const policyText = (sid: string) =>
        JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Sid: sid,
              Effect: "Allow",
              Principal: { AWS: "*" },
              Action: ["ecr-public:DescribeImages"],
            },
          ],
        });

      const initial = Effect.gen(function* () {
        const free = yield* PublicRepository("PremiumCompanionRepo", {});
        const premium = yield* PremiumRepository("TestPremiumRepo", {
          marketplaceProducts: [premiumProduct!],
          catalogData: {
            description: "initial description",
            architectures: ["x86-64"],
            operatingSystems: ["Linux"],
          },
          policyText: policyText("Initial"),
          tags: { Environment: "test" },
        });
        return { free, premium };
      });

      const { premium: repo } = yield* stack.deploy(initial);
      expect(repo.repositoryArn).toContain(":repository/");
      expect(repo.state).toBe("DRAFT");

      const created = yield* findPremiumRepository(repo.repositoryName);
      expect(created?.repositoryArn).toBe(repo.repositoryArn);
      expect(created?.marketplaceProducts).toEqual([premiumProduct!]);
      expect(created?.state).toBe("DRAFT");
      expect(created?.associatedRepositories ?? []).toEqual([]);

      const catalog = yield* pin(
        ecrpublic.getPremiumRepositoryCatalogData({ repositoryName: repo.repositoryName }),
      );
      expect(catalog.catalogData?.description).toBe("initial description");
      const policy = yield* pin(
        ecrpublic.getPremiumRepositoryPolicy({ repositoryName: repo.repositoryName }),
      );
      expect(policy.policyText).toContain("Initial");
      const createdTags = yield* readTags(repo.repositoryArn);
      expect(createdTags.Environment).toBe("test");
      expect(createdTags["alchemy::id"]).toBe("TestPremiumRepo");

      // An unchanged redeploy plans nothing.
      const plan = yield* stack.plan(initial);
      expect(plan.resources.TestPremiumRepo?.action).toBe("noop");

      // Update catalog data and tags, drop the policy, associate the free repository.
      const { free, premium: updated } = yield* stack.deploy(
        Effect.gen(function* () {
          const free = yield* PublicRepository("PremiumCompanionRepo", {});
          const premium = yield* PremiumRepository("TestPremiumRepo", {
            marketplaceProducts: [premiumProduct!],
            catalogData: {
              description: "updated description",
              architectures: ["x86-64", "ARM 64"],
              operatingSystems: ["Linux"],
            },
            associatedRepositoryName: free.repositoryName,
            tags: { Environment: "test", Extra: "yes" },
          });
          return { free, premium };
        }),
      );
      expect(updated.repositoryArn).toBe(repo.repositoryArn);

      const after = yield* findPremiumRepository(repo.repositoryName);
      expect(after?.associatedRepositories).toEqual([
        { repositoryName: free.repositoryName, repositoryType: "FREE" },
      ]);
      expect(after?.state).toBe("DRAFT");
      const catalog2 = yield* pin(
        ecrpublic.getPremiumRepositoryCatalogData({ repositoryName: repo.repositoryName }),
      );
      expect(catalog2.catalogData?.description).toBe("updated description");
      const noPolicy = yield* pin(
        ecrpublic.getPremiumRepositoryPolicy({ repositoryName: repo.repositoryName }),
      ).pipe(Effect.flip);
      expect(noPolicy._tag).toBe("RepositoryPolicyNotFoundException");
      expect((yield* readTags(repo.repositoryArn)).Extra).toBe("yes");

      yield* stack.destroy();
      yield* assertPremiumRepositoryDeleted(repo.repositoryName);
    }),
  { tags, timeout: 180_000 },
);
