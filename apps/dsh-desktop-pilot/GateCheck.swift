import Foundation
import Darwin

@main struct GateCheck {
    static var checks = 0
    static func check(_ condition: @autoclosure () -> Bool, _ message: String) {
        checks += 1; precondition(condition(), message)
    }
    static func throwsError(_ message: String, _ operation: () throws -> Void) {
        checks += 1
        do { try operation(); preconditionFailure(message) } catch { }
    }
    static func target(window: UInt32 = 22, value: Bool = false, pid: Int32 = 55,
                       path: String = "/fixture.app", launch: Double = 12,
                       identifier: String = "fixed-id", role: String = "AXCheckBox", title: String = "fixed-title") -> Target {
        Target(pid: pid, window: window, value: value, bundlePath: path, launchTime: launch,
               identifier: identifier, role: role, title: title)
    }
    static func gateChecks() {
        let before = target(), after = target(value: true)
        var gate = Gate()
        check(gate.consume(before, now: 1) == nil, "no offer")
        for changed in [target(window: 23), target(value: true), target(pid: 56), target(path: "/other.app"),
                        target(launch: 13), target(identifier: "other"), target(role: "AXButton"), target(title: "other")] {
            check(gate.startNewTask(), "new task")
            check(gate.offer(before, now: 1), "offer")
            check(gate.consume(changed, now: 2) == nil, "changed identity must reject")
            check(gate.consume(before, now: 2) == nil, "failed confirmation consumed")
            check(!gate.offer(before, now: 3), "rejection is sticky")
        }
        _ = gate.startNewTask(); _ = gate.offer(before, now: 1)
        check(gate.consume(before, now: 61) == nil, "exact deadline is expired")
        _ = gate.startNewTask(); _ = gate.offer(before, now: 1)
        check(gate.consume(before, now: .nan) == nil, "nonfinite clock denied")
        _ = gate.startNewTask(); _ = gate.offer(before, now: 1)
        gate.invalidateObservation(); gate.invalidateObservation()
        check(gate.consume(before, now: 2) == nil, "switch away and back invalidates")
        check(gate.offer(before, now: 3), "explicit re-observation permitted after focus change")
        gate.stop()
        check(!gate.offer(before, now: 3), "stop cannot be bypassed by observe")
        check(gate.consume(before, now: 3) == nil, "stop cannot be bypassed by confirm")
        check(!gate.acceptsWork, "stop blocks import and preview")
        _ = gate.startNewTask(); _ = gate.offer(before, now: 1)
        let ticket = gate.consume(before, now: 2)!
        check(gate.authorizes(ticket, now: 2), "consumed ticket authorizes one dispatch")
        check(!gate.authorizes(ticket, now: 61), "dispatch deadline checked again")
        check(gate.consume(before, now: 2) == nil, "duplicate confirmation denied")
        check(!gate.offer(before, now: 2), "no new observation while executing")
        check(!gate.startNewTask(), "new task cannot overlap dispatch")
        let success = gate.complete(ticket, after: after, actionSucceeded: true)
        check(success.status == .verified && success.value == true, "exact expected readback")
        check(!gate.acceptsWork, "completion closes task")
        check(gate.complete(ticket, after: after, actionSucceeded: true).status == .unverified, "readback is single-use")
        for (readback, accepted) in [(Optional<Target>.none, false), (Optional(before), true),
                                     (Optional(target(window: 23, value: true)), true), (Optional(after), false)] {
            _ = gate.startNewTask(); _ = gate.offer(before, now: 1)
            let active = gate.consume(before, now: 2)!
            let result = gate.complete(active, after: readback, actionSucceeded: accepted)
            check(result.status == .unverified && result.value == nil, "uncertain readback never succeeds")
            check(gate.consume(before, now: 3) == nil, "no automatic retry")
        }
        _ = gate.startNewTask(); _ = gate.offer(before, now: 1)
        let switched = gate.consume(before, now: 2)!
        gate.invalidateObservation(); gate.invalidateObservation()
        check(!gate.authorizes(switched, now: 3), "queued focus change blocks dispatch")
        check(gate.complete(switched, after: after, actionSucceeded: true).status == .unverified, "focus changes invalidate delayed success")
        _ = gate.startNewTask(); _ = gate.offer(before, now: 1)
        let stopped = gate.consume(before, now: 2)!
        gate.stop()
        check(!gate.startNewTask(), "stopped in-flight dispatch must settle before new task")
        let stoppedResult = gate.complete(stopped, after: after, actionSucceeded: true)
        check(stoppedResult.status == .stopped && stoppedResult.value == nil, "stop wins delayed readback")
        check(!gate.offer(before, now: 3), "stop remains latched after readback")
        _ = gate.startNewTask(); _ = gate.offer(before, now: 1)
        let rejected = gate.consume(before, now: 2)!
        gate.reject()
        check(gate.complete(rejected, after: after, actionSucceeded: true).status == .rejected, "reject wins delayed readback")
        check(!gate.offer(before, now: 3), "reject remains latched")
        _ = gate.startNewTask(); _ = gate.offer(before, now: 1)
        let cancelled = gate.consume(before, now: 2)!
        gate.cancelBeforeDispatch(cancelled)
        check(!gate.acceptsWork, "pre-dispatch cancellation closes old task")
        check(gate.startNewTask(), "explicit new task possible after pre-dispatch cancellation")
        check(!verified(before: false, after: nil), "missing readback")
        check(!verified(before: false, after: false), "unchanged readback")
        check(verified(before: false, after: true), "expected inversion")
    }
    @MainActor static func observationQueueChecks() {
        let queue = ObservationQueue()
        for shouldStop in [false, true] {
            var gate = Gate()
            _ = gate.offer(target(), now: 1)
            let ticket = gate.consume(target(), now: 2)!
            let releaseQuery = DispatchSemaphore(value: 0)
            var completed = false
            var eventProcessed = false
            queue.read(operation: {
                // Simulates blocked AX IPC without touching any application.
                _ = releaseQuery.wait(timeout: .now() + 1)
                return target(value: true)
            }, completion: { observed in
                check(eventProcessed, "main event processed while observation was blocked")
                check(!gate.authorizes(ticket, now: 3), "queued event prevents dispatch after observation")
                let outcome = gate.complete(ticket, after: observed, actionSucceeded: true)
                check(outcome.status == (shouldStop ? .stopped : .unverified), "queued event prevents late success")
                completed = true
            })
            DispatchQueue.main.async {
                if shouldStop { gate.stop() }
                else { gate.invalidateObservation(); gate.invalidateObservation() }
                eventProcessed = true
                releaseQuery.signal()
            }
            let deadline = Date().addingTimeInterval(2)
            while !completed && Date() < deadline {
                _ = RunLoop.main.run(mode: .default, before: Date().addingTimeInterval(0.02))
            }
            check(completed, "observation completion returns on main loop")
        }
    }
    static func proposalObject(_ id: String = UUID().uuidString.lowercased()) -> [String: Any] {
        ["schemaVersion": 1, "requestId": id, "action": "toggle_fixture", "createdAt": 1000000, "expiresAt": 1120000]
    }
    static func json(_ object: [String: Any]) throws -> Data { try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) }
    static func proposalChecks() throws {
        let valid = try json(proposalObject())
        let decoded = try Proposal.decode(valid, now: 1000000)
        check(decoded.valid(at: 1000000), "valid schema")
        throwsError("expired proposal") { _ = try Proposal.decode(valid, now: 1120000) }
        throwsError("future proposal") { _ = try Proposal.decode(valid, now: 999999) }
        for (key, value): (String, Any) in [("schemaVersion", 2), ("schemaVersion", true), ("action", "click"),
                                          ("createdAt", true), ("createdAt", 1000000.5), ("expiresAt", 1120001),
                                          ("requestId", "00000000-0000-1000-8000-000000000000"),
                                          ("requestId", "00000000-0000-4000-0000-000000000000"),
                                          ("value", true)] {
            var object = proposalObject(); object[key] = value
            let data = try json(object)
            throwsError("invalid field \(key)") { _ = try Proposal.decode(data, now: 1000001) }
        }
        for key in proposalObject().keys {
            var object = proposalObject(); object.removeValue(forKey: key)
            let data = try json(object)
            throwsError("missing field \(key)") { _ = try Proposal.decode(data, now: 1000001) }
        }
        throwsError("invalid JSON") { _ = try Proposal.decode(Data("{".utf8), now: 1000001) }
        throwsError("oversized JSON") { _ = try Proposal.decode(Data(repeating: 32, count: 4097), now: 1000001) }
        let explicit = try NativeOptions.parse(["--mailbox", "/private/test"])
        check(explicit.mailboxPath == "/private/test", "explicit mailbox")
        let diagnose = try NativeOptions.parse(["--diagnose"])
        check(diagnose.diagnose, "read-only diagnose")
        for args in [["--execute"], ["--confirm"], ["--mailbox"], ["--mailbox", "relative"],
                     ["--mailbox", "/safe/../unsafe"], ["--mailbox", "/safe", "--mailbox", "/other"],
                     ["--diagnose", "--diagnose"]] {
            throwsError("unsupported CLI") { _ = try NativeOptions.parse(args) }
        }
    }
    static func mailboxChecks() throws {
        // Evidence is intentionally retained. This harness never removes files.
        guard let canonicalTemporaryPath = realpath(FileManager.default.temporaryDirectory.path, nil) else { throw MailboxError.io }
        defer { free(canonicalTemporaryPath) }
        let root = URL(fileURLWithPath: String(cString: canonicalTemporaryPath))
            .appendingPathComponent("dsh-native-mailbox-check-" + UUID().uuidString.lowercased())
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        print("Retained mailbox test evidence: \(root.path)"); fflush(stdout)
        func directory(_ name: String, mode: Int = 0o700) throws -> URL {
            let url = root.appendingPathComponent(name)
            try FileManager.default.createDirectory(at: url, withIntermediateDirectories: false, attributes: [.posixPermissions: mode])
            return url
        }
        func proposalFile(_ directory: URL, data: Data? = nil, mode: Int = 0o600) throws -> URL {
            let file = directory.appendingPathComponent("proposal.json")
            try (data ?? json(proposalObject())).write(to: file, options: .withoutOverwriting)
            try FileManager.default.setAttributes([.posixPermissions: mode], ofItemAtPath: file.path)
            return file
        }
        let safe = try directory("safe")
        _ = try proposalFile(safe)
        let mailbox = SecureMailbox(path: safe.path)
        let proposal = try mailbox.load(now: 1000001)
        try mailbox.store(proposal, status: .unverified)
        throwsError("receipt prevents replay") { _ = try mailbox.load(now: 1000002) }
        throwsError("exclusive receipt") { try mailbox.store(proposal, status: .unverified) }
        try mailbox.store(proposal, status: .stopped, replace: true)
        throwsError("stopped cannot become success") { try mailbox.store(proposal, status: .verified, value: true, replace: true) }
        let receipt = try JSONSerialization.jsonObject(with: Data(contentsOf: safe.appendingPathComponent(proposal.requestId + ".json"))) as! [String: Any]
        check(receipt["schemaVersion"] as? Int == 1 && receipt["status"] as? String == "stopped" && receipt["value"] == nil, "terminal receipt schema")
        throwsError("verified needs Boolean") { try mailbox.store(proposal, status: .verified) }
        throwsError("unverified cannot include value") { try mailbox.store(proposal, status: .unverified, value: false) }
        let verifiedDirectory = try directory("verified")
        _ = try proposalFile(verifiedDirectory)
        let verifiedMailbox = SecureMailbox(path: verifiedDirectory.path)
        let verifiedProposal = try verifiedMailbox.load(now: 1000001)
        try verifiedMailbox.store(verifiedProposal, status: .unverified)
        try verifiedMailbox.store(verifiedProposal, status: .verified, value: false, replace: true)
        let verifiedReceipt = try JSONSerialization.jsonObject(with: Data(contentsOf: verifiedDirectory.appendingPathComponent(verifiedProposal.requestId + ".json"))) as! [String: Any]
        check(verifiedReceipt["value"] as? Bool == false, "verified contains actual Boolean")
        let unsafeDir = try directory("unsafe-permissions", mode: 0o755)
        _ = try proposalFile(unsafeDir)
        throwsError("public directory rejected") { _ = try SecureMailbox(path: unsafeDir.path).load(now: 1000001) }
        let unsafeFileDir = try directory("unsafe-file")
        _ = try proposalFile(unsafeFileDir, mode: 0o644)
        throwsError("public file rejected") { _ = try SecureMailbox(path: unsafeFileDir.path).load(now: 1000001) }
        let hugeDir = try directory("huge")
        _ = try proposalFile(hugeDir, data: Data(repeating: 32, count: 4097))
        throwsError("oversized file rejected") { _ = try SecureMailbox(path: hugeDir.path).load(now: 1000001) }
        let malformedDir = try directory("malformed")
        _ = try proposalFile(malformedDir, data: Data("not-json".utf8))
        throwsError("malformed JSON rejected") { _ = try SecureMailbox(path: malformedDir.path).load(now: 1000001) }
        let symlinkDir = try directory("file-symlink")
        try FileManager.default.createSymbolicLink(at: symlinkDir.appendingPathComponent("proposal.json"), withDestinationURL: safe.appendingPathComponent("proposal.json"))
        throwsError("file symlink rejected") { _ = try SecureMailbox(path: symlinkDir.path).load(now: 1000001) }
        let rootLink = root.appendingPathComponent("directory-symlink")
        try FileManager.default.createSymbolicLink(at: rootLink, withDestinationURL: safe)
        throwsError("directory symlink rejected") { _ = try SecureMailbox(path: rootLink.path).load(now: 1000001) }
        let receiptSymlinkDir = try directory("receipt-symlink")
        _ = try proposalFile(receiptSymlinkDir)
        let receiptSymlinkMailbox = SecureMailbox(path: receiptSymlinkDir.path)
        let receiptSymlinkProposal = try receiptSymlinkMailbox.load(now: 1000001)
        try FileManager.default.createSymbolicLink(at: receiptSymlinkDir.appendingPathComponent(receiptSymlinkProposal.requestId + ".json"), withDestinationURL: safe.appendingPathComponent(proposal.requestId + ".json"))
        throwsError("receipt symlink blocks replay") { _ = try receiptSymlinkMailbox.load(now: 1000001) }
        throwsError("receipt symlink cannot be overwritten") { try receiptSymlinkMailbox.store(receiptSymlinkProposal, status: .verified, value: true, replace: true) }
        let malformedReceiptDir = try directory("malformed-receipt")
        _ = try proposalFile(malformedReceiptDir)
        let malformedReceiptMailbox = SecureMailbox(path: malformedReceiptDir.path)
        let malformedReceiptProposal = try malformedReceiptMailbox.load(now: 1000001)
        let malformedReceiptFile = malformedReceiptDir.appendingPathComponent(malformedReceiptProposal.requestId + ".json")
        try json(["schemaVersion": true, "requestId": malformedReceiptProposal.requestId, "status": "unverified"]).write(to: malformedReceiptFile, options: .withoutOverwriting)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: malformedReceiptFile.path)
        throwsError("malformed receipt cannot become verified") { try malformedReceiptMailbox.store(malformedReceiptProposal, status: .verified, value: true, replace: true) }
        let hardlinkDir = try directory("hardlink")
        try FileManager.default.linkItem(at: safe.appendingPathComponent("proposal.json"), to: hardlinkDir.appendingPathComponent("proposal.json"))
        throwsError("hardlink rejected") { _ = try SecureMailbox(path: hardlinkDir.path).load(now: 1000001) }
        let fifoDir = try directory("fifo")
        check(mkfifo(fifoDir.appendingPathComponent("proposal.json").path, 0o600) == 0, "create retained FIFO")
        throwsError("nonregular file rejected without blocking") { _ = try SecureMailbox(path: fifoDir.path).load(now: 1000001) }
    }
    @MainActor static func main() throws {
        gateChecks(); observationQueueChecks(); print("PASS: gate and event-loop checks"); fflush(stdout)
        try proposalChecks(); print("PASS: proposal schema checks"); fflush(stdout)
        try mailboxChecks()
        print("PASS: \(checks) native checks; identity, focus epochs, sticky stop/reject, single dispatch, late readback, strict schema, private nofollow mailbox")
    }
}
