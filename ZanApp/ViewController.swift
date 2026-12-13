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
    private var remoteStyleEnabled = UserDefaults.standard.bool(forKey: "niu.web.remoteStyleEnabled.v73")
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
            UIAction(title: "启用白色玻璃界面并打开首页", image: UIImage(systemName: "sparkles")) { [weak self] _ in self?.restoreStyledHome() },
            UIAction(title: remoteStyleEnabled ? "关闭远程网页样式" : "启用远程网页样式", image: UIImage(systemName: "paintbrush")) { [weak self] _ in self?.toggleRemoteWebStyle() },
            UIAction(title: "白屏诊断报告", image: UIImage(systemName: "stethoscope")) { [weak self] _ in self?.showWebDiagnostics() },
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
        for script in [Self.loginAutofillScript, Self.glassScript] {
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
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "unknown"
        let mode = compatibilityMode ? "compatibility" : "styled"
        let css = remoteStyleEnabled ? "on" : "off"
        let events = UserDefaults.standard.stringArray(forKey: diagnosticsKey) ?? []
        let report = (["NIUNIU Web Diagnostics", "App " + version + " (" + build + ")", "iOS " + UIDevice.current.systemVersion, "mode=" + mode + " remoteCSS=" + css] + events).joined(separator: "\n")
        let alert = UIAlertController(title: "白屏诊断报告", message: report, preferredStyle: .alert)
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
        UserDefaults.standard.set(remoteStyleEnabled, forKey: "niu.web.remoteStyleEnabled.v73")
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

    private func applyGlassTheme() {
        guard !compatibilityMode else { return }
        webView.evaluateJavaScript(Self.glassScript, completionHandler: nil)
        applyRemoteStyle()
    }

    private static let glassScript = #"""
    (() => {
      if (location.origin !== 'https://zan.78dgw.cn' || window.__niuWhiteStudio75) return;
      window.__niuWhiteStudio75 = true;
      const style = document.createElement('style');
      style.id = 'niu-white-studio-75';
      style.textContent = `
        html[data-niu-studio-light="1"], html[data-niu-studio-light="1"] body { background: #f7f8f8 !important; }
        [data-niu-studio="light-card"] {
          background-color: rgba(255,255,255,.96) !important;
          border-color: rgba(25,45,43,.09) !important;
          box-shadow: 0 4px 15px rgba(20,42,39,.055), inset 0 1px 0 rgba(255,255,255,.75) !important;
          border-radius: 18px !important;
        }
        [data-niu-studio="light-nav"] {
          background-color: rgba(255,255,255,.92) !important;
          -webkit-backdrop-filter: blur(16px) saturate(125%);
          backdrop-filter: blur(16px) saturate(125%);
          border-color: rgba(25,45,43,.08) !important;
          box-shadow: 0 3px 14px rgba(20,42,39,.06) !important;
        }
        [data-niu-studio="dark-card"] { border-color: rgba(255,255,255,.12) !important; border-radius: 18px !important; }
        @media(prefers-reduced-transparency:reduce) { [data-niu-studio="light-nav"] { background-color:#fff !important; -webkit-backdrop-filter:none; backdrop-filter:none; } }
      `;
      (document.head || document.documentElement).appendChild(style);
      const rgb = value => { const m = value.match(/^rgba?\(([^)]+)\)$/); if (!m) return null; const p=m[1].split(',').map(Number); return p.length>=3 && p.every(Number.isFinite) && (p[3]===undefined||p[3]>.8) ? p.slice(0,3) : null; };
      let pending = false;
      function scan() {
        const body = document.body; if (!body) return;
        const bg = rgb(getComputedStyle(body).backgroundColor) || rgb(getComputedStyle(document.documentElement).backgroundColor);
        const light = bg && Math.min(...bg)>220;
        if(light) document.documentElement.setAttribute('data-niu-studio-light','1');
        else document.documentElement.removeAttribute('data-niu-studio-light');
        // Only style neutral, already rounded surfaces; keep status colors, controls, text and layout intact.
        const candidates = document.querySelectorAll('article,section,div,header,footer,nav,[role="dialog"],[role="tablist"]');
        for (const el of Array.from(candidates).slice(0,1800)) {
          if (el.matches('input,button,a,select,textarea') || el.closest('button,a,[role="button"]')) continue;
          const r=el.getBoundingClientRect(), c=getComputedStyle(el);
          if(r.width<100 || r.height<40 || c.backgroundImage!=='none' || (r.width>=innerWidth*.97 && r.height>=innerHeight*.70)) continue;
          const p=rgb(c.backgroundColor);
          if(!p || Math.max(...p)-Math.min(...p)>20) continue;
          const nav=el.matches('header,footer,nav,[role="tablist"]') || ((c.position==='fixed'||c.position==='sticky') && r.width>innerWidth*.75 && r.height<125);
          const rounded=parseFloat(c.borderTopLeftRadius)>=8;
          if(!nav && !rounded) continue;
          const mode=Math.min(...p)>=226 ? (nav?'light-nav':'light-card') : (Math.max(...p)<=65 && rounded ? 'dark-card' : '');
          if(mode && el.getAttribute('data-niu-studio')!==mode) el.setAttribute('data-niu-studio',mode);
        }
      }
      function schedule(){ if(pending)return; pending=true; requestAnimationFrame(()=>{pending=false;scan();}); }
      new MutationObserver(records=>{ for(const r of records){ if(r.type==='attributes' && r.target instanceof Element){r.target.removeAttribute('data-niu-studio');} } schedule(); }).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style']});
      addEventListener('pageshow',schedule); addEventListener('resize',schedule);
      scan();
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
