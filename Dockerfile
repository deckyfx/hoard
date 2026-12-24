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

# Fetches yt-dlp, ffmpeg with ffprobe, and QuickJS-NG from fixed official GitHub releases and
# checks each against the SHA-256 pinned here; a mismatch fails the build. Only the programs and
# their tool.json ship. src/scripts/fetch-tools.sh reads these same ARG lines for development.
FROM debian:trixie-slim AS tools
ARG TARGETARCH
# yt-dlp/yt-dlp-nightly-builds: yt-dlp_linux, yt-dlp_linux_aarch64; sums from SHA2-256SUMS.
ARG YTDLP_VERSION=2026.12.22.232701
ARG YTDLP_PUBLISHED_AT=2026-12-22T23:34:13Z
ARG YTDLP_SHA256_AMD64=585357503a8ad15b0b0ca4a68a93b9f3a32db26d982a0f40fbc65264841ffb62
ARG YTDLP_SHA256_ARM64=f1d318d9bfeb9ca82e78112450eaceaf8ec289d1e8d363542456332d0efe54d9
# BtbN/FFmpeg-Builds, a dated autobuild (never the moving `latest`), shared libraries:
# ffmpeg-<build>-linux64-gpl-shared.tar.xz, …-linuxarm64-gpl-shared.tar.xz; sums from
# checksums.sha256. Only bin/ffmpeg, bin/ffprobe and lib/*.so.<major> are kept.
ARG FFMPEG_TAG=autobuild-2026-12-23-12-40
ARG FFMPEG_BUILD=N-130592-g2f9b44c128
ARG FFMPEG_PUBLISHED_AT=2026-12-23T12:41:08Z
ARG FFMPEG_SHA256_AMD64=c9116b0d1323290df626611b74d1881600bf069bea9fa02672ea2f09a824fb19
ARG FFMPEG_SHA256_ARM64=9e0f5d604d7d7b25732ec9c0e5752872953732afdd8275e56abebf39c2af2ee5
# quickjs-ng/quickjs v<version>: qjs-linux-x86_64, qjs-linux-aarch64; sums are the asset
# `digest` of the GitHub releases API.
ARG QJS_VERSION=0.19.0
ARG QJS_PUBLISHED_AT=2026-12-23T22:59:14Z
ARG QJS_SHA256_AMD64=a3ccc5e977de30b9441a9100fa07479f2e307330d9df6cd62dec0ea7e14393cb
ARG QJS_SHA256_ARM64=c2169b136a273bd2663285eced4f6a192ed2d1786bc29e3e24b723dbd4ddbf12
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
  && rm -rf /var/lib/apt/lists/*
COPY src/scripts/fetch-tools.sh /usr/local/bin/fetch-tools.sh
RUN fetch-tools.sh --dest /opt/hoard/tools --arch "${TARGETARCH:-$(uname -m)}" ytdlp ffmpeg quickjs

FROM debian:trixie-slim
# /data and /downloads belong to uid 1000: a new named volume copies that ownership on first use,
# so the container can write to it with nothing prepared on the host. xz-utils unpacks ffmpeg's
# archive when it is updated from the Tools page, into /data/tools (TOOLS_DIR).
RUN apt-get update \
  && apt-get install -y --no-install-recommends aria2 ca-certificates xz-utils \
  && rm -rf /var/lib/apt/lists/* \
  && install -d -o 1000 -g 1000 /data /downloads
# Root-owned and read-only for uid 1000; the Tools page reads each tool.json.
COPY --from=tools /opt/hoard/tools /opt/hoard/tools
# aria2 is reached through the tools folder too, as the image's own copy.
RUN install -d /opt/hoard/tools/aria2 && ln -s /usr/bin/aria2c /opt/hoard/tools/aria2/aria2c
COPY --from=build /app/dist/hoard /usr/local/bin/hoard
# Every program is found under /opt/hoard/tools (TOOLS_IMAGE_DIR), or as an update from the Tools
# page under /data/tools. ARIA2C_PATH, YTDLP_PATH, FFMPEG_PATH, QJS_PATH and DENO_PATH stay unset:
# setting one means "use my own", and the Tools page says so. Deno is never in the image.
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
