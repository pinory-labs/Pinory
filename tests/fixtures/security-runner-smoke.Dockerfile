FROM docker.m.daocloud.io/library/node:22-bookworm-slim

LABEL io.pinory.supervisor="2"

USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends bubblewrap util-linux \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /workspace /pinory/runtime /pinory/worker /pinory/data /pinory/packages /pinory/shared \
        /pinory/global-agent /pinory/system /pinory/resources /pinory/docs /pinory/global-skills \
        /pinory/extension-runtime /pinory/sdk /pinory/userdata /pinory/host-roots \
    && chmod 1777 /workspace /tmp \
    && groupadd --gid 65532 pinory \
    && useradd --uid 65532 --gid 65532 --home-dir /tmp --no-create-home pinory

USER 65532:65532
WORKDIR /workspace
