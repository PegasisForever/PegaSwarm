FROM pegasis0/claude-worker:base

USER kasm-user

RUN sudo apt-get update && sudo apt-get install -y \
    tmux \
    build-essential \
    git \
    ripgrep \
    ffmpeg \
    unzip

# patched kasmvncserver for running in iframe & default local scaling
RUN wget https://github.com/PegasisForever/KasmVNC/releases/download/v1.5.6/kasmvncserver_1.5.6-1_amd64.deb && \
    sudo env DEBIAN_FRONTEND=noninteractive dpkg --force-confdef --force-confold -i kasmvncserver_1.5.6-1_amd64.deb && \
    rm kasmvncserver_1.5.6-1_amd64.deb

# GH CLI
# auth using GITHUB_TOKEN
RUN (type -p wget >/dev/null || (sudo apt update && sudo apt install wget -y)) \
    && sudo mkdir -p -m 755 /etc/apt/keyrings \
    && out=$(mktemp) && wget -nv -O$out https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    && cat $out | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg > /dev/null \
    && sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && sudo mkdir -p -m 755 /etc/apt/sources.list.d \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
    && sudo apt update \
    && sudo apt install gh -y

# opencode
RUN curl -fsSL https://opencode.ai/install | bash

# Cursor CLI
RUN curl -fsSL https://cursor.com/install | bash

# cursor-sdk-server (install script bundles portable Node.js 24)
RUN curl -fsSL https://raw.githubusercontent.com/PegasisForever/cursor-sdk-server/main/scripts/install.sh | bash -s -- 0.5.2

# computer use mcp
RUN mkdir -p ~/.local/bin/ && \
    curl -L -o ~/.local/bin/computer-use \
    https://github.com/PegasisForever/computer-use/releases/latest/download/computer-use-linux-x86_64 && \
    chmod +x ~/.local/bin/computer-use

# comment-md mcp
RUN curl -L -o ~/.local/bin/comment-md \
https://github.com/PegasisForever/comment-md/releases/latest/download/comment-md-linux-x64 && \
chmod +x ~/.local/bin/comment-md

# s3-upload mcp
RUN curl -L -o ~/.local/bin/s3-upload-mcp \
https://github.com/PegasisForever/s3-upload-mcp/releases/latest/download/s3-upload-linux-x86_64 && \
chmod +x ~/.local/bin/s3-upload-mcp

# local-deploy mcp
RUN curl -L -o ~/.local/bin/local-deploy-mcp \
https://github.com/PegasisForever/local-deploy/releases/latest/download/local-deploy-mcp && \
chmod +x ~/.local/bin/local-deploy-mcp

# external-communications: Python CLI for question-thread + GitHub-PR polling.
# Replaces the cursor MCP path for long-blocking ask-question / wait-for-reply
# calls — the cursor MCP transport's ~60s per-tool-call cap makes those
# unreliable. Agents run this as a subprocess and block on stdout.
COPY --chown=kasm-user:kasm-user external-communications /home/kasm-user/.local/bin/external-communications
RUN chmod +x /home/kasm-user/.local/bin/external-communications

# portable node 24 (used by chrome-devtools-mcp wrapper)
RUN mkdir -p ~/.local/lib/node24 \
    && curl -fsSL https://nodejs.org/dist/v24.15.0/node-v24.15.0-linux-x64.tar.xz \
        | tar -xJ -C ~/.local/lib/node24 --strip-components=1

# chrome-devtools mcp wrapper + pre-warmed install (wrapper still handles the install-on-miss case)
ENV PUPPETEER_SKIP_DOWNLOAD=true
COPY --chown=kasm-user:kasm-user chrome-devtools-mcp.sh /home/kasm-user/.local/bin/chrome-devtools-mcp
RUN chmod +x ~/.local/bin/chrome-devtools-mcp \
    && mkdir -p ~/.cache/chrome-devtools-mcp \
    && PATH="$HOME/.local/lib/node24/bin:$PATH" \
        ~/.local/lib/node24/bin/npm \
        --prefix ~/.cache/chrome-devtools-mcp \
        install --omit=dev --no-audit --no-fund chrome-devtools-mcp@latest

# patched vnc_startup.sh and config to not use ssl
COPY vnc_startup.sh /dockerstartup/vnc_startup.sh
COPY kasmvnc.yaml /etc/kasmvnc/kasmvnc.yaml

ENV PATH="/home/kasm-user/.local/bin:$PATH"

# set default resolution and frame rate, and disable basic auth
ENV VNC_RESOLUTION=1920x1080
ENV MAX_FRAME_RATE=15
ENV VNCOPTIONS="${VNCOPTIONS} -disableBasicAuth"


# kasm docker cleans /tmp on startup, we need to wait until the flag disappears
RUN sudo rm -rf /tmp/*
RUN touch /tmp/monitor_flag

# General config
RUN sudo usermod --shell /bin/bash kasm-user
COPY --chown=kasm-user:kasm-user tmux.conf /home/kasm-user/.tmux.conf
COPY --chown=kasm-user:kasm-user bashrc /home/kasm-user/.bashrc
RUN rm /home/kasm-user/.bash_history
RUN rm -rf /home/kasm-user/.vnc

ENV PEGASWARM=1

COPY --chown=kasm-user:kasm-user healthcheck.py /home/kasm-user/healthcheck.py
HEALTHCHECK --interval=1s --timeout=3s --start-period=30s --retries=3 \
  CMD python3 /home/kasm-user/healthcheck.py
