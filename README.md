# zan.78dgw.cn — iOS 套壳 App（ZanApp）

把 `https://zan.78dgw.cn/` 装进 iPhone App 里：Swift + WKWebView 套壳，
打开就是网站，登录状态靠 Cookie 保持，不用每次重新登录。

> ⚠️ 重要：本机是 Linux，没有 Mac / Xcode，**无法在这台机器上直接编出 IPA**。
> IPA 必须走 GitHub Actions 的 macOS runner，用你自己的苹果证书签名后自动生成，
> 你在 Actions 里下载 `.ipa` 再装到手机上。
> **证书 / 私钥 / .p12 密码绝不要发到聊天里，也不要提交进仓库**——只放进
> GitHub 仓库的 Secrets 里（下面第 3 步）。

## 工程说明

| 项目 | 内容 |
| --- | --- |
| 语言 / 框架 | Swift 5，UIKit + WKWebView |
| 入口 | `ZanApp/AppDelegate.swift`、`ZanApp/SceneDelegate.swift` |
| 主界面 | `ZanApp/ViewController.swift`：加载 `https://zan.78dgw.cn/` |
| Bundle ID | `cn.78dgw.zan` |
| 最低系统 | iOS 15.0 |
| Scheme / Target | `ZanApp` |

功能：

- WKWebView 加载 zan.78dgw.cn，Cookie / 缓存 / 本地存储持久化（`WKWebsiteDataStore.default()`），登录不丢失
- 底部工具栏：返回、前进、刷新、分享；支持手势左右滑返回/前进
- 下拉刷新；顶部加载进度条
- 电话 / 邮件 / QQ / 微信等外部协议交给系统打开
- 加载失败弹提示，可点重试

## Bundle ID 说明（先看这段再签名）

工程 Bundle ID 是 **`cn.78dgw.zan`**。

你的描述文件（.mobileprovision）里的 App ID **必须和它一致**，
即 `Entitlements.application-identifier` 应为 `<你的 TeamID>.cn.78dgw.zan`，
否则 archive / 签名一定失败，报错类似
`No profiles for 'cn.78dgw.zan' were found` 或 `provisioning profile doesn't match`。

- 如果你的证书 / 描述文件本来就是给另一个 App ID（如 `cn.xxx.xxx`）的：
  把 `ZanApp.xcodeproj/project.pbxproj` 里的两处 `PRODUCT_BUNDLE_IDENTIFIER = cn.78dgw.zan;`
  改成你的 App ID，同时把 workflow 里 `cn.78dgw.zan`（ExportOptions.plist 生成处）
  改成同一个，再重新 push。
- 通配符描述文件（App ID 为 `*`）一般也能用，但仍建议用明确的 App ID。

## 第 1 步：建仓库、传工程

1. 在 GitHub 上新建仓库 **`Roycej132581/zan-app-ios`**（公开或私有都可以）。
2. 把本工程传到仓库的 `main` 分支（不要传 `.p12`、`.mobileprovision`、密码，
   `.gitignore` 已屏蔽这些文件）。
3. 传完确认仓库里有：`ZanApp.xcodeproj/`、`ZanApp/`、`README.md`、
   `.github/workflows/ios.yml`。

> 安卓那个仓库（music-app-android）正在另一個任务里传，不要把两个工程传到同一个仓库里。

## 第 2 步：准备证书和描述文件（在你自己的 Mac / 苹果开发者账号里做）

你需要：

1. **.p12 证书文件**：在钥匙串访问里找到你的开发者证书
   （Apple Development 或 Apple Distribution），右键导出为 `.p12`，
   导出时设一个密码（这就是下面的 `P12_PASSWORD`）。
2. **.mobileprovision 描述文件**：在苹果开发者网站
   （Certificates, Identifiers & Profiles → Profiles）下载，
   App ID 必须是 `cn.78dgw.zan`（或按上面说明改 Bundle ID），
   类型建议 Development（自己装机测试用）。
   如果是 Distribution 证书 + App Store 描述文件，见下面“上架 / 发布证书”一节。
3. 在电脑上把两个文件转成 base64（Mac 终端）：

```bash
base64 -i 你的证书.p12 | tr -d '\n' | pbcopy        # 复制出来，粘贴到 Secrets
base64 -i 你的描述文件.mobileprovision | tr -d '\n' | pbcopy
```

## 第 3 步：配 GitHub Secrets（4 项，缺一不可）

仓库页面 → **Settings → Secrets and variables → Actions → New repository secret**，
逐项新建（名字必须一字不差，值里不要带多余空格/换行）：

| Secret 名 | 值 |
| --- | --- |
| `BUILD_CERTIFICATE_BASE64` | .p12 文件的 base64（第 2 步转出来的那串） |
| `P12_PASSWORD` | .p12 的导出密码 |
| `BUILD_PROVISION_PROFILE_BASE64` | .mobileprovision 文件的 base64 |
| `KEYCHAIN_PASSWORD` | 临时钥匙串密码，自己定一个强密码即可，不用和苹果账号密码相同 |

配好后 push 一次代码（或在 Actions 页点 Run workflow），workflow 会自动跑。

> Secrets 配错 / 缺失时，workflow 会在第一步就明确报错退出，
> **不会**静默出一个未签名包冒充已签名 IPA。

## 第 4 步：等编译、下载 IPA

1. 打开仓库的 **Actions** 页，等 **iOS IPA** 任务变绿。
   首次编译约 5–15 分钟（要下载 Xcode 工具链、装证书、archive）。
2. 在运行详情页底部 **Artifacts** 下载 `ZanApp-ipa`，解压得到 `ZanApp.ipa`。
3. 保留 30 天，过期要重新跑一次 workflow。

## 第 5 步：安装到 iPhone

Development 签名的 IPA 不能直接像 App Store 那样点开装，
常用方法（二选一）：

- **AltStore / SideStore**：电脑 + 手机装 AltStore，把 `.ipa` 拖进去安装，
  每 7 天需用自己的 Apple ID 重新签名一次（免费个人账号的限制）。
- **Apple Configurator 2**（Mac）：手机连 Mac，Configurator 里把 `.ipa` 拖到手机上安装。
- 想长期、不反复重签：用 TestFlight / App Store 上架流程（需要发布证书和 App Store 描述文件，见下节）。

装好后第一次打开：设置 → 通用 → VPN 与设备管理 → 信任你的开发者证书，
再打开 App 就是 zan.78dgw.cn。

## 发布证书 / 上架 App Store（可选）

如果你的证书是 **Apple Distribution**：

1. workflow 里的 `CODE_SIGN_IDENTITY="Apple Development"` 改成
   `"Apple Distribution"`；
2. ExportOptions.plist 生成处的 `method` 由 `development` 改为
   `app-store-connect`；
3. 描述文件换成 App Store 类型的。
4. 改完 push，重新跑 Actions，出包后走 TestFlight / App Store Connect 上架。

## 常见报错

| 报错 | 原因 / 做法 |
| --- | --- |
| `缺少签名 Secrets: ...` | 4 项 Secrets 没配全，到 Settings → Secrets 里补齐再重跑 |
| `No profiles for 'cn.78dgw.zan' were found` / `provisioning profile doesn't match` | 描述文件的 App ID 和 Bundle ID 不一致，见上面“Bundle ID 说明” |
| `No signing certificate "iOS Development" found` | .p12 导错了证书，或 P12_PASSWORD 错了，重新导出 .p12 再配 Secrets |
| `The executable was signed with invalid entitlements` | 描述文件和证书类型不匹配（如 Development 证书配了 App Store 描述文件），换成同类型的一对 |
| `Code signing is required for product type 'Application'` | 证书没装进钥匙串，看 Actions 日志里 `security find-identity` 那步有没有列出你的证书 |
| 安装后打开闪退 / “无法验证 App” | 证书过期、描述文件过期，或没在设置里信任开发者证书，重新签名 / 信任后重试 |
| `xcodebuild: error: Scheme ZanApp is not currently configured for the build action` | 工程文件损坏，重新下载本仓库的工程，不要只传部分文件 |

## 本地用 Xcode 打开（有 Mac 时）

1. 解压工程，双击 `ZanApp.xcodeproj`。
2. 选中 Target → Signing & Capabilities，勾选 Automatically manage signing，
   选你的 Team，Bundle ID 保持 `cn.78dgw.zan`。
3. 连 iPhone，点 Run 即可装到手机上测试（不用等 GitHub Actions）。

## 文件结构

```text
zan-ios-app/
├── ZanApp.xcodeproj/project.pbxproj   # Xcode 工程文件
├── ZanApp/
│   ├── AppDelegate.swift
│   ├── SceneDelegate.swift
│   ├── ViewController.swift          # WKWebView 主界面
│   ├── Info.plist
│   ├── Assets.xcassets/              # 占位图标（请替换成真实 1024 图）
│   └── Base.lproj/LaunchScreen.storyboard
├── .github/workflows/ios.yml         # GitHub Actions：Mac 编译 + 签名出 IPA
├── .gitignore
└── README.md
```

图标目前是占位（Xcode 里 AppIcon 为空槽位）：正式发布前在
`Assets.xcassets/AppIcon.appiconset` 里放一张 1024×1024 的 PNG，
否则 App Store 审核会因为缺图标打回。
