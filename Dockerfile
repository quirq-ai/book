# The booking page as one container for XO Launchpad (built from the repo by GitHub Actions).
# Settings come from environment variables (see deploy.json); private token files are excluded.
ARG BASE_IMAGE=node:22-alpine
FROM ${BASE_IMAGE}
WORKDIR /app/srv
COPY package.json ./
COPY src ./src
COPY public ./public
COPY config ./config
ENV NODE_ENV=production PORT=3000 DATA_DIR=/app/data
RUN mkdir -p /app/data
EXPOSE 3000
VOLUME ["/app/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
# Starts as root only to take ownership of the /app/data disk, then runs as the node user.
CMD ["node", "src/server.js"]
