# StockFlow Cloud - one container that serves the API and the built frontend.
#
#   docker build -t stockflow-cloud .
#   docker run -p 4000:4000 --env-file backend/.env stockflow-cloud
#
# Settings come from environment variables (see backend/.env.example); no
# secrets are baked into the image.

# ---- build the frontend ----
FROM node:22-alpine AS build
WORKDIR /app
# Don't download a MongoDB binary during install: a deployed server uses MONGO_URI.
ENV MONGOMS_DISABLE_POSTINSTALL=1
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --no-audit --no-fund
COPY frontend frontend
RUN npm run build -w frontend

# ---- runtime ----
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production MONGOMS_DISABLE_POSTINSTALL=1 PORT=4000
COPY package.json package-lock.json ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
RUN npm ci --omit=dev --workspace backend --include-workspace-root=false --no-audit --no-fund && npm cache clean --force
COPY backend/src backend/src
# Code shared with the Tally Bridge (Tally XML helpers).
COPY shared shared
COPY --from=build /app/frontend/dist frontend/dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1
CMD ["node", "backend/src/server.js"]
