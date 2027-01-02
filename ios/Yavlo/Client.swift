import CryptoKit
import UIKit

struct Server {
    let url: String
    /// What GET /api/config says, for the page.
    let config: Object

    var forPage: Object { ["url": url, "config": config] }
    /// Whether sign-ins are short-lived and can be renewed.
    var hasSessions: Bool { (config["features"] as? Object)?["auth_sessions"] as? Bool == true }
    /// Whether it runs whole replies itself, and reports on them over `Live`. As in src/shared/native.ts.
    var runsReplies: Bool {
        let version = (config["version"] as? String ?? "").split(separator: ".").map { Int($0.prefix { $0.isNumber }) ?? 0 }
        return (version.first ?? 0) > 0 || (version.dropFirst().first ?? 0) >= 14
    }
}

/// What the server answers when someone signs in.
private struct TokenReply: Decodable {
    var token: String?
    var expires_at: Double?
    var refresh_token: String?
    var next_step: String?
    var challenge_token: String?
    /// What it calls a sign-in that someone is to finish in the browser.
    var session_id: String?
}

/// Everything that talks to the Open WebUI server, like src/main/client.ts on the desktop. Tokens never get to the page.
///
/// All of it runs on the main actor, so as on the desktop, things can only change where there is an `await`.
final class Client {
    private(set) var server: Server?
    private(set) var user: Object?
    /// Why a saved sign-in could not be used right now, such as the server being offline.
    private(set) var problem: Failure?
    var onSignedOut: (String) -> Void = { _ in }

    let live: Live

    private let store: Store
    private let wire = Wire()
    /// Counts up with every sign-in, sign-out and change of server. Whatever waits for the server compares it before
    /// and after, because the answer may be about a sign-in, or even a server, that is no longer the current one.
    private var era = 0
    private var refreshing: (era: Int, done: Task<Void, any Error>)?
    private var challenge = ""
    private var chats: [String: Task<Void, Never>] = [:]
    /// What the page is handing over bit by bit, to be uploaded.
    private var uploads: [String: Data] = [:]
    private var errand = UIBackgroundTaskIdentifier.invalid

    /// How long an address that was typed without a scheme gets to answer over HTTPS before HTTP is tried as well.
    private static let httpsHeadStart = Duration.seconds(2)

    init(store: Store) {
        self.store = store
        wire.trusts = { store.trusts($0) }
        live = Live(wire: wire)
        live.token = { [weak self] in
            guard let self else { throw CancellationError() }
            return try await freshToken()
        }
    }

    // MARK: - Requests

    private func prepare(
        _ path: String, method: String = "GET", json: Data? = nil, token: String? = nil, timeout: TimeInterval = 30, base: String? = nil
    ) throws -> URLRequest {
        guard let base = base ?? server?.url, let home = URL(string: base) else { throw Failure(message: "Not connected to a server.") }
        guard let url = URL(string: base + path), url.origin == home.origin else { throw Failure(message: "Refused a request outside the server.") }
        var request = URLRequest(url: url, timeoutInterval: timeout)
        request.httpMethod = method
        if let json {
            request.httpBody = json
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        return request
    }

    private func send(
        _ path: String, method: String = "GET", json: Data? = nil, token: String? = nil, timeout: TimeInterval = 30, base: String? = nil
    ) async throws -> (Data, HTTPURLResponse) {
        // Sent twice, these would start two replies or chats.
        let once = method == "POST" && [Self.chatPath, "/api/v1/chats/new"].contains(path)
        return try await wire.send(prepare(path, method: method, json: json, token: token, timeout: timeout, base: base), once: once)
    }

    /// The body of an answer, if it is a good one.
    private func good(_ answer: (Data, HTTPURLResponse)) throws -> Data {
        let (data, response) = answer
        guard (200..<300).contains(response.statusCode) else {
            throw Failure(status: response.statusCode, body: String(decoding: data, as: UTF8.self))
        }
        return data
    }

    private func object(_ data: Data) throws -> Object {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? Object else { throw Failure(message: "The server's answer makes no sense.") }
        return object
    }

    private func post(_ path: String, _ body: Object, token: String? = nil) async throws -> TokenReply {
        let data = try good(await send(path, method: "POST", json: JSONSerialization.data(withJSONObject: body), token: token))
        guard let reply = try? JSONDecoder().decode(TokenReply.self, from: data) else { throw Failure(message: "The server's answer makes no sense.") }
        return reply
    }

    private func mustBe(_ era: Int) throws {
        if era != self.era { throw Failure(status: 401, message: "That was for an earlier sign-in.") }
    }

    /// How we are signed in, as long as that is still the sign-in from `era`.
    private func auth(from era: Int) throws -> Auth {
        guard let auth = store.auth else { throw Failure(status: 401, message: "You are signed out.") }
        try mustBe(era)
        return auth
    }

    /// The token to use now, renewed first if it is about to run out.
    private func freshToken() async throws -> String {
        let era = era
        let auth = try auth(from: era)
        guard case .session(let session) = auth, session.expiresAt.timeIntervalSinceNow < session.margin else { return auth.token }
        try await refresh(session.token)
        return try self.auth(from: era).token
    }

    /// A signed-in request, renewing the session when it has run out.
    private func fetch(_ path: String, method: String = "GET", json: Data? = nil, timeout: TimeInterval = 30) async throws -> (Data, HTTPURLResponse) {
        try await signedIn { token, base in
            try await send(path, method: method, json: json, token: token, timeout: timeout, base: base)
        }
    }

    private func signedIn<Answer>(
        _ ask: (_ token: String, _ base: String?) async throws -> (Answer, HTTPURLResponse)
    ) async throws -> (Answer, HTTPURLResponse) {
        let era = era
        let base = server?.url
        let token = try await freshToken()
        let auth = try auth(from: era)

        let answer = try await ask(token, base)
        _ = try self.auth(from: era)
        guard answer.1.statusCode == 401 else { return answer }
        // Open WebUI also answers 401 for things that don't exist, so ask it whether the sign-in itself is bad.
        let check = try await send(Self.accountPath, token: token, base: base)
        _ = try self.auth(from: era)
        guard check.1.statusCode == 401 else { return answer }
        switch auth {
        case .session:
            try await refresh(token)
            return try await ask(self.auth(from: era).token, base)
        // Some servers don't let API keys read the profile; that alone doesn't mean the key is bad.
        case .apiKey: return answer
        case .token:
            expire()
            throw Failure(status: 401, message: "Your sign-in has expired.")
        }
    }

    /// `stale` is the token the caller found lacking; if it has already been replaced there is nothing to do.
    private func refresh(_ stale: String) async throws {
        let era = era
        if let refreshing, refreshing.era == era { return try await refreshing.done.value }
        let done = Task {
            defer { if refreshing?.era == era { refreshing = nil } }
            guard case .session(var session) = store.auth, session.token == stale else { return }
            // Saved before sending: if the app dies mid-refresh, repeating the same ID gets the same answer.
            let refreshId = session.refreshId ?? UUID().uuidString.lowercased()
            session.refreshId = refreshId
            store.setAuth(.session(session))
            do {
                let reply = try await post("/api/v1/auths/sessions/refresh", ["refresh_token": session.refreshToken, "request_id": refreshId])
                guard era == self.era else { return }
                store.setAuth(try Self.session(from: reply))
                live.renew()
            } catch let failure as Failure {
                guard era == self.era else { return }
                guard [401, 403].contains(failure.status) else { throw failure }
                expire()
                throw Failure(status: 401, message: "Your sign-in has expired.")
            }
        }
        refreshing = (era, done)
        try await done.value
    }

    private func expire() {
        live.stop()
        store.setAuth(nil)
        user = nil
        onSignedOut("Your sign-in has expired. Sign in again to continue.")
    }

    private static let accountPath = "/api/v1/auths/"

    /// The account, without the token that the server puts in there too. The page mustn't get that.
    private func account(_ data: Data) throws -> Object {
        try object(data).filter { $0.key != "token" }
    }

    /// The server's answer as it is, for the page to read.
    func request(_ method: String, _ path: String, body: String?) async throws -> String {
        guard path.hasPrefix("/api/") else { throw Failure(message: "Refused a request outside the API.") }
        var data = try good(await fetch(path, method: method, json: body.map { Data($0.utf8) }, timeout: 120))
        if path == Self.accountPath { data = try JSONSerialization.data(withJSONObject: account(data)) }
        return String(decoding: data, as: UTF8.self)
    }

    /// A file from the server as a data: URL.
    func dataUrl(_ path: String) async throws -> String {
        guard path.hasPrefix("/api/") else { throw Failure(message: "Refused a request outside the API.") }
        let answer = try await fetch(path)
        let data = try good(answer)
        return "data:\(answer.1.mimeType ?? "application/octet-stream");base64,\(data.base64EncodedString())"
    }

    /// One of an artifact's own files. Its address works as the sign-in to it, so the token isn't needed and stays here.
    func artifactFile(_ path: String, method: String, range: String?) async throws -> (Data, HTTPURLResponse) {
        var request = try prepare(path, method: method, timeout: 120)
        request.setValue(range, forHTTPHeaderField: "Range")
        let (data, response) = try await wire.send(request)
        guard response.url == request.url else { throw Failure(message: "The server sent this request somewhere else.") }
        return (data, response)
    }

    func addToUpload(_ id: String, _ base64: String) throws {
        guard let data = Data(base64Encoded: base64) else { throw Failure(message: "This part of the file makes no sense.") }
        uploads[id, default: Data()].append(data)
    }

    /// Sends what has been handed over under this name. The answer is for the page to read.
    func upload(_ id: String, _ path: String, type: String) async throws -> String {
        guard let body = uploads.removeValue(forKey: id) else { throw Failure(message: "There is nothing to upload.") }
        guard path.hasPrefix("/api/") else { throw Failure(message: "Refused a request outside the API.") }
        let answer = try await signedIn { token, base in
            // The server may only answer after it has read all of a document.
            var request = try prepare(path, method: "POST", token: token, timeout: 3600, base: base)
            request.httpBody = body
            request.setValue(type, forHTTPHeaderField: "Content-Type")
            return try await wire.send(request)
        }
        return String(decoding: try good(answer), as: UTF8.self)
    }

    // MARK: - Replies

    private static let chatPath = "/api/chat/completions"

    /// Asks an older server for a reply. What comes in goes to `tell` under the names in ios/web/bridge.ts.
    func startChat(_ id: String, body: String, tell: @escaping (Object) -> Void) {
        chats[id] = Task {
            var end: Any = NSNull()
            do {
                try await chat(body) { tell(["id": id, $0: $1]) }
            } catch {
                end = Failure(error).forPage
            }
            guard !Task.isCancelled else { return }
            chats[id] = nil
            tell(["id": id, "end": end])
        }
    }

    private func chat(_ body: String, tell: @escaping (String, String) -> Void) async throws {
        let (pieces, response) = try await signedIn { token, base in
            // A model can take long to think before it says anything.
            try await wire.open(prepare(Self.chatPath, method: "POST", json: Data(body.utf8), token: token, timeout: 3600, base: base))
        }
        guard (200..<300).contains(response.statusCode), response.mimeType == "text/event-stream" else {
            var whole = ""
            for try await piece in pieces { whole += piece }
            return tell("whole", String(decoding: try good((Data(whole.utf8), response)), as: UTF8.self))
        }
        let batch = Batch { tell("text", $0.compactMap { $0["text"] as? String }.joined()) }
        defer { batch.flush() }
        for try await piece in pieces { batch.add(["text": piece]) }
    }

    func stopChat(_ id: String) {
        chats.removeValue(forKey: id)?.cancel()
    }

    /// The page is gone, and with it everything it was waiting for.
    func forgetPage() {
        for id in chats.keys { stopChat(id) }
        uploads = [:]
        live.declineAll()
    }

    /// iOS stops the app soon after it leaves the screen, and breaks its connections. It can ask for about half a minute
    /// more, which is enough for a look at another app, or for a file that is on its way to the server.
    func leaveScreen() {
        guard errand == .invalid else { return }
        errand = UIApplication.shared.beginBackgroundTask { [weak self] in
            self?.live.pause()
            self?.endErrand()
        }
        if errand == .invalid { live.pause() }
    }

    func comeBack() {
        endErrand()
        live.resume()
    }

    private func endErrand() {
        guard errand != .invalid else { return }
        UIApplication.shared.endBackgroundTask(errand)
        errand = .invalid
    }

    // MARK: - Connecting

    private static let configPath = "/api/config"

    /// Connects to the first of these addresses, best first, that has a server.
    func connect(_ candidates: [String]) async throws -> Object {
        let found: Server
        do {
            found = try await find(candidates)
        } catch let failure as Failure where failure.mayBeBarred {
            guard let isLetIn = try await LocalNetwork.mayReach(candidates.last ?? "") else { throw failure }
            guard isLetIn else { throw Failure(message: "iOS keeps Yavlo away from your own network. Allow it in Settings → Privacy & Security → Local Network, then try again.") }
            found = try await find(candidates)
        }
        let saved = store.serverUrl
        // The sign-in stays if it is the saved address that leads there.
        let moved = candidates.contains(saved) && URL(string: found.url)?.origin == URL(string: saved)?.origin
        if found.url != saved {
            live.stop()
            if !moved {
                era += 1
                store.setAuth(nil)
                user = nil
            }
            store.serverUrl = found.url
        }
        server = found
        problem = nil
        await resumeSignIn()
        return ["status": "ok", "server": (server ?? found).forPage, "user": user as Any? ?? NSNull()]
    }

    private enum News {
        case found(Server)
        case failed(Int, Failure)
        case waited(Int)
    }

    private func find(_ candidates: [String]) async throws -> Server {
        let (news, tell) = AsyncStream.makeStream(of: News.self)
        var tasks: [Task<Void, Never>] = []
        defer { for task in tasks { task.cancel() } }

        func start(_ index: Int) {
            guard index == tasks.count, candidates.indices.contains(index) else { return }
            let url = candidates[index]
            tasks.append(Task {
                // A refusal comes at once, but a firewall may never answer. Then the next address is tried alongside.
                let patience = Task {
                    try await Task.sleep(for: Self.httpsHeadStart)
                    tell.yield(.waited(index))
                }
                do {
                    tell.yield(.found(try await probe(url)))
                } catch {
                    tell.yield(.failed(index, Failure(error)))
                }
                patience.cancel()
            })
        }

        var failures: [Int: Failure] = [:]
        start(0)
        for await event in news {
            switch event {
            case .found(let server): return server
            case .waited(let index): start(index + 1)
            case .failed(let index, let failure):
                // HTTP must not be the way around a certificate that could be someone else's.
                if failure.certificate != nil { throw failure }
                failures[index] = failure
                start(index + 1)
                guard failures.count == candidates.count else { continue }
                // An answer says more than silence, and otherwise the last resort says more than the first guess.
                let all = failures.sorted { $0.key < $1.key }.map(\.value)
                throw all.first { !$0.isSilence } ?? all.last!
            }
        }
        throw CancellationError()
    }

    /// The address of a server, from that of its config.
    private static func base(of url: URL) -> String? {
        let text = url.absoluteString
        guard let end = text.range(of: "\(configPath)/?$", options: .regularExpression) else { return nil }
        return String(text[..<end.lowerBound])
    }

    private func probe(_ url: String) async throws -> Server {
        let data: Data, response: HTTPURLResponse
        do {
            (data, response) = try await send(Self.configPath, timeout: 12, base: url)
        } catch let refused as Redirected {
            let from = URL(string: url)!, to = refused.to
            if from.scheme == "https", to.scheme == "http" {
                throw Failure(message: "That address redirects to an unencrypted one. If you trust it, type it out with http://.")
            }
            // http → https on the same host, so sign-in goes there encrypted. Any other address could be anyone's.
            if from.scheme == "http", to.scheme == "https", to.host() == from.host(), let base = Self.base(of: to) {
                return try await probe(base)
            }
            throw refused
        }
        guard let config = try? object(data), config["features"] is Object else {
            throw Failure(status: response.statusCode, message: "Something answered there, but it isn't an Open WebUI server.")
        }
        // It may have moved to another path. Going there by way of the redirect would turn a sign-in into an ordinary GET.
        return Server(url: response.url.flatMap(Self.base) ?? url, config: config)
    }

    func trust(_ fingerprint: String, on host: String) { store.trust(fingerprint, on: host) }

    /// Picks up where the last run left off.
    func resume() async {
        guard !store.serverUrl.isEmpty else { return }
        do {
            _ = try await connect([store.serverUrl])
        } catch {
            problem = Failure(error)
        }
    }

    private func resumeSignIn() async {
        guard store.auth != nil else { return }
        let era = era
        do {
            _ = try await finish(era)
        } catch {
            guard era == self.era else { return }
            let failure = Failure(error)
            if failure.status == 401 { store.setAuth(nil) }
            problem = failure
        }
    }

    // MARK: - Sign-in

    private static func session(from reply: TokenReply) throws -> Auth {
        guard let token = reply.token, let refreshToken = reply.refresh_token else { throw Failure(message: "The server's answer makes no sense.") }
        let expiresAt = reply.expires_at.map { Date(timeIntervalSince1970: $0) } ?? Date(timeIntervalSinceNow: 600)
        // Servers can be set to very short sign-ins. Renewing those on every request would hit a rate limit.
        let margin = min(60, max(1, expiresAt.timeIntervalSinceNow / 3))
        return .session(.init(token: token, expiresAt: expiresAt, margin: margin, refreshToken: refreshToken))
    }

    /// Loads the account and the fuller config that signed-in users get.
    private func finish(_ era: Int) async throws -> Object {
        let auth = try auth(from: era)
        let account: Object
        do {
            account = try self.account(good(await fetch(Self.accountPath)))
        } catch {
            try mustBe(era)
            guard case .apiKey = auth else { throw error }
            // The key may be barred from the profile but still good for models.
            _ = try good(await fetch("/api/models"))
            account = ["id": "", "name": "API key", "email": "", "role": "user"]
        }
        try mustBe(era)
        user = account
        if account["role"] as? String == "pending" {
            store.setAuth(nil)
            user = nil
            throw Failure(status: 403, message: "Your account is waiting for an administrator to approve it.")
        }
        let config = try? object(good(await fetch(Self.configPath)))
        try mustBe(era)
        if let config, config["features"] is Object, let server { self.server = Server(url: server.url, config: config) }
        // The server doesn't take API keys here; without this, the page follows replies by asking for them.
        if case .apiKey = auth {} else if let server, server.runsReplies { live.start(server.url) }
        return account
    }

    private func accept(_ reply: TokenReply, _ era: Int) async throws -> Object {
        try mustBe(era)
        if reply.next_step == "verify", let challenge = reply.challenge_token {
            self.challenge = challenge
            return ["status": "mfa"]
        }
        if reply.next_step == "pending" { throw Failure(message: "Your account is waiting for an administrator to approve it.") }
        if reply.next_step != nil { throw Failure(message: "This account needs to set up two-step verification first. Use \"Sign in with browser\".") }
        guard let token = reply.token else { throw Failure(message: "The server didn't return a sign-in token. Try \"Sign in with browser\".") }
        challenge = ""
        store.setAuth(.token(token))
        if server?.hasSessions == true {
            // Trade the short-lived token for one that can be renewed.
            let renewable = try await post("/api/v1/auths/sessions", ["name": Self.deviceName], token: token)
            try mustBe(era)
            store.setAuth(try Self.session(from: renewable))
        }
        return ["status": "ok", "user": try await finish(era)]
    }

    private static var deviceName: String { "Yavlo on \(UIDevice.current.name)" }

    private func attempt(_ signIn: (_ era: Int) async throws -> Object) async throws -> Object {
        era += 1
        let era = era
        do {
            return try await signIn(era)
        } catch {
            guard era == self.era else { throw Failure(message: "Sign-in was cancelled.") }
            store.setAuth(nil)
            user = nil
            throw error
        }
    }

    /// `credentials` are as in src/shared/types.ts.
    func signIn(_ credentials: [String: String]) async throws -> Object {
        try await attempt { era in
            switch credentials["method"] {
            case "apikey":
                store.setAuth(.apiKey((credentials["key"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)))
                return ["status": "ok", "user": try await finish(era)]
            case "ldap":
                return try await accept(post("/api/v1/auths/ldap", ["user": credentials["user"] ?? "", "password": credentials["password"] ?? ""]), era)
            // Servers run with WEBUI_AUTH=false sign everyone in to one account, without either of these.
            default:
                let email = (credentials["email"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                return try await accept(post("/api/v1/auths/signin", ["email": email, "password": credentials["password"] ?? ""]), era)
            }
        }
    }

    /// For every way to sign in that only the server's own page has, such as with an account from somewhere else.
    func signIn(on pages: any SignInPages) async throws -> Object {
        try await attempt { era in
            guard let server, let home = URL(string: server.url) else { throw Failure(message: "Not connected to a server.") }
            let auth = server.hasSessions ? try await session(from: pages, home, era) : .token(try await pages.token(from: home))
            try mustBe(era)
            store.setAuth(auth)
            return ["status": "ok", "user": try await finish(era)]
        }
    }

    /// Recent servers hand the browser a code that works once, and only together with a secret that stays here.
    private func session(from pages: any SignInPages, _ home: URL, _ era: Int) async throws -> Auth {
        let state = Self.secret(), verifier = Self.secret()
        let callback = try await Callback(state: state)
        defer { callback.close() }
        let asked = try await post("/api/v1/auths/sessions/requests", [
            "name": Self.deviceName, "redirect_uri": callback.address, "state": state,
            "code_challenge": Self.base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
        ])
        guard let id = asked.session_id else { throw Failure(message: "The server's answer makes no sense.") }
        try mustBe(era)
        let end = try await pages.browse(home.appending(path: "auth/sessions/\(id)"))
        let code = URLComponents(url: end, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "code" }?.value ?? ""
        try mustBe(era)
        return try Self.session(from: try await post("/api/v1/auths/sessions/exchange", [
            "session_id": id, "code": code, "code_verifier": verifier, "redirect_uri": callback.address
        ]))
    }

    private static func secret() -> String { base64url(SymmetricKey(size: .init(bitCount: 384)).withUnsafeBytes { Data($0) }) }

    private static func base64url(_ data: Data) -> String {
        data.base64EncodedString().replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "")
    }

    func verifyCode(_ code: String, recovery: Bool) async throws -> Object {
        era += 1
        let era = era
        let reply = try await post("/api/v1/auths/mfa/verify", ["challenge_token": challenge, "code": code, "recovery": recovery])
        return try await accept(reply, era)
    }

    func signOut() async {
        era += 1
        live.stop()
        for id in chats.keys { stopChat(id) }
        let auth = store.auth
        store.setAuth(nil)
        user = nil
        // End it on the server too, but never hold up signing out here.
        if case .session(let session) = auth {
            _ = try? await send("/api/v1/auths/signout", method: "POST", token: session.token, timeout: 4)
        }
    }
}
