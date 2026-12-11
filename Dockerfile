FROM node:20-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .
ENV PORT=8080 NODE_ENV=production
EXPOSE 8080
CMD ["sh", "entrypoint.sh"]
