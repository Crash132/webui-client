import Foundation
import Testing
@testable import Yavlo

/// The server's side of `Live`. The messages are what python-socketio sent, which is what Open WebUI runs on.
private final class LiveServer {
    /// What the app sent, apart from the requests that wait for news.
    private(set) var heard: [String] = []
    private(set) var connections = 0
    private var news: [String] = []

    func say(_ packet: String) { news.append(packet) }

    func answer(_ request: LocalServer.Request) async -> LocalServer.Response {
        guard request.path.contains("sid=") else {
            connections += 1
            news = []
            return .json(#"0{"sid":"session\#(connections)","upgrades":["websocket"],"pingTimeout":20000,"pingInterval":25000,"maxPayload":1000000}"#)
        }
        // An earlier connection is gone.
        guard request.path.hasSuffix("sid=session\(connections)") else { return .json("Invalid session", status: 400) }
        if request.method == "POST" {
            for packet in request.body.split(separator: "\u{1e}").map(String.init) {
                heard.append(packet)
                if packet.hasPrefix("40") { say(#"40{"sid":"name\#(connections)"}"#) }
                if packet.hasPrefix("420") { say(packet.contains(#""token":"secret""#) ? #"430[{"id":"1","name":"Me"}]"# : "430[]") }
            }
            return .json("OK")
        }
        let connection = connections
        while news.isEmpty, connection == connections { try? await Task.sleep(for: .milliseconds(10)) }
        guard connection == connections else { return .json("Invalid session", status: 400) }
        defer { news = [] }
        return .json(news.joined(separator: "\u{1e}"))
    }
}

private func until(_ what: String, _ isSo: () -> Bool) async throws {
    for _ in 0..<3000 {
        if isSo() { return }
        try await Task.sleep(for: .milliseconds(10))
    }
    Issue.record("Still waiting for \(what)")
    throw CancellationError()
}

/// A client signed in to `server`, which gets everything that isn't about signing in.
private func signedIn(version: String, _ answer: @escaping (LocalServer.Request) async -> LocalServer.Response) async throws -> (Client, LocalServer) {
    let server = try await LocalServer { request in
        switch request.path {
        case "/api/config": .json(#"{"name": "Test", "version": "\#(version)", "features": {"auth": true}}"#)
        case "/api/v1/auths/signin": .json(#"{"token": "secret"}"#)
        case "/api/v1/auths/": .json(me)
        default: await answer(request)
        }
    }
    let client = Client(store: freshStore())
    _ = try await client.connect([server.url])
    _ = try await client.signIn(["method": "password", "email": "me@example.com", "password": "x"])
    return (client, server)
}

@Suite(.serialized)
struct ReplyTests {
    // MARK: - From older servers

    @Test func aReplyComesInBitByBit() async throws {
        let stream = "data: {\"a\": \"é\"}\n\ndata: {\"b\": 2}\n\ndata: [DONE]"
        // The first part ends in the middle of the é.
        let all = Data(stream.utf8), cut = all.firstIndex(of: 0xC3)! + 1
        var told: [Object] = []
        let (client, _) = try await signedIn(version: "0.9.0") { _ in
            .init(
                headers: ["Content-Type": "text/event-stream; charset=utf-8"],
                parts: [all[..<cut], all[cut..<(cut + 8)], all[(cut + 8)...]].map { Data($0) }, mayEnd: { !told.isEmpty })
        }
        client.startChat("one", body: #"{"stream": true}"#) { told.append($0) }
        try await until("the end") { told.last?["end"] != nil }
        #expect(told.last?["end"] is NSNull)
        #expect(told.compactMap { $0["text"] as? String }.joined() == stream)
        #expect(told.count > 2)
        #expect(told.allSatisfy { $0["id"] as? String == "one" })
    }

    @Test func otherAnswersComeInWhole() async throws {
        let (client, server) = try await signedIn(version: "0.9.0") { _ in .json(#"{"choices": []}"#) }
        var told: [Object] = []
        client.startChat("one", body: "{}") { told.append($0) }
        try await until("the end") { told.last?["end"] != nil }
        #expect(told.first?["whole"] as? String == #"{"choices": []}"#)

        let answer = server.answer
        server.answer = { $0.path == "/api/chat/completions" ? .json(#"{"detail": "No such model"}"#, status: 400) : await answer($0) }
        told = []
        client.startChat("two", body: "{}") { told.append($0) }
        try await until("the refusal") { !told.isEmpty }
        #expect(told.count == 1)
        let end = told[0]["end"] as? Object
        #expect(end?["status"] as? Int == 400)
        #expect((end?["body"] as? String)?.contains("No such model") == true)
    }

    @Test func aStoppedReplyIsNotHeardOfAgain() async throws {
        let words = (0..<20).map { Data("data: \($0)\n\n".utf8) }
        let (client, _) = try await signedIn(version: "0.9.0") { _ in .init(headers: ["Content-Type": "text/event-stream"], parts: words) }
        var told: [Object] = []
        client.startChat("one", body: "{}") { told.append($0) }
        try await until("the first words") { !told.isEmpty }
        client.stopChat("one")
        try await Task.sleep(for: .milliseconds(100)) // What had already come in may still follow.
        let count = told.count
        try await Task.sleep(for: .milliseconds(500))
        #expect(told.count == count)
        #expect(told.allSatisfy { $0["end"] == nil })
    }

    @Test(arguments: ["/api/chat/completions", "/api/v1/chats/new"])
    func aMessageIsNeverSentTwice(path: String) async throws {
        let (client, server) = try await signedIn(version: "0.9.0") { request in
            request.method == "POST" ? .init(isMissing: true) : .json("[]")
        }
        server.keepsConnections = true
        // These share connections, though not always the same one.
        for _ in 1...10 { _ = try await client.request("GET", "/api/one", body: nil) }
        let used = server.asked.map(\.connection)
        #expect(Set(used).count < used.count)

        let silence = await failure { try await client.request("POST", path, body: "{}") }
        #expect(silence?.isSilence == true)
        try await Task.sleep(for: .milliseconds(500))
        let sent = server.asked.filter { $0.path == path }
        #expect(sent.count == 1)
        // One that is already in use may turn out to be closed.
        #expect(sent.allSatisfy { !used.contains($0.connection) })
    }

    /// A server closes connections that it hasn't heard from in a while. That can be just when the app sends something.
    @Test func nothingIsLostWithAnOldConnection() async throws {
        var used: Set<Int> = []
        let (client, server) = try await signedIn(version: "0.9.0") { request in
            used.insert(request.connection).inserted ? .json("[]") : .init(isMissing: true)
        }
        server.keepsConnections = true
        for method in ["GET", "GET", "POST", "GET", "DELETE", "GET"] {
            #expect(try await client.request(method, "/api/one", body: nil) == "[]", "\(method)")
        }
        #expect(server.asked.filter { ["POST", "DELETE"].contains($0.method) && $0.path == "/api/one" }.count == 2)
    }

    // MARK: - The live connection

    @Test func newsComesInAndQuestionsAreAnswered() async throws {
        let live = LiveServer()
        let (client, _) = try await signedIn(version: "0.14.3", live.answer)
        var told: [Object] = []
        client.live.tell = { told.append($0) }
        try await until("the connection") { client.live.id != nil }
        #expect(client.live.id == "name1")
        #expect(live.heard.first == #"40{"token":"secret"}"#)

        told = []
        live.say(#"42["events",{"data":{"type":"one"}}]"#)
        live.say(#"427["events",{"data":{"type":"confirmation"}}]"#)
        try await until("the events") { !told.isEmpty }
        let events = told[0]["events"] as? [Object]
        #expect(events?.compactMap { $0["text"] as? String } == [#"["events",{"data":{"type":"one"}}]"#, #"["events",{"data":{"type":"confirmation"}}]"#])
        #expect(events?.first?["ack"] == nil)
        let question = try #require(events?.last?["ack"] as? Int)
        client.live.answer(question, "true")
        client.live.answer(question, "false")
        try await until("the answer") { live.heard.contains("437[true]") }

        live.say(#"428["events",{"data":{"type":"execute"}}]"#)
        live.say("2")
        try await until("the sign of life") { live.heard.contains("3") }
        client.forgetPage()
        try await until("the refusal") { live.heard.contains { $0.hasPrefix(#"438[{"error""#) } }
        #expect(!live.heard.contains("437[false]"))
        client.live.stop()
    }

    @Test func itConnectsAgain() async throws {
        let live = LiveServer()
        let (client, _) = try await signedIn(version: "0.14.3", live.answer)
        var ids: [String?] = []
        client.live.tell = { if let id = $0["id"] { ids.append(id as? String) } }
        try await until("the connection") { client.live.id == "name1" }
        // The server hangs up.
        live.say("41")
        try await until("another connection") { client.live.id == "name2" }

        // The app leaves the screen, and comes back.
        client.live.pause()
        #expect(client.live.id == nil)
        try await until("the goodbye") { live.heard.last == "1" }
        try await Task.sleep(for: .seconds(2))
        #expect(live.connections == 2)
        client.comeBack()
        try await until("a third connection") { client.live.id == "name3" }
        #expect(Array(ids.suffix(4)) == [nil, "name2", nil, "name3"])

        await client.signOut()
        #expect(client.live.id == nil)
        #expect(!client.live.isOn)
    }

    @Test func thereIsNoneWhereItIsOfNoUse() async throws {
        let (older, _) = try await signedIn(version: "0.13.9") { _ in .json("[]") }
        #expect(!older.live.isOn)

        // The server takes no API keys there.
        let (client, _) = try await signedIn(version: "0.14.0") { _ in .json("[]", status: 400) }
        #expect(client.live.isOn)
        await client.signOut()
        _ = try await client.signIn(["method": "apikey", "key": "secret"])
        #expect(!client.live.isOn)
    }
}
