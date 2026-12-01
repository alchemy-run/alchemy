import * as AWS from "@alchemy.run/aws";
import {
  VirtualEdgeNetworkGateway,
  VirtualEdgeNetworkGatewayAllowedAdvertisement,
  VirtualEdgeNetworkGatewayRoute,
  VirtualEdgeNetworkGatewayRouteTable,
  VirtualEdgeNetworkGatewayRouteTableAssociation,
  VirtualEdgeNetworkRouteServerPeer,
} from "@alchemy.run/aws/EC2";
import { describe, expect } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Provider from "alchemy/Provider";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";

const { test } = Test.make({ providers: AWS.providers() });

// Virtual edge networks are part of Amazon EC2 at the edge, a gated preview
// (announced 2026-11-29) that needs an enrolled account and a `virtual-edge`
// secondary network at an edge location. Without access EC2 rejects every
// call: `UnsupportedOperation` ("The functionality you requested is not
// supported in this region.") in the Regions whose endpoint carries the API,
// and `InvalidAction` ("The action ... is not valid for this web service.")
// everywhere else.
//
// An enrolled account runs the full lifecycle with:
//   AWS_TEST_VIRTUAL_EDGE_NETWORK=1
//   AWS_TEST_VIRTUAL_EDGE_SECONDARY_NETWORK_ID=sn-...   (type virtual-edge)
//   AWS_TEST_VIRTUAL_EDGE_SECONDARY_SUBNET_ID=ss-...    (IPv4, in that network)
const enrolled = !!process.env.AWS_TEST_VIRTUAL_EDGE_NETWORK;

/** A Region whose EC2 endpoint carries the virtual edge network API. */
const previewRegion = "us-east-1";

const unavailable = ["InvalidAction", "UnsupportedOperation"];

describe(
  "AWS.EC2.VirtualEdgeNetwork",
  { tags: ["provider:aws", "provider:aws:ec2", "live"] },
  () => {
    // Ungated typed-error probes: prove the distilled error unions carry the
    // entitlement tags the providers' `list` paths depend on.
    test.provider.skipIf(enrolled)(
      "every describe call fails with UnsupportedOperation without preview access",
      () =>
        Effect.gen(function* () {
          const region = previewRegion;
          const errors = yield* Effect.all([
            Effect.flip(ec2.describeVirtualEdgeNetworkGateways({ region })),
            Effect.flip(ec2.describeVirtualEdgeNetworkGatewayRouteTables({ region })),
            Effect.flip(ec2.describeVirtualEdgeNetworkGatewayRouteTableAssociations({ region })),
            Effect.flip(ec2.describeVirtualEdgeNetworkGatewayRoutes({ region })),
            Effect.flip(ec2.describeVirtualEdgeNetworkGatewayAllowedAdvertisements({ region })),
            Effect.flip(ec2.describeVirtualEdgeNetworkRouteServerPeers({ region })),
          ]);
          expect(errors.map((error) => error._tag)).toEqual(
            errors.map(() => "UnsupportedOperation"),
          );
        }),
      { timeout: 60_000 },
    );

    test.provider.skipIf(enrolled)(
      "creating a gateway in a missing secondary network fails with InvalidSecondaryNetworkId.NotFound",
      () =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(
            ec2.createVirtualEdgeNetworkGateway({
              region: previewRegion,
              DryRun: true,
              SecondaryNetworkId: "sn-00000000000000000",
            }),
          );
          expect(error._tag).toBe("InvalidSecondaryNetworkId.NotFound");
        }),
      { timeout: 60_000 },
    );

    test.provider.skipIf(enrolled)(
      "list is empty and a deploy fails with the typed rejection without preview access",
      (stack) =>
        Effect.gen(function* () {
          yield* stack.destroy();

          const listed = yield* Effect.all([
            Provider.findProvider(VirtualEdgeNetworkGateway).pipe(
              Effect.flatMap((provider) => provider.list()),
            ),
            Provider.findProvider(VirtualEdgeNetworkGatewayAllowedAdvertisement).pipe(
              Effect.flatMap((provider) => provider.list()),
            ),
            Provider.findProvider(VirtualEdgeNetworkGatewayRoute).pipe(
              Effect.flatMap((provider) => provider.list()),
            ),
            Provider.findProvider(VirtualEdgeNetworkGatewayRouteTable).pipe(
              Effect.flatMap((provider) => provider.list()),
            ),
            Provider.findProvider(VirtualEdgeNetworkGatewayRouteTableAssociation).pipe(
              Effect.flatMap((provider) => provider.list()),
            ),
            Provider.findProvider(VirtualEdgeNetworkRouteServerPeer).pipe(
              Effect.flatMap((provider) => provider.list()),
            ),
          ]);
          expect(listed.map((items) => items.length)).toEqual([0, 0, 0, 0, 0, 0]);

          const exit = yield* Effect.exit(
            stack.deploy(
              Effect.gen(function* () {
                const gateway = yield* VirtualEdgeNetworkGateway("Gateway", {
                  secondaryNetworkId: "sn-00000000000000000",
                });
                return { id: gateway.virtualEdgeNetworkGatewayId };
              }),
            ),
          );
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            const pretty = Cause.pretty(exit.cause);
            expect(unavailable.some((tag) => pretty.includes(tag))).toBe(true);
          }

          yield* stack.destroy();
        }),
      { timeout: 120_000 },
    );

    test.provider.skipIf(!enrolled)(
      "gateway, route table, route, association, allowed advertisement and route server peers",
      (stack) =>
        Effect.gen(function* () {
          const secondaryNetworkId = yield* Config.String(
            "AWS_TEST_VIRTUAL_EDGE_SECONDARY_NETWORK_ID",
          );
          const secondarySubnetId = yield* Config.String(
            "AWS_TEST_VIRTUAL_EDGE_SECONDARY_SUBNET_ID",
          );
          const subnet = (yield* ec2.describeSecondarySubnets({
            SecondarySubnetIds: [secondarySubnetId],
          })).SecondarySubnets?.[0];
          const subnetCidr = subnet?.Ipv4CidrBlockAssociations?.[0]?.CidrBlock;
          expect(subnetCidr).toBeDefined();
          // A /28 at the top of the subnet, clear of the reserved addresses.
          const [base, prefix] = subnetCidr!.split("/");
          expect(Number(prefix)).toBeLessThanOrEqual(26);
          const octets = base!.split(".").map(Number);
          const peerRange = `${octets[0]}.${octets[1]}.${octets[2]}.${octets[3]! + 16}/28`;

          yield* stack.destroy();

          const program = (props: {
            tags: Record<string, string>;
            targetType: "blackhole" | "internet";
            maxPrefixLength: number;
          }) =>
            Effect.gen(function* () {
              const gateway = yield* VirtualEdgeNetworkGateway("Gateway", {
                secondaryNetworkId,
                tags: props.tags,
              });
              const routeTable = yield* VirtualEdgeNetworkGatewayRouteTable("RouteTable", {
                virtualEdgeNetworkGatewayId: gateway.virtualEdgeNetworkGatewayId,
                addressType: "ipv4",
                tags: props.tags,
              });
              const route = yield* VirtualEdgeNetworkGatewayRoute("Route", {
                virtualEdgeNetworkGatewayRouteTableId:
                  routeTable.virtualEdgeNetworkGatewayRouteTableId,
                ipv4DestinationCidrBlock: "198.51.100.0/24",
                targetType: props.targetType,
              });
              const association = yield* VirtualEdgeNetworkGatewayRouteTableAssociation(
                "Association",
                {
                  virtualEdgeNetworkGatewayRouteTableId:
                    routeTable.virtualEdgeNetworkGatewayRouteTableId,
                  secondarySubnetId,
                  bgpOptions: { maxPrefixLength: props.maxPrefixLength },
                  tags: props.tags,
                },
              );
              const advertisement = yield* VirtualEdgeNetworkGatewayAllowedAdvertisement(
                "Advertisement",
                {
                  virtualEdgeNetworkGatewayId: gateway.virtualEdgeNetworkGatewayId,
                  ipv4NetmaskLength: 28,
                },
              );
              const peer1 = yield* VirtualEdgeNetworkRouteServerPeer("Peer1", {
                secondarySubnetId,
                routeServerEndpoint: "endpoint-1",
                amazonSideAsn: 64512,
                ipv4PeerAddressRange: peerRange,
                bgpOptions: { peerAsn: 65000 },
                tags: props.tags,
              });
              const peer2 = yield* VirtualEdgeNetworkRouteServerPeer("Peer2", {
                secondarySubnetId,
                routeServerEndpoint: "endpoint-2",
                amazonSideAsn: 64512,
                ipv4PeerAddressRange: peerRange,
                bgpOptions: { peerAsn: 65000 },
                tags: props.tags,
              });
              return {
                gatewayId: gateway.virtualEdgeNetworkGatewayId,
                routeTableId: routeTable.virtualEdgeNetworkGatewayRouteTableId,
                routeTargetType: route.targetType,
                associationId: association.virtualEdgeNetworkGatewayRouteTableAssociationId,
                advertisedCidr: advertisement.ipv4CidrBlock,
                peer1Id: peer1.virtualEdgeNetworkRouteServerPeerId,
                peer2Id: peer2.virtualEdgeNetworkRouteServerPeerId,
              };
            });

          const initial = {
            tags: { purpose: "alchemy-test" },
            targetType: "blackhole",
            maxPrefixLength: 24,
          } as const;
          const created = yield* stack.deploy(program(initial));

          // Out-of-band: every resource exists as deployed.
          const observe = Effect.fn(function* (ids: typeof created) {
            const byId = (name: string, id: string) => ({
              Filters: [{ Name: name, Values: [id] }],
            });
            const [gateways, routeTables, routes, associations, advertisements, peers] =
              yield* Effect.all([
                ec2.describeVirtualEdgeNetworkGateways
                  .items(byId("virtual-edge-network-gateway-id", ids.gatewayId))
                  .pipe(Stream.runCollect),
                ec2.describeVirtualEdgeNetworkGatewayRouteTables
                  .items(byId("virtual-edge-network-gateway-route-table-id", ids.routeTableId))
                  .pipe(Stream.runCollect),
                ec2.describeVirtualEdgeNetworkGatewayRoutes
                  .items(byId("virtual-edge-network-gateway-route-table-id", ids.routeTableId))
                  .pipe(Stream.runCollect),
                ec2.describeVirtualEdgeNetworkGatewayRouteTableAssociations
                  .items(
                    byId(
                      "virtual-edge-network-gateway-route-table-association-id",
                      ids.associationId,
                    ),
                  )
                  .pipe(Stream.runCollect),
                ec2.describeVirtualEdgeNetworkGatewayAllowedAdvertisements
                  .items(byId("virtual-edge-network-gateway-id", ids.gatewayId))
                  .pipe(Stream.runCollect),
                ec2.describeVirtualEdgeNetworkRouteServerPeers
                  .items(byId("secondary-subnet-id", secondarySubnetId))
                  .pipe(Stream.runCollect),
              ]);
            const live = <A extends { State?: string }>(items: Iterable<A>) =>
              Array.from(items).filter(
                (item) => item.State !== "delete-complete" && item.State !== "delete-in-progress",
              );
            return {
              gateways: live(gateways),
              routeTables: live(routeTables),
              routes: Array.from(routes),
              associations: live(associations),
              advertisements: live(advertisements),
              peers: live(peers).filter(
                (peer) =>
                  peer.VirtualEdgeNetworkRouteServerPeerId === ids.peer1Id ||
                  peer.VirtualEdgeNetworkRouteServerPeerId === ids.peer2Id,
              ),
            };
          });

          const first = yield* observe(created);
          expect(first.gateways).toHaveLength(1);
          expect(first.gateways[0]?.SecondaryNetworkId).toBe(secondaryNetworkId);
          expect(first.gateways[0]?.Tags).toContainEqual({ Key: "purpose", Value: "alchemy-test" });
          expect(first.routeTables[0]?.AddressType).toBe("ipv4");
          expect(first.routes).toHaveLength(1);
          expect(first.routes[0]).toMatchObject({
            Ipv4DestinationCidrBlock: "198.51.100.0/24",
            TargetType: "blackhole",
          });
          expect(first.associations[0]?.BgpOptions?.RouteFilter?.MaxPrefixLength).toBe(24);
          expect(first.advertisements[0]?.Ipv4CidrBlock).toBe(created.advertisedCidr);
          expect(first.peers.map((peer) => peer.RouteServerEndpoint).sort()).toEqual([
            "endpoint-1",
            "endpoint-2",
          ]);

          // An unchanged redeploy plans nothing.
          const idle = yield* stack.plan(program(initial));
          for (const name of [
            "Gateway",
            "RouteTable",
            "Route",
            "Association",
            "Advertisement",
            "Peer1",
            "Peer2",
          ]) {
            expect(idle.resources[name]?.action).toBe("noop");
          }

          // Tags and the route's target update in place; changing the BGP
          // options replaces the association.
          const changed = {
            tags: { purpose: "alchemy-test", updated: "true" },
            targetType: "internet",
            maxPrefixLength: 26,
          } as const;
          const plan = yield* stack.plan(program(changed));
          expect(plan.resources.Gateway?.action).toBe("update");
          expect(plan.resources.Route?.action).toBe("update");
          expect(plan.resources.Association?.action).toBe("replace");
          expect(plan.resources.Advertisement?.action).toBe("noop");

          const updated = yield* stack.deploy(program(changed));
          expect(updated.gatewayId).toBe(created.gatewayId);
          expect(updated.routeTableId).toBe(created.routeTableId);
          expect(updated.peer1Id).toBe(created.peer1Id);
          expect(updated.associationId).not.toBe(created.associationId);
          expect(updated.advertisedCidr).toBe(created.advertisedCidr);

          const second = yield* observe(updated);
          expect(second.gateways[0]?.Tags).toContainEqual({ Key: "updated", Value: "true" });
          expect(second.routes).toHaveLength(1);
          expect(second.routes[0]?.TargetType).toBe("internet");
          expect(second.associations[0]?.BgpOptions?.RouteFilter?.MaxPrefixLength).toBe(26);

          yield* stack.destroy();

          const gone = yield* observe(updated);
          expect(gone.gateways).toEqual([]);
          expect(gone.routeTables).toEqual([]);
          expect(gone.routes).toEqual([]);
          expect(gone.associations).toEqual([]);
          expect(gone.advertisements).toEqual([]);
          expect(gone.peers).toEqual([]);
        }),
      { timeout: 600_000 },
    );
  },
);
