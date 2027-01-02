import Foundation
import Network

/// A web server on this computer that answers with whatever a test says, and remembers what it was asked.
final class LocalServer {
    struct Request {
        var method = "", path = "", headers: [String: String] = [:], body = ""
        /// Counts the connections, to tell which requests shared one.
        var connection = 0
        var token: String? { headers["authorization"] }
    }
    struct Response {
        var status = 200, headers: [String: String] = [:], body = ""
        /// The body in parts, with some time in between. The last one waits until it may be sent.
        var parts: [Data] = [], mayEnd: () -> Bool = { true }
        /// Hangs up instead of answering.
        var isMissing = false
        static func json(_ body: String, status: Int = 200) -> Response { Response(status: status, body: body) }
        static func redirect(_ to: String, status: Int = 302) -> Response { Response(status: status, headers: ["Location": to]) }
    }

    private(set) var asked: [Request] = []
    var answer: (Request) async -> Response
    /// Whether connections can be used for more than one request.
    var keepsConnections = false
    private var connections = 0
    private let listener: NWListener
    var url: String { "http://127.0.0.1:\(listener.port!.rawValue)" }

    init(_ answer: @escaping (Request) async -> Response) async throws {
        self.answer = answer
        listener = try NWListener(using: .tcp)
        listener.newConnectionHandler = { connection in
            MainActor.assumeIsolated {
                connection.start(queue: .main)
                self.connections += 1
                self.read(connection, self.connections, Data())
            }
        }
        await withCheckedContinuation { (ready: CheckedContinuation<Void, Never>) in
            listener.stateUpdateHandler = { if case .ready = $0 { ready.resume() } }
            listener.start(queue: .main)
        }
    }

    func stop() { listener.cancel() }

    private func read(_ connection: NWConnection, _ number: Int, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { data, _, done, _ in
            MainActor.assumeIsolated {
                let all = before + (data ?? Data())
                if var request = Self.parse(all) {
                    request.connection = number
                    self.asked.append(request)
                    Task { await self.reply(connection, request) }
                } else if !done, data != nil {
                    self.read(connection, number, all)
                }
            }
        }
    }

    private static func parse(_ data: Data) -> Request? {
        guard let end = data.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let lines = String(decoding: data[..<end.lowerBound], as: UTF8.self).components(separatedBy: "\r\n")
        let first = lines[0].split(separator: " ").map(String.init)
        var request = Request(method: first[0], path: first[1])
        for line in lines.dropFirst() {
            let parts = line.split(separator: ":", maxSplits: 1).map { $0.trimmingCharacters(in: .whitespaces) }
            request.headers[parts[0].lowercased()] = parts.count > 1 ? parts[1] : ""
        }
        let body = data[end.upperBound...]
        guard body.count >= Int(request.headers["content-length"] ?? "0")! else { return nil }
        request.body = String(decoding: body, as: UTF8.self)
        return request
    }

    private func reply(_ connection: NWConnection, _ request: Request) async {
        let response = await answer(request)
        guard !response.isMissing else { return connection.cancel() }
        var headers = response.headers
        headers["Connection"] = keepsConnections ? "keep-alive" : "close"
        if response.parts.isEmpty { headers["Content-Length"] = String(response.body.utf8.count) }
        let head = "HTTP/1.1 \(response.status) Test\r\n" + headers.map { "\($0): \($1)\r\n" }.joined() + "\r\n"
        connection.send(content: Data((head + response.body).utf8), completion: .contentProcessed { _ in })
        for (index, part) in response.parts.enumerated() {
            repeat { try? await Task.sleep(for: .milliseconds(100)) } while index == response.parts.count - 1 && !response.mayEnd()
            connection.send(content: part, completion: .contentProcessed { _ in })
        }
        if keepsConnections, response.parts.isEmpty { return read(connection, request.connection, Data()) }
        connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in connection.cancel() })
    }
}
