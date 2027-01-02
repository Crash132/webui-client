import Foundation

/// The standing connection on which the server reports what replies are doing, like src/main/live.ts on the desktop.
///
/// It is Socket.IO by way of ordinary requests, of which one always waits for news. Every server and proxy lets those
/// through, and `Wire` guards them like any other. What goes over it starts with a digit for Engine.IO, such as
/// 4 for a message, and then one for Socket.IO, such as 2 for an event:
/// https://socket.io/docs/v4/engine-io-protocol/ and https://socket.io/docs/v4/socket-io-protocol/
final class Live {
    /// The server's name for the connection, once it knows who we are.
    private(set) var id: String?
    /// Gets `id` when that changes, or `events`; see `onLive` in ios/web/bridge.ts.
    var tell: (Object) -> Void = { _ in }
    var token: () async throws -> String = { "" }

    /// One connection, until it breaks.
    private final class Line {
        let server: String
        /// What the server calls it in requests, and what it calls it otherwise.
        var session: String?, name: String?
        /// How long the server may be silent.
        var patience: TimeInterval = 30
        var outbox: [String] = []
        var isSending = false
        /// What the server waits for an answer to: our number for it, and its own.
        var questions: [Int: String] = [:]
        var heartbeat: Task<Void, Never>?

        init(server: String) { self.server = server }
    }

    private struct Broken: Error {}

    private let wire: Wire
    private var server = ""
    private var loop: Task<Void, Never>?
    private var line: Line?
    private var asked = 0
    private var artifact: String?
    private lazy var events = Batch { [weak self] in self?.tell(["events": $0]) }

    private static let separator: Character = "\u{1e}"

    init(wire: Wire) {
        self.wire = wire
    }

    /// Whether it is connected, or trying to be.
    var isOn: Bool { loop != nil }
    /// Whether there has just been news. While a reply is written, it comes several times a second.
    var isBusy: Bool { lastNews.timeIntervalSinceNow > -5 }
    private var lastNews = Date.distantPast

    func start(_ server: String) {
        if isOn, self.server == server { return renew() }
        stop()
        self.server = server
        resume()
    }

    func stop() {
        pause()
        server = ""
    }

    /// Hangs up until `resume`.
    func pause() {
        loop?.cancel()
        loop = nil
        guard let line else { return }
        if line.session != nil { Task { try? await ask(line, "1") } }
        drop(line)
    }

    func resume(after delay: Duration = .zero) {
        guard !isOn, !server.isEmpty else { return }
        loop = Task {
            try? await Task.sleep(for: delay)
            await run()
        }
    }

    /// Gives the server the current token. Only counts as connected once it has accepted that.
    func renew() {
        guard let line, line.name != nil else { return }
        Task {
            guard let token = try? await token() else { return }
            // The only message that asks for an answer, so the number doesn't matter.
            send("420" + Self.json(["user-join", ["auth": ["token": token]]]), on: line)
        }
    }

    /// Asks for news about one artifact, or about none.
    func watch(_ artifact: String?) {
        guard self.artifact != artifact else { return }
        if let old = self.artifact { emit("artifact:leave", ["artifact_id": old]) }
        self.artifact = artifact
        joinArtifact()
    }

    private func joinArtifact() {
        if let artifact { emit("artifact:join", ["artifact_id": artifact]) }
    }

    /// Nobody but the server has to hear of this, and it only knows who is asking while there is an `id`.
    private func emit(_ name: String, _ what: Object) {
        if let line, id != nil { send("42" + Self.json([name, what]), on: line) }
    }

    /// `value` is JSON.
    func answer(_ question: Int, _ value: String) {
        guard let line, let number = line.questions.removeValue(forKey: question) else { return }
        send("43\(number)[\(value)]", on: line)
    }

    /// Keeps a tool from waiting for an answer that won't come.
    func decline(_ question: Int) {
        answer(question, #"{"error": "This app does not support that."}"#)
    }

    func declineAll() {
        for question in line?.questions.keys.sorted() ?? [] { decline(question) }
    }

    // MARK: - The connection

    private func run() async {
        var wait = 1.0
        while !Task.isCancelled {
            let line = Line(server: server)
            self.line = line
            // It only ever ends with an error, if only because the server hung up. It does that when a sign-in runs out.
            try? await listen(on: line)
            if line.name != nil { wait = 1 }
            drop(line)
            try? await Task.sleep(for: .seconds(wait * .random(in: 0.5...1.5)))
            wait = min(wait * 2, 15)
        }
    }

    private func listen(on line: Line) async throws {
        while true {
            let news = try await ask(line)
            try Task.checkCancellation()
            for packet in news.split(separator: Self.separator) { try receive(packet, on: line) }
            // Something else than Socket.IO answers there.
            if line.session == nil { throw Broken() }
        }
    }

    /// Waits for news, or brings some.
    @discardableResult
    private func ask(_ line: Line, _ packets: String? = nil) async throws -> String {
        var address = "\(line.server)/ws/socket.io/?EIO=4&transport=polling&t=\(UInt32.random(in: 0 ... .max))"
        if let session = line.session { address += "&sid=\(session)" }
        guard let url = URL(string: address) else { throw Broken() }
        var request = URLRequest(url: url, timeoutInterval: packets == nil ? line.patience : 30)
        if let packets {
            request.httpMethod = "POST"
            request.httpBody = Data(packets.utf8)
            request.setValue("text/plain;charset=UTF-8", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await wire.send(request)
        guard response.statusCode == 200 else { throw Broken() }
        return String(decoding: data, as: UTF8.self)
    }

    private func receive(_ packet: Substring, on line: Line) throws {
        let rest = packet.dropFirst()
        switch packet.first {
        case "0":
            guard let hello = Self.parse(rest) as? Object, let session = hello["sid"] as? String else { throw Broken() }
            line.session = session
            if let interval = hello["pingInterval"] as? Double, let timeout = hello["pingTimeout"] as? Double {
                line.patience = (interval + timeout) / 1000
            }
            Task {
                let token = try? await token()
                send("40" + Self.json(token.map { ["token": $0] } ?? [:]), on: line)
            }
        case "1": throw Broken()
        case "2": send("3\(rest)", on: line)
        case "4": try hear(rest, on: line)
        default: break
        }
    }

    private func hear(_ message: Substring, on line: Line) throws {
        let number = message.dropFirst().prefix { $0.isASCII && $0.isNumber }
        let content = message.dropFirst(1 + number.count)
        switch message.first {
        case "0":
            guard let name = (Self.parse(content) as? Object)?["sid"] as? String else { throw Broken() }
            line.name = name
            renew()
            keepUp(line)
        case "2":
            var event: Object = ["text": String(content)]
            if !number.isEmpty {
                asked += 1
                line.questions[asked] = String(number)
                event["ack"] = asked
            }
            lastNews = .now
            events.add(event)
        case "3": // What the server says to `user-join`: who we are, or nothing.
            let user = (Self.parse(content) as? [Any])?.first as? Object
            if line === self.line { setId(user?["id"] is String ? line.name : nil) }
        default: throw Broken() // It hung up, or didn't let us in.
        }
    }

    /// Keeps us listed as connected, and the sign-in from running out.
    private func keepUp(_ line: Line) {
        line.heartbeat?.cancel()
        line.heartbeat = Task {
            while (try? await Task.sleep(for: .seconds(25))) != nil {
                send("42" + Self.json(["heartbeat", Object()]), on: line)
                if id == nil { renew() } else { _ = try? await token() }
            }
        }
    }

    /// One request at a time, or they could overtake each other.
    private func send(_ packet: String, on line: Line) {
        guard line === self.line else { return }
        line.outbox.append(packet)
        guard !line.isSending else { return }
        line.isSending = true
        Task {
            while !line.outbox.isEmpty, line === self.line {
                let packets = line.outbox.joined(separator: String(Self.separator))
                line.outbox = []
                do {
                    try await ask(line, packets)
                } catch {
                    guard line === self.line else { return }
                    pause()
                    resume(after: .seconds(1))
                }
            }
            line.isSending = false
        }
    }

    private func drop(_ line: Line) {
        line.heartbeat?.cancel()
        guard line === self.line else { return }
        self.line = nil
        setId(nil)
    }

    private func setId(_ id: String?) {
        guard self.id != id else { return }
        events.flush()
        self.id = id
        tell(["id": id as Any? ?? NSNull()])
        joinArtifact() // The server has forgotten about it in the meantime.
    }

    private static func json(_ value: Any) -> String {
        (try? JSONSerialization.data(withJSONObject: value)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    private static func parse(_ text: Substring) -> Any? {
        try? JSONSerialization.jsonObject(with: Data(text.utf8))
    }
}
