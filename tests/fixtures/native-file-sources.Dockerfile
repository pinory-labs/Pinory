FROM pinory-security-runner:supervisor-v4
USER 0:0
RUN apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=20 update \
 && apt-get -o Acquire::Retries=2 -o Acquire::http::Timeout=20 install -y --no-install-recommends rclone fuse3 \
 && rm -rf /var/lib/apt/lists/*
LABEL io.pinory.supervisor="5"
USER 65532:65532
