FROM nginx:alpine
# Railway rejects a cache mount without its service prefix; Alchemy adds it.
RUN --mount=type=cache,target=/root/.cache touch /root/.cache/warm
