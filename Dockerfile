# Multi-architecture image: supports Oracle Ampere A1 (linux/arm64) and x86_64.
FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=10000
WORKDIR /opt/app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /opt/app/data && chown -R node:node /opt/app
USER node
EXPOSE 10000
VOLUME ["/opt/app/data"]
CMD ["npm","start"]
