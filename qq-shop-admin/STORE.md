# 牛哞哞商城 V2.2
原管理后台地址不变。认证后在商品管理编辑名称、售价、简介和图片。图片在本机缩小后编码为 JPEG。修改名称或价格、新增商品会保留草稿，只有与已验证的支付记录匹配才发布。使用已有的支付宝管理流程完成未付款验证后，重新载入并保存商品。不要自动暂停营业或创建支付探测订单。卡密按原商品编码导入。库存预留、支付核验、发卡和取消仍使用同一 Inventory。
商城入口 https://qq.qqniu.cn/ ，备用入口 https://niuniu-qq-shop-admin.roycej132.workers.dev/mall/ 。群机器人容器需单独更新并配置 SHOP_WEB_URL=https://qq.qqniu.cn 后才会显示链接。不得在群里发送取件码。未支付的订单在 4 分钟后申请取消，只有确认关闭才释放库存。
测试使用 Node 24，运行 node --test test-*.mjs ../qq-shop/bot-*.test.mjs 。上线使用原 Worker、原密钥及原回调地址。单独关闭网页新订单可设置 SHOP_WEB_CHECKOUT=false，保留提卡、原有回调和历史订单查询。
