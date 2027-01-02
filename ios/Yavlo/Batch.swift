/// Collects what comes in quickly. Words can arrive hundreds of times a second; the page needs far fewer updates.
final class Batch<Item> {
    private let send: ([Item]) -> Void
    private var items: [Item] = []
    private var timer: Task<Void, Never>?

    init(_ send: @escaping ([Item]) -> Void) {
        self.send = send
    }

    func add(_ item: Item) {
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
