// The site's own host, as the viewer typed it: the pull zone's middleware
// passes it to the container in `X-Forwarded-Host`. (`Host` is the address
// bunny.net reached the container at.)
export function GET(request: Request) {
  return Response.json({ host: request.headers.get("x-forwarded-host") });
}
