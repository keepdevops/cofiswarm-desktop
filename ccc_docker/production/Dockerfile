# Production: static React app behind nginx; API proxied to host Matrix proxy :3002
# Build (from repo root): docker compose -f ccc_docker/production/docker-compose.prod.yml build
# Run:  see ccc_docker/production/docker-compose.prod.yml

FROM node:24-alpine AS build

WORKDIR /app

# --ignore-scripts skips the postinstall binary download (ccc_scripts/postinstall.mjs);
# the static UI build only needs node_modules, not the platform binaries.
COPY package.json package-lock.json* ./
RUN npm ci --ignore-scripts

COPY vite.config.mjs ./
COPY ccc_ui ./ccc_ui
# stackPorts.js imports the port defaults from here.
COPY ccc_config/stack-defaults.json ./ccc_config/stack-defaults.json

# Same-origin API via nginx → host proxy (inlined by Vite at build time)
ARG VITE_API_BASE=/api
ENV VITE_API_BASE=$VITE_API_BASE

RUN npm run build

FROM nginx:1.27-alpine

COPY ccc_docker/production/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/build /usr/share/nginx/html

RUN chown -R nginx:nginx /usr/share/nginx/html && \
    chmod -R g+r /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
