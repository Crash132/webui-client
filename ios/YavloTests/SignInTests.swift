import CryptoKit
import Foundation
import Testing
@testable import Yavlo

/// Stands in for the browser, and for whoever signs in there or changes their mind.
private final class Pages: SignInPages {
    var answer: (URL) async throws -> URL = { _ in throw await SignInSheets.cancelled }
    func browse(_ url: URL) async throws -> URL { try await answer(url) }
    func token(from server: URL) async throws -> String { "secret" }
    func cancel() {}
}

/// Asks like a browser, but shows where it is sent instead of going there.
private final class Browser: NSObject, URLSessionTaskDelegate {
    func open(_ address: String) async throws -> (status: Int, next: URL?) {
        let (_, response) = try await URLSession(configuration: .ephemeral).data(for: URLRequest(url: URL(string: address)!), delegate: self)
        let answer = response as! HTTPURLResponse
        return (answer.statusCode, answer.value(forHTTPHeaderField: "Location").flatMap { URL(string: $0) })
    }

    nonisolated func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest: URLRequest
    ) async -> URLRequest? { nil }
}

@Suite(.serialized)
struct SignInTests {
    @Test func signsInWithTheBrowser() async throws {
        var asked: [String: String] = [:], traded: [String: String] = [:]
        let server = try await LocalServer { request in
            let body = (try? JSONSerialization.jsonObject(with: Data(request.body.utf8)) as? [String: String]) ?? [:]
            switch request.path {
            case "/api/config": return .json(#"{"name": "Test", "version": "0.14.3", "features": {"auth": true, "auth_sessions": true}}"#)
            case "/api/v1/auths/sessions/requests":
                asked = body
                return .json(#"{"session_id": "s1"}"#)
            case "/api/v1/auths/sessions/exchange":
                traded = body
                return .json(#"{"token": "new", "refresh_token": "r1", "expires_at": \#(Date.now.timeIntervalSince1970 + 3600)}"#)
            default: return request.token == "Bearer new" ? .json(me) : .json("{}", status: 401)
            }
        }
        let store = freshStore()
        let client = Client(store: store)
        _ = try await client.connect([server.url])

        let pages = Pages(), browser = Browser()
        var opened: URL?
        pages.answer = { url in
            opened = url
            let back = asked["redirect_uri"]!, state = asked["state"]!
            // Someone else's answer doesn't count.
            #expect(try await browser.open("\(back)?code=stolen&state=wrong").status == 400)
            #expect(try await browser.open("\(back)?state=\(state)").status == 400)
            return try #require(try await browser.open("\(back)?code=c%2F1&state=\(state)").next)
        }
        _ = try await client.signIn(on: pages)
        #expect(client.user?["name"] as? String == "Me")
        #expect(store.auth?.token == "new")
        #expect(opened?.absoluteString == "\(server.url)/auth/sessions/s1")
        #expect(asked["redirect_uri"]?.hasPrefix("http://127.0.0.1:") == true)
        #expect(traded["code"] == "c/1")
        #expect(traded["session_id"] == "s1")
        #expect(traded["redirect_uri"] == asked["redirect_uri"])
        // Only whoever began this can finish it.
        let digest = Data(SHA256.hash(data: Data(traded["code_verifier"]!.utf8))).base64EncodedString()
        #expect(digest.replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "") == asked["code_challenge"])

        // After that, nobody answers there anymore.
        let late = await failure { try await browser.open("\(asked["redirect_uri"]!)?code=1&state=\(asked["state"]!)") }
        #expect(late != nil)
    }

    @Test func takesTheTokenOfAnOlderServer() async throws {
        let server = try await LocalServer { request in
            if request.path == "/api/config" { return .json(#"{"name": "Test", "version": "0.6.5", "features": {"auth": true}}"#) }
            return request.token == "Bearer secret" ? .json(me) : .json("{}", status: 401)
        }
        let store = freshStore()
        let client = Client(store: store)
        _ = try await client.connect([server.url])
        _ = try await client.signIn(on: Pages())
        #expect(client.user?["name"] as? String == "Me")
        #expect(store.auth == .token("secret"))
    }

    @Test func aCancelledSignInLeavesNothingBehind() async throws {
        let server = try await LocalServer { request in
            .json(request.path == "/api/config" ? #"{"name": "Test", "version": "0.14.3", "features": {"auth": true, "auth_sessions": true}}"# : #"{"session_id": "s1"}"#)
        }
        let store = freshStore()
        let client = Client(store: store)
        _ = try await client.connect([server.url])
        let refused = await failure { try await client.signIn(on: Pages()) }
        #expect(refused?.message == "Sign-in was cancelled.")
        #expect(store.auth == nil)
    }
}
