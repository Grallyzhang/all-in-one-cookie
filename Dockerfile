FROM node:22-alpine
RUN apk add --no-cache openssl

EXPOSE 3000

WORKDIR /app

RUN npm install -g pnpm@11.9.0

COPY . .

RUN pnpm install --frozen-lockfile

RUN pnpm run build

ENV NODE_ENV=production

CMD ["pnpm", "run", "docker-start"]
