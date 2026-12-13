import UIKit
import WebKit
import CryptoKit

/// zan.78dgw.cn 的 iOS 套壳：WKWebView 加载网站，登录状态靠 Cookie 保持。
/// 登录 Cookie 保存在 WKWebsiteDataStore.default() 中，App 重启后仍在，
/// 不需要每次重新扫码 / 重新登录（网站本身的 Cookie 有效期为准）。
final class ViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {

    static let homeURL = URL(string: "https://zan.78dgw.cn/")!

    private var webView: WKWebView!
    private var progressView: UIProgressView!
    private var lastPageURL: URL?
    private var hasStartedBusiness = false
    private let diagnosticsKey = "niu.web.diagnostics.v73"
    private let migrationKey = "niu.web.migration.v73"
    // Disable remote CSS by default in this comparison build. Native remote configuration is unaffected.
    private var remoteStyleEnabled = UserDefaults.standard.bool(forKey: "niu.web.remoteStyleEnabled.v77")
    // A bounded recovery attempt only for a safe GET of the business homepage.
    private var compatibilityMode = UserDefaults.standard.bool(forKey: "niu.web.compatibilityMode.v71")
    private var attemptedHomeRecovery = false
    private var isHomeGET = false
    private var activeNavigation: WKNavigation?
    private var navigationWatchdog: DispatchWorkItem?
    private var blankProbe: DispatchWorkItem?
    private var recoveryPanel: UIView?
    private var recoveryMessage: UILabel?
    private var recoveringWebContent = false
    private var lastRecoveryAt = Date.distantPast
    private var lastExternalURL: URL?
    private var lastExternalOpenAt = Date.distantPast
    var onReturnToNativeHome: (() -> Void)?
    var onNativeConfiguration: ((NativeRemoteConfiguration) -> Void)?
    var updatePresenter: (() -> UIViewController?)?
    var onUpdateFeed: ((String, String?, String?, SupportConfiguration?) -> Void)?

    private lazy var nativeHomeButton: UIBarButtonItem = {
        let item = UIBarButtonItem(image: UIImage(systemName: "house"), style: .plain, target: self, action: #selector(returnToNativeHome))
        item.accessibilityLabel = "返回原生首页"
        return item
    }()

    private lazy var backButton = UIBarButtonItem(
        image: UIImage(systemName: "chevron.left"),
        style: .plain, target: self, action: #selector(goBack)
    )
    private lazy var forwardButton = UIBarButtonItem(
        image: UIImage(systemName: "chevron.right"),
        style: .plain, target: self, action: #selector(goForward)
    )
    private lazy var refreshButton = UIBarButtonItem(
        image: UIImage(systemName: "arrow.clockwise"),
        style: .plain, target: self, action: #selector(reloadPage)
    )
    private lazy var shareButton = UIBarButtonItem(
        image: UIImage(systemName: "square.and.arrow.up"),
        style: .plain, target: self, action: #selector(sharePage)
    )

    override func loadView() {
        // 默认数据存储：Cookie / 缓存 / 本地存储都持久化，登录不丢失。
        migrateLegacyWebSettings()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        configurePageScripts(config.userContentController)
        // 允许网页内播放视频等媒体；不强制用户手势。
        config.mediaTypesRequiringUserActionForPlayback = []

        webView = WKWebView(frame: .zero, configuration: config)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.customUserAgent = nil
        webView.scrollView.contentInsetAdjustmentBehavior = .automatic
        view = webView
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "牛哞哞云"
        view.backgroundColor = .systemBackground

        // 顶部加载进度条
        progressView = UIProgressView(progressViewStyle: .default)
        progressView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(progressView)
        NSLayoutConstraint.activate([
            progressView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            progressView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            progressView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        webView.addObserver(self, forKeyPath: #keyPath(WKWebView.estimatedProgress), options: .new, context: nil)
        webView.addObserver(self, forKeyPath: #keyPath(WKWebView.canGoBack), options: .new, context: nil)
        webView.addObserver(self, forKeyPath: #keyPath(WKWebView.canGoForward), options: .new, context: nil)

        // 下拉刷新
        let refreshControl = UIRefreshControl()
        refreshControl.addTarget(self, action: #selector(pullToRefresh), for: .valueChanged)
        webView.scrollView.refreshControl = refreshControl

        navigationController?.isToolbarHidden = true
        navigationItem.leftBarButtonItems = [nativeHomeButton, backButton]
        configureBusinessMenu()
        updateNavigationButtons()
        configureGlassAppearance()
        // Metadata checks may run before presentation, but website navigation must not.
        checkUpdate(manual: false)
    }

    private func configureBusinessMenu() {
        let menu = UIMenu(children: [
            UIAction(title: "前进", image: UIImage(systemName: "chevron.right")) { [weak self] _ in self?.goForward() },
            UIAction(title: "刷新", image: UIImage(systemName: "arrow.clockwise")) { [weak self] _ in self?.reloadPage() },
            UIAction(title: "兼容模式：打开业务首页", image: UIImage(systemName: "wrench.and.screwdriver")) { [weak self] _ in self?.openCompatibilityHome() },
            UIAction(title: "启用 V7.9 独立界面并打开首页", image: UIImage(systemName: "sparkles")) { [weak self] _ in self?.restoreStyledHome() },
            UIAction(title: remoteStyleEnabled ? "关闭远程网页样式" : "启用远程网页样式", image: UIImage(systemName: "paintbrush")) { [weak self] _ in self?.toggleRemoteWebStyle() },
            UIAction(title: "重新显示独立工作台", image: UIImage(systemName: "rectangle.3.group")) { [weak self] _ in self?.showIndependentStudio() },
            UIAction(title: "网页布局诊断报告", image: UIImage(systemName: "stethoscope")) { [weak self] _ in self?.showWebDiagnostics() },
            UIAction(title: "检查更新", image: UIImage(systemName: "arrow.down.circle")) { [weak self] _ in self?.checkUpdate(manual: true) },
            UIAction(title: "分享", image: UIImage(systemName: "square.and.arrow.up")) { [weak self] _ in self?.sharePage() }
        ])
        navigationItem.rightBarButtonItem = UIBarButtonItem(image: UIImage(systemName: "ellipsis.circle"), menu: menu)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !hasStartedBusiness else { return }
        hasStartedBusiness = true
        recordWebEvent("visible_initial_load")
        webView.load(URLRequest(url: Self.homeURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
    }

    private func configurePageScripts(_ controller: WKUserContentController) {
        controller.removeAllUserScripts()
        controller.addUserScript(WKUserScript(source: Self.legacyRouteCleanup, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        guard !compatibilityMode else { return }
        for script in [Self.loginAutofillScript, Self.glassScript, Self.independentStudioScript] {
            controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
    }

    // Remove only settings owned by this app; never clear cookies or general web storage.
    private func migrateLegacyWebSettings() {
        let defaults = UserDefaults.standard
        guard !defaults.bool(forKey: migrationKey) else { return }
        let hadOldCSS = defaults.object(forKey: "niu.remoteCSS.v5") != nil
        defaults.removeObject(forKey: "niu.remoteCSS.v5")
        defaults.set(true, forKey: migrationKey)
        recordWebEvent(hadOldCSS ? "migration_old_css_removed" : "migration_no_old_css")
    }

    private static let legacyRouteCleanup = #"""
    (() => {
        if (location.origin !== 'https://zan.78dgw.cn') return;
        try { localStorage.removeItem('niu.app.businessEntry.v64'); } catch (_) {}
        try { sessionStorage.removeItem('niu.app.businessEntryAttempt.v64'); } catch (_) {}
    })();
    """#

    private func recordWebEvent(_ event: String) {
        let defaults = UserDefaults.standard
        var events = defaults.stringArray(forKey: diagnosticsKey) ?? []
        events.append(ISO8601DateFormatter().string(from: Date()) + " " + event)
        defaults.set(Array(events.suffix(30)), forKey: diagnosticsKey)
    }

    private func showWebDiagnostics() {
        let probe = Self.layoutDiagnosticScript
        webView.evaluateJavaScript(probe) { [weak self] result, error in
            let details = (result as? String) ?? (error == nil ? "layout_probe_no_result" : "layout_probe_failed")
            DispatchQueue.main.async { self?.presentWebDiagnostics(layout: details) }
        }
    }

    private func presentWebDiagnostics(layout: String) {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"
        let mode = compatibilityMode ? "compatibility" : "styled"
        let css = remoteStyleEnabled ? "on" : "off"
        let events = UserDefaults.standard.stringArray(forKey: diagnosticsKey) ?? []
        let report = (["NIUNIU Web Diagnostics", "App " + version + " (" + build + ")", "iOS " + UIDevice.current.systemVersion, "mode=" + mode + " remoteCSS=" + css, layout] + events).joined(separator: "\n")
        let alert = UIAlertController(title: "网页布局诊断报告", message: report, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "复制诊断报告", style: .default) { _ in
            UIPasteboard.general.string = report
        })
        alert.addAction(UIAlertAction(title: "清除诊断记录", style: .destructive) { [weak self] _ in
            guard let self = self else { return }
            UserDefaults.standard.removeObject(forKey: self.diagnosticsKey)
        })
        alert.addAction(UIAlertAction(title: "关闭", style: .cancel))
        guard viewIfLoaded?.window != nil, presentedViewController == nil else { return }
        present(alert, animated: true)
    }

    private func toggleRemoteWebStyle() {
        remoteStyleEnabled.toggle()
        UserDefaults.standard.set(remoteStyleEnabled, forKey: "niu.web.remoteStyleEnabled.v77")
        if !remoteStyleEnabled {
            remoteCSS = nil
            UserDefaults.standard.removeObject(forKey: "niu.remoteCSS.v5")
        }
        configureBusinessMenu()
        recordWebEvent(remoteStyleEnabled ? "remote_css_enabled" : "remote_css_disabled")
        switchWebMode(compatible: compatibilityMode, persist: false)
        if remoteStyleEnabled { checkUpdate(manual: false) }
    }

    private func cancelWebChecks() {
        navigationWatchdog?.cancel()
        navigationWatchdog = nil
        blankProbe?.cancel()
        blankProbe = nil
    }

    private func openCompatibilityHome() {
        switchWebMode(compatible: true, persist: true)
    }

    private func restoreStyledHome() {
        attemptedHomeRecovery = false
        switchWebMode(compatible: false, persist: true)
    }

    private func switchWebMode(compatible: Bool, persist: Bool) {
        cancelWebChecks()
        compatibilityMode = compatible
        recordWebEvent(compatible ? "compatibility_reload" : "styled_reload")
        if persist {
            UserDefaults.standard.set(compatible, forKey: "niu.web.compatibilityMode.v71")
        }
        configurePageScripts(webView.configuration.userContentController)
        recoveryPanel?.removeFromSuperview()
        recoveryPanel = nil
        recoveryMessage = nil
        activeNavigation = nil
        webView.stopLoading()
        // Only navigate to a known GET endpoint; never replay a form or payment.
        webView.load(URLRequest(url: Self.homeURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
    }

    private func recoverHomeOrShowMessage(_ message: String) {
        recordWebEvent("home_recovery_requested")
        guard isHomeGET else {
            showRecoveryPanel(message)
            return
        }
        if !attemptedHomeRecovery && !compatibilityMode {
            attemptedHomeRecovery = true
            switchWebMode(compatible: true, persist: false)
        } else {
            cancelWebChecks()
            showRecoveryPanel(message)
        }
    }

    private func showRecoveryPanel(_ message: String) {
        if let label = recoveryMessage {
            label.text = message
            return
        }
        let panel = UIView()
        panel.translatesAutoresizingMaskIntoConstraints = false
        panel.backgroundColor = .secondarySystemBackground
        panel.layer.cornerRadius = 18
        let label = UILabel()
        label.text = message
        label.textColor = .label
        label.numberOfLines = 0
        label.textAlignment = .center
        let retry = UIButton(type: .system)
        retry.setTitle("兼容模式打开首页", for: .normal)
        retry.addTarget(self, action: #selector(retryCompatibilityHome), for: .touchUpInside)
        let dismiss = UIButton(type: .system)
        dismiss.setTitle("关闭提示", for: .normal)
        dismiss.addTarget(self, action: #selector(dismissRecoveryPanel), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [label, retry, dismiss])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(stack)
        view.addSubview(panel)
        NSLayoutConstraint.activate([
            panel.centerXAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerXAnchor),
            panel.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
            panel.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
            stack.topAnchor.constraint(equalTo: panel.topAnchor, constant: 18),
            stack.bottomAnchor.constraint(equalTo: panel.bottomAnchor, constant: -18),
            stack.leadingAnchor.constraint(equalTo: panel.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: panel.trailingAnchor, constant: -16)
        ])
        recoveryPanel = panel
        recoveryMessage = label
    }

    @objc private func retryCompatibilityHome() {
        openCompatibilityHome()
    }

    @objc private func dismissRecoveryPanel() {
        recoveryPanel?.removeFromSuperview()
        recoveryPanel = nil
        recoveryMessage = nil
    }

    private func scheduleBlankProbe(for navigation: WKNavigation?) {
        blankProbe?.cancel()
        guard isHomeGET, webView.url == Self.homeURL else { return }
        let probe = DispatchWorkItem { [weak self] in
            guard let self = self, self.activeNavigation === navigation,
                  self.isHomeGET, self.webView.url == Self.homeURL, !self.webView.isLoading else { return }
            // DOM heuristic, not pixel detection: allow delayed SPA rendering.
            self.webView.evaluateJavaScript(#"""
                (() => {
                    if (document.readyState !== 'complete' || !document.body) return false;
                    if ((document.body.innerText || '').trim().length > 0) return false;
                    const elements = document.querySelectorAll('img,svg,canvas,video,iframe,input,button,select,textarea,[role="button"]');
                    return !Array.from(elements).some(e => {
                        const r = e.getBoundingClientRect(), c = getComputedStyle(e);
                        return r.width > 4 && r.height > 4 && c.display !== 'none' && c.visibility !== 'hidden' && Number(c.opacity) > 0;
                    });
                })()
                """#) { [weak self] value, _ in
                guard let self = self, self.activeNavigation === navigation,
                      self.isHomeGET, self.webView.url == Self.homeURL, !self.webView.isLoading,
                      value as? Bool == true else { return }
                self.recordWebEvent("empty_dom_detected")
                self.recoverHomeOrShowMessage("业务首页没有显示内容，请使用兼容模式重试。")
            }
        }
        blankProbe = probe
        DispatchQueue.main.asyncAfter(deadline: .now() + 12, execute: probe)
    }

    // The business controller lives in its own full-screen navigation stack.
    @objc private func returnToNativeHome() {
        onReturnToNativeHome?()
    }

    // For the V5 comparison build, the website alone decides login and routing.
    // Existing remembered routes are ignored; cookies and site storage remain intact.

    // Enable system password autofill without reading or storing passwords.
    private static let loginAutofillScript = #"""
    (() => {
      if (location.origin !== 'https://zan.78dgw.cn') return;
      function scan() {
        for (const p of document.querySelectorAll('input[type="password"]')) {
          const form = p.closest('form') || p.parentElement?.parentElement;
          if (!form || form.querySelectorAll('input[type="password"]').length !== 1) continue;
          if (p.autocomplete === 'new-password' || /register|signup|reset|change/i.test(location.href)) continue;
          if (!p.hasAttribute('autocomplete') || p.autocomplete === 'off') p.autocomplete = 'current-password';
          const u = form.querySelector('input[autocomplete="username"],input[type="email"],input[name="username"],input[name="account"]');
          if (u && (!u.hasAttribute('autocomplete') || u.autocomplete === 'off')) u.autocomplete = 'username';
        }
      }
      scan();
      new MutationObserver(scan).observe(document.documentElement,{childList:true,subtree:true});
    })();
    """#

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        cancelWebChecks()
        recordWebEvent("web_content_process_terminated")
        if isHomeGET && webView.url == Self.homeURL {
            recoverHomeOrShowMessage("网页进程异常退出，请使用兼容模式重试。")
            return
        }
        // Do not automatically leave an unknown or potentially transactional page.
        progressView.isHidden = true
        webView.scrollView.refreshControl?.endRefreshing()
        showRecoveryPanel("网页进程异常退出。如正在支付，请先核实订单状态，再手动返回首页。")
    }

    private func configureGlassAppearance() {
        navigationController?.isToolbarHidden = true
        navigationController?.navigationBar.isTranslucent = true
        if #available(iOS 26.0, *) {
            // Default system navigation appearance provides native glass controls.
        } else {
            let nav = UINavigationBarAppearance()
            nav.configureWithTransparentBackground()
            nav.backgroundEffect = UIBlurEffect(style: .systemMaterial)
            navigationController?.navigationBar.standardAppearance = nav
            navigationController?.navigationBar.scrollEdgeAppearance = nav
        }
    }

    deinit {
        navigationWatchdog?.cancel()
        blankProbe?.cancel()
        guard webView != nil else { return }
        webView.removeObserver(self, forKeyPath: #keyPath(WKWebView.estimatedProgress))
        webView.removeObserver(self, forKeyPath: #keyPath(WKWebView.canGoBack))
        webView.removeObserver(self, forKeyPath: #keyPath(WKWebView.canGoForward))
    }

    override func observeValue(
        forKeyPath keyPath: String?,
        of object: Any?,
        change: [NSKeyValueChangeKey: Any]?,
        context: UnsafeMutableRawPointer?
    ) {
        if keyPath == #keyPath(WKWebView.estimatedProgress) {
            progressView.progress = Float(webView.estimatedProgress)
            progressView.isHidden = webView.estimatedProgress >= 1.0
        } else if keyPath == #keyPath(WKWebView.canGoBack)
                    || keyPath == #keyPath(WKWebView.canGoForward) {
            updateNavigationButtons()
        }
    }

    private func updateNavigationButtons() {
        backButton.isEnabled = webView.canGoBack
        forwardButton.isEnabled = webView.canGoForward
    }

    @objc private func goBack() { webView.goBack() }
    @objc private func goForward() { webView.goForward() }
    @objc private func reloadPage() {
        dismissRecoveryPanel()
        recoveringWebContent = false
        lastRecoveryAt = .distantPast
        if webView.url == nil { webView.load(URLRequest(url: lastPageURL ?? Self.homeURL)) }
        else { webView.reload() }
    }

    @objc private func pullToRefresh() {
        reloadPage()
    }

    @objc private func sharePage() {
        guard let url = webView.url else { return }
        let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let popover = activity.popoverPresentationController {
            popover.sourceView = view
            popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 80, width: 1, height: 1)
        }
        present(activity, animated: true)
    }

    private func showIndependentStudio() {
        guard !compatibilityMode else { restoreStyledHome(); return }
        webView.evaluateJavaScript(Self.independentStudioScript) { [weak self] _, _ in
            self?.webView.evaluateJavaScript("if(window.__niuStudio79Open)window.__niuStudio79Open()", completionHandler: nil)
        }
    }

    private static let independentStudioScript = #"""
    (() => {
      if(location.origin!=='https://zan.78dgw.cn'||window.__niuStudio79)return;
      window.__niuStudio79=true;
      const names={home:'首页',qq:'QQ',like:'秒赞',shop:'商城',profile:'我的'};
      const subtitles={home:'云端工作台',qq:'账号管理',like:'秒赞助手',shop:'服务商城',profile:'个人中心'};
      const tabs=['首页','QQ','秒赞','商城','我的'];
      const icons={home:'⌂',qq:'▤',like:'♡',shop:'▣',profile:'◉'};
      const catalog={
        home:[['添加QQ','＋'],['购买商品','▣'],['佣金记录','▤'],['提现管理','↗'],['系统消息','♧'],['卡密兑换','◇'],['卡密生成','▧'],['幸运抽奖','☆'],['VIP等级','♔'],['推广链接','↗'],['帮助中心','？'],['抖音火花','✧']],
        profile:[['余额充值','＋'],['佣金记录','▤'],['交易记录','▧'],['提现管理','↗'],['卡密兑换','◇'],['我的卡密','▣']],
        qq:[['找回QQ','↶'],['添加QQ','＋']],like:[['添加QQ','＋']],shop:[]
      };
      const css=[
        ':host{all:initial;position:fixed;inset:0;z-index:2147483000;display:block;background:#f5f6f7;color:#17231f;font:15px -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;isolation:isolate;}',
        ':host([hidden]){display:none!important;} *{box-sizing:border-box;} button{font:inherit;color:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent;}',
        '.shell{height:100%;display:flex;flex-direction:column;background:linear-gradient(150deg,#fff,#f4f6f5 65%);}',
        '.top{padding:15px 18px 12px;display:flex;justify-content:space-between;align-items:center;background:#ffffffeb;border-bottom:1px solid #e8ecea;}',
        '.brand{font-size:10px;letter-spacing:2px;color:#397264;font-weight:700;}.top h1{font-size:24px;margin:4px 0 0;letter-spacing:-.5px;}',
        '.back{background:#f2f5f4;border:0;border-radius:18px;padding:10px 12px;font-size:12px;min-height:44px;}',
        '.main{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;padding:16px 16px 30px;-webkit-overflow-scrolling:touch;}',
        '.hero{background:white;border:1px solid #e8ecea;border-radius:24px;padding:20px;margin-bottom:16px;box-shadow:0 5px 22px #243e3110;}',
        '.hero .eyebrow{font-size:11px;letter-spacing:1.5px;color:#397264;font-weight:700;}.hero h2{font-size:23px;margin:8px 0;}.muted{color:#63746e;font-size:13px;line-height:1.5;}',
        '.section{margin:20px 0 10px;font-size:16px;font-weight:700;}.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;}',
        '.tile{display:flex;align-items:center;gap:10px;min-height:64px;padding:12px;text-align:left;background:#fff;border:1px solid #e5ebe8;border-radius:17px;box-shadow:0 2px 8px #243e3107;}',
        '.sym{display:grid;place-items:center;flex:0 0 34px;height:34px;border-radius:11px;background:#eaf3ef;color:#236251;font-size:19px;font-weight:600;}.tile span:last-child{min-width:0;overflow-wrap:anywhere;}',
        '.card{background:#fff;border:1px solid #e4eae7;border-radius:20px;padding:16px;margin:10px 0;box-shadow:0 3px 12px #243e3108;}',
        '.card h3{margin:0 0 8px;font-size:16px;}.row{padding:11px 0;border-top:1px solid #edf0ee;font-size:13px;line-height:1.45;overflow-wrap:anywhere;}',
        '.primary{border:0;border-radius:13px;min-height:44px;width:100%;background:#235d4e;color:white;font-weight:650;margin-top:12px;padding:10px;}',
        '.secondary{border:1px solid #dce6e1;border-radius:13px;min-height:44px;width:100%;background:white;color:#235d4e;margin-top:8px;padding:10px;}',
        '.nav{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:4px;margin:0 10px 8px;padding:6px;background:#fffffff2;border:1px solid #e0e8e4;border-radius:25px;box-shadow:0 6px 24px #243e3115;}',
        '.nav button{display:grid;place-items:center;gap:2px;border:0;background:transparent;min-height:48px;border-radius:19px;font-size:11px;}.nav b{font-size:20px;line-height:1;font-weight:500;}.nav .active{background:#e6f1ec;color:#205746;font-weight:700;}',
        '.foot{padding:0 8px 4px;font-size:10px;text-align:center;color:#65766e;}'
      ].join('\n');
      let host=null,root=null,lastPage='',dismissedPage='',lastSignature='',timer=0;
      const state={page:'unknown',visible:false,sourceCards:0,renderedCards:0,knownEntries:0,navAvailable:0};
      window.__niuStudio79State=state;
      const norm=t=>(t||'').replace(/\s+/g,'').trim();
      const label=e=>norm(e.innerText||e.textContent);
      const visible=e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e);return r.width>10&&r.height>10&&c.visibility!=='hidden'&&c.display!=='none';};
      const protectedArea=e=>!!e.closest('form,[role="dialog"],[aria-modal="true"],[contenteditable="true"]');
      function el(tag,cls,text){const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;}
      function button(cls,text,fn){const e=el('button',cls,text);e.type='button';e.addEventListener('click',fn);return e;}
      function hide(){if(host)host.hidden=true;state.visible=false;}
      function showOriginal(scrollTarget){
        dismissedPage=lastPage;hide();
        if(scrollTarget&&scrollTarget.isConnected){try{scrollTarget.scrollIntoView({block:'center',behavior:'smooth'});}catch(_){}}
      }
      window.__niuStudio79Open=()=>{dismissedPage='';lastSignature='';schedule();};
      function candidates(text,navOnly){
        const nodes=Array.from(document.querySelectorAll('a,button,[role="button"],div,span,li')).filter(e=>e!==host&&!protectedArea(e)&&visible(e)&&label(e)===text);
        const exact=nodes.filter(e=>!nodes.some(k=>k!==e&&e.contains(k)));
        if(navOnly){
          const group=Array.from(document.querySelectorAll('nav,footer,[role="tablist"],[data-niu76="bottom"],div')).filter(e=>{
            if(!visible(e)||protectedArea(e))return false;
            const r=e.getBoundingClientRect(),kids=Array.from(e.children).filter(visible);
            return kids.length===5&&tabs.every(t=>kids.some(k=>label(k)===t))&&r.height<150&&r.width>innerWidth*.55&&r.bottom>=innerHeight-150;
          }).sort((a,b)=>a.getBoundingClientRect().height-b.getBoundingClientRect().height);
          if(group.length)return Array.from(group[0].children).filter(e=>visible(e)&&label(e)===text);
          return [];
        }
        return exact;
      }
      function navigate(page){
        if(page===lastPage)return;
        const list=candidates(names[page],true);
        hide();
        // Only replay a uniquely identified original bottom navigation tab in response to a user tap.
        // Never synthesize transactions, login, or account operations.
        if(list.length===1){dismissedPage=lastPage;list[0].click();setTimeout(schedule,350);}
        else{dismissedPage=lastPage;}
      }
      function approvedText(e,kind){
        // Do not read passwords, input values, cookies, tokens, HTML or network requests.
        // Only local, bounded visible card titles; all business operations remain on the source page.
        if(kind==='qq-card'){
          const rows=Array.from(e.querySelectorAll('[data-niu76="qq-detail-row"]')).filter(visible);
          return rows.map(r=>(r.innerText||'').trim().replace(/\s+/g,' ')).filter(t=>t.length>0&&t.length<=120&&/分类|分组|节点|协议|到期|有效期/.test(t)).slice(0,4);
        }
        if(kind==='shop-product'){
          const t=(e.innerText||'').trim().split(/\n+/).map(x=>x.trim()).filter(Boolean);
          return t.filter(x=>x!=='购买'&&x.length<=100).slice(0,5);
        }
        return [];
      }
      function scan(){
        if(!document.body)return;
        const stats=window.__niuLayoutStats77||{};
        const page=stats.page;
        const modal=Array.from(document.querySelectorAll('[aria-modal="true"],[role="dialog"],input[type="password"]')).some(visible);
        if(!names[page]||modal){hide();lastPage='';lastSignature='';state.page='unknown';return;}
        const kind=page==='qq'?'qq-card':page==='shop'?'shop-product':null;
        const cards=kind?Array.from(document.querySelectorAll('[data-niu76="'+kind+'"]')).filter(visible):[];
        const actions=(catalog[page]||[]).map(([t,i])=>({t,i,target:candidates(t,false)[0]})).filter(x=>x.target);
        // If the existing page did not expose reliable anchors, leave it visible.
        const counts=stats.counts||{};
        const reliable=page==='qq'?((counts['header-actions']||0)>0&&(cards.length>0||(counts['qq-actions']||0)===0)):page==='shop'?cards.length>0:page==='home'?actions.length>=6:page==='profile'?(counts['fund-grid']||0)>0:page==='like'?actions.length>0:false;
        state.page=page;state.sourceCards=cards.length;state.knownEntries=actions.length;
        state.navAvailable=tabs.filter(t=>candidates(t,true).length===1).length;
        if(page!==lastPage){dismissedPage='';lastSignature='';lastPage=page;}
        if(!reliable||dismissedPage===page){hide();return;}
        const data=cards.map(e=>approvedText(e,kind));
        const signature=JSON.stringify([page,actions.map(a=>a.t),data,state.navAvailable]);
        if(!host){
          host=el('div');host.id='niu-studio-79';host.hidden=true;root=host.attachShadow({mode:'open'});document.body.appendChild(host);
        }
        if(signature!==lastSignature){
          const oldMain=root.querySelector('.main'),oldScroll=oldMain?oldMain.scrollTop:0;
          const sheet=el('style','',css),shell=el('div','shell'),top=el('header','top'),brand=el('div');
          brand.append(el('div','brand','NIUNIU · STUDIO'),el('h1','',subtitles[page]));
          top.append(brand,button('back','原网页操作',()=>showOriginal()));
          const main=el('main','main'),hero=el('section','hero');
          hero.append(el('div','eyebrow','NIUNIU CLOUD'),el('h2','',page==='home'?'欢迎使用牛哞哞云':subtitles[page]),el('div','muted','独立白色工作台 · 数据来自当前网页'));
          if(kind)hero.append(el('div','section',cards.length+' 个已识别'+(page==='qq'?'账号':'商品')));
          if(page==='like')hero.append(el('div','muted','账号状态与具体操作请查看原网页。'));
          main.append(hero);
          if(actions.length){
            main.append(el('div','section',page==='profile'?'资金与服务':'快捷入口'));
            const grid=el('div','grid');
            for(const a of actions){const b=button('tile','',()=>showOriginal(a.target));b.append(el('span','sym',a.i),el('span','',a.t));grid.append(b);}
            main.append(grid);
          }
          if(cards.length){
            main.append(el('div','section',page==='qq'?'账号列表':'服务套餐'));
            for(let i=0;i<cards.length;i++){
              const card=el('article','card');card.append(el('h3','',page==='qq'?'账号 '+(i+1):'套餐 '+(i+1)));
              for(const line of data[i])card.append(el('div','row',line));
              card.append(button('secondary',page==='qq'?'查看并管理账号':'查看商品详情',()=>showOriginal(cards[i])));
              main.append(card);
            }
          }
          if(page==='profile')main.append(button('primary','查看完整个人中心',()=>showOriginal()));
          if(page==='like')main.append(button('primary','查看秒赞账号与任务',()=>showOriginal()));
          main.append(el('div','muted','测试版：业务操作在原网页中完成。未识别的内容不会被模拟或替换。'));
          const nav=el('nav','nav');
          for(const p of Object.keys(names)){const b=button(p===page?'active':'','',()=>navigate(p));b.append(el('b','',icons[p]),el('span','',names[p]));nav.append(b);}
          shell.append(top,main,nav,el('div','foot','V7.9 · 独立界面测试'));
          root.replaceChildren(sheet,shell);main.scrollTop=oldScroll;lastSignature=signature;
        }
        state.renderedCards=cards.length;host.hidden=false;state.visible=true;
      }
      function schedule(){if(timer)return;timer=setTimeout(()=>{timer=0;try{scan();}catch(_){hide();state.error=true;}},250);}
      const observer=new MutationObserver(records=>{if(records.some(r=>r.target!==host))schedule();});
      observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden','data-niu76','aria-modal']});
      addEventListener('pageshow',schedule);addEventListener('resize',schedule);setTimeout(schedule,400);
    })();
    """#

    private func applyGlassTheme() {
        guard !compatibilityMode else { return }
        webView.evaluateJavaScript(Self.glassScript) { [weak self] _, error in
            if error != nil { self?.recordWebEvent("layout_evaluation_error") }
        }
        webView.evaluateJavaScript(Self.independentStudioScript, completionHandler: nil)
        applyRemoteStyle()
    }

    private static let glassScript = #"""
    (() => {
      if (location.origin !== 'https://zan.78dgw.cn' || window.__niuLayout76) return;
      window.__niuLayout76 = true;
      window.__niuLayoutStats77 = {state:"started",scans:0};
      const style = document.createElement('style');
      style.id = 'niu-layout-76';
      style.textContent = [
        'html[data-niu-light76] body {background:#f5f6f7 !important;}',
        '[data-niu76="panel"] {background-color:#fff !important;border-color:rgba(26,40,36,.08) !important;border-radius:22px !important;box-shadow:0 3px 16px rgba(20,42,39,.045) !important;}',
        '[data-niu76="top"] {background-color:rgba(255,255,255,.94) !important;border-color:rgba(26,40,36,.08) !important;}',
        '[data-niu76="quick-grid"] {display:grid !important;grid-template-columns:repeat(2,minmax(0,1fr)) !important;grid-auto-rows:auto !important;gap:6px !important;align-items:stretch !important;}',
        '[data-niu76="quick-item"] {display:flex !important;flex-direction:row !important;align-items:center !important;justify-content:flex-start !important;gap:8px !important;text-align:left !important;min-width:0 !important;width:auto !important;max-width:none !important;min-height:46px !important;height:auto !important;padding:6px 9px !important;box-sizing:border-box !important;border:1px solid #e9eeec !important;border-radius:14px !important;background:#fff !important;box-shadow:none !important;font-size:13px !important;line-height:1.3 !important;}',
        'html:not([data-niu-light76]) [data-niu76="quick-item"] {background:transparent !important;border-color:rgba(255,255,255,.15) !important;}',
        'html:not([data-niu-light76]) [data-niu76="bottom"] {background:rgba(30,30,32,.96) !important;border-color:rgba(255,255,255,.15) !important;}',
        '[data-niu76="quick-item"] > * {margin:0 !important;min-width:0;}',
        '[data-niu76="quick-icon"] {flex:0 0 28px !important;width:28px !important;height:28px !important;min-width:28px !important;min-height:0 !important;border-radius:10px !important;display:flex !important;align-items:center !important;justify-content:center !important;}',
        '[data-niu76="quick-icon"] svg {width:19px !important;height:19px !important;}',
        '[data-niu76="quick-text"] {white-space:normal !important;overflow-wrap:anywhere !important;text-align:left !important;flex:1 1 auto !important;}',
        '[data-niu76="bottom"] {background:rgba(255,255,255,.96) !important;border:1px solid rgba(24,48,43,.09) !important;border-radius:30px !important;box-shadow:0 5px 22px rgba(20,42,39,.09) !important;-webkit-backdrop-filter:blur(18px) saturate(130%);backdrop-filter:blur(18px) saturate(130%);box-sizing:border-box !important;}',
        '[data-niu76="bottom-item"] {border-radius:22px !important;}',
        '[data-niu76="scroll-area"] {scroll-padding-bottom:90px !important;}',
        'html[data-niu76-fixed-nav] {scroll-padding-bottom:90px !important;}',
        '[data-niu76="account"] {background-color:#fff !important;border-radius:24px !important;border-color:#e8eeeb !important;box-shadow:0 5px 20px rgba(20,42,39,.06) !important;}',
        '[data-niu76="account-actions"] {display:grid !important;grid-template-columns:1fr 1fr !important;gap:8px !important;}',
        '[data-niu76="account-actions"] > * {width:auto !important;min-width:0 !important;border-radius:14px !important;}',
        '[data-niu76="notice"] {border-radius:22px !important;background-color:#fff !important;border-color:#e8eeeb !important;box-shadow:0 3px 14px rgba(20,42,39,.045) !important;}',
        '[data-niu76="notice-row"] {border-radius:12px !important;padding-top:10px !important;padding-bottom:10px !important;}',
        'html[data-niu-light76] [data-niu76="page-header"],html[data-niu-light76] [data-niu76="settings-group"],html[data-niu-light76] [data-niu76="shop-section"] {background-color:#fff !important;background-image:none !important;border:1px solid #edf0ee !important;border-radius:22px !important;box-shadow:0 3px 14px rgba(20,42,39,.04) !important;}',
        'html[data-niu-light76] [data-niu76="qq-card"] {background-color:#fff !important;border:1px solid #e5ece8 !important;border-radius:22px !important;box-shadow:0 4px 18px rgba(20,42,39,.05) !important;}',
        '[data-niu76="qq-details"] {display:grid !important;grid-template-columns:repeat(2,minmax(0,1fr)) !important;gap:0 !important;border-radius:14px !important;}',
        'html[data-niu-light76] [data-niu76="qq-details"],html[data-niu-light76] [data-niu76="computer-row"] {background-color:#f7f8f8 !important;border-color:#e8edeb !important;}',
        '[data-niu76="qq-details"] > * {min-width:0 !important;box-sizing:border-box !important;}',
        'html[data-niu-light76] [data-niu76="qq-card"] {background-color:#fff !important;background-image:none !important;border:1px solid #e5ece8 !important;border-radius:20px !important;margin-block:10px !important;}',
        '[data-niu76="qq-card"] {box-sizing:border-box !important;min-width:0 !important;max-width:100% !important;width:100% !important;min-height:0 !important;height:auto !important;align-self:stretch !important;flex-shrink:0 !important;}',
        '[data-niu76="qq-list"] {display:flex !important;flex-direction:column !important;align-items:stretch !important;gap:0 !important;min-width:0 !important;}',
        '[data-niu76="qq-card"] [data-niu76="computer-row"] > * {min-width:0 !important;overflow-wrap:anywhere;}',
        '[data-niu76="qq-card"] [data-niu76="qq-details"] {display:grid !important;grid-template-columns:minmax(0,1fr) !important;gap:0 !important;margin-block:8px !important;padding:2px 10px !important;}',
        '[data-niu76="qq-detail-row"] {display:flex !important;flex-direction:row !important;align-items:center !important;justify-content:space-between !important;gap:10px !important;min-height:36px !important;height:auto !important;padding:6px 0 !important;border:0 !important;box-sizing:border-box !important;min-width:0 !important;}',
        'html[data-niu-light76] [data-niu76="qq-detail-row"] {background-color:transparent !important;border-bottom:1px solid #e9eeec !important;}',
        '[data-niu76="qq-detail-row"]:last-child {border-bottom:0 !important;}',
        '[data-niu76="qq-detail-row"] > * {min-width:0 !important;max-width:68%;margin-block:0 !important;overflow-wrap:anywhere;}',
        '[data-niu76="qq-card"] [data-niu76="qq-actions"] {gap:8px !important;margin-top:8px !important;}',
        '[data-niu76="qq-card"] [data-niu76="qq-actions"] > * {min-height:44px !important;box-shadow:none !important;}',
        '[data-niu76="qq-card"] [data-niu76="computer-row"] {border-radius:12px !important;min-height:40px !important;margin-block:6px !important;}',
        '[data-niu76="qq-actions"] {display:grid !important;grid-template-columns:repeat(2,minmax(0,1fr)) !important;gap:8px !important;}',
        '[data-niu76="qq-actions"] > *,[data-niu76="header-actions"] > * {width:auto !important;min-width:0 !important;min-height:44px !important;border-radius:14px !important;}',
        '[data-niu76="header-actions"] {display:grid !important;grid-template-columns:repeat(2,minmax(0,1fr)) !important;gap:8px !important;}',
        'html[data-niu-light76] [data-niu76="shop-product"] {background-color:#fff !important;background-image:none !important;border:1px solid #e7ece9 !important;border-radius:17px !important;box-shadow:0 2px 7px rgba(20,42,39,.035) !important;}',
        '[data-niu76="shop-product"] {box-sizing:border-box !important;min-height:64px !important;padding:10px 12px !important;}',
        '[data-niu76="shop-grid"] {display:grid !important;grid-template-columns:repeat(2,minmax(0,1fr)) !important;gap:10px !important;align-items:stretch !important;}',
        '[data-niu76="shop-grid"] > [data-niu76="shop-product"] {display:flex !important;flex-direction:column !important;align-items:stretch !important;justify-content:space-between !important;gap:8px !important;min-width:0 !important;width:auto !important;max-width:none !important;min-height:128px !important;height:auto !important;margin:0 !important;}',
        '[data-niu76="shop-grid"] > [data-niu76="shop-product"] > * {min-width:0 !important;max-width:100% !important;overflow-wrap:anywhere;}',
        '[data-niu76="shop-purchase"] {width:100% !important;min-height:44px !important;border-radius:12px !important;box-sizing:border-box !important;}',
        '@media(max-width:360px){[data-niu76="shop-grid"]{grid-template-columns:minmax(0,1fr) !important;}}',
        '[data-niu76="shop-product"] button {border-radius:14px !important;min-height:44px !important;}',
        '[data-niu76="shop-filter"] {display:flex !important;flex-wrap:wrap !important;gap:6px !important;}',
        '[data-niu76="shop-filter"] > * {min-width:0 !important;max-width:100% !important;border-radius:12px !important;}',
        '[data-niu76="fund-grid"] {display:grid !important;grid-template-columns:repeat(2,minmax(0,1fr)) !important;gap:8px !important;}',
        '[data-niu76="fund-item"] {display:flex !important;align-items:center !important;justify-content:flex-start !important;gap:8px !important;min-width:0 !important;min-height:44px !important;width:auto !important;border-radius:13px !important;padding:7px 10px !important;box-sizing:border-box !important;}',
        'html[data-niu-light76] [data-niu76="fund-item"] {background-color:#f6f8f7 !important;}',
        '[data-niu76="settings-row"] {min-height:46px !important;border-radius:12px !important;}',
        '[data-niu76="fund-grid"] > [data-niu76="fund-item"] {display:flex !important;flex-direction:row !important;align-items:center !important;justify-content:flex-start !important;gap:8px !important;min-height:52px !important;height:auto !important;text-align:left !important;margin:0 !important;}',
        '[data-niu76="fund-item"] > * {min-width:0 !important;margin:0 !important;max-width:100% !important;}',
        'html[data-niu-light76] [data-niu76="settings-group"] {margin-block:12px !important;border-radius:20px !important;box-shadow:none !important;}',
        'html[data-niu-light76] [data-niu76="settings-row"] {background-color:#fff !important;border-radius:0 !important;border-bottom:1px solid #edf0ee !important;}',
        '[data-niu76="like-header"] {display:flex !important;flex-wrap:wrap !important;align-items:center !important;justify-content:space-between !important;gap:10px !important;padding:14px !important;box-sizing:border-box !important;}',
        'html[data-niu-light76] [data-niu76="like-header"] {background:#fff !important;border:1px solid #e7ece9 !important;border-radius:20px !important;}',
        '[data-niu76="like-add"] {min-height:44px !important;border-radius:12px !important;}',
        '[data-niu76="empty-like"] {flex-direction:column !important;gap:12px !important;min-height:210px !important;margin-block:14px !important;padding:20px !important;box-sizing:border-box !important;}',
        '[data-niu76="empty-like"] {min-height:150px !important;display:flex !important;align-items:center !important;justify-content:center !important;text-align:center !important;border-radius:22px !important;}',
        'html[data-niu-light76] [data-niu76="empty-like"] {background-color:#fff !important;border:1px solid #edf0ee !important;}',
        '[data-niu76="dialog"] {border-radius:24px !important;border-color:#e4e9e6 !important;}',
        '@media(max-width:340px){[data-niu76="quick-item"]{padding:7px 6px !important;gap:5px !important;font-size:12px !important;}}',
        '@media(prefers-reduced-transparency:reduce){[data-niu76="bottom"]{background:#fff !important;-webkit-backdrop-filter:none;backdrop-filter:none;}}'
      ].join('\n');
      (document.head || document.documentElement).appendChild(style);
      const quick = ['添加QQ','购买商品','佣金记录','提现管理','系统消息','卡密兑换','卡密生成','幸运抽奖','VIP等级','推广链接','帮助中心','抖音火花'];
      const tabs = ['首页','QQ','秒赞','商城','我的'];
      const normalize = x => (x || '').replace(/\s+/g,'').trim();
      const label = e => normalize(e.innerText || e.textContent);
      const visible = e => {const r=e.getBoundingClientRect();return r.width>12&&r.height>10&&getComputedStyle(e).visibility!=='hidden';};
      const protectedArea = e => !!e.closest('form,[role="dialog"],[aria-modal="true"],[contenteditable="true"]');
      const mark = (map,e,kind) => { if(e && !map.has(e)) map.set(e,kind); };
      const rgb = value => { const m=value.match(/^rgba?\(([^)]+)\)$/);if(!m)return null;const a=m[1].split(',').map(Number);return a.length>=3&&a.every(Number.isFinite)&&(a[3]===undefined||a[3]>.8)?a.slice(0,3):null; };
      const white = c => {const a=rgb(c.backgroundColor);return a&&Math.min(...a)>=222&&Math.max(...a)-Math.min(...a)<24;};
      const children = e => Array.from(e.children).filter(x=>visible(x));
      let previous = new Map(), timer = 0;
      function scan(){
        if(!document.body)return;
        // Temporarily remove our own styling to classify the actual website theme and layout.
        style.disabled=true;
        try {
          const map=new Map(), body=document.body, bg=rgb(getComputedStyle(body).backgroundColor)||rgb(getComputedStyle(document.documentElement).backgroundColor);
          const fg=rgb(getComputedStyle(body).color);
          const light = bg ? Math.min(...bg)>190 : !!fg && Math.max(...fg)<140;
          document.documentElement.toggleAttribute('data-niu-light76',light);
          {
            const allNodes=Array.from(body.querySelectorAll('div,section,article,nav,header,footer,ul,ol,main,[role="tablist"],[role="dialog"]'));
            const nodes=allNodes.slice(0,3000);
            // Match direct children, not replacement HTML: framework state and existing listeners remain attached.
            for(const e of nodes) {
              if(!visible(e)||protectedArea(e))continue;
              const kids=children(e);
              if(kids.length>=6&&kids.length<=16){
                const labels=kids.map(label), hits=labels.filter(x=>quick.includes(x));
                if(hits.length>=6 && new Set(hits).size===hits.length && hits.length>=kids.length-2) {
                  mark(map,e,'quick-grid');
                  for(const k of kids) {
                    if(!quick.includes(label(k))) continue;
                    mark(map,k,'quick-item');
                    const parts=children(k);
                    if(parts.length===2) {
                      const txt=parts.find(x=>label(x)===label(k));
                      const icon=parts.find(x=>x!==txt && !!x.querySelector('svg,img,i'));
                      if(txt&&icon){mark(map,txt,'quick-text');mark(map,icon,'quick-icon');}
                    }
                  }
                }
              }
              if(kids.length===5&&tabs.every(t=>kids.some(k=>label(k)===t))) {
                const c=getComputedStyle(e),r=e.getBoundingClientRect();
                const host=e.closest('nav,footer,[role="tablist"]');
                if(host||c.position==='fixed'||c.position==='sticky'||r.bottom>=innerHeight-100){
                  mark(map,e,'bottom');kids.forEach(k=>mark(map,k,'bottom-item'));
                }
              }
              if(kids.length===2&&kids.some(k=>label(k)==='登录')&&kids.some(k=>label(k)==='二次登录'))mark(map,e,'account-actions');
            }
            // A second pass locates the nearest grid ancestor of several known labels
            // when the framework wraps each tile or includes additional actions.
            if(!Array.from(map.values()).includes('quick-grid')){
              const anchors=Array.from(body.querySelectorAll('a,button,div,span,p,li')).slice(0,4500).filter(e=>!protectedArea(e)&&visible(e)&&quick.includes(label(e))&&!children(e).some(k=>label(k)===label(e)));
              const parents=new Set();
              for(const a of anchors){let e=a.parentElement;for(let i=0;e&&i<5;i++,e=e.parentElement)parents.add(e);}
              const matches=[];
              for(const e of parents){
                if(e===body||protectedArea(e)||!visible(e))continue;
                const kids=children(e);if(kids.length<6||kids.length>18)continue;
                const matched=kids.filter(k=>quick.includes(label(k)));
                if(matched.length<6||new Set(matched.map(label)).size!==matched.length||matched.length<kids.length-3)continue;
                matches.push({e,matched,area:e.getBoundingClientRect().width*e.getBoundingClientRect().height});
              }
              matches.sort((a,b)=>b.matched.length-a.matched.length||a.area-b.area);
              if(matches.length){const m=matches[0];mark(map,m.e,'quick-grid');for(const k of m.matched){mark(map,k,'quick-item');const parts=children(k);if(parts.length===2){const txt=parts.find(x=>label(x)===label(k));const icon=parts.find(x=>x!==txt&&x.querySelector('svg,img,i'));if(txt&&icon){mark(map,txt,'quick-text');mark(map,icon,'quick-icon');}}}}
            }
            // Page adapters use the visible labels from the actual device screenshots.
            // No text, prices, balances, account data, hrefs, forms or event handlers are replaced.
            const fund=['余额充值','佣金记录','交易记录','提现管理','卡密兑换','我的卡密'];
            const settings=['系统消息','公告中心','管理下级','分站域名','网站配置','个人资料','VIP等级','推广链接','帮助中心','幸运抽奖','退出登录'];
            const filters=['等级加速/豪华全套','群管助手/独立群管','云端助手/多种功能','电脑代挂/只挂电脑'];
            const whole=normalize(body.innerText);
            const page=whole.includes('资金管理')&&whole.includes('账户与服务')?'profile':whole.includes('商品商城')&&whole.includes('服务套餐')?'shop':(whole.includes('秒赞助手')&&(whole.includes('暂无秒赞账号')||whole.includes('暂无账号')||whole.includes('添加QQ'))&&!whole.includes('商品商城'))?'like':whole.includes('云端代挂')&&whole.includes('找回QQ')?'qq':whole.includes('快捷操作')?'home':'other';
            window.__niuLayoutStats77.page=page;
            const areas=nodes.filter(e=>{if(!visible(e)||protectedArea(e))return false;const r=e.getBoundingClientRect();return r.width>=innerWidth*.53&&r.height>=28&&r.height<Math.max(innerHeight*1.4,600);});
            // Choose the innermost matching container; never classify the full page as a card.
            const select=(predicate,kind)=>{
              const hits=areas.filter(e=>predicate(label(e),e));
              for(const e of hits)if(!hits.some(k=>k!==e&&e.contains(k)))map.set(e,kind);
            };
            const pair=(kids,a,b)=>kids.length===2&&kids.some(k=>label(k)===a)&&kids.some(k=>label(k)===b);
            if(page==='qq'){
              select((t,e)=>t.includes('云端代挂')&&t.includes('找回QQ')&&t.includes('添加QQ')&&t.length<150,'page-header');
              // QQ accounts are not limited to the generic first 3000 DOM nodes.
              const qqNodes=allNodes.filter(e=>!protectedArea(e)&&visible(e));
              const fieldGroups=[['分类','分组'],['登录节点','节点'],['协议'],['到期','有效期']];
              const fieldCount=t=>fieldGroups.filter(group=>group.some(x=>t.includes(x))).length;
              const computerCandidates=[],actionCandidates=[];
              for(const e of qqNodes){
                const kids=children(e);
                if(pair(kids,'找回QQ','添加QQ')){map.set(e,'header-actions');continue;}
                if(pair(kids,'补挂','下线')||pair(kids,'登录','二次登录')||pair(kids,'补挂','退出')||pair(kids,'重新登录','二次登录')){
                  map.set(e,'qq-actions');actionCandidates.push(e);
                }
                const r=e.getBoundingClientRect();
                if(r.width>=innerWidth*.50&&r.height>=22&&r.height<=130){
                  const t=label(e);
                  if(t.length<=70&&/电脑(?:离线|在线|未登录|已登录)/.test(t)&&/登录电脑|下线电脑|退出电脑|电脑下线|重新登录|电脑登录/.test(t))computerCandidates.push(e);
                }
              }
              const innermost=items=>{const outer=new Set(),set=new Set(items);for(const item of items)for(let e=item.parentElement;e&&e!==body;e=e.parentElement)if(set.has(e))outer.add(e);return items.filter(e=>!outer.has(e));};
              const actions=innermost(actionCandidates),computers=innermost(computerCandidates);
              for(const e of computers)map.set(e,'computer-row');
              const countAncestors=anchors=>{const m=new Map();for(const anchor of anchors){for(let e=anchor;e&&e!==body;e=e.parentElement)m.set(e,(m.get(e)||0)+1);}return m;};
              const actionCounts=countAncestors(actions),pcCounts=countAncestors(computers);
              const trace=[],cards=new Set();
              for(const action of actions){
                let card=null,chosenDepth=-1,trail=[];
                let e=action.parentElement;
                for(let depth=0;e&&e!==body&&e!==document.documentElement&&depth<14;depth++,e=e.parentElement){
                  const n=actionCounts.get(e)||0,pc=pcCounts.get(e)||0;
                  if(n>1||pc>1)break;
                  const r=e.getBoundingClientRect(),c=getComputedStyle(e),fc=fieldCount(label(e));
                  if(trail.length<7)trail.push([Math.round(r.width),Math.round(r.height),fc,pc]);
                  if(n===1&&fc>=3&&r.width>=innerWidth*.54&&r.height>=95&&!protectedArea(e)){
                    if(pc===1||!card){card=e;chosenDepth=depth;}
                    if(pc===1&&parseFloat(c.borderTopLeftRadius)>=8)break;
                  }
                }
                if(trace.length<2)trace.push({depth:chosenDepth,ancestors:trail});
                if(card)cards.add(card);
              }
              for(const card of cards){
                map.set(card,'qq-card');
                const info=Array.from(card.querySelectorAll('div,section,dl,ul,table')).filter(k=>{
                  if(!visible(k)||protectedArea(k)||fieldCount(label(k))<3||(actionCounts.get(k)||0)||(pcCounts.get(k)||0))return false;
                  const kids=children(k);if(kids.length<3||kids.length>6)return false;
                  const matched=kids.map(x=>fieldGroups.findIndex(group=>group.some(v=>label(x).includes(v))));
                  return new Set(matched.filter(i=>i>=0)).size>=3;
                });
                const details=info.find(k=>!info.some(o=>o!==k&&k.contains(o)));
                if(details){map.set(details,'qq-details');for(const k of children(details))if(fieldCount(label(k))===1)map.set(k,'qq-detail-row');}
              }
              for(const parent of new Set(Array.from(cards).map(e=>e.parentElement).filter(Boolean))){
                if(parent===body||parent===document.documentElement)continue;
                const kids=children(parent);
                if(kids.length&&kids.every(k=>cards.has(k))&&!map.has(parent))map.set(parent,'qq-list');
              }
              window.__niuLayoutStats77.qqCoverage={actionAnchors:actions.length,computerAnchors:computers.length,cards:cards.size,details:Array.from(map.values()).filter(k=>k==='qq-details').length};
              window.__niuLayoutStats77.qqAnchorTrace=trace;
            }
            if(page==='like'){
              select((t,e)=>t.includes('秒赞助手')&&t.includes('添加QQ')&&!t.includes('暂无秒赞账号')&&!t.includes('暂无账号')&&t.length<90,'like-header');
              const emptyLabels=['暂无秒赞账号','暂无账号','暂无数据'];
              const empties=Array.from(body.querySelectorAll('div,p,span,section')).slice(0,3500).filter(e=>visible(e)&&!protectedArea(e)&&emptyLabels.includes(label(e))&&!children(e).some(k=>label(k)===label(e)));
              for(const leaf of empties){let candidate=null,e=leaf.parentElement;for(let d=0;e&&e!==body&&d<6;d++,e=e.parentElement){const r=e.getBoundingClientRect();if(!emptyLabels.includes(label(e))||protectedArea(e))break;if(r.width>=innerWidth*.55&&r.height>=50){candidate=e;break;}}if(candidate)map.set(candidate,'empty-like');}
              for(const [header,kind] of Array.from(map.entries()))if(kind==='like-header'){const candidates=Array.from(header.querySelectorAll('button,a,[role="button"],div')).filter(e=>visible(e)&&label(e)==='添加QQ');const button=candidates.find(e=>e.matches('button,a,[role="button"]'))||candidates.find(e=>!candidates.some(k=>k!==e&&e.contains(k)));if(button)map.set(button,'like-add');}
            }
            if(page==='shop'){
              select((t,e)=>t.includes('商品商城')&&t.includes('账户余额')&&t.includes('会员等级')&&t.includes('在线购买')&&t.length<350,'page-header');
              select((t,e)=>t.includes('服务套餐')&&t.includes('云端代挂')&&t.includes('秒赞助手')&&t.includes('购买')&&t.length<1500,'shop-section');
              select((t,e)=>/¥|￥/.test(t)&&t.endsWith('购买')&&t.length<110&&e.getBoundingClientRect().height>=42&&Array.from(e.querySelectorAll('button,a,[role="button"],div,span')).some(k=>label(k)==='购买'),'shop-product');
              for(const e of areas){const kids=children(e);if(kids.length>=2&&kids.length<=5&&kids.filter(k=>filters.includes(label(k))).length===kids.length)map.set(e,'shop-filter');}
              const products=Array.from(map.entries()).filter(([,kind])=>kind==='shop-product').map(([e])=>e);
              const parents=new Set(products.map(e=>e.parentElement).filter(Boolean));
              for(const parent of parents){
                const kids=children(parent);
                if(kids.length>=2&&kids.length<=24&&kids.every(e=>products.includes(e))&&!protectedArea(parent)){map.set(parent,'shop-grid');
                  for(const product of kids){
                    const buttons=Array.from(product.querySelectorAll('button,a,[role="button"]')).filter(e=>visible(e)&&label(e)==='购买');
                    if(buttons.length===1)map.set(buttons[0],'shop-purchase');
                  }
                }
              }
            }
            if(page==='profile'){
              for(const e of areas){
                const kids=children(e);
                if(kids.length===6&&fund.every(t=>kids.some(k=>label(k)===t))){map.set(e,'fund-grid');kids.forEach(k=>map.set(k,'fund-item'));}
              }
              for(const group of ['资金管理','消息中心','高级功能','账户与服务']){
                select((t,e)=>t.startsWith(group)&&t.length>group.length+6&&t.length<220&&settings.concat(fund).filter(x=>t.includes(x)).length>=2,'settings-group');
              }
              const groups=Array.from(map.entries()).filter(([,k])=>k==='settings-group').map(([e])=>e);
              for(const group of groups){
                const rows=Array.from(group.querySelectorAll('a,button,[role="button"],div,li')).filter(e=>{if(!visible(e)||protectedArea(e)||!settings.includes(label(e))||map.has(e))return false;const r=e.getBoundingClientRect();return r.width>=group.getBoundingClientRect().width*.70&&r.height>=28&&r.height<=100;});
                for(const row of rows){if(!rows.some(k=>k!==row&&k.contains(row)))map.set(row,'settings-row');}
              }
            }
            for(const e of nodes){
              if(!light||map.has(e)||!visible(e))continue;
              const c=getComputedStyle(e),r=e.getBoundingClientRect();
              if(!white(c)||c.backgroundImage!=='none'||r.width<120||r.height<38||r.height>innerHeight*1.5)continue;
              if(e.matches('[role="dialog"],[aria-modal="true"]')){mark(map,e,'dialog');continue;}
              if(protectedArea(e))continue;
              if(e.closest('[data-niu76="quick-grid"]') && !previous.has(e))continue;
              const rounded=parseFloat(c.borderTopLeftRadius)>=8;
              if(!rounded && !e.matches('header,nav,footer'))continue;
              if(r.width>=innerWidth*.97&&r.height>=innerHeight*.75)continue;
              const t=label(e);
              if(t.length>1500)continue;
              if(e.matches('header')&&r.height<130){mark(map,e,'top');continue;}
              if(rounded&&r.width>innerWidth*.65&&t.includes('二次登录')&&(t.includes('登录电脑')||t.includes('电脑离线')||t.includes('电脑在线'))&&t.length<500){mark(map,e,'account');continue;}
              if(rounded&&r.width>innerWidth*.65&&t.includes('系统消息')&&t.includes('查看全部消息')&&t.length<800){mark(map,e,'notice');continue;}
              if(rounded&&r.width>innerWidth*.45&&r.height>65)mark(map,e,'panel');
            }
          }
          // Reserve scroll-to-view space for a detected fixed bottom bar without moving original controls.
          const navEntry=Array.from(map.entries()).find(([,kind])=>kind==='bottom');
          let fixedNav=false;
          if(navEntry){
            let nav=navEntry[0];
            for(let i=0;nav&&i<5;i++,nav=nav.parentElement){
              if(getComputedStyle(nav).position==='fixed'){fixedNav=true;break;}
            }
          }
          document.documentElement.toggleAttribute('data-niu76-fixed-nav',fixedNav);
          if(fixedNav){
            const grid=Array.from(map.entries()).find(([,kind])=>kind==='quick-grid');
            let node=grid?grid[0].parentElement:null;
            for(let i=0;node&&i<10;i++,node=node.parentElement){
              if(node===body||node===document.documentElement)break;
              const css=getComputedStyle(node);
              if(/auto|scroll/.test(css.overflowY)&&node.scrollHeight>node.clientHeight+20&&!map.has(node)){mark(map,node,'scroll-area');break;}
            }
          }
          for(const e of previous.keys()) if(!map.has(e))e.removeAttribute('data-niu76');
          for(const [e,k] of map) if(e.getAttribute('data-niu76')!==k)e.setAttribute('data-niu76',k);
          previous=map;
          const stats=window.__niuLayoutStats77;
          stats.state='scanned';stats.scans++;stats.light=!!light;
          stats.knownQuickLabels=quick.filter(x=>normalize(body.innerText).includes(x)).length;
          stats.counts={};
          for(const k of map.values())stats.counts[k]=(stats.counts[k]||0)+1;
        } finally {style.disabled=false;}
      }
      function schedule(){if(timer)return;timer=setTimeout(()=>{timer=0;try{scan();}catch(e){window.__niuLayoutStats77.state='scan_error';console.warn('NIU layout',e);}},120);}
      new MutationObserver(schedule).observe(document.documentElement,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden','aria-selected']});
      addEventListener('pageshow',schedule);addEventListener('resize',schedule);
      try{scan();}catch(e){window.__niuLayoutStats77.state='scan_error';console.warn('NIU layout',e);}
    })();
    """#


    private static let layoutDiagnosticScript = #"""
    (() => {
      const hostOK = location.origin === 'https://zan.78dgw.cn';
      if(!hostOK)return 'layout_origin=other (no page data collected)';
      const stats=window.__niuLayoutStats77||{};
      const style=document.getElementById('niu-layout-76');
      const grid=document.querySelector('[data-niu76="quick-grid"]');
      const remote=document.getElementById('niu-remote-style');
      let rules=0;try{rules=style&&style.sheet?style.sheet.cssRules.length:0;}catch(_){}
      const computed=grid?getComputedStyle(grid):null;
      const layoutKinds=['quick-grid','qq-card','qq-details','qq-actions','fund-grid','fund-item','settings-group','settings-row','shop-grid','shop-product','shop-filter','like-header','empty-like','bottom'];
      const actual={};
      for(const kind of layoutKinds){const els=Array.from(document.querySelectorAll('[data-niu76="'+kind+'"]'));if(!els.length)continue;const e=els[0],c=getComputedStyle(e),r=e.getBoundingClientRect();actual[kind]={n:els.length,display:c.display,columns:c.gridTemplateColumns,flex:c.flexDirection,w:Math.round(r.width),h:Math.round(r.height),bg:c.backgroundColor,radius:c.borderTopLeftRadius};}
      return [
        'layout_origin=trusted',
        'layout_script='+String(!!window.__niuLayout76),
        'layout_state='+String(stats.state||'not_started'),
        'layout_scans='+String(stats.scans||0),
        'layout_style='+String(!!style)+' rules='+String(rules),
        'layout_light='+String(stats.light),
        'layout_known_quick_labels='+String(stats.knownQuickLabels||0),
        'layout_page='+String(stats.page||'unknown'),
        'layout_matches='+JSON.stringify(stats.counts||{}),
        'independent_ui='+JSON.stringify(window.__niuStudio79State||{}),
        'layout_actual='+JSON.stringify(actual),
        'layout_grid='+String(computed?computed.display:'none')+' columns='+String(computed?computed.gridTemplateColumns:'none'),
        'qq_anchor_trace='+JSON.stringify(stats.page==='qq'?(stats.qqAnchorTrace||[]):[]),
        'qq_coverage='+JSON.stringify(stats.page==='qq'?(stats.qqCoverage||{}):{}),
        'qq_card_sizes='+JSON.stringify(Array.from(document.querySelectorAll('[data-niu76="qq-card"]')).slice(0,6).map(e=>{const r=e.getBoundingClientRect();return [Math.round(r.width),Math.round(r.height)];})),
        'qq_detail_columns='+JSON.stringify(Array.from(document.querySelectorAll('[data-niu76="qq-details"]')).slice(0,6).map(e=>getComputedStyle(e).gridTemplateColumns)),
        'remote_style_present='+String(!!remote)
      ].join('\n');
    })();
    """#

    private struct UpdateFeed: Decodable {
        let build: Int
        let version: String
        let notes: String
        let downloadURL: String?
        let sha256: String?
        let sizeBytes: Int64?
        let css: String?
        let announcement: String?
        let purchaseURL: String?
        let support: SupportConfiguration?
    }
    private let updateFeedURL = URL(string: "https://update.qqniu.cn/v5.json")!
    private var remoteCSS: String? = UserDefaults.standard.string(forKey: "niu.remoteCSS.v5")
    private var checkingUpdate = false
    private var pendingManualUpdate = false
    private var lastAutomaticUpdateBuild: Int?
    private var ipaDownload: IPAUpdateDownload?

    private func applyRemoteStyle() {
        guard remoteStyleEnabled, !compatibilityMode, webView.url?.scheme == "https", webView.url?.host == Self.homeURL.host,
              let css = remoteCSS else { return }
        webView.callAsyncJavaScript("""
            var style = document.getElementById('niu-remote-style');
            if (!style) { style = document.createElement('style'); style.id = 'niu-remote-style'; document.head.appendChild(style); }
            style.textContent = css;
            """, arguments: ["css": css], in: nil, in: .page, completionHandler: nil)
    }

    func checkUpdate(manual: Bool) {
        guard ipaDownload == nil else { return }
        if checkingUpdate { pendingManualUpdate = pendingManualUpdate || manual; return }
        checkingUpdate = true
        var request = URLRequest(url: updateFeedURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        URLSession.shared.dataTask(with: request) { [weak self] data, response, error in
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.checkingUpdate = false
                let manual = manual || self.pendingManualUpdate
                self.pendingManualUpdate = false
                guard error == nil, let http = response as? HTTPURLResponse,
                      http.statusCode == 200, http.url?.host == self.updateFeedURL.host,
                      http.url?.scheme == "https", let data = data, data.count <= 262144,
                      let feed = try? JSONDecoder().decode(UpdateFeed.self, from: data) else {
                    if manual { self.updateMessage("暂时无法获取更新", "请稍后重试。") }
                    return
                }
                self.onUpdateFeed?(feed.notes, feed.announcement, feed.purchaseURL, feed.support)
                // Parse independently so malformed optional native settings cannot block updates.
                if let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
                    if let native = json["nativeConfig"] {
                        if native is NSNull {
                            UserDefaults.standard.removeObject(forKey: "niu.native.remoteConfig.v1")
                            self.onNativeConfiguration?(.defaults)
                        } else if JSONSerialization.isValidJSONObject(native),
                                  let encoded = try? JSONSerialization.data(withJSONObject: native),
                                  encoded.count <= 16384,
                                  let configuration = try? JSONDecoder().decode(NativeRemoteConfiguration.self, from: encoded) {
                            UserDefaults.standard.set(encoded, forKey: "niu.native.remoteConfig.v1")
                            self.onNativeConfiguration?(configuration)
                        }
                    }
                }
                if self.remoteStyleEnabled, let css = feed.css, css.utf8.count <= 131072 {
                    self.remoteCSS = css
                    UserDefaults.standard.set(css, forKey: "niu.remoteCSS.v5")
                    self.applyRemoteStyle()
                }
                guard let currentBuild = Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") else {
                    if manual { self.updateMessage("无法检查更新", "当前安装包版本号无效。") }
                    return
                }
                let currentVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "未知"
                let notes = feed.notes.trimmingCharacters(in: .whitespacesAndNewlines)
                let displayNotes = notes.isEmpty ? "暂无详细更新说明。" : notes
                guard feed.build > currentBuild else {
                    if manual {
                        let details = feed.build == currentBuild ? "\n\n本版本更新内容：\n" + displayNotes : ""
                        self.updateMessage("已是最新版本", "当前版本 V" + currentVersion + details)
                    }
                    return
                }
                if !manual && self.lastAutomaticUpdateBuild == feed.build { return }
                guard let presenter = self.activeUpdatePresenter(), presenter.presentedViewController == nil else { return }
                let downloadURL: URL? = {
                    guard let raw = feed.downloadURL, let url = URL(string: raw),
                          url.scheme == "https", url.host == self.updateFeedURL.host,
                          url.user == nil, url.password == nil,
                          url.pathExtension.lowercased() == "ipa" else { return nil }
                    return url
                }()
                let availability = downloadURL == nil ? "\n\nIPA 下载暂未开放。" : "\n\n下载完成后请使用自己的签名工具签名安装。"
                let message = "当前版本 V" + currentVersion + "\n最新版本 V" + feed.version
                    + "\n\n本次更新内容：\n" + displayNotes + availability
                let alert = UIAlertController(title: "发现新版本 V" + feed.version, message: message, preferredStyle: .alert)
                if let url = downloadURL {
                    alert.addAction(UIAlertAction(title: "稍后更新", style: .cancel))
                    alert.addAction(UIAlertAction(title: "立即下载 IPA", style: .default) { [weak self, weak presenter, weak alert] _ in
                        guard let self = self, let presenter = presenter else { return }
                        // UIAlertAction automatically dismisses its alert. Wait for that transition.
                        if let coordinator = alert?.transitionCoordinator {
                            coordinator.animate(alongsideTransition: nil) { _ in
                                self.startIPADownload(url, build: feed.build, version: feed.version, sha256: feed.sha256, sizeBytes: feed.sizeBytes, presenter: presenter)
                            }
                        } else {
                            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                                self.startIPADownload(url, build: feed.build, version: feed.version, sha256: feed.sha256, sizeBytes: feed.sizeBytes, presenter: presenter)
                            }
                        }
                    })
                } else {
                    alert.addAction(UIAlertAction(title: "我知道了", style: .cancel))
                }
                self.lastAutomaticUpdateBuild = feed.build
                presenter.present(alert, animated: true)
            }
        }.resume()
    }

    private func startIPADownload(_ url: URL, build: Int, version: String, sha256: String?, sizeBytes: Int64?, presenter: UIViewController) {
        guard ipaDownload == nil, presenter.viewIfLoaded?.window != nil,
              presenter.presentedViewController == nil else { return }
        let dialog = UIAlertController(title: "正在下载 IPA", message: "正在连接…", preferredStyle: .alert)
        let download = IPAUpdateDownload(url: url, build: build, version: version, expectedSHA256: sha256, expectedSize: sizeBytes)
        ipaDownload = download
        dialog.addAction(UIAlertAction(title: "取消下载", style: .cancel) { [weak self, weak download] _ in
            download?.cancel()
            self?.ipaDownload = nil
        })
        download.onProgress = { [weak dialog] received, total in
            guard let dialog = dialog else { return }
            let mb = Double(received) / 1_048_576
            if total > 0 {
                let percent = min(100, Int(Double(received) / Double(total) * 100))
                dialog.message = String(format: "%d%% · %.1f / %.1f MB", percent, mb, Double(total) / 1_048_576)
            } else {
                dialog.message = String(format: "已下载 %.1f MB", mb)
            }
        }
        download.onFinish = { [weak self, weak presenter, weak dialog, weak download] result in
            guard let self = self, let download = download, self.ipaDownload === download else { return }
            self.ipaDownload = nil
            let showResult = {
                guard let presenter = presenter, presenter.viewIfLoaded?.window != nil,
                      presenter.presentedViewController == nil else { return }
                switch result {
                case .success(let file):
                    let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
                    sheet.popoverPresentationController?.sourceView = presenter.view
                    sheet.popoverPresentationController?.sourceRect = CGRect(x: presenter.view.bounds.midX, y: presenter.view.bounds.midY, width: 1, height: 1)
                    presenter.present(sheet, animated: true)
                case .failure(let error):
                    let failed = UIAlertController(title: "下载失败", message: error.localizedDescription, preferredStyle: .alert)
                    failed.addAction(UIAlertAction(title: "复制下载链接", style: .default) { _ in UIPasteboard.general.url = url })
                    failed.addAction(UIAlertAction(title: "确定", style: .cancel))
                    presenter.present(failed, animated: true)
                }
            }
            if let dialog = dialog, dialog.presentingViewController != nil {
                dialog.dismiss(animated: true, completion: showResult)
            } else { showResult() }
        }
        presenter.present(dialog, animated: true) { download.start() }
    }

    private func activeUpdatePresenter() -> UIViewController? {
        let presenter = updatePresenter?() ?? self
        guard presenter.viewIfLoaded?.window?.isKeyWindow == true,
              !(presenter is UIAlertController) else { return nil }
        return presenter
    }

    private func updateMessage(_ title: String, _ message: String) {
        guard let presenter = activeUpdatePresenter(), presenter.presentedViewController == nil else { return }
        let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "确定", style: .default))
        presenter.present(alert, animated: true)
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        cancelWebChecks()
        dismissRecoveryPanel()
        activeNavigation = navigation
        recordWebEvent(isHomeGET ? "home_navigation_started" : "other_navigation_started")
        guard isHomeGET else { return }
        let watchdog = DispatchWorkItem { [weak self] in
            guard let self = self, self.activeNavigation === navigation, self.isHomeGET,
                  self.webView.isLoading else { return }
            if let url = self.webView.url, url != Self.homeURL { return }
            self.recordWebEvent("home_navigation_timeout")
            self.recoverHomeOrShowMessage("业务首页加载超时，请使用兼容模式重试。")
        }
        navigationWatchdog = watchdog
        DispatchQueue.main.asyncAfter(deadline: .now() + 25, execute: watchdog)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard activeNavigation === navigation else { return }
        recordWebEvent(isHomeGET ? "home_navigation_finished" : "other_navigation_finished")
        navigationWatchdog?.cancel()
        navigationWatchdog = nil
        recoveringWebContent = false
        progressView.isHidden = true
        webView.scrollView.refreshControl?.endRefreshing()
        if let url = webView.url, url.scheme == "https", url.host == Self.homeURL.host,
           url.query == nil, url.fragment == nil, url.user == nil, url.password == nil,
           url.path.range(of: #"(?:^|/)(?:login|logout|auth|oauth|callback|reset|payment|pay|order|checkout)(?:/|$)"#, options: [.caseInsensitive, .regularExpression]) == nil {
            lastPageURL = url
        }
        updateNavigationButtons()
        applyGlassTheme()
        scheduleBlankProbe(for: navigation)
        // 页面标题同步到导航栏（网站有标题时）
        if let pageTitle = webView.title, !pageTitle.isEmpty {
            title = (pageTitle.contains("加载中") ? "牛哞哞云" : pageTitle)
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        if navigationAction.targetFrame?.isMainFrame == true {
            isHomeGET = (navigationAction.request.httpMethod ?? "GET").uppercased() == "GET" && url == Self.homeURL
            if !isHomeGET { cancelWebChecks() }
        }
        let scheme = url.scheme?.lowercased() ?? ""
        let external = ["tel", "mailto", "mqq", "weixin", "alipay", "alipays", "alipayqr", "sms"]
        if external.contains(scheme) {
            decisionHandler(.cancel)
            openExternalURL(url, from: navigationAction)
            return
        }
        decisionHandler(.allow)
    }

    private func openExternalURL(_ url: URL, from action: WKNavigationAction) {
        let origin = action.sourceFrame.securityOrigin
        let host = origin.host.lowercased()
        let trusted = origin.protocol == "https" && (
            host == Self.homeURL.host ||
            host == "alipay.com" || host.hasSuffix(".alipay.com") ||
            host == "alipay.com.cn" || host.hasSuffix(".alipay.com.cn") ||
            host == "tenpay.com" || host.hasSuffix(".tenpay.com") ||
            host == "weixin.qq.com" || host.hasSuffix(".weixin.qq.com") ||
            host == "wechatpay.com.cn" || host.hasSuffix(".wechatpay.com.cn"))
        // SMS may only be opened from the trusted business origin; keep system send confirmation.
        let isSMS = url.scheme?.lowercased() == "sms"
        guard trusted && (!isSMS || host == Self.homeURL.host) else {
            updateMessage("无法打开外部应用", "请从网站业务页面重新发起操作。")
            return
        }
        // Avoid duplicate launches if WebKit delivers both popup and navigation callbacks.
        let now = Date()
        if lastExternalURL == url && now.timeIntervalSince(lastExternalOpenAt) < 1.0 { return }
        lastExternalURL = url
        lastExternalOpenAt = now
        // Pass the original URL unchanged. Do not rewrite merchant payment parameters.
        UIApplication.shared.open(url, options: [:]) { [weak self] opened in
            guard !opened else { return }
            DispatchQueue.main.async {
                let scheme = url.scheme?.lowercased() ?? ""
                if scheme == "sms" {
                    self?.updateMessage("无法打开短信应用", "请返回验证页面，复制收件号码和短信内容，手动打开信息 App 发送后继续验证。")
                } else if scheme == "weixin" {
                    self?.updateMessage("无法打开微信", "请确认已安装微信，或返回原订单使用网站提供的支付方式。请勿重复创建订单。")
                } else if ["alipay", "alipays", "alipayqr"].contains(scheme) {
                    self?.updateMessage("无法打开支付宝", "请确认已安装支付宝，或使用订单页面的二维码付款。请勿重复创建订单。")
                } else {
                    self?.updateMessage("无法打开外部应用", "请确认已安装对应应用。")
                }
            }
        }
    }

    // Handle target="_blank" and window.open without losing the current web session.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard navigationAction.targetFrame == nil, let url = navigationAction.request.url else { return nil }
        let scheme = url.scheme?.lowercased() ?? ""
        if ["http", "https"].contains(scheme) {
            webView.load(navigationAction.request)
        } else if ["tel", "mailto", "mqq", "weixin", "alipay", "alipays", "alipayqr", "sms"].contains(scheme) {
            openExternalURL(url, from: navigationAction)
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        handleNavigationFailure(navigation, error: error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        handleNavigationFailure(navigation, error: error)
    }

    private func handleNavigationFailure(_ navigation: WKNavigation?, error: Error) {
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        guard activeNavigation === navigation else { return }
        let category = nsError.domain == NSURLErrorDomain ? "network" : (nsError.domain == WKErrorDomain ? "webkit" : "other")
        recordWebEvent("navigation_failed_" + category + "_" + String(nsError.code))
        cancelWebChecks()
        if isHomeGET && (webView.url == nil || webView.url == Self.homeURL) {
            progressView.isHidden = true
            webView.scrollView.refreshControl?.endRefreshing()
            recoverHomeOrShowMessage("业务首页加载失败，请检查网络或使用兼容模式。")
        } else {
            showLoadError(error)
        }
    }

    private func showLoadError(_ error: Error) {
        let nsError = error as NSError
        // 用户主动取消加载不弹提示
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        recoveringWebContent = false
        progressView.isHidden = true
        webView.scrollView.refreshControl?.endRefreshing()
        guard viewIfLoaded?.window != nil, presentedViewController == nil else { return }
        let alert = UIAlertController(
            title: "加载失败",
            message: "无法打开 zan.78dgw.cn，请检查网络后重试。\n（\(nsError.localizedDescription)）",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "重试", style: .default) { [weak self] _ in
            self?.reloadPage()
        })
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        present(alert, animated: true)
    }
}


// The IPA is downloaded to local storage, never opened in a browser or installed automatically.
private final class IPAUpdateDownload: NSObject, URLSessionDownloadDelegate {
    private let url: URL
    private let build: Int
    private let version: String
    private let expectedSHA256: String?
    private let expectedSize: Int64?
    private let maxBytes: Int64 = 500 * 1_048_576
    private var session: URLSession?
    private var task: URLSessionDownloadTask?
    var onProgress: ((Int64, Int64) -> Void)?
    var onFinish: ((Result<URL, Error>) -> Void)?

    init(url: URL, build: Int, version: String, expectedSHA256: String?, expectedSize: Int64?) {
        self.url = url
        self.build = build
        self.version = version
        self.expectedSHA256 = expectedSHA256
        self.expectedSize = expectedSize
        super.init()
    }

    func start() {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 60
        config.waitsForConnectivity = true
        config.timeoutIntervalForResource = 1800
        let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
        self.session = session
        let task = session.downloadTask(with: url)
        self.task = task
        task.resume()
    }

    func cancel() {
        task?.cancel()
        session?.invalidateAndCancel()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let target = request.url, target.scheme == "https", target.host == url.host,
              target.user == nil, target.password == nil else {
            completionHandler(nil)
            return
        }
        completionHandler(request)
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didWriteData bytesWritten: Int64, totalBytesWritten: Int64,
                    totalBytesExpectedToWrite: Int64) {
        if totalBytesWritten > maxBytes || totalBytesExpectedToWrite > maxBytes {
            downloadTask.cancel()
            return
        }
        DispatchQueue.main.async { [weak self] in self?.onProgress?(totalBytesWritten, totalBytesExpectedToWrite) }
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask,
                    didFinishDownloadingTo location: URL) {
        let result: Result<URL, Error>
        do {
            guard let response = downloadTask.response as? HTTPURLResponse,
                  response.statusCode == 200, response.url?.scheme == "https", response.url?.host == url.host else {
                throw NSError(domain: "IPAUpdate", code: 1, userInfo: [NSLocalizedDescriptionKey: "服务器未提供有效的 IPA 文件。"])
            }
            let size = Int64(try location.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0)
            guard size >= 4, size <= maxBytes,
                  expectedSize.map({ $0 == size }) ?? true,
                  response.expectedContentLength <= 0 || response.expectedContentLength == size else {
                throw NSError(domain: "IPAUpdate", code: 3, userInfo: [NSLocalizedDescriptionKey: "安装包大小不正确或下载不完整。"])
            }
            let handle = try FileHandle(forReadingFrom: location)
            defer { try? handle.close() }
            guard try handle.read(upToCount: 4) == Data([0x50, 0x4B, 0x03, 0x04]) else {
                throw NSError(domain: "IPAUpdate", code: 2, userInfo: [NSLocalizedDescriptionKey: "下载内容不是有效的 IPA 压缩文件。"])
            }
            if let expectedSHA256 = expectedSHA256 {
                guard expectedSHA256.range(of: #"^[0-9a-fA-F]{64}$"#, options: .regularExpression) != nil else {
                    throw NSError(domain: "IPAUpdate", code: 4, userInfo: [NSLocalizedDescriptionKey: "更新校验信息无效。"])
                }
                try handle.seek(toOffset: 0)
                var digest = SHA256()
                while let chunk = try handle.read(upToCount: 1_048_576), !chunk.isEmpty { digest.update(data: chunk) }
                let actual = digest.finalize().map { String(format: "%02x", $0) }.joined()
                guard actual == expectedSHA256.lowercased() else {
                    throw NSError(domain: "IPAUpdate", code: 5, userInfo: [NSLocalizedDescriptionKey: "安装包 SHA-256 校验失败，请重新下载。"])
                }
            }
            let fm = FileManager.default
            let directory = try fm.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                .appendingPathComponent("IPAUpdates", isDirectory: true)
                .appendingPathComponent(UUID().uuidString, isDirectory: true)
            try fm.createDirectory(at: directory, withIntermediateDirectories: true, attributes: nil)
            let safeVersion = version.range(of: #"^[0-9]+(?:\.[0-9]+){1,3}$"#, options: .regularExpression) != nil && version.count <= 24 ? version : String(build)
            let file = directory.appendingPathComponent("niuniu-\(safeVersion).ipa")
            try fm.moveItem(at: location, to: file)
            result = .success(file)
        } catch { result = .failure(error) }
        DispatchQueue.main.async { [weak self] in self?.onFinish?(result) }
        session.finishTasksAndInvalidate()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error = error {
            DispatchQueue.main.async { [weak self] in self?.onFinish?(.failure(error)) }
            session.finishTasksAndInvalidate()
        }
    }
}
