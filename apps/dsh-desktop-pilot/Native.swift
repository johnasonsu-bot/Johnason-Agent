import AppKit
import ApplicationServices
import ScreenCaptureKit

private let fixtureID = "com.johnason.dsh.nativepilot.fixture"
private let fixtureTitle = "DSH Fixture · 测试窗口"
private let elementID = "dsh-pilot-fixture-switch"
private let elementTitle = "测试开关（无业务副作用）"
private func mono() -> Double { ProcessInfo.processInfo.systemUptime }
private func epochMilliseconds() -> Double { Date().timeIntervalSince1970 * 1000 }
private func ax(_ element: AXUIElement, _ key: String) -> AnyObject? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, key as CFString, &value) == .success ? value : nil
}
private func axChecked(_ element: AXUIElement) -> Bool? {
    guard let value = ax(element, kAXValueAttribute) as? NSNumber,
          value.doubleValue == 0 || value.doubleValue == 1 else { return nil }
    return value.boolValue
}
private func findControls(_ node: AXUIElement, budget: inout Int, matches: inout [AXUIElement]) {
    guard budget > 0 else { return }; budget -= 1
    if ax(node, kAXIdentifierAttribute) as? String == elementID { matches.append(node) }
    for child in (ax(node, kAXChildrenAttribute) as? [AXUIElement] ?? []) {
        findControls(child, budget: &budget, matches: &matches)
    }
}
private func axQuartzFrame(_ element: AXUIElement) -> CGRect? {
    guard let position = ax(element, kAXPositionAttribute), let size = ax(element, kAXSizeAttribute),
          CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID() else { return nil }
    var point = CGPoint.zero, dimensions = CGSize.zero
    guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
          AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
          [point.x, point.y, dimensions.width, dimensions.height].allSatisfy({ $0.isFinite }),
          dimensions.width > 0, dimensions.height > 0 else { return nil }
    return CGRect(origin: point, size: dimensions)
}
private func cgWindow(pid: pid_t) -> (UInt32, CGRect)? {
    let windows = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []).filter {
        ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0
    }
    guard windows.count == 1,
          let id = (windows[0][kCGWindowNumber as String] as? NSNumber)?.uint32Value,
          let bounds = windows[0][kCGWindowBounds as String] as? NSDictionary,
          let frame = CGRect(dictionaryRepresentation: bounds) else { return nil }
    return (id, frame)
}
private func sameFrame(_ a: CGRect, _ b: CGRect) -> Bool {
    abs(a.minX - b.minX) <= 1 && abs(a.minY - b.minY) <= 1 &&
    abs(a.width - b.width) <= 1 && abs(a.height - b.height) <= 1
}

private func frontmostMatches(_ identity: Target, fixtureURL: URL) -> Bool {
    guard let app = NSWorkspace.shared.frontmostApplication else { return false }
    return app.processIdentifier == identity.pid && app.bundleIdentifier == fixtureID &&
        app.bundleURL?.resolvingSymlinksInPath() == fixtureURL &&
        app.launchDate?.timeIntervalSince1970 == identity.launchTime
}

private func readTarget(fixtureURL: URL) -> (Target, AXUIElement, AXUIElement)? {
    guard AXIsProcessTrusted(), let app = NSWorkspace.shared.frontmostApplication,
          app.bundleIdentifier == fixtureID, app.bundleURL?.resolvingSymlinksInPath() == fixtureURL,
          let launched = app.launchDate?.timeIntervalSince1970,
          let (windowID, cgFrame) = cgWindow(pid: app.processIdentifier) else { return nil }
    let application = AXUIElementCreateApplication(app.processIdentifier)
    _ = AXUIElementSetMessagingTimeout(application, 0.35)
    guard let windowValue = ax(application, kAXFocusedWindowAttribute),
          CFGetTypeID(windowValue) == AXUIElementGetTypeID() else { return nil }
    let window = windowValue as! AXUIElement
    guard ax(window, kAXTitleAttribute) as? String == fixtureTitle,
          ax(window, kAXRoleAttribute) as? String == kAXWindowRole,
          let windowFrame = axQuartzFrame(window), sameFrame(windowFrame, cgFrame) else { return nil }
    var budget = 100
    var matches: [AXUIElement] = []
    findControls(window, budget: &budget, matches: &matches)
    guard budget > 0, matches.count == 1, let element = matches.first,
          ax(element, kAXRoleAttribute) as? String == kAXCheckBoxRole,
          ax(element, kAXTitleAttribute) as? String == elementTitle,
          let value = axChecked(element), (ax(element, kAXEnabledAttribute) as? NSNumber)?.boolValue == true else { return nil }
    var pid: pid_t = 0
    var actions: CFArray?
    guard AXUIElementGetPid(element, &pid) == .success, pid == app.processIdentifier,
          AXUIElementCopyActionNames(element, &actions) == .success,
          (actions as? [String])?.contains(kAXPressAction) == true else { return nil }
    let identity = Target(pid: pid, window: windowID, value: value, bundlePath: fixtureURL.path, launchTime: launched,
                          identifier: elementID, role: kAXCheckBoxRole, title: elementTitle)
    guard frontmostMatches(identity, fixtureURL: fixtureURL), AXIsProcessTrusted() else { return nil }
    return (identity, element, window)
}

@MainActor final class Pilot: NSObject, NSApplicationDelegate, NSWindowDelegate, SCContentSharingPickerObserver {
    private let accessibilityQueue = ObservationQueue()
    private let mailbox: SecureMailbox
    private var fixture: NSWindow!
    private var panel: NSPanel!
    private var ring: NSWindow?
    private let label = NSTextField(wrappingLabelWithString: "")
    private let preview = NSImageView()
    private let instruction = NSTextField(string: "")
    private var gate = Gate()
    private var proposal: Proposal?
    private var activeProposal: Proposal?
    private var actionInFlight = false
    private var workspaceObservers: [NSObjectProtocol] = []
    private var focusObserver: AXObserver?
    private var focusPID: pid_t?
    private var permissionTimer: Timer?
    private var previewRevision: UInt64 = 0
    private var pickerExpectedTarget: Target?
    private var captureInFlight = false

    init(mailboxPath: String) { mailbox = SecureMailbox(path: mailboxPath); super.init() }
    private var fixtureURL: URL {
        Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("DSH Fixture.app").resolvingSymlinksInPath()
    }
    func applicationDidFinishLaunching(_ notification: Notification) {
        if Bundle.main.bundleIdentifier == fixtureID { showFixture() } else { showPanel() }
    }
    func applicationWillTerminate(_ notification: Notification) {
        if panel != nil { stop() }
        removeFocusObserver()
        for observer in workspaceObservers { NSWorkspace.shared.notificationCenter.removeObserver(observer) }
        permissionTimer?.invalidate()
        SCContentSharingPicker.shared.remove(self)
        SCContentSharingPicker.shared.isActive = false
    }
    func windowWillClose(_ notification: Notification) {
        if let window = notification.object as? NSWindow, window === panel || window === fixture {
            if window === panel { stop() }
            NSApp.terminate(nil)
        }
    }
    private func showFixture() {
        fixture = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 390, height: 175), styleMask: [.titled, .closable], backing: .buffered, defer: false)
        fixture.title = fixtureTitle; fixture.center(); fixture.delegate = self
        let checkbox = NSButton(checkboxWithTitle: elementTitle, target: nil, action: nil)
        checkbox.setAccessibilityIdentifier(elementID)
        checkbox.frame = NSRect(x: 25, y: 70, width: 330, height: 35)
        fixture.contentView?.addSubview(checkbox); fixture.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    private func showPanel() {
        panel = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 590, height: 410), styleMask: [.titled, .closable, .utilityWindow, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.title = "DSH · 原生操作窗（仅随附 Fixture）"; panel.level = .floating
        panel.hidesOnDeactivate = false; panel.delegate = self; panel.isReleasedWhenClosed = false
        if let screen = NSScreen.main { panel.setFrameTopLeftPoint(NSPoint(x: screen.visibleFrame.midX - 295, y: screen.visibleFrame.maxY - 28)) }
        label.frame = NSRect(x: 16, y: 341, width: 558, height: 50)
        label.stringValue = "本机固定测试：只切换随附 Fixture 的测试开关。观察、预览都不会执行；确认仅生效一次。"
        preview.frame = NSRect(x: 16, y: 14, width: 558, height: 154)
        preview.imageScaling = .scaleProportionallyUpOrDown
        panel.contentView?.addSubview(label); panel.contentView?.addSubview(preview)
        for (title, selector, x, y, width) in [
            ("开始新任务", #selector(startNewTask), 16, 302, 122),
            ("打开测试窗口", #selector(openFixture), 143, 302, 137),
            ("读取 DSH 提案", #selector(importProposal), 285, 302, 140),
            ("系统选择并预览", #selector(snapshot), 430, 302, 144),
            ("只观察并标注", #selector(observe), 16, 262, 142),
            ("确认执行一次", #selector(confirm), 163, 262, 142),
            ("拒绝", #selector(reject), 310, 262, 118),
            ("停止", #selector(stop), 433, 262, 141)
        ] {
            let button = NSButton(title: title, target: self, action: selector)
            button.frame = NSRect(x: x, y: y, width: width, height: 32)
            panel.contentView?.addSubview(button)
        }
        let privacy = NSTextField(labelWithString: "预览仅驻留本机内存，不落盘、不外发。这里没有模型调用。")
        privacy.font = .systemFont(ofSize: 11); privacy.textColor = .secondaryLabelColor
        privacy.frame = NSRect(x: 16, y: 236, width: 558, height: 18); panel.contentView?.addSubview(privacy)
        instruction.placeholderString = "固定指令：切换测试开关 / toggle fixture"
        instruction.frame = NSRect(x: 16, y: 187, width: 417, height: 30)
        instruction.setAccessibilityIdentifier("dsh-pilot-local-instruction")
        panel.contentView?.addSubview(instruction)
        let submit = NSButton(title: "准备本机测试", target: self, action: #selector(submitInstruction))
        submit.frame = NSRect(x: 438, y: 185, width: 136, height: 32)
        panel.contentView?.addSubview(submit)
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.didDeactivateApplicationNotification,
                     NSWorkspace.didTerminateApplicationNotification, NSWorkspace.sessionDidResignActiveNotification,
                     NSWorkspace.willSleepNotification] {
            workspaceObservers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.focusChanged() }
            })
        }
        permissionTimer = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self = self else { return }
                if !AXIsProcessTrusted() { self.focusChanged() }
            }
        }
        SCContentSharingPicker.shared.add(self)
        panel.orderFrontRegardless()
    }
    private func workAllowed() -> Bool {
        guard !actionInFlight, gate.acceptsWork else {
            label.stringValue = actionInFlight ? "正在核实已派发的动作；不会接受第二次操作。" : "本任务已结束。只有点击“开始新任务”才可继续。"
            return false
        }
        return true
    }
    private func target() -> (Target, AXUIElement, AXUIElement)? { readTarget(fixtureURL: fixtureURL) }
    /// AX IPC can block. Keeping final queries off the main run loop lets both
    /// workspace and AX focus notifications invalidate the ticket during queries.
    private func queryTarget(_ completion: @escaping @MainActor ((Target, AXUIElement, AXUIElement)?) -> Void) {
        let url = fixtureURL
        accessibilityQueue.read(operation: { readTarget(fixtureURL: url) }, completion: completion)
    }
    private func installFocusObserver(target: Target, window: AXUIElement) -> Bool {
        removeFocusObserver()
        var observer: AXObserver?
        let callback: AXObserverCallback = { _, _, _, context in
            guard let context = context else { return }
            let pilot = Unmanaged<Pilot>.fromOpaque(context).takeUnretainedValue()
            MainActor.assumeIsolated { pilot.focusChanged() }
        }
        guard AXObserverCreate(target.pid, callback, &observer) == .success, let observer = observer else { return false }
        let context = Unmanaged.passUnretained(self).toOpaque()
        let app = AXUIElementCreateApplication(target.pid)
        guard AXObserverAddNotification(observer, app, kAXFocusedWindowChangedNotification as CFString, context) == .success,
              AXObserverAddNotification(observer, window, kAXUIElementDestroyedNotification as CFString, context) == .success else { return false }
        focusObserver = observer; focusPID = target.pid
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        return true
    }
    private func removeFocusObserver() {
        if let observer = focusObserver { CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes) }
        focusObserver = nil; focusPID = nil
    }
    private func focusChanged() {
        let hadOffer = gate.hasOffer
        gate.invalidateObservation()
        ring?.orderOut(nil); ring = nil; preview.image = nil
        // A picker necessarily changes focus; its result must still pass identity
        // validation. Once capture begins, any focus change discards that result.
        if pickerExpectedTarget == nil { previewRevision &+= 1 }
        if hadOffer { label.stringValue = "前台或窗口已变化，旧确认已失效。请重新观察后再确认。" }
    }
    private func clearVisuals(cancelPicker: Bool = true) {
        gate.invalidateObservation()
        ring?.orderOut(nil); ring = nil; preview.image = nil
        previewRevision &+= 1
        if cancelPicker { pickerExpectedTarget = nil; SCContentSharingPicker.shared.isActive = false }
    }
    private func highlight(_ quartzFrame: CGRect) {
        guard let screen = NSScreen.screens.first else { return }
        ring?.orderOut(nil)
        let frame = NSRect(x: quartzFrame.minX, y: screen.frame.maxY - quartzFrame.maxY, width: quartzFrame.width, height: quartzFrame.height)
        let window = NSWindow(contentRect: frame.insetBy(dx: -5, dy: -5), styleMask: .borderless, backing: .buffered, defer: false)
        window.isOpaque = false; window.backgroundColor = .clear; window.hasShadow = false
        window.ignoresMouseEvents = true; window.level = .floating
        if let view = window.contentView {
            view.wantsLayer = true; view.layer?.borderWidth = 3
            view.layer?.borderColor = NSColor.systemOrange.cgColor; view.layer?.cornerRadius = 7
        }
        window.orderFrontRegardless(); ring = window
    }
    @objc private func submitInstruction() {
        guard workAllowed() else { return }
        guard proposal == nil else {
            label.stringValue = "当前已有 DSH 提案；请先完成或拒绝该任务，本机输入不会覆盖它。"; return
        }
        clearVisuals()
        let text = instruction.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text == "切换测试开关" || text == "toggle fixture" else {
            gate.reject()
            label.stringValue = "已拒绝不支持的指令。只接受“切换测试开关”或“toggle fixture”；请开始新任务。"; return
        }
        label.stringValue = "已准备本机固定测试指令：切换 Fixture 开关。尚未观察、授权或操作；请先观察再确认。"
    }
    @objc private func startNewTask() {
        guard !actionInFlight else { label.stringValue = "请等待本次读回结束后，再开始新任务。"; return }
        finishPending(.stopped)
        clearVisuals(); removeFocusObserver()
        guard gate.startNewTask() else { return }
        label.stringValue = "已开始新任务。可读取 DSH 提案，或直接进行本机固定开关测试；先观察，再确认。"
    }
    @objc private func openFixture() {
        guard workAllowed() else { return }
        clearVisuals()
        NSWorkspace.shared.openApplication(at: fixtureURL, configuration: NSWorkspace.OpenConfiguration()) { [weak self] _, error in
            if error != nil { DispatchQueue.main.async { self?.label.stringValue = "无法打开随附的 DSH Fixture。" } }
        }
    }
    @objc private func importProposal() {
        guard workAllowed() else { return }
        clearVisuals()
        do {
            let incoming = try mailbox.load(now: epochMilliseconds())
            if let previous = proposal, previous.requestId != incoming.requestId { finishPending(.stopped) }
            proposal = incoming
            label.stringValue = "已读取 DSH 测试提案。请让 Fixture 保持前台，观察标注后再确认；尚未操作。"
        } catch {
            label.stringValue = "没有可导入的新提案，或邮箱/文件不安全、提案无效、过期、已处理。没有操作。"
        }
    }
    @objc private func observe() {
        guard workAllowed() else { return }
        clearVisuals()
        guard AXIsProcessTrusted() else {
            label.stringValue = "辅助功能权限尚未可用。请自行在系统设置中决定是否授权 DSH Pilot；没有操作。"
            return
        }
        guard let (identity, element, window) = target(), let frame = axQuartzFrame(element),
              installFocusObserver(target: identity, window: window), target()?.0 == identity,
              gate.offer(identity, now: mono()) else {
            label.stringValue = "无法核验随附 Fixture 的前台窗口、命名控件或焦点监测；没有授权任何动作。"; return
        }
        highlight(frame)
        label.stringValue = "已标注固定测试开关：\(identity.value ? "开" : "关")。60 秒内可确认一次；切窗即失效。"
    }
    @objc private func snapshot() {
        guard workAllowed(), !captureInFlight, pickerExpectedTarget == nil else { return }
        guard #available(macOS 15.2, *) else {
            label.stringValue = "本机预览需要 macOS 15.2 或更新版本，以核验系统选择的唯一窗口。"; return
        }
        clearVisuals()
        guard let (identity, _, _) = target() else { label.stringValue = "请先让随附的 Fixture 测试窗口保持前台。"; return }
        pickerExpectedTarget = identity
        var config = SCContentSharingPickerConfiguration()
        config.allowedPickerModes = .singleWindow
        config.allowsChangingSelectedContent = false
        config.excludedBundleIDs = NSWorkspace.shared.runningApplications.compactMap { app in
            app.bundleIdentifier == fixtureID ? nil : app.bundleIdentifier
        }
        let picker = SCContentSharingPicker.shared
        picker.defaultConfiguration = config; picker.maximumStreamCount = 1; picker.isActive = true
        label.stringValue = "请在系统选择器中选择随附 Fixture 窗口。选择其他窗口会被拒绝。预览后需重新观察。"
        picker.present(using: .window)
    }
    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        Task { @MainActor [weak self] in
            guard let self = self, self.pickerExpectedTarget != nil else { return }
            self.pickerExpectedTarget = nil; picker.isActive = false
            self.label.stringValue = "已取消本机预览，没有截取或执行。"
        }
    }
    nonisolated func contentSharingPickerStartDidFailWithError(_ error: Error) {
        Task { @MainActor [weak self] in
            guard let self = self, self.pickerExpectedTarget != nil else { return }
            self.pickerExpectedTarget = nil; SCContentSharingPicker.shared.isActive = false
            self.label.stringValue = "系统选择器未能启动；没有截取或执行。"
        }
    }
    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter, for stream: SCStream?) {
        Task { @MainActor [weak self] in
            guard let self = self, let expected = self.pickerExpectedTarget else { return }
            self.pickerExpectedTarget = nil
            guard #available(macOS 15.2, *), self.gate.acceptsWork, !self.actionInFlight,
                  stream == nil, filter.style == .window, filter.includedWindows.count == 1,
                  filter.includedDisplays.isEmpty,
                  let window = filter.includedWindows.first,
                  window.windowID == expected.window, window.owningApplication?.processID == expected.pid,
                  window.owningApplication?.bundleIdentifier == fixtureID, window.title == fixtureTitle,
                  let app = NSRunningApplication(processIdentifier: expected.pid),
                  app.bundleURL?.resolvingSymlinksInPath() == self.fixtureURL,
                  app.launchDate?.timeIntervalSince1970 == expected.launchTime else {
                picker.isActive = false
                self.label.stringValue = "系统所选内容不是已核验的唯一 Fixture 窗口，已拒绝预览。"; return
            }
            let revision = self.previewRevision
            self.captureInFlight = true
            defer { self.captureInFlight = false; picker.isActive = false }
            let config = SCStreamConfiguration()
            config.width = 780; config.height = 350; config.showsCursor = false; config.capturesAudio = false
            do {
                // Only the system-provided, identity-checked filter is captured.
                // The resulting image stays in NSImage memory; no file/network API receives it.
                let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
                guard self.previewRevision == revision, self.gate.acceptsWork,
                      self.target()?.0.sameControl(as: expected) == true else { return }
                self.preview.image = NSImage(cgImage: image, size: NSSize(width: 780, height: 350))
                self.label.stringValue = "已显示系统所选 Fixture 的本机预览；图片只在内存中。请重新观察后确认。"
            } catch {
                if self.previewRevision == revision { self.label.stringValue = "预览未成功；没有执行任何动作。" }
            }
        }
    }
    private func finishPending(_ status: Outcome) {
        guard let pending = proposal else { return }; proposal = nil
        do { try mailbox.store(pending, status: status) }
        catch { label.stringValue = "本任务已关闭，但未能安全写入 DSH 回执。请核对邮箱；不要重试本请求。" }
    }
    @objc private func confirm() {
        guard workAllowed() else { return }
        guard let (identity, element, _) = target(),
              let ticket = gate.consume(identity, now: mono()) else {
            gate.reject(); clearVisuals(); finishPending(.rejected)
            label.stringValue = "未授权、超时或窗口/控件状态变化。没有执行；请显式开始新任务。"; return
        }
        if let pending = proposal, !pending.valid(at: epochMilliseconds()) {
            gate.cancelBeforeDispatch(ticket); clearVisuals(); finishPending(.rejected)
            label.stringValue = "DSH 提案已过期，没有执行；请显式开始新任务。"; return
        }
        if let pending = proposal {
            do { try mailbox.store(pending, status: .unverified) }
            catch {
                gate.cancelBeforeDispatch(ticket); clearVisuals(); proposal = nil
                label.stringValue = "无法安全锁定本次提案，没有执行。该请求不会重试。"; return
            }
        }
        actionInFlight = true; activeProposal = proposal; proposal = nil
        ring?.orderOut(nil); ring = nil; preview.image = nil
        previewRevision &+= 1; pickerExpectedTarget = nil; SCContentSharingPicker.shared.isActive = false
        label.stringValue = "正在做派发前复验；尚未操作。停止仍可阻止这次未派发动作。"
        // AX queries run in the background while focus invalidations remain live.
        // Back on main, use only cheap foreground/permission/epoch checks before press.
        queryTarget { [weak self] observed in
            guard let self = self else { return }
            guard let finalTarget = observed, finalTarget.0 == identity,
                  CFEqual(finalTarget.1, element), AXIsProcessTrusted(),
                  frontmostMatches(identity, fixtureURL: self.fixtureURL),
                  self.gate.authorizes(ticket, now: mono()),
                  self.activeProposal?.valid(at: epochMilliseconds()) ?? true else {
                if !self.gate.isEnded { self.gate.reject() }
                let outcome = self.gate.complete(ticket, after: nil, actionSucceeded: false)
                if let active = self.activeProposal { try? self.mailbox.store(active, status: outcome.status, replace: true) }
                self.activeProposal = nil; self.actionInFlight = false; self.clearVisuals()
                self.label.stringValue = "派发前焦点、窗口、权限或有效期变化，或已停止/拒绝；没有执行。请显式开始新任务。"
                return
            }
            let result = AXUIElementPerformAction(finalTarget.1, kAXPressAction as CFString)
            self.label.stringValue = "已派发一次测试开关操作，正在读回；不会重试。"
            self.readBack(ticket, actionResult: result)
        }
    }
    private func readBack(_ ticket: DispatchTicket, actionResult: AXError) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard let self = self else { return }
            self.queryTarget { [weak self] observed in
                guard let self = self else { return }
                let after = observed?.0
                let stillForeground = after.map { frontmostMatches($0, fixtureURL: self.fixtureURL) } == true
                let outcome = self.gate.complete(ticket, after: stillForeground && AXIsProcessTrusted() ? after : nil,
                                                 actionSucceeded: actionResult == .success)
                if let active = self.activeProposal {
                    do { try self.mailbox.store(active, status: outcome.status, value: outcome.value, replace: true) }
                    catch {
                        self.activeProposal = nil; self.actionInFlight = false
                        self.label.stringValue = "动作已派发，但最终回执未能安全写入；请人工查看 Fixture，勿重试。"; return
                    }
                }
                self.activeProposal = nil; self.actionInFlight = false
                switch outcome.status {
                case .verified: self.label.stringValue = "已读回：测试开关\(outcome.value == true ? "打开" : "关闭")。本任务结束；再次操作需开始新任务。"
                case .stopped: self.label.stringValue = "已停止后续操作；已派发的动作不承诺撤回。读回不会改为成功。"
                case .rejected: self.label.stringValue = "已拒绝后续操作；已派发的动作不承诺撤回。"
                case .unverified: self.label.stringValue = "执行结果未核实，请人工查看 Fixture；不自动重试。再次操作需开始新任务。"
                }
            }
        }
    }
    @objc private func reject() {
        gate.reject(); clearVisuals(); finishPending(.rejected)
        if let active = activeProposal { try? mailbox.store(active, status: .rejected, replace: true) }
        label.stringValue = actionInFlight ? "已拒绝后续操作；已派发的动作不承诺撤回。" : "已拒绝，本任务关闭。只有“开始新任务”可解除。"
    }
    @objc private func stop() {
        gate.stop(); clearVisuals(); finishPending(.stopped)
        if let active = activeProposal { try? mailbox.store(active, status: .stopped, replace: true) }
        label.stringValue = "已停止，未派发的操作已撤销；已发出的动作不承诺撤回。开始新任务前不会继续。"
    }
}
@main struct Entry {
    @MainActor static func main() {
        let options: NativeOptions
        do { options = try NativeOptions.parse(Array(CommandLine.arguments.dropFirst())) }
        catch {
            FileHandle.standardError.write(Data("Usage: DSHNativePilot [--mailbox ABSOLUTE_PRIVATE_DIRECTORY] [--diagnose]\n".utf8))
            exit(64)
        }
        if options.diagnose {
            let report: [String: Any] = ["schemaVersion": 1,
                "bundleIdentifier": Bundle.main.bundleIdentifier ?? "unbundled",
                "accessibilityTrusted": AXIsProcessTrusted(),
                "systemVersion": ProcessInfo.processInfo.operatingSystemVersionString]
            if let data = try? JSONSerialization.data(withJSONObject: report, options: [.sortedKeys]) {
                FileHandle.standardOutput.write(data)
                FileHandle.standardOutput.write(Data("\n".utf8))
            }
            return
        }
        let app = NSApplication.shared
        let delegate = Pilot(mailboxPath: options.mailboxPath)
        app.delegate = delegate; app.setActivationPolicy(.regular); app.run()
        withExtendedLifetime(delegate) {}
    }
}
