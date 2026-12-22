import * as ec2 from "@distilled.cloud/aws/ec2";
import * as ssm from "@distilled.cloud/aws/ssm";
import { isResolved } from "alchemy/Diff";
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

export type InstanceArchitecture = "arm64" | "x86_64";

export interface InstanceSpecProps {
  /** The EC2 instance type, such as `t4g.medium`. */
  instanceType: string;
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
 * @internal
 *
 * @resource
 * @product InstanceSpec
 */
export const InstanceSpec = Resource<InstanceSpec>("Convex.InstanceSpec");

const describeType = Effect.fn(function* (instanceType: string) {
  // As a filter, an unknown type is an empty answer. EC2 filters each page
  // after cutting it, so the type can come after empty pages.
  const info = yield* ec2.describeInstanceTypes
    .items({ Filters: [{ Name: "instance-type", Values: [instanceType] }] })
    .pipe(Stream.runHead, Effect.map(Option.getOrUndefined));
  const architectures = info?.ProcessorInfo?.SupportedArchitectures ?? [];
  const vcpus = info?.VCpuInfo?.DefaultVCpus;
  const memory = info?.MemoryInfo?.SizeInMiB;
  const architecture = (["arm64", "x86_64"] as const).find((name) => architectures.includes(name));
  if (architecture === undefined || vcpus === undefined || memory === undefined) {
    return yield* new UnknownInstanceType({
      message: `This region has no Linux instance type ${instanceType}.`,
    });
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

export const InstanceSpecProvider = () =>
  Provider.succeed(InstanceSpec, {
    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news) || output === undefined) return undefined;
      // A new type replaces the instance anyway.
      if (news.instanceType !== olds.instanceType) return undefined;
      if (news.imageId !== undefined && news.imageId !== output.imageId) return undefined;
      // An instance that sees its AMI as unknown plans a replacement, so say
      // here that a new size keeps it.
      return olds.cpu !== news.cpu || olds.memory !== news.memory
        ? ({ action: "update", stables: ["imageId", "architecture"] } as const)
        : undefined;
    }),
    read: Effect.fn(function* ({ output }) {
      return output;
    }),
    list: () => Effect.succeed([]),
    reconcile: Effect.fn(function* ({ news, output }) {
      const type = yield* describeType(news.instanceType);
      const size = yield* instanceBackendSize(type, news);
      const kept = output?.architecture === type.architecture ? output.imageId : undefined;
      return {
        imageId: news.imageId ?? kept ?? (yield* recommendedImage(type.architecture)),
        architecture: type.architecture,
        ...size,
      };
    }),
    delete: () => Effect.void,
  });
