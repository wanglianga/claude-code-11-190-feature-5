FROM node:22-alpine AS build
WORKDIR /app
# Python + fonttools subset the CJK font embedded in each printable card PDF.
RUN apk add --no-cache python3 py3-pip && pip install --no-cache-dir --break-system-packages fonttools
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run font && npm run bake && npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY tools/serve.mjs ./tools/serve.mjs
COPY --from=build /app/release ./release
EXPOSE 8765
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8765/ >/dev/null || exit 1
CMD ["node", "tools/serve.mjs", "--port", "8765", "--dir", "release"]
