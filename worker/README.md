# PegaSwarm Worker Docker Image

`pegasis0/pegaswarm-worker:latest`

## Image Hierarchy

- `pegasis0/claude-worker:base` - Created manually from `kasmweb/ubuntu-jammy-dind:1.18.0` with the following customizations:
  1. In settings, change taskbar to bottom, reduce workspace count to 1, and remove workspace switcher from task bar
  2. Install papirus icon theme from https://github.com/PapirusDevelopmentTeam/papirus-icon-theme
  3. Download zorin blue light theme from https://github.com/ZorinOS/zorin-desktop-themes/releases/tag/5.2.2 and install to /usr/share/themes/
  4. Set terminal theme to white
  5. Run "ln -s /home/kasm-user/ Home" under ~/Desktop
  6. Reorganize desktop
  7. Change desktop background

- `pegasis0/pegaswarm-worker:latest` - Built on top of `:base` via [`Dockerfile`](./Dockerfile). Includes:
  - Kasm VNC Server (custom fork v1.5.6, patched to work in iframe without SSL)
  - Ubuntu 22.04 LTS with XFCE Desktop Environment, fixed 1080p resolution at 15fps
  - tmux, git, ripgrep, ffmpeg, build-essential
  - GitHub CLI (`gh`), authenticated via `GITHUB_TOKEN` env var
  - [opencode](https://opencode.ai) — the AI coding agent that runs inside the container
  - [computer-use MCP](https://github.com/PegasisForever/computer-use) at `~/.local/bin/computer-use`
  - Docker in Docker (from base image)

## How It Works

The container is fully managed by the [`backend`](../apps/backend). `DockerAgent.ts` drives the full lifecycle:

1. Pulls and creates the container (with optional GPU/DRI passthrough when `withDesktop` is set)
2. Waits for the container health check to pass (KasmVNC ready)
3. Gets the container's IP address
4. Writes opencode auth credentials to `~/.local/share/opencode/auth.json`
5. Clones the target GitHub repository via `gh repo clone`
6. Starts an opencode HTTP server on port 4096 inside the container
7. Sends the prompt via the opencode SDK and waits for a structured JSON response

The container is ephemeral — it is removed after the agent task completes or fails.

## Container Initialization

The container starts KasmVNC and the XFCE desktop environment via `vnc_startup.sh`. There is no additional init process; all agent setup (repo clone, opencode server start, prompt execution) is performed by the backend after the health check passes.

### Health Check

`healthcheck.py` polls `~/vnc_startup.log` for `"Stream Connected:"` to confirm KasmVNC is fully ready. Once seen, it creates a flag file so subsequent checks pass immediately.

## Credentials

Credentials are injected by the backend at runtime — not pre-configured in the image:

| Credential      | How provided                                           |
| --------------- | ------------------------------------------------------ |
| `GITHUB_TOKEN`  | Injected as an environment variable for `gh` CLI auth  |
| `OPENCODE_AUTH` | Written to `~/.local/share/opencode/auth.json`         |

## Ports

- KasmVNC runs on port `6901` inside the container (websocket, no SSL, basic auth disabled)
- opencode server runs on port `4096` when started by the backend

## Build

```bash
cd worker
bash build.sh
```

## Run Standalone

This container is intended to be managed by [`backend`](../apps/backend). For manual testing you can start it with:

```bash
docker run --rm -d \
  --shm-size=512m \
  --privileged \
  -e GITHUB_TOKEN=ghp_xxx \
  pegasis0/pegaswarm-worker:latest
```

Note: `--privileged` is required for Docker in Docker.

After the container is running, the desktop is accessible at `http://<container-ip>:6901/`.
