FROM alpine:3.20

# git (ships git-daemon), GitHub CLI, and CA certs for HTTPS to github.com
RUN apk add --no-cache git github-cli ca-certificates

ENV REPO_DIR=/srv/repos
RUN mkdir -p "$REPO_DIR"

COPY entrypoint.sh /usr/local/bin/entrypoint.sh
COPY healthcheck.sh /usr/local/bin/healthcheck.sh
RUN chmod +x /usr/local/bin/entrypoint.sh /usr/local/bin/healthcheck.sh

# git:// protocol port
EXPOSE 9418

# End-to-end check: actually speak the git protocol to the daemon and
# list refs. This verifies the process is up AND the repo is exported.
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
  CMD /usr/local/bin/healthcheck.sh

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]