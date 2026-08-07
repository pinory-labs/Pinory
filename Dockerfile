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

ARG DEBIAN_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian
ARG DEBIAN_SECURITY_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian-security
ARG PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple

# Keep mutable runtime ENV values below this stable dependency layer.
RUN sed -i \
      -e "s#http://deb.debian.org/debian-security#${DEBIAN_SECURITY_MIRROR}#g" \
      -e "s#http://deb.debian.org/debian#${DEBIAN_MIRROR}#g" \
      /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 update \
    && apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 install -y --no-install-recommends ca-certificates git python3 python3-venv ripgrep fd-find \
    && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
    && python3 -m venv /opt/mempalace \
    && /opt/mempalace/bin/pip install --no-cache-dir --timeout 30 --retries 3 --index-url "${PIP_INDEX_URL}" --upgrade pip \
    && /opt/mempalace/bin/pip install --no-cache-dir --timeout 30 --retries 3 --index-url "${PIP_INDEX_URL}" mempalace \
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

