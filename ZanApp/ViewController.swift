import UIKit
import WebKit

/// zan.78dgw.cn 的 iOS 套壳：WKWebView 加载网站，登录状态靠 Cookie 保持。
/// 登录 Cookie 保存在 WKWebsiteDataStore.default() 中，App 重启后仍在，
/// 不需要每次重新扫码 / 重新登录（网站本身的 Cookie 有效期为准）。
final class ViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {

    static let homeURL = URL(string: "https://zan.78dgw.cn/")!

    private var webView: WKWebView!
    private var progressView: UIProgressView!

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
        // 允许网页内播放视频等媒体；不强制用户手势。
        config.mediaTypesRequiringUserActionForPlayback = []

        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.customUserAgent = nil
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

        // 底部工具栏：返回 / 前进 / 刷新 / 分享
        navigationController?.isToolbarHidden = false
        let spacer = UIBarButtonItem(barButtonSystemItem: .flexibleSpace, target: nil, action: nil)
        toolbarItems = [backButton, spacer, forwardButton, spacer, refreshButton, spacer, shareButton]
        updateNavigationButtons()

        configureGlassAppearance()
        webView.load(URLRequest(url: Self.homeURL))
    }

    private func configureGlassAppearance() {
        if #available(iOS 26.0, *) {
            // Let UIKit provide native Liquid Glass with the iOS 26 SDK.
            navigationController?.navigationBar.standardAppearance = UINavigationBarAppearance()
        } else {
            let nav = UINavigationBarAppearance()
            nav.configureWithTransparentBackground()
            nav.backgroundEffect = UIBlurEffect(style: .systemMaterial)
            navigationController?.navigationBar.standardAppearance = nav
            navigationController?.navigationBar.scrollEdgeAppearance = nav
            let bar = UIToolbarAppearance()
            bar.configureWithTransparentBackground()
            bar.backgroundEffect = UIBlurEffect(style: .systemMaterial)
            navigationController?.toolbar.standardAppearance = bar
            navigationController?.toolbar.scrollEdgeAppearance = bar
        }
    }

    deinit {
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
    @objc private func reloadPage() { webView.reload() }

    @objc private func pullToRefresh() {
        webView.reload()
        webView.scrollView.refreshControl?.endRefreshing()
    }

    @objc private func sharePage() {
        guard let url = webView.url else { return }
        let activity = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let popover = activity.popoverPresentationController {
            popover.barButtonItem = shareButton
        }
        present(activity, animated: true)
    }

    private func applyGlassTheme() {
        guard webView.url?.host == Self.homeURL.host else { return }
        let script = """
        (() => {
          let style = document.getElementById('niu-glass-theme');
          if (!style) {
            style = document.createElement('style');
            style.id = 'niu-glass-theme';
            document.head.appendChild(style);
          }
          style.textContent = `
            :root { --niu-glass: rgba(255,255,255,.68); --niu-edge: rgba(255,255,255,.65); }
            @media (prefers-color-scheme: dark) {
              :root { --niu-glass: rgba(35,35,42,.72); --niu-edge: rgba(255,255,255,.14); }
            }
            .card, .el-card, .ant-card, .van-cell-group--inset {
              background: var(--niu-glass) !important;
              -webkit-backdrop-filter: blur(20px) saturate(160%);
              backdrop-filter: blur(20px) saturate(160%);
              border: 1px solid var(--niu-edge);
              border-radius: 20px;
              box-shadow: 0 8px 28px rgba(0,0,0,.08), inset 0 1px 0 var(--niu-edge);
            }
            button, .el-button, .van-button { border-radius: 999px; }
          `;
        })();
        """
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    // MARK: - WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        updateNavigationButtons()
        applyGlassTheme()
        // 页面标题同步到导航栏（网站有标题时）
        if let pageTitle = webView.title, !pageTitle.isEmpty {
            title = pageTitle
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
        // 电话 / 邮件 / QQ / 微信等外部协议交给系统处理，不在 WebView 里打开。
        if let scheme = url.scheme, ["tel", "mailto", "mqq", "weixin"].contains(scheme) {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView,
        didFailProvisionalNavigation navigation: WKNavigation!,
        withError error: Error
    ) {
        showLoadError(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showLoadError(error)
    }

    private func showLoadError(_ error: Error) {
        let nsError = error as NSError
        // 用户主动取消加载不弹提示
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        let alert = UIAlertController(
            title: "加载失败",
            message: "无法打开 zan.78dgw.cn，请检查网络后重试。\n（\(nsError.localizedDescription)）",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "重试", style: .default) { [weak self] _ in
            self?.webView.reload()
        })
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        present(alert, animated: true)
    }
}
