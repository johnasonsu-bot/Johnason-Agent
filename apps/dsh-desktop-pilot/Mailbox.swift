import Foundation
import CoreFoundation
import Darwin

struct Proposal: Equatable {
    let requestId: String
    let createdAt: Double
    let expiresAt: Double

    func valid(at now: Double) -> Bool {
        now.isFinite && now >= createdAt && now < expiresAt
    }
    static func decode(_ data: Data, now: Double) throws -> Proposal {
        guard data.count <= 4096,
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == ["schemaVersion", "requestId", "action", "createdAt", "expiresAt"],
              let schema = integer(object["schemaVersion"]), schema == 1,
              let id = object["requestId"] as? String, id.utf8.count == 36,
              id.range(of: "^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", options: [.caseInsensitive, .regularExpression]) != nil,
              object["action"] as? String == "toggle_fixture",
              let created = integer(object["createdAt"]), let expires = integer(object["expiresAt"]),
              created >= 0, expires == created + 120000 else { throw MailboxError.invalidProposal }
        let proposal = Proposal(requestId: id.lowercased(), createdAt: created, expiresAt: expires)
        guard proposal.valid(at: now) else { throw MailboxError.invalidProposal }
        return proposal
    }
    fileprivate static func integer(_ value: Any?) -> Double? {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
        let v = number.doubleValue
        return v.isFinite && v.rounded() == v && abs(v) <= 9007199254740991 ? v : nil
    }
}

private struct Receipt: Encodable {
    let schemaVersion = 1
    let requestId: String
    let status: String
    let value: Bool?
}

enum MailboxError: Error { case invalidPath, unsafeDirectory, unsafeFile, invalidProposal, io, replay, invalidReceipt }

struct NativeOptions {
    let mailboxPath: String
    let diagnose: Bool
    static func parse(_ arguments: [String]) throws -> NativeOptions {
        var path = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/DSH Native Pilot").path
        var seen = false
        var diagnose = false
        var index = 0
        while index < arguments.count {
            if arguments[index] == "--diagnose", !diagnose { diagnose = true; index += 1; continue }
            guard arguments[index] == "--mailbox", !seen, index + 1 < arguments.count else { throw MailboxError.invalidPath }
            path = arguments[index + 1]; seen = true; index += 2
        }
        guard path.hasPrefix("/"), !path.contains("\0"),
              !path.split(separator: "/").contains(where: { $0 == "." || $0 == ".." }) else { throw MailboxError.invalidPath }
        return NativeOptions(mailboxPath: path, diagnose: diagnose)
    }
}

/// No image data enters this interface. File descriptors reject link traversal and
/// keep reads/writes bound to the validated directory and file inodes.
final class SecureMailbox {
    let path: String
    init(path: String) { self.path = path }

    private func openDirectory() throws -> Int32 {
        guard path.hasPrefix("/"), !path.contains("\0") else { throw MailboxError.invalidPath }
        let parts = path.split(separator: "/").map(String.init)
        guard !parts.isEmpty, !parts.contains("."), !parts.contains("..") else { throw MailboxError.invalidPath }
        var fd = Darwin.open("/", O_RDONLY | O_DIRECTORY | O_CLOEXEC)
        guard fd >= 0 else { throw MailboxError.io }
        for part in parts {
            let next = part.withCString { openat(fd, $0, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC) }
            close(fd)
            guard next >= 0 else { throw MailboxError.unsafeDirectory }
            fd = next
        }
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == getuid(),
              info.st_mode & mode_t(S_IFMT) == mode_t(S_IFDIR), info.st_mode & 0o077 == 0,
              info.st_mode & 0o700 == 0o700 else { close(fd); throw MailboxError.unsafeDirectory }
        return fd
    }
    private func attributes(_ fd: Int32, maximum: Int = 4096) throws -> stat {
        var info = stat()
        guard fstat(fd, &info) == 0, info.st_uid == getuid(), info.st_nlink == 1,
              info.st_mode & mode_t(S_IFMT) == mode_t(S_IFREG), info.st_mode & 0o177 == 0,
              info.st_size >= 0, info.st_size <= maximum else { throw MailboxError.unsafeFile }
        return info
    }
    private func read(_ fd: Int32) throws -> Data {
        let before = try attributes(fd)
        var bytes = [UInt8](repeating: 0, count: 4097)
        let count = bytes.withUnsafeMutableBytes { Darwin.pread(fd, $0.baseAddress, $0.count, 0) }
        let after = try attributes(fd)
        guard count >= 0, count == Int(before.st_size), before.st_size == after.st_size,
              before.st_mtimespec.tv_sec == after.st_mtimespec.tv_sec,
              before.st_mtimespec.tv_nsec == after.st_mtimespec.tv_nsec else { throw MailboxError.io }
        return Data(bytes.prefix(count))
    }
    func load(now: Double) throws -> Proposal {
        let directory = try openDirectory(); defer { close(directory) }
        let fd = openat(directory, "proposal.json", O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC)
        guard fd >= 0 else { throw MailboxError.unsafeFile }; defer { close(fd) }
        let proposal = try Proposal.decode(read(fd), now: now)
        var existing = stat()
        let name = proposal.requestId + ".json"
        let result = name.withCString { fstatat(directory, $0, &existing, AT_SYMLINK_NOFOLLOW) }
        guard result != 0, errno == ENOENT else { throw MailboxError.replay }
        return proposal
    }
    /// Initial receipt creation is exclusive and durable before dispatch. A failed
    /// write intentionally leaves its file present, permanently preventing replay.
    func store(_ proposal: Proposal, status: Outcome, value: Bool? = nil, replace: Bool = false) throws {
        guard (status == .verified) == (value != nil) else { throw MailboxError.invalidReceipt }
        let directory = try openDirectory(); defer { close(directory) }
        let name = proposal.requestId + ".json"
        let flags = O_RDWR | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC | (replace ? 0 : O_CREAT | O_EXCL)
        let fd = name.withCString { openat(directory, $0, flags, 0o600) }
        guard fd >= 0 else { throw MailboxError.replay }; defer { close(fd) }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { throw MailboxError.io }
        defer { flock(fd, LOCK_UN) }
        _ = try attributes(fd)
        if replace {
            let old = try JSONSerialization.jsonObject(with: read(fd)) as? [String: Any]
            guard let old = old, old["requestId"] as? String == proposal.requestId,
                  Proposal.integer(old["schemaVersion"]) == 1,
                  let prior = old["status"] as? String, let priorStatus = Outcome(rawValue: prior),
                  Set(old.keys) == (priorStatus == .verified ? ["schemaVersion", "requestId", "status", "value"] : ["schemaVersion", "requestId", "status"]),
                  priorStatus != .verified || (old["value"] as? NSNumber).map({ CFGetTypeID($0) == CFBooleanGetTypeID() }) == true,
                  prior == Outcome.unverified.rawValue || prior == status.rawValue else { throw MailboxError.invalidReceipt }
        }
        let data = try JSONEncoder().encode(Receipt(requestId: proposal.requestId, status: status.rawValue, value: value))
        let written = data.withUnsafeBytes { Darwin.pwrite(fd, $0.baseAddress, $0.count, 0) }
        guard written == data.count, ftruncate(fd, off_t(data.count)) == 0,
              fsync(fd) == 0, fsync(directory) == 0 else { throw MailboxError.io }
    }
}
