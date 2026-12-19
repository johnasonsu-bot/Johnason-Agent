import Foundation

/// The observed identity is immutable until its single confirmation is consumed.
struct Target: Equatable {
    let pid: Int32
    let window: UInt32
    let value: Bool
    let bundlePath: String
    let launchTime: TimeInterval
    let identifier: String
    let role: String
    let title: String

    func sameControl(as other: Target) -> Bool {
        pid == other.pid && window == other.window && bundlePath == other.bundlePath &&
        launchTime == other.launchTime && identifier == other.identifier &&
        role == other.role && title == other.title
    }
}

enum Outcome: String { case verified, unverified, stopped, rejected }
struct DispatchTicket: Equatable {
    let id: UUID
    let target: Target
    let epoch: UInt64
    let deadline: TimeInterval
}
struct Completion {
    let status: Outcome
    let value: Bool?
}

struct Gate {
    private enum State {
        case ready
        case offered(Target, TimeInterval, UInt64)
        case executing(DispatchTicket)
        case ended(Outcome)
    }
    private var state: State = .ready
    private var epoch: UInt64 = 0
    private var outstanding: DispatchTicket?

    var acceptsWork: Bool {
        switch state { case .ready, .offered: return true; default: return false }
    }
    var hasOffer: Bool {
        if case .offered = state { return true }; return false
    }
    var isExecuting: Bool {
        if case .executing = state { return true }; return false
    }
    var isEnded: Bool {
        if case .ended = state { return true }; return false
    }
    /// Called only by the explicit native “开始新任务” button.
    mutating func startNewTask() -> Bool {
        guard outstanding == nil else { return false }
        epoch &+= 1
        state = .ready
        return true
    }
    @discardableResult mutating func offer(_ target: Target, now: TimeInterval) -> Bool {
        guard acceptsWork, now.isFinite else { return false }
        state = .offered(target, now + 60, epoch)
        return true
    }
    /// Every focus notification invalidates a permit, including away-and-back transitions.
    mutating func invalidateObservation() {
        epoch &+= 1
        if case .offered = state { state = .ready }
    }
    mutating func stop() { epoch &+= 1; state = .ended(.stopped) }
    mutating func reject() { epoch &+= 1; state = .ended(.rejected) }
    mutating func consume(_ target: Target, now: TimeInterval) -> DispatchTicket? {
        guard case let .offered(previous, until, offeredEpoch) = state else { return nil }
        // Even a failed confirmation consumes the offer and closes this task.
        state = .ended(.rejected)
        guard now.isFinite, previous == target, epoch == offeredEpoch, now < until else { return nil }
        let ticket = DispatchTicket(id: UUID(), target: target, epoch: epoch, deadline: until)
        state = .executing(ticket)
        outstanding = ticket
        return ticket
    }
    func authorizes(_ ticket: DispatchTicket, now: TimeInterval) -> Bool {
        guard case let .executing(active) = state else { return false }
        return active == ticket && outstanding == ticket && epoch == ticket.epoch && now.isFinite && now < ticket.deadline
    }
    mutating func cancelBeforeDispatch(_ ticket: DispatchTicket) {
        guard outstanding == ticket else { return }
        outstanding = nil; state = .ended(.rejected)
    }
    mutating func complete(_ ticket: DispatchTicket, after: Target?, actionSucceeded: Bool) -> Completion {
        guard outstanding == ticket else { return Completion(status: .unverified, value: nil) }
        outstanding = nil
        if case let .ended(reason) = state {
            // Stop/reject can never be overwritten by a delayed successful readback.
            return Completion(status: (reason == .stopped || reason == .rejected) ? reason : .unverified, value: nil)
        }
        guard case let .executing(active) = state, active == ticket else {
            return Completion(status: .unverified, value: nil)
        }
        let ok = actionSucceeded && epoch == ticket.epoch &&
            after.map { ticket.target.sameControl(as: $0) && verified(before: ticket.target.value, after: $0.value) } == true
        let outcome: Outcome = ok ? .verified : .unverified
        state = .ended(outcome)
        return Completion(status: outcome, value: ok ? after?.value : nil)
    }
}
func verified(before: Bool, after: Bool?) -> Bool { after == !before }
