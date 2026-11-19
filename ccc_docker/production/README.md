# Production UI image

Inference stays on the host (Metal / GPU): `llama-server`, the coordinator and
the C++ proxy on port **3002**. Only the React UI goes in a container: a static
Vite build served by nginx, which forwards `/api/*` to the host proxy.

| File | Role |
|---|---|
| `Dockerfile` | Builds `UI/` with `VITE_API_BASE=/api`, then serves `build/` from `nginx:1.27-alpine` |
| `nginx.conf` | Static files on port 80; `/api/` → `http://host.docker.internal:3002/api/` |
| `docker-compose.prod.yml` | One service, `swarm-ui`, on port 80, with `host.docker.internal:host-gateway` |

## 1. Host: start the stack

```bash
MATRIX_ALLOWED_ORIGINS=http://localhost ./ccc_scripts/brewctl up --no-index
```

The UI is served from `http://localhost` (port 80), so the browser sends that
as its `Origin`. The proxy's origin rule (`origin_gate.h`) allows only the dev
UI's `http://localhost:<ui port>` unless `MATRIX_ALLOWED_ORIGINS` lists the
extra origin, so without it every write (Launch, roster saves) gets a 403.

## 2. Container: build and run

From the repository root:

```bash
docker compose -f ccc_docker/production/docker-compose.prod.yml build
docker compose -f ccc_docker/production/docker-compose.prod.yml up -d
```

Open **http://localhost**.

## Notes

- **Proxy port.** If `MATRIX_PROXY_PORT` is not 3002, change `proxy_pass` in
  `nginx.conf` to match and rebuild.
- **Bind host.** The stack binds `127.0.0.1`. Docker Desktop (macOS) forwards
  `host.docker.internal` to the host. On Linux, `host-gateway` is the bridge
  address, which a loopback-only proxy does not answer; there the proxy needs a
  bind the bridge can reach (`MATRIX_BIND_HOST`), which also exposes it, with
  no auth, to anything else that can reach that address.
- **`VITE_API_BASE`** is inlined at build time (`/api` here). The dev server
  (`npm start`) talks to `http://localhost:3002` directly instead.
