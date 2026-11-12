ARG NODE_IMAGE=docker.m.daocloud.io/library/node:22-bookworm-slim
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
ARG NPM_CONFIG_REGISTRY=https://registry.npmjs.org
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY scripts/pnpm.mjs ./scripts/pnpm.mjs
RUN node scripts/pnpm.mjs install --frozen-lockfile --ignore-scripts

FROM deps AS build
COPY . .
RUN test ! -e /app/docs/research && test ! -e /app/.pi \
    && node scripts/install-bundled-extension-dependencies.mjs \
    && node scripts/pnpm.mjs run check \
    && find /app/resources -type d -name node_modules -prune -exec rm -rf -- {} +
RUN node scripts/pnpm.mjs run build
RUN bash -o pipefail -c 'tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - build resources docs | sha256sum | cut -d " " -f1 > /app/.pinory-image-assets-id'

FROM deps AS production-deps
RUN node scripts/pnpm.mjs prune --prod --ignore-scripts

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
    && apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 install -y --no-install-recommends ca-certificates docker.io xz-utils git ripgrep fd-find tigervnc-standalone-server tigervnc-common xfwm4 xfdesktop4 xfce4-panel xfconf libxklavier16 libupower-glib3 dbus-x11 xauth x11-utils x11-xserver-utils x11-xkb-utils fonts-dejavu-core fonts-noto-cjk libnss3 libatk-bridge2.0-0 libgbm1 libasound2 \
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
COPY --from=build /app/.pinory-image-assets-id ./.pinory-image-assets-id
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/README.md ./README.md
# Keep the small sandbox image build recipe and its dependency inputs in the
# release image.  This lets a NAS install prepare its isolated runner without
# needing the source checkout mounted into the Pinory container.
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/pnpm-lock.yaml ./pnpm-lock.yaml
COPY --from=build /app/pnpm-workspace.yaml ./pnpm-workspace.yaml
COPY --from=build /app/patches ./patches
COPY --from=build /app/scripts/pnpm.mjs ./scripts/pnpm.mjs
COPY --from=build /app/docker/security-runner.Dockerfile ./docker/security-runner.Dockerfile
COPY --from=build /app/docker/rclone-smb-pool-fix.go ./docker/rclone-smb-pool-fix.go
COPY docker/entrypoint.sh /usr/local/bin/pinory-entrypoint

RUN --mount=type=bind,from=build,source=/app/tests/verification,target=/app/tests/verification \
    test ! -e /app/docs/research \
    && test -z "$(find /app/resources -type d -name node_modules -print -quit)" \
    && node /app/tests/verification/verify-production-apps.mjs --runtime-root /app

RUN chmod +x /usr/local/bin/pinory-entrypoint \
    && groupadd --gid 65532 pinory \
    && useradd --uid 65532 --gid 65532 --home-dir /tmp --no-create-home pinory

VOLUME ["/data"]
EXPOSE 30143
ARG PINORY_GIT_COMMIT=unknown
LABEL org.opencontainers.image.revision="${PINORY_GIT_COMMIT}" \
      io.pinory.source-commit="${PINORY_GIT_COMMIT}"
ENTRYPOINT ["pinory-entrypoint"]

