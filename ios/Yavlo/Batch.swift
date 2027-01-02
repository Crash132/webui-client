/// Collects what comes in quickly. Words can arrive hundreds of times a second; the page needs far fewer updates.
///
/// Not for items of any type, because that makes the compiler of Xcode 26.6 crash in a release build.
final class Batch {
    private let send: ([Object]) -> Void
    private var items: [Object] = []
    private var timer: Task<Void, Never>?

    init(_ send: @escaping ([Object]) -> Void) {
        self.send = send
    }

    func add(_ item: Object) {
        items.append(item)
        guard timer == nil else { return }
        timer = Task {
            guard (try? await Task.sleep(for: .milliseconds(40))) != nil else { return }
            flush()
        }
    }

    func flush() {
        timer?.cancel()
        timer = nil
        guard !items.isEmpty else { return }
        let all = items
        items = []
        send(all)
    }
}
