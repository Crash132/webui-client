import Foundation
import Network

/// A web server on this computer that answers with whatever a test says, and remembers what it was asked.
final class LocalServer {
    struct Request {
        var method = "", path = "", headers: [String: String] = [:], body = ""
        var token: String? { headers["authorization"] }
    }
    struct Response {
        var status = 200, headers: [String: String] = [:], body = ""
        static func json(_ body: String, status: Int = 200) -> Response { Response(status: status, body: body) }
        static func redirect(_ to: String, status: Int = 302) -> Response { Response(status: status, headers: ["Location": to]) }
    }

    private(set) var asked: [Request] = []
    var answer: (Request) -> Response
    private let listener: NWListener
    var url: String { "http://127.0.0.1:\(listener.port!.rawValue)" }

    init(_ answer: @escaping (Request) -> Response) async throws {
        self.answer = answer
        listener = try NWListener(using: .tcp)
        listener.newConnectionHandler = { connection in
            MainActor.assumeIsolated {
                connection.start(queue: .main)
                self.read(connection, Data())
            }
        }
        await withCheckedContinuation { (ready: CheckedContinuation<Void, Never>) in
            listener.stateUpdateHandler = { if case .ready = $0 { ready.resume() } }
            listener.start(queue: .main)
        }
    }

    func stop() { listener.cancel() }

    private func read(_ connection: NWConnection, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { data, _, done, _ in
            MainActor.assumeIsolated {
                let all = before + (data ?? Data())
                if let request = Self.parse(all) { self.reply(connection, request) }
                else if !done, data != nil { self.read(connection, all) }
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

    private func reply(_ connection: NWConnection, _ request: Request) {
        asked.append(request)
        let response = answer(request)
        let headers = response.headers.merging(["Content-Length": String(response.body.utf8.count), "Connection": "close"]) { $1 }
        let head = "HTTP/1.1 \(response.status) Test\r\n" + headers.map { "\($0): \($1)\r\n" }.joined() + "\r\n"
        connection.send(content: Data((head + response.body).utf8), completion: .contentProcessed { _ in connection.cancel() })
    }
}
