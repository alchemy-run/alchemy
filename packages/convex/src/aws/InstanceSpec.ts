import * as ec2 from "@distilled.cloud/aws/ec2";
import * as ssm from "@distilled.cloud/aws/ssm";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { reveal } from "alchemy/Util/Redaction";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { instanceBackendSize } from "../internal/selfhosted.ts";
import type { Providers } from "./Providers.ts";

export class UnknownInstanceType extends Data.TaggedError("UnknownInstanceType")<{
  readonly message: string;
}> {}

/** An AMI the backend's instance couldn't start from. */
export class UnusableImage extends Data.TaggedError("UnusableImage")<{
  readonly message: string;
}> {}

export type InstanceArchitecture = "arm64" | "x86_64";

export interface InstanceSpecProps {
  /** The EC2 instance type, such as `t4g.medium`. */
  instanceType: string;
  /** The subnet the instance goes in, whose zone has to offer the type. */
  subnetId: string;
  /**
   * The AMI to run.
   * @default the ECS-optimized Amazon Linux 2023 AMI current at the first deploy
   */
  imageId?: string;
  /** CPU units for the backend. Defaults to all of the instance's. */
  cpu?: number;
  /** Memory for the backend in MiB. Defaults to what the instance has to spare. */
  memory?: number;
}

export interface InstanceSpecAttributes {
  /** The AMI the instance runs. */
  imageId: string;
  /** The processor architecture of the instance type. */
  architecture: InstanceArchitecture;
  /** CPU units the backend gets. */
  cpu: number;
  /** Memory the backend gets, in MiB. */
  memory: number;
}

export type InstanceSpec = Resource<
  "Convex.InstanceSpec",
  InstanceSpecProps,
  InstanceSpecAttributes,
  never,
  Providers
>;

/**
 * What a `Convex.Backend` on EC2 runs on: the AMI, and how much of the instance
 * the backend gets. It creates nothing in AWS.
 *
 * It keeps the AMI it found on the first deploy. AWS publishes a new one every
 * few weeks, and a new AMI means a new instance, so looking it up each time
 * would replace the backend's instance on an unrelated deploy.
 *
 * A replacement deletes the old instance first, so a setting no instance can
 * start with has to fail the plan, while the backend still runs.
 *
 * @internal
 *
 * @resource
 * @product InstanceSpec
 */
export const InstanceSpec = Resource<InstanceSpec>("Convex.InstanceSpec");

/** Fails for a type the subnet's zone doesn't have, before anything needs it. */
const describeType = Effect.fn(function* (instanceType: string, subnetId: string) {
  const { Subnets } = yield* ec2.describeSubnets({ SubnetIds: [subnetId] });
  const zone = Subnets![0]!.AvailabilityZone!;
  const unknown = new UnknownInstanceType({
    message: `${zone}, the backend's availability zone, has no Linux instance type ${instanceType}.`,
  });
  // EC2 filters each page after cutting it, so a match can follow empty pages.
  const offering = yield* ec2.describeInstanceTypeOfferings
    .items({
      LocationType: "availability-zone",
      Filters: [
        { Name: "instance-type", Values: [instanceType] },
        { Name: "location", Values: [zone] },
      ],
    })
    .pipe(Stream.runHead);
  // A wildcard matches as a filter, but isn't a type.
  if (Option.getOrUndefined(offering)?.InstanceType !== instanceType) return yield* unknown;

  const { InstanceTypes } = yield* ec2.describeInstanceTypes({ InstanceTypes: [instanceType] });
  const info = InstanceTypes?.[0];
  const architectures = info?.ProcessorInfo?.SupportedArchitectures ?? [];
  const vcpus = info?.VCpuInfo?.DefaultVCpus;
  const memory = info?.MemoryInfo?.SizeInMiB;
  const architecture = (["arm64", "x86_64"] as const).find((name) => architectures.includes(name));
  if (architecture === undefined || vcpus === undefined || memory === undefined) {
    return yield* unknown;
  }
  return { type: instanceType, architecture, vcpus, memory };
});

const RECOMMENDED_IMAGE: Record<InstanceArchitecture, string> = {
  arm64: "/aws/service/ecs/optimized-ami/amazon-linux-2023/arm64/recommended/image_id",
  x86_64: "/aws/service/ecs/optimized-ami/amazon-linux-2023/recommended/image_id",
};

const recommendedImage = Effect.fn(function* (architecture: InstanceArchitecture) {
  const { Parameter } = yield* ssm.getParameter({ Name: RECOMMENDED_IMAGE[architecture] });
  const value = Parameter!.Value!;
  return typeof value === "string" ? value : reveal(value);
});

/** Why an instance of this architecture can't run the AMI, if it can't. */
const imageProblem = Effect.fn(function* (imageId: string, architecture: InstanceArchitecture) {
  const image = yield* ec2.describeImages({ ImageIds: [imageId] }).pipe(
    Effect.map(({ Images }) => Images?.[0]),
    Effect.catchTag(["InvalidAMIID.Malformed", "InvalidAMIID.NotFound"], () => Effect.undefined),
  );
  if (image?.State !== "available") return "this region has no such AMI";
  if (image.Architecture !== architecture) {
    return `it's for ${image.Architecture}, and the instance type is ${architecture}`;
  }
  // Without the ECS agent the instance starts, but never runs the backend. A
  // custom AMI can have it under any name.
  return image.ImageOwnerAlias === "amazon" && !image.Name?.startsWith("al2023-ami-ecs-")
    ? `${image.Name} isn't an ECS-optimized Amazon Linux 2023 AMI`
    : undefined;
});

const resolveSpec = Effect.fn(function* (
  news: InstanceSpecProps,
  olds: InstanceSpecProps | undefined,
  output: InstanceSpecAttributes | undefined,
) {
  const type = yield* describeType(news.instanceType, news.subnetId);
  const size = yield* instanceBackendSize(type, news);
  const spec = (imageId: string) => ({ imageId, architecture: type.architecture, ...size });

  const running = output?.architecture === type.architecture ? output.imageId : undefined;
  const wanted = news.imageId ?? running;
  const starts = wanted !== running || olds?.instanceType !== news.instanceType;
  if (!starts && wanted !== undefined) return spec(wanted);

  if (wanted === undefined) return spec(yield* recommendedImage(type.architecture));
  const problem = yield* imageProblem(wanted, type.architecture);
  if (problem === undefined) return spec(wanted);
  // AWS retires old AMIs, so one nobody asked for by name gives way to a new one.
  if (news.imageId === undefined) return spec(yield* recommendedImage(type.architecture));
  return yield* new UnusableImage({
    message: `The backend's instance can't start from imageId ${news.imageId}: ${problem}.`,
  });
});

export const InstanceSpecProvider = () =>
  Provider.succeed(InstanceSpec, {
    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news) || output === undefined || deepEqual(news, olds)) return undefined;
      const next = yield* resolveSpec(news, olds, output);
      // An instance that sees its AMI as unknown plans a replacement, so say
      // here when it keeps it.
      return next.imageId === output.imageId
        ? ({ action: "update", stables: ["imageId", "architecture"] } as const)
        : ({ action: "update" } as const);
    }),
    read: Effect.fn(function* ({ output }) {
      return output;
    }),
    list: () => Effect.succeed([]),
    reconcile: Effect.fn(function* ({ news, olds, output }) {
      return yield* resolveSpec(news, olds, output);
    }),
    delete: () => Effect.void,
  });
