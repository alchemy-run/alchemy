import * as Auth0 from "@alchemy.run/auth0";

/**
 * The API, as Auth0 knows it. Its `identifier` is the `audience` clients
 * request tokens for, and the audience the Worker checks every token
 * against. Declared in its own module because the Stack and the Worker
 * both use it.
 */
export const OrdersApi = Auth0.ResourceServer("OrdersApi", {
  scopes: [
    { value: "read:orders", description: "Read orders" },
    { value: "write:orders", description: "Create orders" },
  ],
});
