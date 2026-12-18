FROM node:20-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY dashboard ./dashboard
COPY policies ./policies
ENV NODE_ENV=production
CMD ["npm", "start"]
