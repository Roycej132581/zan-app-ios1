FROM node:22-alpine
WORKDIR /app
COPY --chown=node:node qq-shop/catalog.json qq-shop/bot-menu.mjs qq-shop/bot-inventory.mjs qq-shop/bot-support.mjs qq-shop/bot-delivery.mjs qq-shop/bot-requests.mjs qq-shop/bot-session.mjs qq-shop/bot-runtime.mjs qq-shop/bot-group.mjs qq-shop/bot-group-pickup.mjs qq-shop/bot-monitor.mjs ./
USER node
STOPSIGNAL SIGTERM
CMD ["node","bot-runtime.mjs"]
