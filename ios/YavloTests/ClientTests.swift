import Foundation
import Testing
@testable import Yavlo

private let config = #"{"name": "Test", "version": "0.14.3", "features": {"auth": true}}"#
private let sessions = #"{"name": "Test", "version": "0.14.3", "features": {"auth": true, "auth_sessions": true}}"#
let me = #"{"id": "1", "name": "Me", "email": "me@example.com", "role": "user", "token": "secret"}"#

/// Each has settings and a sign-in of its own.
func freshStore() -> Store { Store(profile: "test-\(UUID().uuidString)") }

/// A server with one account, where every request but the first needs `token`.
private func server(token: String = "key") async throws -> LocalServer {
    try await LocalServer { request in
        if request.path == "/api/config" { return .json(config) }
        guard request.token == "Bearer \(token)" else { return .json(#"{"detail": "Not signed in"}"#, status: 401) }
        return .json(request.path == "/api/v1/auths/" ? me : "[]")
    }
}

func failure(_ run: () async throws -> Any) async -> Failure? {
    do { _ = try await run() } catch { return Failure(error) }
    return nil
}

@Suite(.serialized)
struct ClientTests {
    @Test func signsInAndIsStillSignedInNextTime() async throws {
        let server = try await server()
        let store = freshStore()
        let client = Client(store: store)
        _ = try await client.connect([server.url])
        #expect(client.user == nil)
        _ = try await client.signIn(["method": "apikey", "key": " key\n"])
        #expect(client.user?["name"] as? String == "Me")
        #expect(try await client.request("GET", "/api/v1/chats/", body: nil) == "[]")

        // The page gets to know about the account, but not the token.
        #expect(client.user?["token"] == nil)
        let account = try await client.request("GET", "/api/v1/auths/", body: nil)
        #expect(account.contains("Me") && !account.contains("secret"))

        let next = Client(store: store)
        await next.resume()
        #expect(next.problem == nil)
        #expect(next.user?["name"] as? String == "Me")

        await next.signOut()
        #expect(store.auth == nil)
    }

    @Test func theKeychainKeepsTheSignIn() {
        let profile = "test-\(UUID().uuidString)"
        Store(profile: profile).setAuth(.token("secret"))
        #expect(Store(profile: profile).auth == .token("secret"))
        Store(profile: profile).setAuth(nil)
        #expect(Store(profile: profile).auth == nil)
    }

    @Test func aWrongKeyIsNotKept() async throws {
        let server = try await server()
        let store = freshStore()
        let client = Client(store: store)
        _ = try await client.connect([server.url])
        let refused = await failure { try await client.signIn(["method": "apikey", "key": "wrong"]) }
        #expect(refused?.status == 401)
        #expect(refused?.body?.contains("Not signed in") == true)
        #expect(store.auth == nil)
    }

    @Test func asksForTheCodeOfATwoStepSignIn() async throws {
        var codes: [Object] = []
        let server = try await LocalServer { request in
            switch request.path {
            case "/api/config": return .json(sessions)
            case "/api/v1/auths/ldap": return .json(#"{"next_step": "verify", "challenge_token": "c1", "expires_in": 300}"#)
            case "/api/v1/auths/mfa/verify":
                codes.append((try? JSONSerialization.jsonObject(with: Data(request.body.utf8)) as? Object) ?? [:])
                return codes.count == 1 ? .json(#"{"detail": "Invalid or already used code."}"#, status: 401) : .json(#"{"token": "first"}"#)
            case "/api/v1/auths/sessions": return .json(#"{"token": "new", "refresh_token": "r1", "expires_at": \#(Date.now.timeIntervalSince1970 + 3600)}"#)
            default: return request.token == "Bearer new" ? .json(me) : .json("{}", status: 401)
            }
        }
        let store = freshStore()
        let client = Client(store: store)
        _ = try await client.connect([server.url])
        let first = try await client.signIn(["method": "ldap", "user": "me", "password": "x"])
        #expect(first["status"] as? String == "mfa")
        #expect(server.asked.last?.body.contains(#""user":"me""#) == true)
        #expect(store.auth == nil)

        // After a wrong code there is another try.
        let refused = await failure { try await client.verifyCode("000000", recovery: false) }
        #expect(refused?.body?.contains("already used") == true)
        let second = try await client.verifyCode("abc", recovery: true)
        #expect(second["status"] as? String == "ok")
        #expect(store.auth?.token == "new")
        #expect(codes.map { $0["code"] as? String } == ["000000", "abc"])
        #expect(codes.map { $0["recovery"] as? Bool } == [false, true])
        #expect(codes.allSatisfy { $0["challenge_token"] as? String == "c1" })
    }

    @Test func anotherServerNeverGetsTheSignIn() async throws {
        let first = try await server(), second = try await server()
        let store = freshStore()
        let client = Client(store: store)
        _ = try await client.connect([first.url])
        _ = try await client.signIn(["method": "apikey", "key": "key"])
        _ = try await client.connect([second.url])
        #expect(store.auth == nil)
        #expect(client.user == nil)
        #expect(second.asked.allSatisfy { $0.token == nil })
    }

    @Test func redirectsStayOnTheServer() async throws {
        let elsewhere = try await server(), server = try await server()
        let client = Client(store: freshStore())
        _ = try await client.connect([server.url])
        _ = try await client.signIn(["method": "apikey", "key": "key"])

        let answer = server.answer
        server.answer = { request in
            switch request.path {
            case "/api/away": .redirect(elsewhere.url + "/api/stolen", status: 307)
            case "/api/near": .redirect("/api/there")
            default: await answer(request)
            }
        }
        let refused = await failure { try await client.request("POST", "/api/away", body: #"{"secret": 1}"#) }
        #expect(refused?.message.contains(elsewhere.url) == true)
        #expect(elsewhere.asked.isEmpty)
        // Within the server the sign-in goes along.
        #expect(try await client.request("GET", "/api/near", body: nil) == "[]")
        #expect(server.asked.last?.path == "/api/there")
    }

    @Test func aSessionIsRenewedOnceForEverythingThatWaits() async throws {
        var current = "old", renewals = 0
        let server = try await LocalServer { request in
            switch request.path {
            case "/api/config": return .json(sessions)
            case "/api/v1/auths/signin": return .json(#"{"token": "first"}"#)
            case "/api/v1/auths/sessions": return .json(#"{"token": "old", "refresh_token": "r1", "expires_at": \#(Date.now.timeIntervalSince1970 + 3600)}"#)
            case "/api/v1/auths/sessions/refresh":
                renewals += 1
                current = "new"
                return .json(#"{"token": "new", "refresh_token": "r2", "expires_at": \#(Date.now.timeIntervalSince1970 + 3600)}"#)
            default:
                guard request.token == "Bearer \(current)" else { return .json("{}", status: 401) }
                return .json(request.path == "/api/v1/auths/" ? me : "[]")
            }
        }
        let store = freshStore()
        let client = Client(store: store)
        _ = try await client.connect([server.url])
        _ = try await client.signIn(["method": "password", "email": "me@example.com", "password": "x"])
        current = "another"
        async let one = client.request("GET", "/api/one", body: nil)
        async let two = client.request("GET", "/api/two", body: nil)
        #expect(try await [one, two] == ["[]", "[]"])
        #expect(renewals == 1)
        #expect(store.auth?.token == "new")
    }

    @Test func uploadsAFileThatCameInParts() async throws {
        let server = try await server()
        let client = Client(store: freshStore())
        _ = try await client.connect([server.url])
        _ = try await client.signIn(["method": "apikey", "key": "key"])
        try client.addToUpload("1", Data("first ".utf8).base64EncodedString())
        try client.addToUpload("2", Data("another file".utf8).base64EncodedString())
        try client.addToUpload("1", Data("second".utf8).base64EncodedString())
        #expect(try await client.upload("1", "/api/v1/files/", type: "multipart/form-data; boundary=x") == "[]")
        let sent = server.asked.last
        #expect(sent?.method == "POST")
        #expect(sent?.path == "/api/v1/files/")
        #expect(sent?.body == "first second")
        #expect(sent?.headers["content-type"] == "multipart/form-data; boundary=x")
        #expect(sent?.token == "Bearer key")
        // It is gone now.
        #expect(await failure { try await client.upload("1", "/api/v1/files/", type: "") } != nil)
    }

    @Test func triesTheNextAddressWhenTheFirstHasNoServer() async throws {
        let server = try await server()
        let client = Client(store: freshStore())
        // It doesn't speak HTTPS.
        _ = try await client.connect([server.url.replacing("http:", with: "https:"), server.url])
        #expect(client.server?.url == server.url)
    }

    /// iOS asks about the local network on a real iPhone only, so this can't try the rest.
    @Test func iosIsNotBlamedForAServerThatIsDown() async throws {
        #expect(try await LocalNetwork.mayReach("http://127.0.0.1:9") == nil)
    }

    @Test func saysWhenItIsNotOpenWebUI() async throws {
        let server = try await LocalServer { _ in .json("<html>") }
        let client = Client(store: freshStore())
        // The answer counts for more than the silence of the address after it.
        let refused = await failure { try await client.connect([server.url, "http://127.0.0.1:9"]) }
        #expect(refused?.message == "Something answered there, but it isn't an Open WebUI server.")
    }
}
