import Foundation

/// The main run loop stays available for Stop and focus notifications while a
/// potentially blocking observation runs. This helper never dispatches an action.
final class ObservationQueue {
    private let queue = DispatchQueue(label: "com.johnason.dsh.nativepilot.ax-query", qos: .userInitiated)
    @MainActor func read<Value>(operation: @escaping () -> Value,
                                completion: @escaping @MainActor (Value) -> Void) {
        queue.async {
            let value = operation()
            // Allow notifications arriving at the end of the query to be processed.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) { completion(value) }
        }
    }
}
