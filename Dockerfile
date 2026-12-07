# Sift as a server: `sift serve`, configured by its environment.
#
#   docker build -t sift .
#   docker run --rm -p 7438:7438 -v sift-data:/data --env-file sift.env sift
#
# sift.env holds the GitHub App's settings, the encryption key, who may sign
# in and ANTHROPIC_API_KEY; `sift serve --help` lists them. Put HTTPS in front
# of it. The data directory is a Docker volume. See README.md.

ARG NODE_IMAGE=node:24-bookworm-slim

# ---------------------------------------------------------------------------
# Build: the web app, the production dependencies of the command, and the
# launcher that puts each run's agent inside a boundary of the kernel.
FROM ${NODE_IMAGE} AS build
RUN apt-get update \
    && apt-get install -y --no-install-recommends gcc libc6-dev linux-libc-dev \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g pnpm@10.25.0 && npm cache clean --force
WORKDIR /src
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .node-version ./
COPY apps/cli/package.json apps/cli/
COPY apps/web/package.json apps/web/
COPY packages/agent/package.json packages/agent/
COPY packages/api-types/package.json packages/api-types/
COPY packages/diff/package.json packages/diff/
COPY packages/github/package.json packages/github/
COPY packages/schema/package.json packages/schema/
COPY packages/validator/package.json packages/validator/
RUN pnpm install --frozen-lockfile
COPY . .
# Static, so the run stage needs nothing for them. The second makes the
# network attempts of scripts/boundary that a script cannot make.
RUN mkdir -p packages/agent/boundary/build \
    && for program in sift-boundary sift-boundary-attempt; do \
         gcc -O2 -Wall -Wextra -Werror -static \
           -o packages/agent/boundary/build/$program packages/agent/boundary/$program.c || exit 1; \
       done
RUN pnpm build
# What the command needs at run time, and nothing for building or testing.
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules \
    && pnpm install --frozen-lockfile --prod --filter "@sift/cli..."

# ---------------------------------------------------------------------------
# Run: Node, git and Claude Code at a pinned version.
FROM ${NODE_IMAGE}
# The version whose flags and restrictions were tested. Check them again before changing it.
ARG CLAUDE_CODE_VERSION=2.1.332
RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates tini \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
    && npm cache clean --force \
    && claude --version

WORKDIR /app
COPY --from=build /src/package.json ./
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/apps/cli ./apps/cli
COPY --from=build /src/apps/web/dist ./apps/web/dist
COPY --from=build /src/packages ./packages
COPY --from=build /src/skills ./skills
COPY --from=build /src/fixtures/acme-shop-88 ./fixtures/acme-shop-88
# The attempts to get out of a run, to check the boundary on the host it runs on.
COPY --from=build /src/scripts/boundary ./scripts/boundary
# `sift` as a command, for `docker exec sift sift backup -`.
RUN printf '#!/bin/sh\nexec node /app/apps/cli/bin/sift.js "$@"\n' > /usr/local/bin/sift \
    && chmod 755 /usr/local/bin/sift

# Not root. The data directory belongs to the image's own user.
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
VOLUME /data

# Every address of the container. People sign in, so any address may reach it;
# the sample (--sample), which has no sign-in, is allowed on it only in this
# image (SIFT_CONTAINER): publish its port on the host's loopback address.
ENV NODE_ENV=production \
    SIFT_DATA_DIR=/data \
    SIFT_PORT=7438 \
    SIFT_LISTEN_ADDRESS=0.0.0.0 \
    SIFT_CONTAINER=1
EXPOSE 7438

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.SIFT_PORT}/api/health`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]

# tini passes SIGTERM on to Sift, which stops a running run as Ctrl+C does.
ENTRYPOINT ["/usr/bin/tini", "--", "node", "/app/apps/cli/bin/sift.js"]
CMD ["serve"]
