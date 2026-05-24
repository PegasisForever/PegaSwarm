FROM pegasis0/pegaswarm-worker:latest

USER kasm-user

# Node 24 from NodeSource (system-wide on /usr/bin).
# saleor-dashboard pins node ">=24 <25" and pnpm 10.28.2.
RUN curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash - \
    && sudo apt-get install -y --no-install-recommends \
        nodejs \
    && sudo rm -rf /var/lib/apt/lists/*

# Enable corepack and pin pnpm to the version saleor-dashboard's package.json declares.
RUN sudo corepack enable \
    && corepack prepare pnpm@10.28.2 --activate
