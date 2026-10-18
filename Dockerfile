ARG NODE_IMAGE=docker.m.daocloud.io/library/node:22-bookworm-slim
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml .npmrc ./
RUN corepack enable \
    && pnpm install --frozen-lockfile --ignore-scripts

FROM deps AS build
COPY . .
RUN pnpm run check
RUN pnpm run build

# Python is a build tool for this optional plugin, not a Pinory dependency.
# Use the same managed ABI as at runtime; only plugin packages enter the image.
FROM deps AS plugin-dependencies
ARG PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
COPY resources/extension-runtime/runtime-manager.mjs ./resources/extension-runtime/runtime-manager.mjs
COPY docker/build-plugin-dependencies.mjs ./docker/build-plugin-dependencies.mjs
RUN node docker/build-plugin-dependencies.mjs

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app

ARG DEBIAN_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian
ARG DEBIAN_SECURITY_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian-security

# Keep mutable runtime ENV values below this stable dependency layer.
RUN sed -i \
      -e "s#http://deb.debian.org/debian-security#${DEBIAN_SECURITY_MIRROR}#g" \
      -e "s#http://deb.debian.org/debian#${DEBIAN_MIRROR}#g" \
      /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 update \
    && apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 install -y --no-install-recommends ca-certificates git ripgrep fd-find tigervnc-standalone-server tigervnc-common xfwm4 xfdesktop4 xfce4-panel xfconf libxklavier16 libupower-glib3 dbus-x11 xauth x11-utils x11-xserver-utils x11-xkb-utils fonts-dejavu-core fonts-noto-cjk libnss3 libatk-bridge2.0-0 libgbm1 libasound2 \
    # Only xfsettingsd is used. The full settings package pulls a Python mail helper.
    && mkdir -p /tmp/pinory-xfsettingsd /usr/share/doc/pinory-xfsettingsd /etc/xdg/xfce4 \
    && cd /tmp/pinory-xfsettingsd \
    && apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 download xfce4-settings \
    && dpkg-deb -x xfce4-settings_*.deb extracted \
    && install -m 755 extracted/usr/bin/xfsettingsd /usr/local/bin/xfsettingsd \
    && cp extracted/usr/share/doc/xfce4-settings/copyright /usr/share/doc/pinory-xfsettingsd/copyright \
    && cp -a extracted/etc/xdg/xfce4/xfconf /etc/xdg/xfce4/ \
    && ldd /usr/local/bin/xfsettingsd > libraries.txt \
    && ! grep -q 'not found' libraries.txt \
    && test ! -e /usr/bin/python3 \
    && ln -sf /usr/bin/fdfind /usr/local/bin/fd \
    && apt-get clean \
    && cd /app && rm -rf /tmp/pinory-xfsettingsd /var/lib/apt/lists/*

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

COPY --from=plugin-dependencies /tmp/pinory-plugin-vendor ./resources/extensions/mempalace/vendor

RUN --mount=type=bind,from=build,source=/app/tests/verification,target=/app/tests/verification \
    node /app/tests/verification/verify-production-apps.mjs --runtime-root /app

RUN chmod +x /usr/local/bin/pinory-entrypoint \
    && groupadd --gid 65532 pinory \
    && useradd --uid 65532 --gid 65532 --home-dir /tmp --no-create-home pinory

VOLUME ["/data"]
EXPOSE 30143
ARG PINORY_GIT_COMMIT=unknown
LABEL org.opencontainers.image.revision="${PINORY_GIT_COMMIT}" \
      io.pinory.source-commit="${PINORY_GIT_COMMIT}"
ENTRYPOINT ["pinory-entrypoint"]

