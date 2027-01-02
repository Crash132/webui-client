import WebKit

/// Answers the calls from ios/web/bridge.ts.
final class Bridge: NSObject, WKScriptMessageHandlerWithReply {
    weak var screen: Screen?
    private let client: Client
    private let store: Store
    private let pages = SignInSheets()
    private let notices = Notices()
    private var artifact: Artifact?
    /// Picks up where the last run left off. The page waits for it before it shows anything.
    private let resumed: Task<Void, Never>

    init(client: Client, store: Store) {
        self.client = client
        self.store = store
        resumed = Task { await client.resume() }
        super.init()
        pages.front = { [weak self] in self?.screen?.front }
        pages.trusts = { store.trusts($0) }
        client.onSignedOut = { [weak self] in
            self?.closeArtifact()
            self?.screen?.tell("signed-out", $0)
        }
        client.live.tell = { [weak self] in self?.screen?.tell("live", $0) }
    }

    func userContentController(
        _ controller: WKUserContentController, didReceive message: WKScriptMessage,
        replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
        // Only the app's own page may ask for things here.
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == PageFiles.scheme,
              let body = message.body as? Object, let call = body["call"] as? String, let args = body["args"] as? [Any]
        else { return replyHandler(nil, "Refused.") }
        Task {
            do {
                replyHandler(["ok": true, "value": try await answer(call, Arguments(args)) ?? NSNull()] as Object, nil)
            } catch {
                replyHandler(Failure(error).forPage, nil)
            }
        }
    }

    /// The page has to start over.
    func forgetPage() {
        closeArtifact()
        client.forgetPage()
    }

    func leaveScreen() {
        client.leaveScreen()
        screen?.tell("away", NSNull())
    }

    func comeBack() {
        client.comeBack()
        notices.comeBack()
        screen?.tell("back", NSNull())
    }

    func scrollArtifactToTop() { artifact?.scrollToTop() }

    private func answer(_ call: String, _ args: Arguments) async throws -> Any? {
        switch call {
        case "state":
            await resumed.value
            return [
                "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "",
                "serverUrl": store.serverUrl, "server": client.server?.forPage as Any? ?? NSNull(),
                "user": client.user as Any? ?? NSNull(), "problem": client.problem?.forPage as Any? ?? NSNull(),
                "settings": store.settings, "sites": store.sites, "liveId": client.live.id as Any? ?? NSNull()
            ] as Object
        case "connect": return try await client.connect(args.value(0))
        case "trustCertificate": client.trust(try args.value(1), on: try args.value(0))
        case "signIn": return try await client.signIn(args.value(0))
        case "verifyCode": return try await client.verifyCode(args.value(0), recovery: args.value(1))
        case "browserSignIn": return try await client.signIn(on: pages)
        case "cancelBrowserSignIn": pages.cancel()
        case "signOut":
            closeArtifact()
            await client.signOut()
        case "request": return try await client.request(args.value(0), args.value(1), body: args.optional(2))
        case "dataUrl": return try await client.dataUrl(args.value(0))
        case "addToUpload": try client.addToUpload(args.value(0), args.value(1))
        case "upload": return try await client.upload(args.value(0), args.value(1), type: args.value(2))
        case "startChat": try client.startChat(args.value(0), body: args.value(1)) { [weak self] in self?.screen?.tell("piece", $0) }
        case "stopChat": try client.stopChat(args.value(0))
        case "answerLive": try client.live.answer(args.value(0), args.value(1))
        case "declineLive": try client.live.decline(args.value(0))
        case "saveSettings":
            store.settings = try args.value(0)
            screen?.applyTheme()
        case "askToNotify": return await notices.ask()
        case "notify": await notices.tell(try args.value(0), try args.value(1))
        case "share":
            let file = try Screen.place(for: args.value(0))
            try Data(base64Encoded: args.value(1) as String)?.write(to: file)
            return await screen?.share(file)
        case "allowPictures": screen?.allowPictures(try args.value(0))
        case "openExternal":
            if let url = URL(string: try args.value(0)) { screen?.open(url) }

        // For ios/web/artifacts.ts.
        case "isPublic": return Address(try args.value(0))?.isPublic ?? false
        case "saveSites": store.sites = try args.value(0)
        case "openArtifact": try await openArtifact(args.value(0), args.value(1))
        case "placeArtifact":
            let gap: [Double]? = args.optional(0)
            screen?.place(artifact?.web, in: gap.flatMap { $0.count == 4 ? CGRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) : nil })
        case "tellArtifact": artifact?.hear(try args.value(0), try args.value(1))
        case "follow":
            if let url = URL(string: try args.value(0)) { return await artifact?.follow(url) }
        case "printArtifact": try await artifact?.print(args.value(0))
        case "saveArtifact": try await artifact?.save(args.value(0))
        case "closeArtifact": closeArtifact()

        default: throw Failure(message: "There is no call named \(call).")
        }
        return nil
    }

    private func openArtifact(_ id: String, _ page: Object) async throws {
        closeArtifact()
        guard let screen, let page = ArtifactPage(page) else { throw Failure(message: "That isn't an artifact.") }
        let artifact = try Artifact(page, client: client) { [weak self] in self?.screen?.tell("artifact", $0) }
        self.artifact = artifact
        artifact.screen = screen
        screen.show(artifact.web)
        client.live.watch(id)
        try await artifact.open()
    }

    private func closeArtifact() {
        guard let artifact else { return }
        self.artifact = nil
        client.live.watch(nil)
        screen?.place(nil, in: nil)
        artifact.close()
    }
}

/// What the page sent along with a call.
private struct Arguments {
    private let all: [Any]
    init(_ all: [Any]) { self.all = all }

    func optional<T>(_ index: Int) -> T? { all.indices.contains(index) ? all[index] as? T : nil }
    func value<T>(_ index: Int) throws -> T {
        guard let value: T = optional(index) else { throw Failure(message: "Argument \(index) of this call makes no sense.") }
        return value
    }
}
