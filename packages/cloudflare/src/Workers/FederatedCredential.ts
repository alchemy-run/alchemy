import type { Input } from "alchemy/Input";
import * as Binding from "./Binding.ts";
import type { WorkerBinding } from "./WorkerBinding.ts";

const TypeId = "Cloudflare.Workers.FederatedCredential" as const;
type TypeId = typeof TypeId;

/** @see https://developers.cloudflare.com/workers/configuration/federated-credentials/aws/ */
export type FederatedCredentialProps = {
  /** The provider Cloudflare exchanges the Worker's OIDC token with. */
  provider: "aws";
  /** IAM role to assume, such as `arn:aws:iam::123456789012:role/orders-worker`. */
  roleArn: Input<string>;
  /** AWS region of the STS endpoint the role is assumed in, such as `us-east-1`. */
  region: Input<string>;
  /**
   * `aud` claim of the OIDC token Cloudflare exchanges.
   * @default "sts.amazonaws.com"
   */
  audience?: Input<string>;
};

/**
 * What a `federated_credential` binding is at runtime, on an async Worker's
 * `env`. Cloudflare holds the credentials; the Worker never sees them.
 */
export interface FederatedCredentialClient {
  /**
   * Send a request to the provider, signed by Cloudflare. For AWS: an HTTPS
   * URL under `*.amazonaws.com`, signed with SigV4 for the assumed role.
   */
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  /**
   * An AWS SDK v3 `requestHandler.handle`: Cloudflare drops the SDK's
   * placeholder signature and signs the request itself.
   */
  handle(request: object): Promise<{ response: unknown }>;
}

/** The binding value produced by calling {@link FederatedCredential}. */
export type FederatedCredentialBinding = Binding.Binding<
  FederatedCredential["key"],
  never,
  FederatedCredential
> &
  FederatedCredentialProps;

/**
 * A Cloudflare federated credential binding: Cloudflare exchanges the
 * deployed Worker's short-lived OIDC token for provider credentials and
 * signs the requests made through the binding, so the Worker holds no
 * access keys. A Worker-only binding with no backing cloud resource.
 *
 * Only AWS is modeled. In AWS, the role must trust the account's
 * `https://oidc.cloudflare.com/accounts/<account>/federated` issuer for this
 * Worker's subject, `worker:<workerId>`.
 *
 * ### Calling AWS without access keys
 * **Example:** Declare the binding on a Worker's env
 * ```typescript
 * export const Api = Cloudflare.Worker("Api", {
 *   main: "./src/worker.ts",
 *   env: {
 *     AWS: Cloudflare.Workers.FederatedCredential("AWS", {
 *       provider: "aws",
 *       roleArn: "arn:aws:iam::123456789012:role/orders-worker",
 *       region: "us-east-1",
 *     }),
 *   },
 * });
 *
 * export type ApiEnv = Cloudflare.InferEnv<typeof Api>;
 *
 * // worker.ts
 * export default {
 *   fetch: (request: Request, env: ApiEnv) =>
 *     env.AWS.fetch("https://orders-bucket.s3.us-east-1.amazonaws.com/latest.json"),
 * };
 * ```
 *
 * ### Trusting the Worker in AWS
 * **Example:** An IAM role only this Worker can assume
 * ```typescript
 * // The role trusts the Worker's id and the Worker names the role, so the
 * // role's name is fixed up front and the Worker is given its ARN as text.
 * const roleName = "orders-worker";
 * const api = yield* Cloudflare.Worker("Api", {
 *   main: "./src/worker.ts",
 *   env: {
 *     AWS: Cloudflare.Workers.FederatedCredential("AWS", {
 *       provider: "aws",
 *       roleArn: `arn:aws:iam::123456789012:role/${roleName}`,
 *       region: "us-east-1",
 *     }),
 *   },
 * });
 * const issuer = Output.interpolate`oidc.cloudflare.com/accounts/${api.accountId}/federated`;
 * // IAM keeps one provider per issuer per account, shared by every stack.
 * const provider = yield* AWS.IAM.OpenIDConnectProvider("CloudflareFederated", {
 *   url: Output.interpolate`https://${issuer}`,
 *   clientIDList: ["sts.amazonaws.com"],
 * }).pipe(RemovalPolicy.retain());
 * yield* AWS.IAM.Role("ApiRole", {
 *   roleName,
 *   assumeRolePolicyDocument: {
 *     Version: "2012-10-17",
 *     Statement: [
 *       {
 *         Effect: "Allow",
 *         Principal: { Federated: provider.openIDConnectProviderArn },
 *         Action: ["sts:AssumeRoleWithWebIdentity"],
 *         Condition: Output.all(issuer, api.workerId).pipe(
 *           Output.map(([issuer, workerId]) => ({
 *             StringEquals: {
 *               [`${issuer}:aud`]: "sts.amazonaws.com",
 *               [`${issuer}:sub`]: `worker:${workerId}`,
 *             },
 *             // Only a `federated_credential` binding's tokens name a role.
 *             Bool: { "sts:RoleAuthorizedByIdp": "true" },
 *           })),
 *         ),
 *       },
 *     ],
 *   },
 * });
 * ```
 *
 * @see https://developers.cloudflare.com/workers/configuration/federated-credentials/
 *
 * @binding
 * @product Workers
 * @category Workers & Compute
 */
export interface FederatedCredential extends Binding.Service<FederatedCredential, TypeId, never> {
  /**
   * @param name Binding name (logical id): the `env` key it resolves to.
   * @param props The provider and the identity to assume in it.
   */
  (name: string, props: FederatedCredentialProps): FederatedCredentialBinding;
}

export const FederatedCredential = Binding.Service<FederatedCredential, FederatedCredentialProps>({
  id: TypeId,
  defaultName: "FEDERATED_CREDENTIAL",
  parse: (name: string, props: FederatedCredentialProps) => ({ name, ...props }),
  // `roleArn` and `region` may be Outputs: the engine resolves them inside
  // the binding before the Worker is uploaded.
  toWorkerBinding: (binding) =>
    ({
      type: "federated_credential",
      name: binding.name,
      provider: binding.provider,
      roleArn: binding.roleArn,
      region: binding.region,
      audience: binding.audience,
    }) as WorkerBinding,
});

export const isFederatedCredential = (value: unknown): value is FederatedCredentialBinding =>
  Binding.isBinding(value) && value.kind === TypeId;
