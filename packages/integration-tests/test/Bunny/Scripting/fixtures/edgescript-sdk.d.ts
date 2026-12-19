// The part of bunny.net's SDK the fixtures use. The Edge Scripting runtime
// provides the module, so it is not installed here.
declare module "@bunny.net/edgescript-sdk" {
  export const net: {
    http: {
      serve(handler: (request: Request) => Response | Promise<Response>): unknown;
    };
  };
}
