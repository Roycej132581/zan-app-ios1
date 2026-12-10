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
        let menu = UIMenu(children: [
            UIAction(title: "前进", image: UIImage(systemName: "chevron.right")) { [weak self] _ in self?.goForward() },
            UIAction(title: "刷新", image: UIImage(systemName: "arrow.clockwise")) { [weak self] _ in self?.reloadPage() },
            UIAction(title: "兼容模式：打开业务首页", image: UIImage(systemName: "wrench.and.screwdriver")) { [weak self] _ in self?.openCompatibilityHome() },
            UIAction(title: "恢复网页特效并打开首页", image: UIImage(systemName: "sparkles")) { [weak self] _ in self?.restoreStyledHome() },
            UIAction(title: "检查更新", image: UIImage(systemName: "arrow.down.circle")) { [weak self] _ in self?.checkUpdate(manual: true) },
            UIAction(title: "记住当前管理台入口", image: UIImage(systemName: "bookmark")) { [weak self] _ in self?.rememberBusinessEntry() },
            UIAction(title: "清除已记住的业务入口", image: UIImage(systemName: "bookmark.slash")) { [weak self] _ in self?.clearBusinessEntry() },
            UIAction(title: "分享", image: UIImage(systemName: "square.and.arrow.up")) { [weak self] _ in self?.sharePage() }
        ])
        navigationItem.rightBarButtonItem = UIBarButtonItem(image: UIImage(systemName: "ellipsis.circle"), menu: menu)
        updateNavigationButtons()
        configureGlassAppearance()
        webView.load(URLRequest(url: Self.homeURL))
        checkUpdate(manual: false)
    }

    private func configurePageScripts(_ controller: WKUserContentController) {
        controller.removeAllUserScripts()
        guard !compatibilityMode else { return }
        for script in [Self.loginAutofillScript, Self.glassScript, Self.businessEntryScript] {
            controller.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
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

    // Store only a same-origin route, never a session token or an authentication decision.
    // The actual website still verifies its own login session.
    private static let businessEntryScript = #"""
    (() => {
      if (location.origin !== 'https://zan.78dgw.cn' || window.__niuBusinessEntryV64) return;
      const key = 'niu.app.businessEntry.v64';
      const attempt = 'niu.app.businessEntryAttempt.v64';
      let logoutRequested = false, sawGuestAfterLogout = false, redirecting = false, pending = false;
      function safeRoute(value) {
        try {
          const u = new URL(value, location.origin);
          if (u.origin !== location.origin || u.username || u.password || u.search) return null;
          const path = u.pathname === '/' && u.hash.startsWith('#/') ? u.hash.slice(1) : u.pathname;
          if (u.hash && u.pathname !== '/') return null;
          if (path.length > 120 || !/^\/(?:[A-Za-z][A-Za-z0-9_-]*)(?:\/[A-Za-z][A-Za-z0-9_-]*)*\/?$/.test(path)) return null;
          if (/(?:^|\/)(?:login|logout|sign-in|signin|signout|sign-out|register|signup|auth|oauth|callback|reset|payment|pay|order|checkout)(?:\/|$)/i.test(path)) return null;
          return u.pathname === '/' ? '/' + u.hash : u.pathname;
        } catch (_) { return null; }
      }
      function read() { try { return localStorage.getItem(key); } catch (_) { return null; } }
      function clear() { try { localStorage.removeItem(key); sessionStorage.removeItem(attempt); } catch (_) {} }
      function save(route) {
        try { localStorage.setItem(key, route); sessionStorage.removeItem(attempt); return true; }
        catch (_) { return false; }
      }
      const visible = e => !!(e && e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden');
      const label = e => (e.innerText || e.getAttribute('aria-label') || e.textContent || '').trim().replace(/\s+/g,'');
      const controls = () => Array.from(document.querySelectorAll('a,button,[role="button"],[role="menuitem"]'));
      const logoutLabel = e => /^(退出登录|注销登录|退出账号|退出当前账号|登出|Log\s*out|Sign\s*out)$/i.test(label(e));
      function root() { return location.pathname === '/' && ['', '#', '#/'].includes(location.hash); }
      function welcome() {
        const items = controls().filter(visible).map(label);
        return items.includes('登录管理台') && items.includes('注册账号');
      }
      function loginForm() {
        return Array.from(document.querySelectorAll('input[type="password"]')).some(visible);
      }
      function scan() {
        if (redirecting || !document.body) return;
        const guest = root() && welcome();
        const route = safeRoute(location.href);
        const logout = controls().some(e => visible(e) && logoutLabel(e));
        if (logoutRequested) {
          if (guest || loginForm()) sawGuestAfterLogout = true;
          if (!(sawGuestAfterLogout && route && logout && !loginForm() && !welcome())) return;
          logoutRequested = false;
          sawGuestAfterLogout = false;
        }
        if (guest) {
          const saved = read();
          const target = saved && safeRoute(saved);
          if (!target) return;
          try {
            if (sessionStorage.getItem(attempt) === '1') { clear(); return; }
            sessionStorage.setItem(attempt, '1');
            redirecting = true;
            location.replace(target);
          } catch (_) { redirecting = false; }
          return;
        }
        if (loginForm() && !logout) { clear(); return; }
        if (route && logout && !loginForm() && !welcome()) {
          try {
            if (!read() || sessionStorage.getItem(attempt) === '1') save(route);
            else sessionStorage.removeItem(attempt);
          } catch (_) {}
        }
      }
      function schedule() {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => { pending = false; scan(); });
      }
      document.addEventListener('click', e => {
        const target = e.target instanceof Element ? e.target.closest('a,button,[role="button"],[role="menuitem"]') : null;
        if (target && logoutLabel(target)) {
          logoutRequested = true;
          sawGuestAfterLogout = false;
          clear();
        }
        schedule();
      }, true);
      window.__niuBusinessEntryV64 = {
        remember: () => {
          const route = safeRoute(location.href);
          return !!(route && !root() && !loginForm() && !welcome() && save(route));
        },
        clear: () => { clear(); return true; }
      };
      new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class','hidden','aria-hidden','style'] });
      for (const method of ['pushState', 'replaceState']) {
        const original = history[method];
        history[method] = function(...args) { const result = original.apply(this, args); schedule(); return result; };
      }
      addEventListener('pageshow', schedule);
      addEventListener('popstate', schedule);
      addEventListener('hashchange', schedule);
      scan();
    })();
    """#

    private func rememberBusinessEntry() {
        guard webView.url?.scheme == "https", webView.url?.host == Self.homeURL.host else {
            updateMessage("无法记住入口", "请先进入牛哞哞云管理台。")
            return
        }
        let alert = UIAlertController(title: "记住管理台入口", message: "请确认当前页面是已登录的业务管理台首页。只保存网页路径，不保存账号密码；下次仍由网站验证登录。", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "记住入口", style: .default) { [weak self] _ in
            guard let self = self else { return }
            self.webView.evaluateJavaScript("window.__niuBusinessEntryV64?.remember() === true") { [weak self] value, _ in
                let saved = value as? Bool == true
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                    self?.updateMessage(saved ? "已记住管理台入口" : "无法记住入口", saved ? "再次进入时将尝试恢复该入口，登录状态以网站为准。" : "请在已登录的管理台首页操作；含参数或登录表单的页面不会保存。")
                }
            }
        })
        present(alert, animated: true)
    }

    private func clearBusinessEntry() {
        guard webView.url?.scheme == "https", webView.url?.host == Self.homeURL.host else { return }
        webView.evaluateJavaScript("window.__niuBusinessEntryV64?.clear() === true") { [weak self] value, _ in
            if value as? Bool == true { self?.updateMessage("已清除入口", "不会清除网站登录会话。") }
        }
    }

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
        if isHomeGET && webView.url == Self.homeURL {
            recoverHomeOrShowMessage("网页进程异常退出，请使用兼容模式重试。")
            return
        }
        guard !recoveringWebContent, Date().timeIntervalSince(lastRecoveryAt) >= 15 else {
            recoveringWebContent = false
            showLoadError(NSError(domain: "NiuWeb", code: 1, userInfo: [NSLocalizedDescriptionKey: "网页进程多次退出，请手动重试。"])); return
        }
        recoveringWebContent = true
        lastRecoveryAt = Date()
        // Return to the known homepage instead of replaying a potentially transactional URL.
        webView.load(URLRequest(url: Self.homeURL))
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
      if (location.protocol !== 'https:' || location.hostname !== 'zan.78dgw.cn' || window.__niuGlassV4) return;
      window.__niuGlassV4 = true;
      const style = document.createElement('style');
      style.id = 'niu-glass-v4';
      style.textContent = `
        html { background: #d5e4f3 !important; }
        body { background: radial-gradient(ellipse at 12% 10%,#b5d7ff,transparent 55%),radial-gradient(ellipse at 90% 65%,#e9bfe9,transparent 58%),linear-gradient(145deg,#dce9f6,#cbd9ed) !important; background-attachment:fixed !important; }
        [data-niu-surface="root"] { background: transparent !important; }
        [data-niu-surface="glass"] {
          background-color: var(--niu-tint, rgba(255,255,255,.48)) !important;
          -webkit-backdrop-filter: blur(18px) saturate(155%) !important;
          backdrop-filter: blur(18px) saturate(155%) !important;
          box-shadow: inset 0 1px 0 rgba(255,255,255,.8),0 5px 18px rgba(45,65,100,.10) !important;
          border-color: rgba(255,255,255,.65) !important;
        }
        [data-niu-surface="nav"] {
          background-color: var(--niu-tint, rgba(255,255,255,.62)) !important;
          -webkit-backdrop-filter: blur(24px) saturate(170%) !important;
          backdrop-filter: blur(24px) saturate(170%) !important;
          box-shadow: inset 0 1px 0 rgba(255,255,255,.85),0 -3px 16px rgba(45,65,100,.10) !important;
        }
        [data-niu-surface="field"] { background-color:var(--niu-tint, rgba(255,255,255,.55)) !important; border-color:rgba(120,145,180,.3) !important; }
        [data-niu-gradient="1"] { background-image:var(--niu-gradient) !important; }
        [data-niu-surface="field"] { -webkit-backdrop-filter:blur(14px) saturate(160%) !important; backdrop-filter:blur(14px) saturate(160%) !important; box-shadow:inset 0 1px 1px rgba(255,255,255,.65),0 3px 10px rgba(40,65,95,.12) !important; }
        @media(prefers-reduced-transparency:reduce) {
          [data-niu-surface="glass"],[data-niu-surface="nav"],[data-niu-surface="field"] { background-color:#f2f5fa !important; -webkit-backdrop-filter:none !important; backdrop-filter:none !important; }
        }
      `;
      (document.head || document.documentElement).appendChild(style);
      const color = c => { const m = c.match(/^rgba?\(([^)]+)\)$/); if (!m) return null; const a=m[1].split(',').map(Number); return a.length>=3 && a.every(Number.isFinite) && (a[3]===undefined || a[3]>.25) ? a : null; };
      function scan() {
        const nodes = document.querySelectorAll('div,section,article,main,header,footer,nav,aside,form,li,button,a,td,th,input,select,textarea,[role="dialog"],[role="tablist"]');
        for (const el of nodes) {
          if (el.hasAttribute('data-niu-surface')) continue;
          const cs=getComputedStyle(el), rect=el.getBoundingClientRect();
          const rgb=color(cs.backgroundColor);
          if(rect.width<24 || rect.height<20) continue;
          const gradient=cs.backgroundImage.includes('gradient(') && !cs.backgroundImage.includes('url(');
          if(!rgb && !gradient) continue;
          if(cs.backgroundImage.includes('url(')) continue;
          const tint=rgb || [255,255,255];
          const neutral=Math.min(...tint.slice(0,3))>=225;
          const tag=el.tagName, role=el.getAttribute('role');
          const cls=typeof el.className==='string'?el.className:'';
          let kind='glass';
          if (/^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(tag)) kind='field';
          else if (tag==='NAV'||tag==='HEADER'||tag==='FOOTER'||role==='tablist'||((cs.position==='fixed'||cs.position==='sticky')&&rect.width>innerWidth*.7&&rect.height<150)) kind='nav';
          else if(role!=='dialog' && (tag==='MAIN'||/^(app|root)$/.test(el.id)|| (rect.width>=innerWidth*.95 && rect.height>=innerHeight*.75 && cs.position==='static' && !/modal|dialog|popup/i.test(cls)))) kind='root';
          if(kind==='root' && !neutral) kind='glass';
          const alpha=neutral ? .24 : .64;
          el.style.setProperty('--niu-tint', 'rgba('+tint.slice(0,3).join(',')+','+alpha+')');
          if(gradient) {
            const softened=cs.backgroundImage.replace(/rgba?\(([^)]+)\)/g,(whole,parts)=>{
              const v=parts.split(',').map(Number);
              if(v.length<3||!v.every(Number.isFinite))return whole;
              return 'rgba('+v.slice(0,3).join(',')+','+((v[3]??1)*.65)+')';
            });
            el.style.setProperty('--niu-gradient',softened);
            el.setAttribute('data-niu-gradient','1');
          }
          el.setAttribute('data-niu-surface',kind);
        }
      }
      let queued=false;
      function schedule(){ if(queued)return; queued=true; requestAnimationFrame(()=>{queued=false;scan();}); }
      new MutationObserver(schedule).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['class','style','hidden']});
      addEventListener('resize',schedule);
      addEventListener('pageshow',schedule);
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
        guard !compatibilityMode, webView.url?.scheme == "https", webView.url?.host == Self.homeURL.host,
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
                if let css = feed.css, css.utf8.count <= 131072 {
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
        guard isHomeGET else { return }
        let watchdog = DispatchWorkItem { [weak self] in
            guard let self = self, self.activeNavigation === navigation, self.isHomeGET,
                  self.webView.isLoading else { return }
            if let url = self.webView.url, url != Self.homeURL { return }
            self.recoverHomeOrShowMessage("业务首页加载超时，请使用兼容模式重试。")
        }
        navigationWatchdog = watchdog
        DispatchQueue.main.asyncAfter(deadline: .now() + 25, execute: watchdog)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard activeNavigation === navigation else { return }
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
        let external = ["tel", "mailto", "mqq", "weixin", "alipay", "alipays", "alipayqr"]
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
        guard trusted else {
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
                if scheme == "weixin" {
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
        } else if ["tel", "mailto", "mqq", "weixin", "alipay", "alipays", "alipayqr"].contains(scheme) {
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
