# syntax=docker/dockerfile:1
ARG BUN_VERSION=1.5.0

# Compiles the server and web UI into one executable. Nothing from this stage
# ships except that file, so the image holds no TypeScript.
FROM oven/bun:${BUN_VERSION} AS build
# binutils provides `strip`, used on the Bun runtime before compiling into it.
RUN apt-get update && apt-get install -y --no-install-recommends binutils
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM debian:trixie-slim
# /data and /downloads belong to uid 1000: a new named volume copies that ownership on first use,
# so the container can write to it with nothing prepared on the host.
RUN apt-get update \
  && apt-get install -y --no-install-recommends aria2 ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && install -d -o 1000 -g 1000 /data /downloads \
  && install -d /opt/hoard/tools/aria2 \
  && ln -s /usr/bin/aria2c /opt/hoard/tools/aria2/aria2c
COPY --from=build /app/dist/hoard /usr/local/bin/hoard
# Hoard's own programs are reached by fixed paths under /opt/hoard/tools, never by a PATH lookup.
# ARIA2C_PATH stays unset: setting it means "use my own aria2c", and the Tools page says so.
ENV SERVER_HOST=0.0.0.0 \
    SERVER_PORT=3000 \
    DOWNLOAD_DIR=/downloads \
    DATABASE_PATH=/data/hoard.db
USER 1000:1000
WORKDIR /data
VOLUME ["/data", "/downloads"]
EXPOSE 3000
# The image has no curl or wget: Hoard asks itself, on 127.0.0.1 and the port in SERVER_PORT.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["hoard", "healthcheck"]
ENTRYPOINT ["hoard"]
