ARG NODE_IMAGE=docker.m.daocloud.io/node:22-bookworm-slim
ARG PYTHON_IMAGE=python:3.12-slim-bookworm
FROM ${PYTHON_IMAGE} AS python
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
COPY --from=python /usr/local /usr/local

ARG PINORY_GIT_COMMIT=unknown

LABEL org.opencontainers.image.revision="${PINORY_GIT_COMMIT}" \
      io.pinory.source-commit="${PINORY_GIT_COMMIT}"

ARG DEBIAN_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian
ARG DEBIAN_SECURITY_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian-security
ARG PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple

# Keep mutable runtime ENV values below this stable dependency layer.
RUN sed -i \
      -e "s#http://deb.debian.org/debian-security#${DEBIAN_SECURITY_MIRROR}#g" \
      -e "s#http://deb.debian.org/debian#${DEBIAN_MIRROR}#g" \
      /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 update \
    && apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 install -y --no-install-recommends ca-certificates git python3 python3-venv ripgrep fd-find tigervnc-standalone-server tigervnc-common xfwm4 xfce4-settings xfdesktop4 xfce4-panel dbus-x11 xauth x11-utils x11-xserver-utils x11-xkb-utils fonts-dejavu-core fonts-noto-cjk libnss3 libatk-bridge2.0-0 libgbm1 libasound2 \
    && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    PINORY_HOME=/data \
    PINORY_RUNTIME_DIR=/app/runtime \
    PINORY_HOST=0.0.0.0 \
    PINORY_PORT=30143 \
    PI_OFFLINE=1 \
    PI_SKIP_VERSION_CHECK=1

COPY --from=build /app/build ./build
COPY --from=build /app/resources ./resources
COPY --from=build /app/dist ./dist
COPY --from=build /app/docs ./docs
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/README.md ./README.md
COPY docker/entrypoint.sh /usr/local/bin/pinory-entrypoint

# MemPalace dependencies belong to its package, never the public interpreter PATH.
RUN python3 -m pip install --no-cache-dir --timeout 30 --retries 3 --index-url "${PIP_INDEX_URL}" \
    --target /app/resources/extensions/mempalace/vendor/Lib/site-packages 'mempalace==3.4.0'

RUN --mount=type=bind,from=build,source=/app/tests/verification,target=/app/tests/verification \
    node /app/tests/verification/verify-production-apps.mjs --runtime-root /app

RUN chmod +x /usr/local/bin/pinory-entrypoint \
    && groupadd --gid 65532 pinory \
    && useradd --uid 65532 --gid 65532 --home-dir /tmp --no-create-home pinory

VOLUME ["/data", "/app/runtime"]
EXPOSE 30143
ENTRYPOINT ["pinory-entrypoint"]

