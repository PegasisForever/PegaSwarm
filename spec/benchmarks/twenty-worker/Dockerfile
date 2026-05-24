FROM pegasis0/pegaswarm-worker:latest

USER kasm-user

# Node 24 from NodeSource (system-wide on /usr/bin).
# postgresql-client: psql for poking at the Postgres container Twenty spins up
# via docker-compose for local dev / tests.
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - \
    && sudo apt-get install -y --no-install-recommends \
        nodejs \
        postgresql-client \
    && sudo rm -rf /var/lib/apt/lists/*

# Enable corepack and pin Yarn to the version twentyhq/twenty's package.json declares.
RUN sudo corepack enable \
    && corepack prepare yarn@4.13.0 --activate
