import UIKit
import SwiftUI
import LocalAuthentication
import Network
import PhotosUI
import ImageIO

struct SupportConfiguration: Decodable {
    let enabled: Bool?
    let qq: String?
    let wechat: String?
    let qqQRURL: String?
    let wechatQRURL: String?
    let hours: String?
    let message: String?

    private func account(_ value: String?, pattern: String) -> String? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines),
              value.range(of: pattern, options: .regularExpression) != nil else { return nil }
        return value
    }

    var qqAccount: String? { account(qq, pattern: "^[0-9]{5,12}$") }
    var wechatAccount: String? { account(wechat, pattern: "^[A-Za-z0-9_-]{5,32}$") }

    func qrURL(_ value: String?) -> URL? {
        guard let value = value, let url = URL(string: value),
              url.scheme == "https", url.host == "update.qqniu.cn",
              url.user == nil, url.password == nil, url.port == nil,
              ["png", "jpg", "jpeg", "webp"].contains(url.pathExtension.lowercased()) else { return nil }
        return url
    }
}

enum NativeHomeCard: String, CaseIterable {
    case business, purchase, advertisement, support, announcement, network
}

struct NativeRemoteConfiguration: Codable {
    var cardOrder: [String]?
    var hiddenCards: [String]?
    var accentColor: String?
    var defaultBackgroundURL: String?
    var homeSubtitle: String?
    var customWallpaperEnabled: Bool?
    var advertisement: FlagshipAdvertisement?
    var messages: [FlagshipNotice]?

    // The built-in campaign remains available before the first remote configuration fetch.
    // An explicit remote enabled=false disables it; a remote URL overrides the default.
    var effectiveAdvertisement: FlagshipAdvertisement {
        var ad = advertisement ?? FlagshipAdvertisement()
        if ad.destinationURL == nil { ad.destinationURL = "https://cg.bai66.cc/" }
        if ad.title == nil { ad.title = "合作推广" }
        if ad.subtitle == nil { ad.subtitle = "点击查看合作推广页面" }
        if ad.buttonTitle == nil { ad.buttonTitle = "立即查看" }
        return ad
    }

    var visibleCards: [NativeHomeCard] {
        let requested = (cardOrder ?? []).compactMap(NativeHomeCard.init(rawValue:))
        let hidden = Set((hiddenCards ?? []).compactMap(NativeHomeCard.init(rawValue:)))
        var result: [NativeHomeCard] = []
        for card in requested + NativeHomeCard.allCases {
            // The business tab and settings remain available regardless of remote configuration.
            if !hidden.contains(card), !result.contains(card) { result.append(card) }
        }
        // Keep the compact sponsored row directly below the purchase card,
        // even when a previously cached remote card order places it elsewhere.
        if result.contains(.advertisement), result.contains(.purchase) {
            result.removeAll { $0 == .advertisement }
            if let purchaseIndex = result.firstIndex(of: .purchase) {
                result.insert(.advertisement, at: purchaseIndex + 1)
            }
        }
        return result
    }

    var accent: Color {
        guard let raw = accentColor, raw.count == 7, raw.first == "#",
              let rgb = UInt32(raw.dropFirst(), radix: 16) else { return .blue }
        return Color(red: Double((rgb >> 16) & 255) / 255,
                     green: Double((rgb >> 8) & 255) / 255,
                     blue: Double(rgb & 255) / 255)
    }

    var backgroundURL: URL? {
        guard let raw = defaultBackgroundURL, raw.utf8.count <= 2048,
              let url = URL(string: raw), url.scheme == "https", url.host == "update.qqniu.cn",
              url.user == nil, url.password == nil, url.port == nil,
              ["png", "jpg", "jpeg", "webp"].contains(url.pathExtension.lowercased()) else { return nil }
        return url
    }

    static let defaults = NativeRemoteConfiguration()
}

struct FlagshipAdvertisement: Codable {
    var enabled: Bool?
    var title: String?
    var subtitle: String?
    var buttonTitle: String?
    var destinationURL: String?
    var imageURL: String?
    var destination: URL? {
        guard let raw = destinationURL, raw.utf8.count <= 2048,
              let url = URL(string: raw), url.scheme == "https",
              let host = url.host, !host.isEmpty, url.user == nil,
              url.password == nil, url.port == nil else { return nil }
        return url
    }
    var image: URL? {
        guard let raw = imageURL, raw.utf8.count <= 2048,
              let url = URL(string: raw), url.scheme == "https", url.host == "update.qqniu.cn",
              url.user == nil, url.password == nil, url.port == nil,
              ["jpg", "jpeg", "png", "webp"].contains(url.pathExtension.lowercased()) else { return nil }
        return url
    }
}
struct FlagshipNotice: Codable, Identifiable {
    let id: String
    let title: String
    let body: String
    var date: String?
    var valid: Bool { !id.isEmpty && id.utf8.count <= 128 && !title.isEmpty && title.utf8.count <= 400 && body.utf8.count <= 12000 }
}
final class NativeStatus: ObservableObject {
    @Published private(set) var remote = NativeRemoteConfiguration.defaults
    func applyRemoteConfiguration(_ value: NativeRemoteConfiguration) {
        remote = value
    }
    @Published private(set) var backgroundImage: UIImage? = WallpaperStore.load()
    @Published var online = false

    func changeBackground(_ data: Data) throws {
        guard let image = UIImage(data: data) else { throw WallpaperStore.Failure.invalidImage }
        try WallpaperStore.save(data)
        backgroundImage = image
    }
    func resetBackground() throws {
        try WallpaperStore.remove()
        backgroundImage = nil
    }
    @Published var networkKnown = false
    @Published var announcement = ""
    @Published var releaseNotes = ""
    @Published var support: SupportConfiguration?
    @Published var purchaseURL = URL(string: "https://m.tb.cn/h.juz8Z1m?tk=oK6o6P9Eh4u")!

    func setPurchaseURL(_ value: String?) {
        guard let value = value, let url = URL(string: value),
              url.scheme == "https", url.host?.lowercased() == "m.tb.cn",
              url.user == nil, url.password == nil, url.port == nil else { return }
        purchaseURL = url
    }
}

class SceneDelegate: UIResponder, UIWindowSceneDelegate, UITabBarControllerDelegate {
    var window: UIWindow?
    private var shield: UIWindow?
    private var needsUnlock = false
    private var authenticating = false
    private let status = NativeStatus()
    private let network = NWPathMonitor()
    private weak var tabs: UITabBarController?
    private weak var business: ViewController?
    private var businessNavigation: UINavigationController?
    private weak var businessShortcut: UIViewController?
    private let lockKey = "niu.native.appLock"
    private let themeKey = "niu.native.theme"

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        let tabs = UITabBarController()
        let web = ViewController()
        let businessNav = UINavigationController(rootViewController: web)
        businessNav.modalPresentationStyle = .fullScreen
        let businessShortcut = UIViewController()
        businessShortcut.view.backgroundColor = .systemBackground
        let home = UIHostingController(rootView: NativeHome(status: status,
            openBusiness: { [weak self] in self?.openBusinessPage() },
            openSettings: { [weak self] in self?.tabs?.selectedIndex = 3 },
            openMessages: { [weak self] in self?.tabs?.selectedIndex = 2 }))
        let settings = UIHostingController(rootView: NativeSettings(status: status,
            checkUpdate: { [weak self] in
                guard let self = self, let web = self.business else { return }
                web.loadViewIfNeeded()
                web.checkUpdate(manual: true)
            },
            setTheme: { [weak self] value in self?.applyTheme(value) },
            enableLock: { [weak self] completion in self?.enableLock(completion: completion) }))
        home.tabBarItem = UITabBarItem(title: "首页", image: UIImage(systemName: "house"), tag: 0)
        businessShortcut.tabBarItem = UITabBarItem(title: "业务", image: UIImage(systemName: "square.grid.2x2"), tag: 1)
        let messages = UIHostingController(rootView: FlagshipMessages(status: status, checkUpdate: { [weak self] in
            guard let web = self?.business else { return }
            web.loadViewIfNeeded()
            web.checkUpdate(manual: true)
        }))
        messages.tabBarItem = UITabBarItem(title: "消息", image: UIImage(systemName: "bell"), tag: 2)
        settings.tabBarItem = UITabBarItem(title: "我的", image: UIImage(systemName: "person.crop.circle"), tag: 3)
        tabs.viewControllers = [home, businessShortcut, messages, settings]
        tabs.delegate = self
        tabs.selectedIndex = 0
        if #available(iOS 26.0, *) {
            // UIKit uses the system Liquid Glass tab bar.
        } else {
            let appearance = UITabBarAppearance()
            appearance.configureWithDefaultBackground()
            tabs.tabBar.standardAppearance = appearance
            tabs.tabBar.scrollEdgeAppearance = appearance
        }
        self.tabs = tabs
        self.business = web
        self.businessNavigation = businessNav
        self.businessShortcut = businessShortcut
        web.onReturnToNativeHome = { [weak self] in self?.returnToNativeHome() }
        web.updatePresenter = { [weak tabs] in
            guard let tabs = tabs else { return nil }
            var vc: UIViewController? = tabs.presentedViewController ?? tabs.selectedViewController
            while true {
                if let presented = vc?.presentedViewController { vc = presented; continue }
                if let nav = vc as? UINavigationController, let visible = nav.visibleViewController, visible !== vc { vc = visible; continue }
                return vc
            }
        }
        web.onUpdateFeed = { [weak self] notes, announcement, purchaseURL, support in
            self?.status.releaseNotes = notes
            self?.status.announcement = announcement ?? ""
            self?.status.setPurchaseURL(purchaseURL)
            self?.status.support = support
        }
        web.onNativeConfiguration = { [weak self] config in
            self?.status.applyRemoteConfiguration(config)
        }
        if let data = UserDefaults.standard.data(forKey: "niu.native.remoteConfig.v1"),
           let cached = try? JSONDecoder().decode(NativeRemoteConfiguration.self, from: data) {
            status.applyRemoteConfiguration(cached)
        }
        window.rootViewController = tabs
        self.window = window
        applyTheme(UserDefaults.standard.string(forKey: themeKey) ?? "system")
        window.makeKeyAndVisible()
        network.pathUpdateHandler = { [weak self] path in
            DispatchQueue.main.async {
                self?.status.online = path.status == .satisfied
                self?.status.networkKnown = true
            }
        }
        network.start(queue: DispatchQueue(label: "niu.network"))
        needsUnlock = UserDefaults.standard.bool(forKey: lockKey)
        if needsUnlock { showShield() }
        else { web.loadViewIfNeeded() }
    }

    // Business is an independent full-screen modal, not a child of the native tabs.
    func tabBarController(_ tabBarController: UITabBarController,
                          shouldSelect viewController: UIViewController) -> Bool {
        if viewController === businessShortcut {
            openBusinessPage()
            return false
        }
        return true
    }

    private func openBusinessPage() {
        guard let tabs = tabs, let nav = businessNavigation,
              !needsUnlock, shield == nil, tabs.presentedViewController == nil,
              nav.presentingViewController == nil else { return }
        tabs.present(nav, animated: true)
    }

    private func returnToNativeHome() {
        guard let tabs = tabs, let nav = businessNavigation,
              nav.presentingViewController != nil else { return }
        tabs.selectedIndex = 0
        nav.dismiss(animated: true)
    }

    private func applyTheme(_ value: String) {
        window?.overrideUserInterfaceStyle = (value == "dark" || value == "gold") ? .dark : value == "light" ? .light : .unspecified
    }

    private func enableLock(completion: @escaping (Bool, String?) -> Void) {
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            completion(false, "请先在系统设置中设置设备密码或 Face ID。")
            return
        }
        authenticating = true
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "启用牛哞哞云应用锁") { [weak self] ok, _ in
            DispatchQueue.main.async {
                self?.authenticating = false
                completion(ok, ok ? nil : "验证未完成，应用锁未启用。")
            }
        }
    }

    private func showShield() {
        guard shield == nil, let scene = window?.windowScene else { return }
        let cover = UIWindow(windowScene: scene)
        cover.windowLevel = .alert + 1
        cover.rootViewController = UIHostingController(rootView: NativeLockScreen(unlock: { [weak self] in self?.unlock() }))
        shield = cover
        cover.makeKeyAndVisible()
    }

    private func hideShield() {
        shield?.isHidden = true
        shield = nil
        window?.makeKey()
    }

    private func unlock() {
        guard needsUnlock, !authenticating else { return }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            // If system authentication was removed, avoid exposing a previously locked session.
            let alert = UIAlertController(title: "无法验证设备身份", message: "请在系统设置恢复设备密码后重试。", preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "确定", style: .default))
            shield?.rootViewController?.present(alert, animated: true)
            return
        }
        authenticating = true
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "解锁牛哞哞云") { [weak self] ok, _ in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.authenticating = false
                if ok {
                    self.needsUnlock = false
                    self.hideShield()
                    self.business?.loadViewIfNeeded()
                    self.business?.checkUpdate(manual: false)
                }
            }
        }
    }

    func sceneWillResignActive(_ scene: UIScene) {
        if UserDefaults.standard.bool(forKey: lockKey), !authenticating { showShield() }
    }
    func sceneDidEnterBackground(_ scene: UIScene) {
        if UserDefaults.standard.bool(forKey: lockKey) {
            needsUnlock = true
            showShield()
        }
    }
    func sceneDidBecomeActive(_ scene: UIScene) {
        if authenticating { return }
        if needsUnlock { showShield(); unlock() }
        else {
            hideShield()
            if business?.isViewLoaded == true { business?.checkUpdate(manual: false) }
        }
    }
    func sceneDidDisconnect(_ scene: UIScene) { network.cancel() }
}

private enum WallpaperStore {
    enum Failure: Error { case invalidImage }
    private static func file() throws -> URL {
        var folder = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("NativeWallpaper", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        return folder.appendingPathComponent("wallpaper.jpg")
    }
    static func load() -> UIImage? {
        guard let url = try? file() else { return nil }
        return UIImage(contentsOfFile: url.path)
    }
    static func save(_ data: Data) throws {
        try data.write(to: file(), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    static func remove() throws {
        let url = try file()
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }
    static func prepare(_ url: URL) -> Data? {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              let thumbnail = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 2048
              ] as CFDictionary) else { return nil }
        return UIImage(cgImage: thumbnail).jpegData(compressionQuality: 0.85)
    }
}

private struct WallpaperPicker: UIViewControllerRepresentable {
    let onResult: (Result<Data, Error>?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(onResult: onResult) }
    func makeUIViewController(context: Context) -> PHPickerViewController {
        var config = PHPickerConfiguration()
        config.filter = .images
        config.selectionLimit = 1
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ uiViewController: PHPickerViewController, context: Context) {}
    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        let onResult: (Result<Data, Error>?) -> Void
        init(onResult: @escaping (Result<Data, Error>?) -> Void) { self.onResult = onResult }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            guard let provider = results.first?.itemProvider else { onResult(nil); return }
            let completion = onResult
            provider.loadFileRepresentation(forTypeIdentifier: "public.image") { url, error in
                let result: Result<Data, Error>
                if let url = url, let data = WallpaperStore.prepare(url) {
                    result = .success(data)
                } else {
                    result = .failure(error ?? WallpaperStore.Failure.invalidImage)
                }
                DispatchQueue.main.async { completion(result) }
            }
        }
    }
}

private struct WallpaperControls: View {
    @ObservedObject var status: NativeStatus
    @State private var picking = false
    @State private var showError = false
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button { picking = true } label: {
                HStack {
                    Label("自定义背景图片", systemImage: "photo.on.rectangle.angled")
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                }.font(.body).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }.buttonStyle(.borderless)
            if status.backgroundImage != nil {
                Button {
                    do { try status.resetBackground() } catch { showError = true }
                } label: {
                    Label("恢复默认背景", systemImage: "arrow.counterclockwise")
                }.buttonStyle(.borderless)
            }
        }
        .sheet(isPresented: $picking) {
            WallpaperPicker { result in
                picking = false
                guard let result = result else { return }
                do { try status.changeBackground(result.get()) } catch { showError = true }
            }.interactiveDismissDisabled()
        }
        .alert("无法更换背景", isPresented: $showError) {
            Button("确定", role: .cancel) {}
        } message: { Text("请重新选择图片或检查设备存储空间。") }
    }
}

private let studioAccent = Color(red: 0.08, green: 0.36, blue: 0.29)

private struct WallpaperBackground: View {
    let image: UIImage?
    let remote: NativeRemoteConfiguration
    @AppStorage("niu.native.theme") private var theme = "system"
    @AppStorage("niu.native.wallpaperBlur") private var blurAmount = 0.0
    @AppStorage("niu.native.studioWhite") private var studioWhite = true
    @Environment(\.colorScheme) private var colorScheme
    var body: some View {
        GeometryReader { geometry in
            ZStack {
                LinearGradient(colors: theme == "gold" ? [Color(red: 0.25, green: 0.19, blue: 0.09), Color(red: 0.08, green: 0.08, blue: 0.09), .black] : (studioWhite ? (colorScheme == .dark ? [Color(uiColor: .systemBackground), studioAccent.opacity(0.16), Color(uiColor: .systemBackground)] : [.white, Color(red: 0.96, green: 0.97, blue: 0.97), .white]) : [remote.accent.opacity(0.16), .purple.opacity(0.08), Color(uiColor: .systemBackground)]), startPoint: .topLeading, endPoint: .bottomTrailing)
                if let image = image {
                    Image(uiImage: image).resizable().scaledToFill()
                        .frame(width: geometry.size.width, height: geometry.size.height).blur(radius: min(max(blurAmount, 0), 24)).clipped()
                    Color(uiColor: .systemBackground).opacity(0.52)
                } else if let url = remote.backgroundURL {
                    AsyncImage(url: url) { phase in
                        if case .success(let picture) = phase {
                            picture.resizable().scaledToFill()
                                .frame(width: geometry.size.width, height: geometry.size.height).clipped()
                                .overlay(Color(uiColor: .systemBackground).opacity(0.52))
                        }
                    }
                }
            }
        }.ignoresSafeArea().allowsHitTesting(false).accessibilityHidden(true)
    }
}

private struct GlassPanel: ViewModifier {
    @AppStorage("niu.native.studioWhite") private var studioWhite = true
    @Environment(\.colorScheme) private var colorScheme
    @ViewBuilder func body(content: Content) -> some View {
        if studioWhite {
            content
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24))
                .overlay(RoundedRectangle(cornerRadius: 24).strokeBorder(colorScheme == .dark ? Color.white.opacity(0.12) : Color.black.opacity(0.055), lineWidth: 1))
                .shadow(color: Color.black.opacity(colorScheme == .dark ? 0.12 : 0.055), radius: 12, x: 0, y: 5)
        } else if #available(iOS 26.0, *) {
            content.glassEffect(.regular, in: .rect(cornerRadius: 24))
        } else {
            content.background(.regularMaterial, in: RoundedRectangle(cornerRadius: 24))
        }
    }
}

private struct NativeHome: View {
    @ObservedObject var status: NativeStatus
    let openBusiness: () -> Void
    let openSettings: () -> Void
    let openMessages: () -> Void
    @AppStorage("niu.native.theme") private var theme = "system"
    @AppStorage("niu.native.studioWhite") private var studioWhite = true
    @State private var purchaseError = false
    @State private var openingPurchase = false

    private func openPurchase() {
        guard !openingPurchase else { return }
        openingPurchase = true
        let url = status.purchaseURL
        UIApplication.shared.open(url, options: [.universalLinksOnly: true]) { opened in
            DispatchQueue.main.async {
                if opened { openingPurchase = false; return }
                UIApplication.shared.open(url, options: [:]) { success in
                    DispatchQueue.main.async {
                        openingPurchase = false
                        purchaseError = !success
                    }
                }
            }
        }
    }

    var body: some View {
        NavigationView {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    HStack {
                        VStack(alignment: .leading, spacing: 5) {
                            Text("NIUNIU CLOUD").font(.caption.weight(.semibold)).tracking(3).foregroundStyle(theme == "gold" ? Color(red: 0.83, green: 0.68, blue: 0.36) : (studioWhite ? studioAccent : status.remote.accent))
                            Text("牛哞哞云").font(.system(size: 34, weight: .bold))
                            Text("V7.5 · 白色 UI 测试版").font(.caption.weight(.medium)).foregroundStyle(.secondary)
                            Text(String((status.remote.homeSubtitle ?? "你的专属云端成长助手").prefix(100))).font(.subheadline).foregroundStyle(.secondary)
                        }
                        Spacer()
                        Button(action: openMessages) { Image(systemName: "bell.badge").font(.system(size: 25)).padding(14) }.buttonStyle(.borderless).accessibilityLabel("消息中心")
                    }.padding(.top, 8)
                    if studioWhite {
                        HStack(alignment: .center, spacing: 12) {
                            VStack(alignment: .leading, spacing: 8) {
                                Label("NIUNIU WORKSPACE", systemImage: "circle.hexagongrid.fill")
                                    .font(.caption2.weight(.semibold)).tracking(1)
                                    .foregroundStyle(.secondary)
                                Text("你的云端工作台").font(.title2.weight(.semibold))
                                Text("管理账号、任务与服务").font(.footnote).foregroundStyle(.secondary)
                                Button(action: openBusiness) {
                                    Label("进入业务", systemImage: "arrow.up.right")
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(.white)
                                        .padding(.horizontal, 16).padding(.vertical, 11)
                                        .background(studioAccent, in: Capsule())
                                }.buttonStyle(.plain)
                            }
                            Spacer(minLength: 0)
                            Image(systemName: "cloud.fill")
                                .font(.system(size: 48, weight: .light))
                                .foregroundStyle(studioAccent.opacity(0.68))
                                .frame(width: 68, height: 68)
                                .background(studioAccent.opacity(0.08), in: RoundedRectangle(cornerRadius: 22))
                                .accessibilityHidden(true)
                        }.padding(20).frame(maxWidth: .infinity, alignment: .leading).modifier(GlassPanel())
                    }
                    FlagshipQuickActions(openBusiness: openBusiness, openMessages: openMessages, openSettings: openSettings)
                    ForEach(status.remote.visibleCards, id: \.self) { card in
                        switch card {
                        case .advertisement:
                            if status.remote.effectiveAdvertisement.enabled != false {
                                FlagshipAdPanel(ad: status.remote.effectiveAdvertisement)
                            }
                        case .purchase:
                            VStack(alignment: .leading, spacing: 12) {
                                Label("闲鱼购买专区", systemImage: "bag.fill").font(.headline)
                                Text("QQ等级加速代挂").font(.subheadline)
                                Text("前往闲鱼商品页面购买，交易以闲鱼页面为准。")
                                    .font(.footnote).foregroundStyle(.secondary)
                                Button(action: openPurchase) {
                                    Label("立即前往闲鱼购买", systemImage: "arrow.up.right")
                                        .font(.headline)
                                        .foregroundStyle(Color.black)
                                        .padding(.vertical, 13)
                                        .frame(maxWidth: .infinity)
                                        .background(Color(red: 1, green: 0.88, blue: 0.23), in: Capsule())
                                }.buttonStyle(.plain).disabled(openingPurchase)
                            }.padding(20).frame(maxWidth: .infinity, alignment: .leading).modifier(GlassPanel())
                        case .support:
                            if status.support?.enabled != false {
                                SupportPanel(config: status.support)
                            }
                        case .business:
                            if !studioWhite {
                            VStack(alignment: .leading, spacing: 14) {
                                Label("云端业务", systemImage: "cloud.fill").font(.headline)
                                Text("账号管理 · 等级成长 · 会员任务").font(.subheadline)
                                Text("使用现有网站账号，继续管理你的业务。").font(.footnote).foregroundStyle(.secondary)
                                Button(action: openBusiness) {
                                    Label("进入业务中心", systemImage: "arrow.right.circle.fill")
                                        .font(.headline).frame(maxWidth: .infinity)
                                }.buttonStyle(.borderedProminent).tint(status.remote.accent)
                            }.padding(20).frame(maxWidth: .infinity, alignment: .leading).modifier(GlassPanel())
                            }
                        case .announcement:
                            VStack(alignment: .leading, spacing: 10) {
                                Label("系统公告", systemImage: "megaphone").font(.headline)
                                Text(status.announcement.isEmpty ? "暂无已获取的公告" : status.announcement)
                                    .font(.subheadline).foregroundStyle(.secondary)
                                if !status.releaseNotes.isEmpty {
                                    Text("版本说明：" + status.releaseNotes).font(.footnote).foregroundStyle(.secondary)
                                }
                            }.padding(18).frame(maxWidth: .infinity, alignment: .leading).modifier(GlassPanel())
                        case .network:
                            HStack {
                                Image(systemName: status.networkKnown && status.online ? "wifi" : "wifi.slash")
                                Text(!status.networkKnown ? "正在检测网络" : status.online ? "设备网络可用" : "设备网络不可用")
                                Spacer()
                                Button("设置", action: openSettings)
                            }.font(.subheadline).padding(18).modifier(GlassPanel())
                        }
                    }
                    Text("业务数据以网站实际显示为准").font(.footnote).foregroundStyle(.secondary)
                }.padding(20)
            }
            .tint(studioWhite ? studioAccent : status.remote.accent)
            .background(WallpaperBackground(image: status.backgroundImage, remote: status.remote))
            .navigationBarHidden(true)
            .alert("无法打开购买链接", isPresented: $purchaseError) {
                Button("确定", role: .cancel) {}
            } message: { Text("请检查网络，或在闲鱼中打开商品分享链接。") }
        }.navigationViewStyle(.stack)
    }
}

private struct SupportPanel: View {
    let config: SupportConfiguration?
    @State private var notice = ""
    @State private var showNotice = false

    private func copy(_ account: String, channel: String) {
        UIPasteboard.general.string = account
        notice = "已复制" + channel + "客服账号"
        showNotice = true
    }

    private func openQQ(_ account: String) {
        var components = URLComponents()
        components.scheme = "mqqwpa"
        components.host = "im"
        components.path = "/chat"
        components.queryItems = [URLQueryItem(name: "chat_type", value: "wpa"),
                                 URLQueryItem(name: "uin", value: account)]
        guard let url = components.url else { return }
        UIApplication.shared.open(url, options: [:]) { opened in
            if !opened {
                DispatchQueue.main.async {
                    UIPasteboard.general.string = account
                    notice = "无法直接打开 QQ 聊天，已复制客服 QQ 号。请在 QQ 内搜索添加。"
                    showNotice = true
                }
            }
        }
    }

    private func openWeChat(_ account: String) {
        UIPasteboard.general.string = account
        guard let url = URL(string: "weixin://") else { return }
        UIApplication.shared.open(url, options: [:]) { opened in
            if !opened {
                DispatchQueue.main.async {
                    notice = "已复制客服微信号，请安装或手动打开微信后搜索添加。"
                    showNotice = true
                }
            }
        }
    }

    @ViewBuilder private func qr(_ url: URL?, label: String) -> some View {
        if let url = url {
            VStack(spacing: 6) {
                AsyncImage(url: url) { phase in
                    switch phase {
                    case .success(let image):
                        image.resizable().interpolation(.none).scaledToFit()
                    case .failure:
                        Text("二维码加载失败").font(.caption).foregroundStyle(.secondary)
                    default:
                        ProgressView()
                    }
                }
                .frame(width: 140, height: 140)
                .padding(8)
                .background(Color.white, in: RoundedRectangle(cornerRadius: 12))
                Text(label).font(.caption).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("专属客服", systemImage: "headphones").font(.headline)
            Text(String((config?.message ?? "购买咨询 · 使用帮助 · 售后服务").prefix(180)))
                .font(.subheadline).foregroundStyle(.secondary)
            if let hours = config?.hours, !hours.isEmpty {
                Label(String(hours.prefix(100)), systemImage: "clock")
                    .font(.caption).foregroundStyle(.secondary)
            }
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Image(systemName: "bubble.left.fill").foregroundStyle(.blue)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("QQ 客服").font(.subheadline.bold())
                        Text(config?.qqAccount ?? "暂未配置").font(.caption).foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                    Spacer()
                    if let account = config?.qqAccount {
                        Button { copy(account, channel: "QQ") } label: {
                            Image(systemName: "doc.on.doc")
                        }.buttonStyle(.borderless).accessibilityLabel("复制客服 QQ 号")
                        Button("联系") { openQQ(account) }.buttonStyle(.borderedProminent).tint(.blue)
                    }
                }
                qr(config?.qrURL(config?.qqQRURL), label: "QQ 客服二维码")
                Divider()
                HStack {
                    Image(systemName: "bubble.left.and.bubble.right.fill").foregroundStyle(.green)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("微信客服").font(.subheadline.bold())
                        Text(config?.wechatAccount ?? "暂未配置").font(.caption).foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                    Spacer()
                    if let account = config?.wechatAccount {
                        Button { copy(account, channel: "微信") } label: {
                            Image(systemName: "doc.on.doc")
                        }.buttonStyle(.borderless).accessibilityLabel("复制客服微信号")
                        Button("复制并打开") { openWeChat(account) }.buttonStyle(.borderedProminent).tint(.green)
                    }
                }
                qr(config?.qrURL(config?.wechatQRURL), label: "微信客服二维码")
            }
        }
        .padding(20).frame(maxWidth: .infinity, alignment: .leading).modifier(GlassPanel())
        .alert("客服提示", isPresented: $showNotice) {
            Button("确定", role: .cancel) {}
        } message: { Text(notice) }
    }
}

private struct NativeSettings: View {
    @ObservedObject var status: NativeStatus
    let checkUpdate: () -> Void
    let setTheme: (String) -> Void
    let enableLock: (@escaping (Bool, String?) -> Void) -> Void
    @AppStorage("niu.native.appLock") private var appLock = false
    @AppStorage("niu.native.theme") private var theme = "system"
    @AppStorage("niu.native.wallpaperBlur") private var blurAmount = 0.0
    @AppStorage("niu.native.studioWhite") private var studioWhite = true
    @State private var lockPending = false
    @State private var message: String?
    @State private var showMessage = false
    var body: some View {
        NavigationView {
            Form {
                Section {
                    HStack(spacing: 14) {
                        Image(systemName: "person.crop.circle.fill").font(.system(size: 44)).foregroundStyle(.blue)
                        VStack(alignment: .leading) {
                            Text("牛哞哞云").font(.headline)
                            Text("V" + (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "未知") + " 旗舰版").font(.subheadline).foregroundStyle(.secondary)
                        }
                    }
                }
                Section(header: Text("外观与安全")) {
                    Toggle("新版白色原生界面", isOn: $studioWhite)
                    Text("业务页面可在右上角菜单切回原网页兼容模式。").font(.footnote).foregroundStyle(.secondary)
                    if status.remote.customWallpaperEnabled != false || status.backgroundImage != nil {
                        WallpaperControls(status: status)
                        if status.backgroundImage != nil {
                            VStack(alignment: .leading) {
                                Text("背景模糊程度")
                                Slider(value: $blurAmount, in: 0...24, step: 1)
                            }
                        }
                    }
                    Picker("界面外观", selection: $theme) {
                        Text("跟随系统").tag("system")
                        Text("浅色").tag("light")
                        Text("深色").tag("dark")
                        Text("黑金").tag("gold")
                    }.onChange(of: theme) { value in setTheme(value) }
                    Toggle(isOn: Binding(get: { appLock }, set: { value in
                        if !value { appLock = false; return }
                        lockPending = true
                        enableLock { ok, error in
                            lockPending = false
                            appLock = ok
                            if let error = error { message = error; showMessage = true }
                        }
                    })) { Label("Face ID / 设备密码应用锁", systemImage: "faceid") }.disabled(lockPending)
                    Text("应用锁只保护本机访问，不替代网站登录。").font(.footnote).foregroundStyle(.secondary)
                }
                Section(header: Text("更新与公告")) {
                    Button(action: checkUpdate) { Label("检查更新", systemImage: "arrow.down.circle") }
                    Text(status.announcement.isEmpty ? "暂无已获取的公告" : status.announcement)
                    if !status.releaseNotes.isEmpty { Text(status.releaseNotes).foregroundStyle(.secondary) }
                }
                Section(header: Text("关于")) {
                    LabeledVersion()
                    Text("业务由原网站提供，登录会话有效期以网站为准。").font(.footnote).foregroundStyle(.secondary)
                }
            }.navigationTitle("我的")
              .alert("应用锁", isPresented: $showMessage) { Button("确定", role: .cancel) {} } message: { Text(message ?? "") }
        }.navigationViewStyle(.stack)
    }
}

private struct LabeledVersion: View {
    var body: some View {
        HStack {
            Text("当前版本")
            Spacer()
            Text(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "未知").foregroundStyle(.secondary)
        }
    }
}

private struct NativeLockScreen: View {
    let unlock: () -> Void
    var body: some View {
        VStack(spacing: 20) {
            Image(systemName: "lock.shield.fill").font(.system(size: 64)).foregroundStyle(.blue)
            Text("牛哞哞云已锁定").font(.title2.bold())
            Text("请使用 Face ID 或设备密码解锁").foregroundStyle(.secondary)
            Button(action: unlock) { Label("解锁", systemImage: "faceid").padding(.horizontal, 24) }.buttonStyle(.borderedProminent)
        }.padding(28).frame(maxWidth: .infinity, maxHeight: .infinity)
          .background(Color(uiColor: .systemBackground).ignoresSafeArea())
    }
}


private struct FlagshipQuickActions: View {
    let openBusiness: () -> Void
    let openMessages: () -> Void
    let openSettings: () -> Void
    var body: some View {
        HStack(spacing: 10) {
            shortcut("业务中心", "square.grid.2x2.fill", openBusiness)
            shortcut("消息中心", "bell.fill", openMessages)
            shortcut("我的设置", "person.crop.circle", openSettings)
        }
    }
    private func shortcut(_ title: String, _ icon: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 8) {
                Image(systemName: icon).font(.title2.weight(.medium)).frame(width: 42, height: 42).background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 13))
                Text(title).font(.caption.weight(.medium)).multilineTextAlignment(.center)
            }.padding(.vertical, 16).frame(maxWidth: .infinity)
                .modifier(GlassPanel())
        }.buttonStyle(.plain)
    }
}
private struct FlagshipAdPanel: View {
    let ad: FlagshipAdvertisement?
    @State private var failed = false
    @State private var confirmExternal = false
    var body: some View {
        Button {
            guard ad?.destination != nil else { return }
            confirmExternal = true
        } label: {
            HStack(spacing: 10) {
                ZStack {
                    RoundedRectangle(cornerRadius: 9)
                        .fill(Color.secondary.opacity(0.10))
                    if let image = ad?.image {
                        AsyncImage(url: image) { phase in
                            if case .success(let picture) = phase {
                                picture.resizable().scaledToFill()
                            } else {
                                Image(systemName: "sparkles").font(.subheadline)
                            }
                        }.frame(width: 36, height: 36).clipped()
                    } else {
                        Image(systemName: "sparkles").font(.subheadline)
                    }
                }.frame(width: 36, height: 36).clipShape(RoundedRectangle(cornerRadius: 9))
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 5) {
                        Text(String((ad?.title ?? "合作推广").prefix(40))).font(.subheadline.weight(.medium)).lineLimit(1)
                        Text("广告").font(.caption2).foregroundStyle(.secondary)
                            .padding(.horizontal, 4).padding(.vertical, 2)
                            .background(Color.secondary.opacity(0.10), in: Capsule())
                    }
                    Text(String((ad?.subtitle ?? "点击查看合作推广页面").prefix(80)))
                        .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 4)
                Text(String((ad?.buttonTitle ?? "查看").prefix(8))).font(.caption.weight(.medium)).lineLimit(1)
                Image(systemName: "arrow.up.right").font(.caption2.weight(.semibold))
            }
            .padding(.horizontal, 12).padding(.vertical, 9)
            .frame(maxWidth: .infinity, minHeight: 54, alignment: .leading)
            .contentShape(Rectangle())
            .background(.thinMaterial, in: RoundedRectangle(cornerRadius: 14))
        }
        .buttonStyle(.plain)
        .disabled(ad?.destination == nil)
        .accessibilityHint("打开第三方广告网站")
        .confirmationDialog("即将打开第三方广告网站", isPresented: $confirmExternal, titleVisibility: .visible) {
            Button("继续访问") {
                guard let url = ad?.destination else { return }
                UIApplication.shared.open(url, options: [:]) { ok in
                    if !ok { DispatchQueue.main.async { failed = true } }
                }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("目标网站：" + (ad?.destination?.host ?? "未知") + "。请勿在第三方广告网站输入牛哞哞云账号或密码。")
        }
        .alert("无法打开广告", isPresented: $failed) { Button("确定", role: .cancel) {} } message: { Text("请检查网络或联系平台客服。") }
    }
}
private struct FlagshipMessages: View {
    @ObservedObject var status: NativeStatus
    let checkUpdate: () -> Void
    @AppStorage("niu.native.readNotices") private var readIDs = ""
    private var notices: [FlagshipNotice] {
        var seen = Set<String>()
        return (status.remote.messages ?? []).prefix(50).filter { $0.valid && !$0.id.contains("|") && seen.insert($0.id).inserted }
    }
    private func isRead(_ id: String) -> Bool {
        readIDs.split(separator: "|").contains { $0 == Substring(id) }
    }
    private func mark(_ id: String) {
        if !isRead(id) { readIDs = (Array(readIDs.split(separator: "|").suffix(99)) + [Substring(id)]).joined(separator: "|") }
    }
    var body: some View {
        NavigationView {
            List {
                Section(header: Text("系统公告")) {
                    Text(status.announcement.isEmpty ? "暂无已获取的公告" : status.announcement)
                    if !status.releaseNotes.isEmpty {
                        NavigationLink("版本更新说明") { ScrollView { Text(status.releaseNotes).frame(maxWidth: .infinity, alignment: .leading).padding() }.navigationTitle("版本说明") }
                    }
                    Button(action: checkUpdate) { Label("检查更新", systemImage: "arrow.down.circle") }
                }
                Section(header: Text("平台消息")) {
                    if notices.isEmpty { Text("暂无平台消息").foregroundStyle(.secondary) }
                    ForEach(notices) { notice in
                        NavigationLink {
                            ScrollView {
                                VStack(alignment: .leading, spacing: 14) {
                                    Text(notice.title).font(.title2.bold())
                                    if let date = notice.date { Text(String(date.prefix(50))).font(.caption).foregroundStyle(.secondary) }
                                    Text(notice.body).textSelection(.enabled)
                                }.frame(maxWidth: .infinity, alignment: .leading).padding()
                            }.navigationTitle("消息详情").onAppear { mark(notice.id) }
                        } label: {
                            HStack {
                                if !isRead(notice.id) { Circle().fill(Color.blue).frame(width: 7, height: 7) }
                                Text(notice.title).lineLimit(2)
                            }
                        }
                    }
                }
            }.navigationTitle("消息中心")
        }.navigationViewStyle(.stack)
    }
}
