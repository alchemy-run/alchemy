/** The pool the Cloudflare Pi suite runs on: Durable Objects on one Worker. */
import * as ClusterCloudflare from "@alchemy.run/effect-cluster/Cloudflare";

export const PiObjects = ClusterCloudflare.DurableObjectPool("PiObjects");
