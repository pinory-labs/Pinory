ARG NODE_IMAGE=docker.m.daocloud.io/library/node:22-bookworm-slim
ARG RUNNER_BASE_IMAGE=docker.m.daocloud.io/library/debian:bookworm-slim
# Build the fixed upstream version once, including its SMB error-return fix.
# Compiler is build-only; a prepared Runner needs no runtime downloads.
ARG FILE_PROTOCOL_BUILDER_IMAGE=docker.m.daocloud.io/library/golang:1.27-alpine
FROM ${FILE_PROTOCOL_BUILDER_IMAGE} AS pinory-file-protocols
ARG FILE_PROTOCOL_GOPROXY=https://goproxy.cn,direct
ENV GOPROXY=${FILE_PROTOCOL_GOPROXY}
RUN go mod download github.com/rclone/rclone@v1.76.0 \
    && cp -a /go/pkg/mod/github.com/rclone/rclone@v1.76.0 /build \
    && chmod -R u+w /build
COPY docker/rclone-smb-pool-fix.go /tmp/fix-smb.go
WORKDIR /build
RUN go run /tmp/fix-smb.go -- /build/backend/smb/smb.go \
    && CGO_ENABLED=0 GOMAXPROCS=2 go build -p 2 -trimpath \
       -ldflags '-s -w -X github.com/rclone/rclone/fs.Version=v1.76.0-pinory.1' -o /rclone .
FROM ${NODE_IMAGE} AS pinory-dependencies

WORKDIR /pinory
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches
COPY scripts/pnpm.mjs ./scripts/pnpm.mjs
RUN node scripts/pnpm.mjs install --prod --frozen-lockfile --ignore-scripts

FROM ${RUNNER_BASE_IMAGE}

ARG DEBIAN_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian
ARG DEBIAN_SECURITY_MIRROR=http://mirrors.tuna.tsinghua.edu.cn/debian-security

# Build as pinory-security-runner:supervisor-v6, then save the image in Settings > Permissions.
# Keep the image limited to system libraries and Pinory's own JavaScript dependencies.
LABEL io.pinory.supervisor="6"
LABEL io.pinory.runtime.browser="true"
WORKDIR /pinory
# Chromium's Debian dependencies may install a system Python helper. The
# extension Python runtime still comes from Pinory's external runtime mount.
RUN sed -i \
      -e "s#http://deb.debian.org/debian-security#${DEBIAN_SECURITY_MIRROR}#g" \
      -e "s#http://deb.debian.org/debian#${DEBIAN_MIRROR}#g" \
      /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 update \
    && apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20 install -y --no-install-recommends ca-certificates libatomic1 bash bubblewrap util-linux fuse3 squashfs-tools squashfuse chromium tigervnc-standalone-server tigervnc-common xfwm4 xfce4-settings xfdesktop4 xfce4-panel dbus-x11 xauth x11-utils x11-xserver-utils x11-xkb-utils fonts-dejavu-core fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*
COPY --from=pinory-dependencies /pinory/node_modules ./node_modules
COPY --from=pinory-file-protocols /rclone /usr/bin/rclone
COPY --from=pinory-file-protocols /build/COPYING /usr/share/licenses/rclone/COPYING
RUN mkdir -p /workspace /pinory/runtime /pinory/worker /pinory/data /pinory/packages /pinory/shared /pinory/global-agent /pinory/system /pinory/resources /pinory/docs /pinory/global-skills /pinory/extension-runtime /pinory/sdk /pinory/userdata \
    && chmod 1777 /workspace \
    && groupadd --gid 65532 pinory \
    && useradd --uid 65532 --gid 65532 --home-dir /tmp --no-create-home pinory
USER 65532:65532
WORKDIR /workspace
