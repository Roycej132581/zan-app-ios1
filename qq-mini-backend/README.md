# 牛哞哞云 QQ 小程序独立登录后端
AppID 1906591222。QQ_APP_SECRET 仅通过 GitHub Secrets 配置；SESSION_SECRET 由 CI 首次生成并保存在独立 Worker。未配置时登录关闭。真实 QQ code 需本人在开发者工具/真机获得。与 iOS 更新站无关。

首次部署：校验后端健康状态，缺少 AppSecret 时不启用登录。


配置 AppSecret 后重新部署并检查登录服务健康状态。
