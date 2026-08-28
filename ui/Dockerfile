# --- Build stage -----------------------------------------------------------
FROM node:20-alpine AS build
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install

COPY . .
RUN npm run build

# --- Runtime stage ---------------------------------------------------------
# The BFF (server/index.mjs) serves the built bundle AND owns auth + the AG-UI
# proxy, so the runtime is Node. Only production deps are installed.
FROM node:20-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY --from=build /app/dist ./dist
COPY server ./server

EXPOSE 8080
CMD ["node", "server/index.mjs"]
