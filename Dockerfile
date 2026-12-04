FROM node:22-alpine
WORKDIR /app

COPY package.json server.mjs ./
COPY dist ./dist

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=4173
ENV TRUST_PROXY=1

EXPOSE 4173
CMD ["node", "server.mjs"]
