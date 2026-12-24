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
    private var remoteStyleEnabled = UserDefaults.standard.bool(forKey: "niu.web.remoteStyleEnabled.v84")
    // A bounded recovery attempt only for a safe GET of the business homepage.
    private var compatibilityMode = UserDefaults.standard.bool(forKey: "niu.web.compatibilityMode.v83")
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
            UIAction(title: "启用 V8.7 原网页新设计并打开首页", image: UIImage(systemName: "sparkles")) { [weak self] _ in self?.restoreStyledHome() },
            UIAction(title: remoteStyleEnabled ? "关闭远程网页样式" : "启用远程网页样式", image: UIImage(systemName: "paintbrush")) { [weak self] _ in self?.toggleRemoteWebStyle() },
            UIAction(title: "采集当前网页结构（脱敏）", image: UIImage(systemName: "doc.text.magnifyingglass")) { [weak self] _ in self?.collectWebStructure() },
            UIAction(title: "网页布局诊断报告", image: UIImage(systemName: "stethoscope")) { [weak self] _ in self?.showWebDiagnostics() },
            UIAction(title: "检查更新", image: UIImage(systemName: "arrow.down.circle")) { [weak self] _ in self?.checkUpdate(manual: true) },
            UIAction(title: "分享", image: UIImage(systemName: "square.and.arrow.up")) { [weak self] _ in self?.sharePage() }
        ])
        navigationItem.rightBarButtonItem = UIBarButtonItem(image: UIImage(systemName: "ellipsis.circle"), menu: menu)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        guard !hasStartedBusiness else {
            if isHomeGET && !webView.isLoading && recoveryPanel == nil {
                scheduleBlankProbe(for: activeNavigation)
            }
            return
        }
        hasStartedBusiness = true
        recordWebEvent("business_open_requested")
        webView.load(URLRequest(url: Self.homeURL, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 30))
    }

    private func configurePageScripts(_ controller: WKUserContentController) {
        controller.removeAllUserScripts()
        controller.addUserScript(WKUserScript(source: Self.legacyRouteCleanup, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let scripts = compatibilityMode ? [Self.loginAutofillScript] : [Self.loginAutofillScript, Self.glassScript]
        for script in scripts {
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

    private func collectWebStructure() {
        guard webView.url?.scheme == "https", webView.url?.host == Self.homeURL.host else {
            presentStructureMessage("请先打开牛哞哞云业务页面。")
            return
        }
        webView.evaluateJavaScript(Self.structureProbeScript) { [weak self] result, error in
            DispatchQueue.main.async {
                guard let self = self, self.viewIfLoaded?.window != nil, self.presentedViewController == nil else { return }
                guard error == nil, let report = result as? String,
                      report.utf8.count <= 200000,
                      let data = report.data(using: .utf8),
                      let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                      object["format"] as? String == "NIUNIU_STRUCTURE_81",
                      object["error"] == nil else {
                    self.presentStructureMessage("本页结构采集失败，请确认网页加载完成后重试。")
                    return
                }
                let page = object["page"] as? String ?? "unknown"
                let pageNames = ["home": "首页", "qq": "QQ", "like": "秒赞", "shop": "商城", "profile": "我的"]
                let anchors = (object["anchors"] as? [[String: Any]])?.count ?? 0
                let components = (object["components"] as? [[String: Any]])?.count ?? 0
                let name = pageNames[page] ?? "未识别页面"
                let message = "当前页面：" + name + "\n界面锚点：" + String(anchors) + "\n组件结构：" + String(components) + "\n\n报告仅包含筛选后的界面类名、层级及布局参数，不含账号、表单值、Cookie 或网址。不会自动上传。"
                let alert = UIAlertController(title: "网页结构采集完成", message: message, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "复制脱敏报告", style: .default) { _ in UIPasteboard.general.string = report })
                alert.addAction(UIAlertAction(title: "分享报告文件", style: .default) { [weak self] _ in
                    guard let self = self else { return }
                    let file = FileManager.default.temporaryDirectory.appendingPathComponent("niuniu-structure-" + (pageNames[page] == nil ? "unknown" : page) + "-" + UUID().uuidString + ".json")
                    do {
                        try data.write(to: file, options: .atomic)
                        let share = UIActivityViewController(activityItems: [file], applicationActivities: nil)
                        share.popoverPresentationController?.barButtonItem = self.navigationItem.rightBarButtonItem
                        share.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: file) }
                        DispatchQueue.main.async { self.present(share, animated: true) }
                    } catch { self.presentStructureMessage("报告文件生成失败，可以使用复制报告。") }
                })
                alert.addAction(UIAlertAction(title: "关闭", style: .cancel))
                self.present(alert, animated: true)
            }
        }
    }

    private func presentStructureMessage(_ message: String) {
        guard viewIfLoaded?.window != nil, presentedViewController == nil else { return }
        let alert = UIAlertController(title: "网页结构采集", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "关闭", style: .cancel))
        present(alert, animated: true)
    }

    private static let structureProbeScript = #"""
    (() => {
      if(location.origin!=='https://zan.78dgw.cn'||!document.body)return JSON.stringify({error:'unsupported_page'});
      const body=document.body,own=document.getElementById('niu-layout-76'),wasDisabled=own?own.disabled:false;
      const remote=document.getElementById('niu-remote-style');
      const labels=['首页','QQ','秒赞','商城','我的','云端代挂','找回QQ','添加QQ','分类','分组','登录节点','协议','到期','有效期','登录','二次登录','补挂','下线','电脑离线','电脑在线','登录电脑','下线电脑','退出电脑','快捷操作','购买商品','佣金记录','提现管理','系统消息','卡密兑换','卡密生成','幸运抽奖','VIP等级','推广链接','帮助中心','抖音火花','资金管理','余额充值','交易记录','我的卡密','消息中心','公告中心','高级功能','管理下级','分站域名','网站配置','账户与服务','个人资料','退出登录','商品商城','服务套餐','秒赞助手','暂无秒赞账号','暂无账号','购买','账户余额','会员等级','在线购买','等级加速','群管助手','云端助手','电脑代挂'];
      const labelSet=new Set(labels);
      const safeTags=new Set(['div','section','article','header','footer','nav','main','aside','ul','ol','li','dl','dt','dd','button','a','span','p','h1','h2','h3','h4','img','svg','i','strong','small','label','table','tr','td','th']);
      const excluded='form,input,textarea,select,option,[contenteditable],[role="dialog"],[aria-modal="true"],iframe,script,style,template,noscript';
      const valid=e=>!!e&&e!==body&&!e.closest(excluded);
      const geom=new WeakMap(),styles=new WeakMap(),descs=new WeakMap();
      const rect=e=>{if(!geom.has(e)){const r=e.getBoundingClientRect();geom.set(e,{w:r.width,h:r.height,x:r.x,y:r.y});}return geom.get(e);};
      const css=e=>{if(!styles.has(e))styles.set(e,getComputedStyle(e));return styles.get(e);};
      const visible=e=>{if(!valid(e))return false;const r=rect(e),c=css(e);return r.w>=5&&r.h>=5&&c.display!=='none'&&c.visibility==='visible';};
      const q=n=>Math.min(20000,Math.max(0,Math.round(n)));
      // Only known style vocabulary is exported. Arbitrary classes, IDs, attributes,
      // text values, URLs and data-* payloads are never copied into the report.
      const vocab=new Set(('app root layout page main content body wrapper wrap container inner outer section group card panel box item list grid flex row col column header head title subtitle text label value desc description name avatar icon badge tag button btn action actions control controls tabs tab nav navbar bottom top footer menu active selected disabled online offline status state account qq computer detail details info profile user shop product goods price amount balance fund money vip level time date filter category empty notice message quick service services link primary secondary success warning danger error muted light dark white gray grey green blue red orange rounded radius shadow border background bg display block inline gap padding margin p px py pt pb pl pr m mx my mt mb ml mr w h min max full auto fit center between around start end stretch items justify align self shrink grow basis overflow hidden scroll sticky fixed relative absolute z font leading tracking opacity cursor pointer transition space ring divide ant van el nut t uni ar ui n v a u f x s sm md lg xl xs base default normal small large solid outline dashed circle square size textcolor iconfont cell cells safe area body cover image picture number count total summary statistics stats stat dashboard home personal setting settings money pay purchase buy recharge withdraw commission order orders task tasks like emptyview cardlist accountlist productlist griditem flexbox navbar tabbar toolbar avatarbox contentbox cardbody cardheader cardfooter statusbar accountcard productcard userinfo qqinfo computerstatus clearfix d inlineflex flexrow flexcol nowrap wrap reverse cols rows none transparent roundedfull bold medium semibold regular shadowless bordered plain panelbody panelhead sectiontitle listitem carditem').split(' '));
      const safeClass=t=>{
        if(t.length>64||!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(t))return false;
        const parts=t.replace(/([a-z])([A-Z])/g,'$1-$2').toLowerCase().split(/[-_]+/).filter(Boolean);
        return parts.length>0&&parts.every(x=>vocab.has(x)||/^(?:[0-9]|1[0-9]|2[0-4]|32|40|48|56|64|100)$/.test(x));
      };
      const classes=e=>Array.from(e.classList||[]).filter(safeClass).slice(0,8);
      const desc=e=>{
        if(descs.has(e))return descs.get(e);
        const tag=e.localName,c=classes(e),role=e.getAttribute('role');
        const r=safeTags.has(tag)?tag:'custom';
        const out=r+(c.length?'.'+c.join('.'):'')+(['button','tab','tablist','navigation','list','listitem','main'].includes(role)?'@'+role:'');
        descs.set(e,out);return out;
      };
      const safeLen=x=>/^(?:auto|normal|none|0|[-]?\d+(?:\.\d+)?(?:px|%|fr|rem|em))$/.test(x)?x:'other';
      const color=x=>/^(?:transparent|rgba?\([0-9.,% /]+\))$/.test(x)?x:'other';
      const style=e=>{
        const c=css(e),r=rect(e),a={w:q(r.w),h:q(r.h),d:c.display,p:c.position,fd:c.flexDirection,j:c.justifyContent,al:c.alignItems,g:safeLen(c.gap),pad:[c.paddingTop,c.paddingRight,c.paddingBottom,c.paddingLeft].map(safeLen),mar:[c.marginTop,c.marginRight,c.marginBottom,c.marginLeft].map(safeLen),radius:safeLen(c.borderTopLeftRadius),bg:color(c.backgroundColor),fg:color(c.color),fs:safeLen(c.fontSize),overflow:c.overflowY};
        if(c.display.includes('grid'))a.cols=c.gridTemplateColumns.split(/\s+/).slice(0,8).map(safeLen);
        a.gradient=c.backgroundImage.includes('gradient(');
        a.shadow=c.boxShadow!=='none';
        return a;
      };
      const childOutline=e=>Array.from(e.children).filter(valid).slice(0,12).map(k=>desc(k));
      const ancestors=e=>{const out=[];for(let k=e;k&&k!==body&&out.length<6;k=k.parentElement){if(!valid(k))break;out.push({s:desc(k),n:k.childElementCount,children:childOutline(k),css:style(k)});}return out;};
      const path=e=>{const a=[];for(let k=e;k&&k!==body&&a.length<5;k=k.parentElement)a.push(desc(k));return a.join(' < ');};
      const report={format:'NIUNIU_STRUCTURE_81',mode:'local_sanitized_structure_only',viewport:{w:innerWidth,h:innerHeight,dpr:devicePixelRatio},page:'unknown',anchors:[],components:[],limits:{nodes:6500,anchorPatterns:38,componentPatterns:42},originalStyle:true,remoteStylePresent:!!remote};
      try{
        if(own)own.disabled=true;
        const nodes=Array.from(body.querySelectorAll('div,section,article,header,footer,nav,main,aside,ul,ol,li,dl,dt,dd,button,a,span,p,h1,h2,h3,h4,img,svg,i,strong,small,label,table,tr,td,th'));
        report.examined=Math.min(nodes.length,6500);report.truncated=nodes.length>6500;
        const anchorGroups=new Map(),componentGroups=new Map(),seenLabels=new Set();
        for(const e of nodes.slice(0,6500)){
          if(!visible(e))continue;
          const r=rect(e),c=css(e);
          // Only compare leaf text against a fixed public UI label list. No actual
          // webpage text is ever serialized, even if it contains account information.
          if(e.childElementCount===0&&e.localName!=='img'&&e.localName!=='svg'){
            const t=(e.textContent||'').replace(/\s+/g,'').trim();
            if(t.length<=12&&labelSet.has(t)){
              seenLabels.add(t);
              const key=t+'|'+path(e),old=anchorGroups.get(key);
              if(old)old.count++;
              else if(anchorGroups.size<38)anchorGroups.set(key,{label:t,count:1,chain:ancestors(e)});
            }
          }
          const radius=parseFloat(c.borderTopLeftRadius)||0;
          const layout=c.display.includes('grid')||c.display.includes('flex');
          const component=(r.w>=innerWidth*.45&&r.h>=35&&r.h<=1200&&(radius>=6||layout||['header','nav','footer','article','section'].includes(e.localName)))||(e.matches('button,a,[role="button"]')&&r.w>=25&&r.h>=24&&r.h<=100);
          if(!component)continue;
          const k=path(e)+'|'+c.display+'|'+childOutline(e).join('|');
          const old=componentGroups.get(k);
          if(old)old.count++;
          else if(componentGroups.size<42)componentGroups.set(k,{count:1,path:path(e),children:childOutline(e),css:style(e)});
        }
        const has=(...args)=>args.every(a=>seenLabels.has(a));
        report.page=has('资金管理','账户与服务')?'profile':has('商品商城','服务套餐')?'shop':has('云端代挂','找回QQ')?'qq':has('秒赞助手')&&(seenLabels.has('添加QQ')||seenLabels.has('暂无秒赞账号'))?'like':has('快捷操作')?'home':'unknown';
        if(report.page==='unknown'){const p=(window.__niuLayoutStats77||{}).page;if(['home','qq','shop','like','profile'].includes(p))report.page=p;}
        report.visibleKnownLabels=labels.filter(t=>seenLabels.has(t));
        report.anchors=Array.from(anchorGroups.values());
        report.components=Array.from(componentGroups.values());
        // A stable bounded report suitable for clipboard sharing. No network calls.
        let result=JSON.stringify(report);
        while(result.length>48000&&(report.anchors.length>12||report.components.length>12)){
          report.truncated=true;
          if(report.anchors.length>12)report.anchors.pop();
          if(report.components.length>12)report.components.pop();
          result=JSON.stringify(report);
        }
        return result;
      }catch(_){return JSON.stringify({format:'NIUNIU_STRUCTURE_81',error:'collection_failed'});}
      finally{if(own)own.disabled=wasDisabled;}
    })();
    """#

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
        UserDefaults.standard.set(remoteStyleEnabled, forKey: "niu.web.remoteStyleEnabled.v84")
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
            UserDefaults.standard.set(compatible, forKey: "niu.web.compatibilityMode.v83")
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
        progressView.isHidden = true
        webView.scrollView.refreshControl?.endRefreshing()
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

    private func scheduleBlankProbe(for navigation: WKNavigation?, confirming: Bool = false) {
        blankProbe?.cancel()
        guard isHomeGET, webView.url == Self.homeURL, navigation != nil else { return }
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
                guard self.view.window != nil, self.recoveryPanel == nil else { return }
                if !confirming {
                    self.scheduleBlankProbe(for: navigation, confirming: true)
                    return
                }
                self.recordWebEvent("empty_dom_confirmed")
                self.recoverHomeOrShowMessage("业务首页没有显示内容，请使用兼容模式重试。")
            }
        }
        blankProbe = probe
        DispatchQueue.main.asyncAfter(deadline: .now() + (confirming ? 3.0 : 4.0), execute: probe)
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
      let queued = false;
      new MutationObserver(changes => {
        if (queued || !changes.some(c => Array.from(c.addedNodes).some(n =>
          n.nodeType === 1 && (n.matches('input,form') || n.querySelector('input'))))) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; scan(); });
      }).observe(document.documentElement,{childList:true,subtree:true});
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
        attemptedHomeRecovery = false
        if webView.url == nil { webView.load(URLRequest(url: Self.homeURL)) }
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
        webView.evaluateJavaScript(Self.glassScript) { [weak self] _, error in
            if error != nil { self?.recordWebEvent("layout_evaluation_error") }
        }
        applyRemoteStyle()
    }

    private static let glassScript = #"""
    (() => {
      if(location.origin!=='https://zan.78dgw.cn'||window.__niuLayout76)return;
      window.__niuLayout76=true;
      const stats=window.__niuLayoutStats77={state:'started',scans:0,page:'unknown',counts:{}};
      const style=document.createElement('style');
      style.id='niu-layout-76';
      const css=[
        'html[data-niu-light76] [data-niu76="page-shell"] {background:#f2f4f7 !important;scroll-padding-bottom:88px !important;}',
        'html[data-niu-light76] [data-niu76="page-root"] {gap:12px !important;min-width:0 !important;}',
        'html[data-niu-light76] [data-niu76="panel"],html[data-niu-light76] [data-niu76="page-header"],html[data-niu-light76] [data-niu76="qq-card"],html[data-niu-light76] [data-niu76="settings-group"],html[data-niu-light76] [data-niu76="shop-section"],html[data-niu-light76] [data-niu76="like-header"],html[data-niu-light76] [data-niu76="empty-like"] {background:#fff !important;border-radius:20px !important;box-shadow:0 3px 12px rgba(30,50,75,.06) !important;outline:1px solid rgba(45,65,90,.07);outline-offset:-1px;box-sizing:border-box !important;}',
        'html[data-niu-light76] [data-niu76="page-header"] {padding:14px !important;gap:12px !important;}',
        'html[data-niu-light76] [data-niu76="page-header"] h1,html[data-niu-light76] [data-niu76="like-header"] h1 {font-size:22px !important;line-height:1.25 !important;letter-spacing:-.4px !important;}',
        'html[data-niu-light76] [data-niu76="quick-section"] {background:#fff !important;border-radius:20px !important;padding:14px !important;box-shadow:0 3px 12px rgba(30,50,75,.05) !important;}',
        'html[data-niu-light76] [data-niu76="quick-grid"],html[data-niu-light76] [data-niu76="fund-grid"] {display:grid !important;grid-template-columns:repeat(2,minmax(0,1fr)) !important;gap:8px !important;}',
        'html[data-niu-light76] [data-niu76="quick-item"],html[data-niu-light76] [data-niu76="fund-item"] {display:flex !important;flex-direction:row !important;justify-content:flex-start !important;align-items:center !important;gap:9px !important;min-width:0 !important;width:auto !important;max-width:none !important;min-height:46px !important;height:auto !important;padding:7px 10px !important;background:#f4f6f8 !important;border-radius:13px !important;box-shadow:none !important;border:1px solid #e8edf2 !important;box-sizing:border-box !important;}',
        'html[data-niu-light76] [data-niu76="quick-item"] > span:last-child,html[data-niu-light76] [data-niu76="fund-item"] > span:last-child {font-size:13px !important;line-height:1.4 !important;white-space:normal !important;min-width:0 !important;}',
        'html[data-niu-light76] [data-niu76="quick-item"] > span:first-child,html[data-niu-light76] [data-niu76="fund-item"] > span:first-child {flex:0 0 30px !important;width:30px !important;height:30px !important;max-width:30px !important;max-height:30px !important;border-radius:9px !important;}',
        'html[data-niu-light76] [data-niu76="home-actions"] {grid-template-columns:repeat(3,minmax(0,1fr)) !important;gap:7px !important;}',
        'html[data-niu-light76] [data-niu76="home-actions"] > a {min-width:0 !important;min-height:44px !important;border-radius:12px !important;box-shadow:none !important;}',
        'html[data-niu-light76] [data-niu76="qq-list"] {display:grid !important;grid-template-columns:minmax(0,1fr) !important;gap:12px !important;align-items:stretch !important;}',
        'html[data-niu-light76] [data-niu76="qq-card"] {display:flex !important;flex-direction:column !important;align-items:stretch !important;width:100% !important;min-width:0 !important;max-width:100% !important;height:auto !important;min-height:0 !important;margin:0 !important;overflow:visible !important;}',
        'html[data-niu-light76] [data-niu76="qq-head"] {padding:12px 14px !important;border-radius:20px 20px 0 0 !important;min-height:0 !important;height:auto !important;gap:8px !important;}',
        'html[data-niu-light76] [data-niu76="qq-details"] {display:grid !important;grid-template-columns:repeat(2,minmax(0,1fr)) !important;gap:6px !important;margin:8px 12px 0 !important;padding:0 !important;background:transparent !important;border:0 !important;box-shadow:none !important;overflow:visible !important;}',
        'html[data-niu-light76] [data-niu76="qq-detail-row"] {display:grid !important;grid-template-columns:minmax(0,1fr) !important;gap:3px !important;min-width:0 !important;min-height:48px !important;padding:7px 9px !important;background:#f1f4f7 !important;border-radius:10px !important;border:0 !important;box-sizing:border-box !important;}',
        'html[data-niu-light76] [data-niu76="qq-detail-row"] > dt {font-size:11px !important;min-width:0 !important;}',
        'html[data-niu-light76] [data-niu76="qq-detail-row"] > dd {margin:0 !important;min-width:0 !important;overflow-wrap:anywhere !important;}',
        'html[data-niu-light76] [data-niu76="computer-row"] {margin:8px 12px 0 !important;padding:5px 8px 5px 10px !important;min-height:44px !important;background:#f2f5f7 !important;border-radius:12px !important;box-sizing:border-box !important;}',
        'html[data-niu-light76] [data-niu76="computer-row"] > span {margin-left:auto !important;flex-shrink:0 !important;}',
        'html[data-niu-light76] [data-niu76="computer-row"] button {min-height:36px !important;min-width:72px !important;}',
        'html[data-niu-light76] [data-niu76="qq-actions"],html[data-niu-light76] [data-niu76="header-actions"] {display:grid !important;grid-template-columns:repeat(2,minmax(0,1fr)) !important;gap:8px !important;align-items:stretch !important;}',
        'html[data-niu-light76] [data-niu76="qq-actions"] {padding:10px 12px 12px !important;}',
        'html[data-niu-light76] [data-niu76="qq-actions"] > *,html[data-niu-light76] [data-niu76="header-actions"] > * {width:auto !important;min-width:0 !important;max-width:none !important;min-height:44px !important;height:auto !important;border-radius:12px !important;box-sizing:border-box !important;}',
        'html[data-niu-light76] [data-niu76="like-header"] {padding:16px !important;gap:10px !important;}',
        'html[data-niu-light76] [data-niu76="like-header"] > button {min-height:44px !important;border-radius:12px !important;}',
        'html[data-niu-light76] [data-niu76="empty-like"] {display:grid !important;place-content:center !important;text-align:center !important;min-height:220px !important;padding:20px !important;font-size:15px !important;}',
        'html[data-niu-light76] [data-niu76="shop-header"] {background:#fff !important;border-radius:20px !important;box-shadow:0 3px 12px rgba(30,50,75,.06) !important;}',
        'html[data-niu-light76] [data-niu76="shop-section"] {padding:14px !important;gap:12px !important;}',
        'html[data-niu-light76] [data-niu76="shop-section-head"] {display:flex !important;flex-direction:column !important;align-items:stretch !important;gap:8px !important;}',
        'html[data-niu-light76] [data-niu76="shop-filter"] {max-width:100% !important;flex-wrap:wrap !important;gap:5px !important;}',
        'html[data-niu-light76] [data-niu76="shop-filter"] > button {min-height:36px !important;border-radius:10px !important;white-space:normal !important;}',
        'html[data-niu-light76] [data-niu76="shop-grid"] {display:grid !important;grid-template-columns:repeat(2,minmax(0,1fr)) !important;gap:9px !important;align-items:stretch !important;}',
        'html[data-niu-light76] [data-niu76="shop-product"] {display:grid !important;grid-template-columns:minmax(0,1fr) !important;grid-template-rows:1fr auto !important;gap:10px !important;min-width:0 !important;max-width:100% !important;width:auto !important;min-height:124px !important;height:auto !important;padding:11px !important;background:#f5f7f9 !important;border-radius:15px !important;border:1px solid #e7edf3 !important;box-shadow:none !important;box-sizing:border-box !important;}',
        'html[data-niu-light76] [data-niu76="shop-product"] > div {min-width:0 !important;max-width:100% !important;overflow-wrap:anywhere !important;}',
        'html[data-niu-light76] [data-niu76="shop-purchase-row"] {display:grid !important;grid-template-columns:minmax(0,1fr) !important;gap:6px !important;justify-content:stretch !important;min-width:0 !important;}',
        'html[data-niu-light76] [data-niu76="shop-purchase-row"] > button {width:100% !important;min-height:44px !important;border-radius:11px !important;}',
        '@media(max-width:360px){html[data-niu-light76] [data-niu76="shop-grid"] {grid-template-columns:minmax(0,1fr) !important;}}',
        'html[data-niu-light76] [data-niu76="settings-group"] > header {padding:11px 14px !important;}',
        'html[data-niu-light76] [data-niu76="settings-list"] {gap:0 !important;padding:0 8px 6px !important;}',
        'html[data-niu-light76] [data-niu76="settings-list"] > li:not(:last-child) {border-bottom:1px solid #edf0f4 !important;}',
        'html[data-niu-light76] [data-niu76="settings-row"] {min-height:48px !important;height:auto !important;padding:8px 10px !important;border-radius:10px !important;}',
        'html[data-niu-light76] [data-niu76="bottom"] {background:rgba(255,255,255,.90) !important;border-radius:26px !important;box-shadow:0 5px 24px rgba(27,48,72,.14),inset 0 0 0 1px rgba(255,255,255,.9) !important;-webkit-backdrop-filter:blur(20px) saturate(150%) !important;backdrop-filter:blur(20px) saturate(150%) !important;}',
        'html[data-niu-light76] [data-niu76="bottom-item"] {border-radius:18px !important;}',
        'html[data-niu-light76] [data-niu76="bottom-item"] > span {font-size:12px !important;}',
        'html[data-niu-light76] [data-niu76="top"] {background:rgba(255,255,255,.94) !important;box-shadow:0 1px 0 #e7edf2 !important;-webkit-backdrop-filter:blur(14px);backdrop-filter:blur(14px);}',
        'html[data-niu-light76] [data-niu76="guest-panel"] {background:#fff !important;border-radius:22px !important;box-shadow:0 4px 20px rgba(30,50,75,.08) !important;}',
        'html[data-niu-light76] [data-niu76="guest-link"] {background:#f3f6f8 !important;border-radius:14px !important;margin-block:2px !important;}',
        '@media(prefers-reduced-transparency:reduce){html[data-niu-light76] [data-niu76="bottom"]{background:#fff !important;-webkit-backdrop-filter:none !important;backdrop-filter:none !important;}}'
      ];
      css.push(
        "html[data-niu-light76] [data-niu76=\"page-shell\"] {background:linear-gradient(155deg,#e0ebfa 0,#f3f6fb 330px,#f5f7fb 100%) !important;}",
        "html[data-niu-light76] [data-niu76=\"page-header\"] {background:linear-gradient(135deg,#e3efff,#f7fbff) !important;border:1px solid #c9ddfa !important;box-shadow:0 6px 22px rgba(29,92,176,.10) !important;padding:18px !important;}",
        "html[data-niu-light76] [data-niu76=\"page-header\"] h1 {font-size:25px !important;letter-spacing:-.5px !important;color:#133b70 !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-list\"] {grid-auto-rows:auto !important;gap:12px !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-card\"] {height:auto !important;min-height:0 !important;border:1px solid #c5d9f2 !important;border-left:4px solid #518bdf !important;border-radius:24px !important;outline:0 !important;box-shadow:0 7px 20px rgba(37,81,147,.10) !important;background:#fff !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-head\"] {background:linear-gradient(125deg,#e5f0ff,#f7fbff) !important;border-radius:20px 23px 0 0 !important;padding:14px 12px !important;border-bottom:1px solid #dbe7f5 !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-details\"] {grid-template-columns:minmax(0,1fr) !important;gap:0 !important;border:1px solid #dbe6f5 !important;border-radius:14px !important;background:#f4f8fd !important;margin:10px 12px 0 !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-detail-row\"] {grid-template-columns:minmax(64px,1fr) minmax(0,2fr) !important;align-items:center !important;gap:8px !important;min-height:32px !important;padding:6px 10px !important;background:transparent !important;border-radius:0 !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-detail-row\"] > dt {font-size:12px !important;white-space:normal !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-detail-row\"] > dd {text-align:right !important;white-space:normal !important;overflow-wrap:anywhere !important;}",
        "html[data-niu-light76] [data-niu76=\"computer-row\"] {background:#eaf3ff !important;border:1px solid #d3e4fa !important;border-radius:12px !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-actions\"] {margin-top:8px !important;padding:0 12px 12px !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-actions\"] > * {min-height:46px !important;border-radius:14px !important;}",
        "html[data-niu-light76] [data-niu76=\"header-actions\"] > * {min-height:46px !important;border-radius:14px !important;}",
        "html[data-niu-light76] [data-niu76=\"quick-section\"] {background:linear-gradient(145deg,#fff,#f5f9ff) !important;border:1px solid #d7e4f5 !important;box-shadow:0 6px 20px rgba(37,81,147,.08) !important;}",
        "html[data-niu-light76] [data-niu76=\"quick-item\"] {min-height:54px !important;background:linear-gradient(130deg,#eaf3ff,#f8fbff) !important;border:1px solid #d4e3f7 !important;border-radius:16px !important;}",
        "html[data-niu-light76] [data-niu76=\"quick-item\"] > span:last-child {font-size:14px !important;font-weight:600 !important;}",
        "html[data-niu-light76] [data-niu76=\"fund-item\"] {min-height:54px !important;background:linear-gradient(130deg,#eaf3ff,#f8fbff) !important;border:1px solid #d4e3f7 !important;border-radius:16px !important;}",
        "html[data-niu-light76] [data-niu76=\"fund-item\"] > span:last-child {font-size:14px !important;font-weight:600 !important;}",
        "html[data-niu-light76] [data-niu76=\"settings-group\"] {border:1px solid #d5e2f3 !important;box-shadow:0 5px 16px rgba(37,81,147,.07) !important;}",
        "html[data-niu-light76] [data-niu76=\"settings-group\"] > header {background:#edf5ff !important;border-radius:18px 18px 0 0 !important;}",
        "html[data-niu-light76] [data-niu76=\"settings-row\"] {min-height:52px !important;}",
        "html[data-niu-light76] [data-niu76=\"shop-section\"] {background:#f8fbff !important;border:1px solid #d4e3f7 !important;}",
        "html[data-niu-light76] [data-niu76=\"shop-product\"] {background:linear-gradient(145deg,#e9f2ff,#fff) !important;border:1px solid #c5d9f2 !important;border-radius:19px !important;min-height:142px !important;box-shadow:0 4px 12px rgba(37,81,147,.07) !important;}",
        "html[data-niu-light76] [data-niu76=\"shop-purchase-row\"] > button {min-height:46px !important;border-radius:14px !important;}",
        "html[data-niu-light76] [data-niu76=\"like-header\"] {background:linear-gradient(135deg,#dcecff,#f8fbff) !important;border:1px solid #c9ddfa !important;padding:18px !important;}",
        "html[data-niu-light76] [data-niu76=\"empty-like\"] {background:linear-gradient(145deg,#fff,#eaf3ff) !important;border:1px dashed #aac6ea !important;min-height:250px !important;}",
        "html[data-niu-light76] [data-niu76=\"bottom\"] {background:rgba(238,247,255,.92) !important;border:1px solid rgba(255,255,255,.95) !important;box-shadow:0 8px 28px rgba(33,84,151,.22),inset 0 0 0 1px rgba(169,200,241,.35) !important;}",
        "html[data-niu-light76] [data-niu76=\"top\"] {background:rgba(235,245,255,.95) !important;}",
        "html[data-niu-light76] [data-niu76=\"guest-panel\"] {background:linear-gradient(135deg,#edf5ff,#fff) !important;border:1px solid #d2e2f6 !important;}",
        "html[data-niu-light76] [data-niu76=\"guest-link\"] {background:#e9f2ff !important;border:1px solid #d4e3f7 !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-detail-row\"]:not(:last-child){border-bottom:1px solid #dbe6f5 !important;}",
        "@media(prefers-reduced-transparency:reduce){html[data-niu-light76] [data-niu76=\"bottom\"]{background:#fff !important;}}"
      );
      css.push(
        "html[data-niu-light76] [data-niu76=\"qq-expiry-row\"] > dd {display:flex !important;flex-direction:row !important;justify-content:flex-end !important;align-items:center !important;gap:6px !important;min-width:0 !important;text-align:right !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-expiry-row\"] > dd > :is(a,button,[role=\"button\"],span,div) {max-width:100% !important;min-width:0 !important;margin-inline-start:0 !important;text-align:right !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-expiry-row\"] > dd :is(a,button,[role=\"button\"]) {display:flex !important;flex-direction:row !important;justify-content:flex-end !important;align-items:center !important;gap:6px !important;text-align:right !important;min-width:0 !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-expiry-row\"] > dd [data-niu84-expiry-flow] {justify-content:flex-end !important;align-items:center !important;text-align:right !important;gap:6px !important;min-width:0 !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-expiry-row\"] > dd svg {flex-shrink:0 !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-expiry-row\"] {display:grid !important;grid-template-columns:minmax(64px,1fr) minmax(0,2fr) !important;align-items:center !important;gap:8px !important;min-width:0 !important;min-height:32px !important;padding:6px 10px !important;background:transparent !important;border-radius:0 !important;border:0 !important;box-sizing:border-box !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-expiry-row\"] > dt {font-size:12px !important;white-space:normal !important;min-width:0 !important;}",
        "html[data-niu-light76] [data-niu76=\"qq-expiry-row\"]:not(:last-child) {border-bottom:1px solid #dbe6f5 !important;}"
      );
      style.textContent=css.join('\n');
      (document.head||document.documentElement).appendChild(style);
      const norm=t=>(t||'').replace(/\s+/g,'').trim();
      const text=e=>norm(e.textContent);
      const tabs=['首页','QQ','秒赞','商城','我的'];
      const quick=['添加QQ','购买商品','佣金记录','提现管理','系统消息','卡密兑换','卡密生成','幸运抽奖','VIP等级','推广链接','帮助中心','抖音火花'];
      const fund=['余额充值','佣金记录','交易记录','提现管理','卡密兑换','我的卡密'];
      const groups=['资金管理','消息中心','高级功能','账户与服务'];
      const protectedArea=e=>!!e.closest('form,[role="dialog"],[aria-modal="true"],[contenteditable],iframe');
      const visible=e=>{if(!e||protectedArea(e))return false;const r=e.getBoundingClientRect(),c=getComputedStyle(e);return r.width>5&&r.height>5&&c.display!=='none'&&c.visibility!=='hidden';};
      const kids=e=>Array.from(e.children);
      const shape=(e,...names)=>{const c=kids(e);return c.length===names.length&&names.every((n,i)=>c[i].localName===n);};
      const heading=(tag,t,root=document)=>Array.from(root.querySelectorAll(tag)).find(e=>visible(e)&&text(e)===t);
      const child=(e,tag)=>kids(e).find(k=>k.localName===tag);
      const allLinks=(e,labels)=>{const a=kids(e);return a.length>=2&&a.every(k=>k.localName==='a')&&labels.filter(t=>a.some(k=>text(k)===t)).length>=Math.min(3,labels.length)&&a.every(k=>shape(k,'span','span'));};
      const fieldNames=['分类','登录节点','协议','到期','分组','有效期'];
      const isAccount=e=>e.localName==='li'&&shape(e,'header','dl','div','footer')&&kids(child(e,'dl')).length>0&&kids(child(e,'dl')).every(k=>shape(k,'dt','dd'));
      const fieldEvidence=e=>kids(child(e,'dl')).filter(k=>fieldNames.includes(text(child(k,'dt')))).length>=2;
      const darkTheme=()=>{const h=document.documentElement,b=document.body;return [h,b].some(e=>['dark','night'].includes((e.getAttribute('data-theme')||'').toLowerCase())||e.classList.contains('dark')||e.classList.contains('theme-dark'))||getComputedStyle(b).colorScheme==='dark';};
      let previous=new Map(),previousExpiry=new Set(),timer=0;
      function scan(){
        if(!document.body)return;
        const map=new Map(),expiryFlow=new Set(),mark=(e,k)=>{if(e&&!protectedArea(e))map.set(e,k);};
        style.disabled=true;
        try {
          const light=!darkTheme();
          document.documentElement.toggleAttribute('data-niu-light76',light);
          let page='unknown',root=null,nav=null,qqCount=0,qqExpected=0;
          // The fixed navigation has five anchors AND an original indicator span.
          for(const e of document.querySelectorAll('nav')){
            if(!visible(e))continue;
            const anchors=kids(e).filter(k=>k.localName==='a');
            if(getComputedStyle(e).position==='fixed'&&anchors.length===5&&tabs.every(t=>anchors.some(a=>text(a)===t))&&anchors.every(a=>shape(a,'svg','span'))){
              nav=e;mark(e,'bottom');anchors.forEach(a=>mark(a,'bottom-item'));break;
            }
          }
          const qqHeading=heading('h1','云端代挂'),likeHeading=heading('h1','秒赞助手'),shopHeading=heading('h1','商品商城');
          const quickHeading=heading('h2','快捷操作'),fundHeading=heading('h2','资金管理'),serviceHeading=heading('h2','账户与服务');
          if(qqHeading){const header=qqHeading.closest('header');if(header&&header.parentElement?.localName==='section'){page='qq';root=header.parentElement;mark(header,'page-header');
              const buttons=kids(header).find(e=>shape(e,'button','button')&&kids(e).some(k=>text(k)==='添加QQ'));
              mark(buttons,'header-actions');
              // Direct structural selector confirmed by the V8.1 device reports.
              for(const ul of kids(root).filter(k=>k.localName==='ul')){
                const items=kids(ul).filter(k=>k.localName==='li'),cards=items.filter(isAccount);
                if(!cards.length||!cards.some(fieldEvidence))continue;
                qqExpected+=items.length;qqCount+=cards.length;
                if(cards.length===items.length)mark(ul,'qq-list');
                for(const card of cards){
                  mark(card,'qq-card');mark(child(card,'header'),'qq-head');
                  const dl=child(card,'dl');mark(dl,'qq-details');
                  for(const row of kids(dl)){
                    const dt=child(row,'dt'),dd=child(row,'dd');
                    if(dt&&dd&&['到期','到期时间','有效期'].includes(text(dt))){
                      mark(row,'qq-expiry-row');
                      // Align nested flex/grid wrappers only; retain original nodes, text and click targets.
                      for(const e of dd.querySelectorAll('span,div,a,button,[role="button"]')){
                        if(protectedArea(e)||!visible(e))continue;
                        const c=getComputedStyle(e);
                        if(c.display.includes('flex')||c.display.includes('grid'))expiryFlow.add(e);
                      }
                    }else mark(row,'qq-detail-row');
                  }
                  const computer=kids(card)[2];
                  if(shape(computer,'div','span')&&computer.querySelector('button'))mark(computer,'computer-row');
                  const footer=child(card,'footer'),controls=kids(footer);
                  if(controls.length===2&&controls.every(k=>k.matches('a,button')))mark(footer,'qq-actions');
                }
              }
          }}
          if(page==='unknown'&&shopHeading){const header=shopHeading.closest('header'),main=header?.parentElement;
            if(main&&main.localName==='main'){page='shop';root=main;mark(header,'shop-header');
              const service=heading('h2','服务套餐',main),section=service?.closest('section');
              if(section){mark(section,'shop-section');const head=service.closest('header')?.parentElement;if(head?.parentElement===section)mark(head,'shop-section-head');
                for(const e of section.querySelectorAll('div')){
                  const a=kids(e);
                  if(a.length>=1&&a.every(k=>k.localName==='article'&&shape(k,'div','div')&&kids(k)[1].querySelector('button'))){
                    mark(e,'shop-grid');
                    for(const card of a){mark(card,'shop-product');mark(kids(card)[1],'shop-purchase-row');}
                  }else if(a.length>=2&&a.length<=12&&a.every(k=>k.localName==='button')&&a.some(k=>/云端代挂|秒赞助手|等级加速|群管助手|云端助手|电脑代挂/.test(text(k))))mark(e,'shop-filter');
                }
              }
            }}
          if(page==='unknown'&&likeHeading){const header=likeHeading.closest('header'),main=header?.parentElement;
            if(main?.localName==='main'){page='like';root=main;mark(header,'like-header');
              for(const e of kids(main))if(e.localName==='div'&&['暂无秒赞账号','暂无账号'].includes(text(e)))mark(e,'empty-like');
            }}
          if(page==='unknown'&&fundHeading&&serviceHeading){const box=fundHeading.closest('header')?.parentElement;
            if(box&&shape(box,'header','div')){page='profile';root=box.closest('section');mark(box,'settings-group');
              const grid=kids(box)[1];if(allLinks(grid,fund)){mark(grid,'fund-grid');kids(grid).forEach(e=>mark(e,'fund-item'));}
              for(const t of groups.slice(1)){const h=heading('h2',t),group=h?.closest('header')?.parentElement;
                if(group&&shape(group,'header','ul')){mark(group,'settings-group');const list=child(group,'ul');mark(list,'settings-list');
                  for(const li of kids(list))if(li.localName==='li'&&li.children.length===1&&li.firstElementChild.matches('a,button'))mark(li.firstElementChild,'settings-row');
                }
              }
            }}
          if(page==='unknown'&&quickHeading){const section=quickHeading.closest('section');
            if(section&&shape(section,'header','div')){page='home';root=section.parentElement?.closest('section');mark(section,'quick-section');
              const grid=kids(section)[1];if(allLinks(grid,quick)){mark(grid,'quick-grid');kids(grid).forEach(e=>mark(e,'quick-item'));}
              const manage=Array.from(document.querySelectorAll('a')).find(e=>visible(e)&&text(e)==='管理下级');
              const actions=manage?.parentElement;
              if(actions&&allLinks(actions,['管理下级','分站域名','网站配置'])){mark(actions,'home-actions');const card=actions.closest('section');if(card&&card!==root)mark(card,'panel');}
            }}
          if(page==='unknown'&&!nav){
            for(const e of document.querySelectorAll('main nav')){
              const a=kids(e);if(a.length===3&&a.every(k=>k.localName==='a'&&shape(k,'span','span','svg'))&&['云端代挂','秒赞助手','商品商城'].every(t=>a.some(k=>Array.from(k.querySelectorAll('strong')).some(s=>text(s)===t)))){
                page='guest';mark(e.parentElement,'guest-panel');a.forEach(k=>mark(k,'guest-link'));break;
              }
            }
          }
          if(root){
            mark(root,'page-root');
            // The reports show a full-width padded content wrapper within role=main.
            const main=root.closest('[role="main"]');
            if(main){let e=root.parentElement;for(let depth=0;e&&e!==main&&depth<5;depth++,e=e.parentElement){
              const c=getComputedStyle(e),r=e.getBoundingClientRect();
              if(r.width>=innerWidth*.94&&parseFloat(c.paddingBottom)>=55){mark(e,'page-shell');break;}
            }}
          }
          if(nav){
            for(const e of document.querySelectorAll('nav[role="navigation"]'))if(visible(e)&&kids(e).length===3&&getComputedStyle(e).position!=='fixed')mark(e,'top');
          }
          for(const e of previous.keys())if(!map.has(e))e.removeAttribute('data-niu76');
          for(const [e,k] of map)if(e.getAttribute('data-niu76')!==k)e.setAttribute('data-niu76',k);
          previous=map;
          for(const e of previousExpiry)if(!expiryFlow.has(e))e.removeAttribute('data-niu84-expiry-flow');
          for(const e of expiryFlow)if(!e.hasAttribute('data-niu84-expiry-flow'))e.setAttribute('data-niu84-expiry-flow','');
          previousExpiry=expiryFlow;
          stats.page=page;stats.state='scanned';stats.scans++;stats.light=light;stats.counts={};
          for(const k of map.values())stats.counts[k]=(stats.counts[k]||0)+1;
          stats.knownQuickLabels=stats.counts['quick-item']||0;
          stats.qqCoverage={cards:qqCount,listItems:qqExpected,details:stats.counts['qq-details']||0};
        } finally {style.disabled=false;}
      }
      function run(){try{scan();}catch(_){stats.state='scan_error';}}
      function schedule(){if(timer)return;timer=setTimeout(()=>{timer=0;run();},180);}
      new MutationObserver(schedule).observe(document.documentElement,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:['class','style','hidden','aria-selected','aria-current','data-theme']});
      addEventListener('pageshow',schedule);addEventListener('resize',schedule);run();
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
      const layoutKinds=['page-shell','quick-grid','qq-list','qq-card','qq-details','qq-actions','fund-grid','fund-item','settings-group','settings-row','shop-grid','shop-product','shop-filter','like-header','empty-like','bottom'];
      const actual={};
      for(const kind of layoutKinds){const els=Array.from(document.querySelectorAll('[data-niu76="'+kind+'"]'));if(!els.length)continue;const e=els[0],c=getComputedStyle(e),r=e.getBoundingClientRect();actual[kind]={n:els.length,display:c.display,columns:c.gridTemplateColumns,flex:c.flexDirection,w:Math.round(r.width),h:Math.round(r.height),bg:c.backgroundColor,radius:c.borderTopLeftRadius};}
      const polishActual={};
      for(const [kind,sample] of (stats.polishSamples||new Map())){if(!sample.e.isConnected)continue;const c=getComputedStyle(sample.e);const after=[c.backgroundColor,c.borderTopLeftRadius,c.boxShadow];polishActual[kind]={changed:after.some((v,i)=>v!==sample.before[i]),before:sample.before,after};}
      return [
        'layout_origin=trusted',
        'ui_mode=original_web_structure_84',
        'polish_matches='+JSON.stringify(stats.polishCounts||{}),
        'polish_actual='+JSON.stringify(polishActual),
        'layout_script='+String(!!window.__niuLayout76),
        'layout_state='+String(stats.state||'not_started'),
        'layout_scans='+String(stats.scans||0),
        'layout_style='+String(!!style)+' rules='+String(rules),
        'layout_light='+String(stats.light),
        'layout_known_quick_labels='+String(stats.knownQuickLabels||0),
        'layout_page='+String(stats.page||'unknown'),
        'layout_matches='+JSON.stringify(stats.counts||{}),
        'layout_actual='+JSON.stringify(actual),
        'layout_grid='+String(computed?computed.display:'none')+' columns='+String(computed?computed.gridTemplateColumns:'none'),
        'qq_anchor_trace='+JSON.stringify(stats.page==='qq'?(stats.qqAnchorTrace||[]):[]),
        'qq_coverage='+JSON.stringify(stats.page==='qq'?(stats.qqCoverage||{}):{}),
        'qq_card_sizes='+JSON.stringify(Array.from(document.querySelectorAll('[data-niu76="qq-card"]')).slice(0,6).map(e=>{const r=e.getBoundingClientRect();return [Math.round(r.width),Math.round(r.height)];})),
        'qq_detail_columns='+JSON.stringify(Array.from(document.querySelectorAll('[data-niu76="qq-details"]')).slice(0,6).map(e=>getComputedStyle(e).gridTemplateColumns)),
        'qq_uniform_rows='+String(document.querySelector('[data-niu76="qq-list"]')?getComputedStyle(document.querySelector('[data-niu76="qq-list"]')).gridAutoRows:'none'),
        'qq_expiry_alignment='+JSON.stringify(Array.from(document.querySelectorAll('[data-niu76="qq-expiry-row"] > dd')).slice(0,6).map(e=>({display:getComputedStyle(e).display,justify:getComputedStyle(e).justifyContent,align:getComputedStyle(e).textAlign}))),
        'qq_height_range='+JSON.stringify((()=>{const h=Array.from(document.querySelectorAll('[data-niu76="qq-card"]')).map(e=>Math.round(e.getBoundingClientRect().height));return h.length?[Math.min(...h),Math.max(...h)]:[];})()),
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

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard response.isForMainFrame, isHomeGET, response.response.url == Self.homeURL,
              let http = response.response as? HTTPURLResponse else {
            decisionHandler(.allow)
            return
        }
        recordWebEvent("home_http_" + String(http.statusCode))
        if [502, 503, 504].contains(http.statusCode) {
            cancelWebChecks()
            activeNavigation = nil
            decisionHandler(.cancel)
            showRecoveryPanel("业务服务暂时不可用（HTTP \(http.statusCode)），请稍后重试。")
            return
        }
        decisionHandler(.allow)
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
        let scheme = url.scheme?.lowercased() ?? ""
        if Self.externalSchemes.contains(scheme) {
            decisionHandler(.cancel)
            openExternalURL(url, from: navigationAction)
            return
        }
        guard ["http", "https", "about", "data", "blob", "javascript", "file"].contains(scheme) else {
            decisionHandler(.cancel)
            if navigationAction.navigationType == .linkActivated {
                updateMessage("无法打开此链接", "当前设备不支持这种链接，请返回页面选择其他方式。")
            }
            return
        }
        if navigationAction.targetFrame?.isMainFrame == true {
            isHomeGET = (navigationAction.request.httpMethod ?? "GET").uppercased() == "GET" && url == Self.homeURL
            if !isHomeGET { cancelWebChecks() }
        }
        decisionHandler(.allow)
    }

    private static let qqSchemes: Set<String> = [
        "mqq", "mqqapi", "mqqopensdkapi", "mqqopensdkapiv2", "mqqopensdkapiv3",
        "mqqopensdkssologin"
    ]
    private static let externalSchemes = qqSchemes.union(["tel", "mailto", "weixin", "alipay", "alipays", "alipayqr", "sms"])

    private func openExternalURL(_ url: URL, from action: WKNavigationAction) {
        let origin = action.sourceFrame.securityOrigin
        let host = origin.host.lowercased()
        let isQQ = Self.qqSchemes.contains(url.scheme?.lowercased() ?? "")
        let qqLoginHost = ["graph.qq.com", "openmobile.qq.com", "connect.qq.com",
                           "ptlogin2.qq.com", "xui.ptlogin2.qq.com", "ui.ptlogin2.qq.com",
                           "ssl.ptlogin2.qq.com", "ssl.xui.ptlogin2.qq.com", "ssl.ui.ptlogin2.qq.com",
                           "qm.qq.com", "qzs.qq.com"].contains(host)
        let trusted = origin.protocol == "https" && (
            host == Self.homeURL.host ||
            (isQQ && qqLoginHost) ||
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
                if isQQ {
                    self?.updateMessage("无法唤起 QQ", "请确认已安装 QQ，或在当前页面选择其他登录方式。")
                } else if scheme == "sms" {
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
        } else if Self.externalSchemes.contains(scheme) {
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
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorUnsupportedURL {
            recoveringWebContent = false
            progressView.isHidden = true
            webView.scrollView.refreshControl?.endRefreshing()
            updateMessage("无法打开此链接", "当前设备不支持这种链接，请在页面中选择其他方式。")
            return
        }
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
            message: "当前页面加载失败，请稍后重试。\n（\(nsError.localizedDescription)）",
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
