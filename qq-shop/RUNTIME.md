# 牛牛购物机器人常驻运行
Requires a real always-on Node.js 22+ host with outbound access to official QQ API and WebSocket endpoints, and to the inventory backend. GitHub Actions is used only for bounded verification; it is not the production runtime. The Cloudflare inventory backend remains independent. No paid host was provisioned.
Run from repo root: node qq-shop/bot-runtime.mjs
Docker build: docker build -f qq-shop/Dockerfile -t niuniu-shop-bot .
Provide SHOP_QQ_BOT_SECRET and three scoped tokens via host secret settings, never a public file. Derive the tokens on a trusted machine with HMAC-SHA256 keyed by SHOP_ADMIN_TOKEN, messages niuniu-shop-bot-availability-v1, niuniu-shop-bot-requests-v1, niuniu-shop-support-v1 respectively. Names SHOP_BOT_AVAILABILITY_TOKEN, SHOP_BOT_REQUEST_TOKEN, SHOP_BOT_SUPPORT_TOKEN. Keep card key and admin token out of bot runtime.
One active instance per AppID, exponential reconnect backoff, token renewal every 55 minutes, SIGTERM shutdown. No live payment or card delivery. Actual 24-hour reliability needs host deployment and verification; the bounded test is not evidence of continuous availability.
