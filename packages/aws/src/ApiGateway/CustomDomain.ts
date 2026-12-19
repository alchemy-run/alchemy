import type { DnsConfig } from "alchemy/DNS/Adapter";
import type { Input } from "alchemy/Input";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { domainCertificate, resolveDomainDns } from "../CustomDomain.ts";
import { CurrentRegion } from "../Region.ts";
import { BasePathMapping } from "./BasePathMapping.ts";
import { DomainName } from "./DomainName.ts";
import type { ApiGatewayStage } from "./Stage.ts";

export interface CustomDomainProps {
  /**
   * The stage the hostname serves. Its REST API is the one the stage belongs
   * to.
   */
  stage: ApiGatewayStage;
  /** Hostname to serve, e.g. `api.example.com`. */
  name: string;
  /**
   * Path under the hostname that maps to the stage, e.g. `v1` serves the
   * stage at `https://api.example.com/v1`. Leading and trailing slashes are
   * ignored. Changing it replaces the mapping.
   * @default the root of the hostname
   */
  basePath?: string;
  /**
   * ARN of an existing ACM certificate covering {@link name}, in the API's
   * region. Skips certificate creation and validation.
   * @default a certificate requested and DNS-validated through {@link dns}
   */
  cert?: Input<string>;
  /**
   * The DNS host that publishes the hostname's records and validates the
   * certificate, e.g. `Cloudflare.DNS.Adapter()` (see
   * [DNS Adapters](/infrastructure-as-code/dns-adapters)). `false` publishes
   * nothing: pass {@link cert} and point the hostname at `target` yourself.
   * @default Route 53
   */
  dns?: false | DnsConfig;
  /**
   * Route 53 hosted zone for the certificate validation and alias records.
   * Used only with Route 53 DNS.
   * @default the public hosted zone inferred from {@link name}
   */
  hostedZoneId?: Input<string>;
  /** Tags for the certificate and the API Gateway domain name. */
  tags?: Record<string, string>;
}

/** What {@link CustomDomain} declares and where it serves. */
export interface CustomDomain {
  /** The API Gateway domain name. */
  domain: DomainName;
  /** The mapping from {@link CustomDomainProps.basePath} to the stage. */
  mapping: BasePathMapping;
  /** `https://{name}`, plus the base path when there is one. */
  url: string;
  /**
   * The regional API Gateway hostname (`d-xxxx.execute-api.{region}.amazonaws.com`)
   * the custom hostname points at. With `dns: false`, publish a `CNAME` to it.
   */
  target: Output.Output<string>;
  /** ARN of the certificate the domain serves. */
  certificateArn: Output.Output<string>;
}

/**
 * The props of an `AWS.ApiGateway.CustomDomain` are invalid. Raised as a
 * defect while the stack program is built, before anything is deployed.
 */
export class InvalidCustomDomain extends Data.TaggedError("InvalidCustomDomain")<{
  readonly id: string;
  readonly message: string;
}> {}

/**
 * Serves a REST API stage on your own hostname.
 *
 * Declares the regional `AWS.ApiGateway.DomainName`, the
 * `AWS.ApiGateway.BasePathMapping` to the stage, an ACM certificate in the
 * API's region, and the DNS records that validate the certificate and point
 * the hostname at API Gateway. The domain is regional and serves TLS 1.2;
 * for an edge-optimized or private domain, declare `DomainName` and
 * `BasePathMapping` yourself.
 *
 * ### Serving a Stage on a Hostname
 * **Example:** Route 53
 * ```typescript
 * const domain = yield* AWS.ApiGateway.CustomDomain("ApiDomain", {
 *   stage,
 *   name: "api.example.com",
 * });
 * // domain.url === "https://api.example.com"
 * ```
 *
 * **Example:** Another DNS host
 * ```typescript
 * yield* AWS.ApiGateway.CustomDomain("ApiDomain", {
 *   stage,
 *   name: "api.example.com",
 *   dns: Cloudflare.DNS.Adapter(),
 * });
 * ```
 *
 * ### Mapping a Base Path
 * **Example:** Two stages under one hostname
 * ```typescript
 * yield* AWS.ApiGateway.CustomDomain("V1", {
 *   stage: v1,
 *   name: "api.example.com",
 *   basePath: "v1",
 * });
 * ```
 *
 * ### Bringing Your Own Certificate and DNS
 * **Example:** Existing certificate, records published elsewhere
 * ```typescript
 * const domain = yield* AWS.ApiGateway.CustomDomain("ApiDomain", {
 *   stage,
 *   name: "api.example.com",
 *   cert: certificateArn,
 *   dns: false,
 * });
 * // publish a CNAME from api.example.com to domain.target
 * ```
 *
 * @resource
 */
export const CustomDomain = Effect.fn("AWS.ApiGateway.CustomDomain")(function* (
  id: string,
  props: CustomDomainProps,
) {
  if (props.dns === false && props.cert === undefined) {
    return yield* Effect.die(
      new InvalidCustomDomain({
        id,
        message: `AWS.ApiGateway.CustomDomain "${id}": \`dns: false\` publishes no validation records, so it needs an existing \`cert\``,
      }),
    );
  }

  const basePath = props.basePath?.replace(/^\/+|\/+$/g, "") || undefined;

  return yield* Effect.gen(function* () {
    const certificateArn =
      props.cert ??
      (yield* domainCertificate(
        "Certificate",
        {
          domainName: props.name,
          ...(props.hostedZoneId === undefined ? {} : { hostedZoneId: props.hostedZoneId }),
          // A regional API Gateway domain needs its certificate in the API's
          // region: the one the stack deploys to, resolved at deploy.
          region: Output.fromEffect(CurrentRegion.pipe(Effect.orDie)),
          tags: props.tags,
        },
        props.dns,
      )).certificateArn;

    const domain = yield* DomainName("Domain", {
      domainName: props.name,
      regionalCertificateArn: certificateArn,
      endpointConfiguration: { types: ["REGIONAL"] },
      securityPolicy: "TLS_1_2",
      tags: props.tags,
    });

    const mapping = yield* BasePathMapping("Mapping", {
      domainName: domain.domainName,
      restApiId: props.stage.restApiId,
      stage: props.stage.stageName,
      basePath,
    });

    // A regional domain always has a regional target.
    const target = Output.map(domain.regionalDomainName, (hostname) => hostname!);
    if (props.dns !== false) {
      const dns = yield* resolveDomainDns(props.dns, props.hostedZoneId);
      yield* dns.alias("Record", {
        name: props.name,
        target: {
          hostname: target,
          route53Alias: {
            hostedZoneId: Output.map(domain.regionalHostedZoneId, (zoneId) => zoneId!),
          },
        },
      });
    }

    return {
      domain,
      mapping,
      url: `https://${props.name}${basePath === undefined ? "" : `/${basePath}`}`,
      target,
      certificateArn: Output.asOutput(certificateArn as string | Output.Output<string>),
    } satisfies CustomDomain;
  }).pipe(Namespace.push(id));
});
