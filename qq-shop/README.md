# 牛牛购物机器人 1906469503 — V1.0 order engine
Supports personal WeChat, Alipay and QQ Wallet QR payment instructions, manual ledger confirmation, encrypted inventory, unique receipts and idempotent allocation. Payment screenshots are only requests for manual review. The module has no public HTTP routes; the future authenticated admin adapter and verified QQ transport are required before real use. Never commit real card keys, payment codes, database files, or secrets. Keep a backed-up random 32-byte encryption key outside Git. Merchant notifications must be independently verified before calling confirmation. Real QR images, catalog/prices, administrator authorization, QQ AppSecret, delivery adapter and deployment are not configured yet. The current tests use mock card values only. No charges or actual deliveries.

Initial validation: exercise all three payment methods with fake orders and inventory only.


Payment images are loaded from a private runtime directory, with original-byte SHA-256 validation. Use payments.json and wechat.jpeg/alipay.jpeg/qqwallet.jpeg in that directory; never commit actual payment images to this public repo. Payment instructions remain disabled by default. The verified buyer/order and real QQ message transport still need integration. No payment screenshot changes order to paid.


Catalog: QQ等级加速 — 月卡 ¥5 / 季卡 ¥12 / 半年卡 ¥22 / 年卡 ¥45. Initial inventory is zero; ordering without stock is blocked. seedCatalog(shop) imports default prices only for missing SKUs. No service duration claim beyond user-specified tier names; real cards and authenticated bot delivery remain unconfigured.

Private TXT import adapter: importCardText(shop, productId, text), one card per line, UTF-8, up to 5000 lines per batch, no card values in result. Global duplicate detection, independent stock. Trusted admin runtime only; actual admin UI/deployment and real stock still pending. Do not commit live card files or log card values.
