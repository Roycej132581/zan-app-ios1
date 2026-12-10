# V6.3 客服远程配置

在正式更新接口 v5.json 中加入可选 support 对象。不需要改变 build/version 就能调整已经安装 V6.3 的客户端客服资料。App 启动和回到前台时会重新获取。

```json
{
  "support": {
    "enabled": true,
    "qq": null,
    "wechat": null,
    "qqQRURL": null,
    "wechatQRURL": null,
    "hours": null,
    "message": "购买咨询 · 使用帮助 · 售后服务"
  }
}
```

填写真实客服 QQ 和微信号后才能打开相应入口。二维码请先托管到 update.qqniu.cn 的 HTTPS 图片路径，再填入 URL。enabled=false 隐藏客服专区。微信通过复制账号并打开微信实现，不保证直达私人会话；QQ 跳转不支持时复制账号供手动搜索。正式版本号、下载地址及 OTA manifest 必须经过设备测试和发布确认后再修改。
