ARG NODE_IMAGE=docker.m.daocloud.io/node:22-bookworm-slim
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml .npmrc ./
RUN corepack enable \
    && pnpm install --frozen-lockfile --ignore-scripts

FROM deps AS build
COPY . .
RUN pnpm run check
RUN pnpm run build

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

# Keep mutable runtime ENV values below this stable dependency layer.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates git python3 python3-venv ripgrep fd-find \
    && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
    && python3 -m venv /opt/mempalace \
    && /opt/mempalace/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/mempalace/bin/pip install --no-cache-dir mempalace \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PIAGENTUI_HOME=/data \
    PIAGENTUI_RUNTIME_DIR=/data/runtime \
    PIAGENTUI_HOST=0.0.0.0 \
    PIAGENTUI_PORT=30143 \
    PI_OFFLINE=1 \
    PI_SKIP_VERSION_CHECK=1

ENV PATH="/opt/mempalace/bin:/usr/bin:${PATH}"

COPY --from=build /app/build ./build
COPY --from=build /app/resources ./resources
COPY --from=build /app/dist ./dist
COPY --from=build /app/docs ./docs
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/README.md ./README.md
COPY docker/entrypoint.sh /usr/local/bin/piagentui-entrypoint

RUN chmod +x /usr/local/bin/piagentui-entrypoint

VOLUME ["/data"]
EXPOSE 30143
ENTRYPOINT ["piagentui-entrypoint"]

