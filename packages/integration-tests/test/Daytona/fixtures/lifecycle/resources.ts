import * as Daytona from "@alchemy.run/daytona";
import * as Dockerfile from "@alchemy.run/docker/Dockerfile";

/**
 * An image whose `CMD` appends a line to `/var/tmp/boots` and serves port 3000,
 * so the suite can tell whether the entrypoint runs again after stop and start.
 */
export const Booting = Daytona.Image("Booting", {
  // The start command is a script file: Daytona hands `CMD` to a shell, and a
  // script keeps the command free of quoting it could mangle.
  dockerfile: Dockerfile.inline`
    FROM node:22-bookworm-slim
    RUN echo 'require("http").createServer((q, r) => r.end("ok")).listen(3000)' > /srv.js
    RUN echo 'date +%s >> /var/tmp/boots' > /boot.sh && echo 'exec node /srv.js' >> /boot.sh
    CMD ["sh", "/boot.sh"]
  `,
});
