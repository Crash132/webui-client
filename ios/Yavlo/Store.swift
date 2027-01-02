import Foundation
import Security

/// How we are signed in.
enum Auth: Codable, Equatable {
    /// Recent servers: a short-lived token plus a refresh token that changes on every use.
    case session(Session)
    /// Older servers: one long-lived token.
    case token(String)
    /// A key the person pasted.
    case apiKey(String)

    struct Session: Codable, Equatable {
        var token: String
        var expiresAt: Date
        /// How long before that to renew it.
        var margin: TimeInterval
        var refreshToken: String
        /// Set while the refresh token is being used.
        var refreshId: String?
    }

    var token: String {
        switch self {
        case .session(let session): session.token
        case .token(let token), .apiKey(let token): token
        }
    }
}

/// What stays when the app closes. The sign-in is in the Keychain, and everything else in the app's preferences.
final class Store {
    private let defaults: UserDefaults
    private let account: String

    /// The Keychain outlives the app when it is deleted, and the preferences don't. What is left there after that is
    /// dropped by `Client.connect`, because it belongs to no server.
    private(set) var auth: Auth?

    init(profile: String? = nil) {
        defaults = profile.flatMap { UserDefaults(suiteName: $0) } ?? .standard
        account = profile ?? "sign-in"
        auth = readAuth()
    }

    var serverUrl: String {
        get { defaults.string(forKey: "serverUrl") ?? "" }
        set { defaults.set(newValue, forKey: "serverUrl") }
    }

    /// What was changed from the defaults, as JSON. Apart from these two, only the page knows what it means.
    var settings: String {
        get { defaults.string(forKey: "settings") ?? "{}" }
        set { defaults.set(newValue, forKey: "settings") }
    }

    var theme: String? { setting("theme") }
    /// Whether to say so when a reply is ready.
    var notifies: Bool { setting("notifyWhenDone") ?? true }

    private func setting<Value>(_ name: String) -> Value? {
        (try? JSONSerialization.jsonObject(with: Data(settings.utf8)) as? Object)?[name] as? Value
    }

    /// Which sites artifacts may connect to, as JSON. Only the page knows what it means.
    var sites: String {
        get { defaults.string(forKey: "artifactSites") ?? "{}" }
        set { defaults.set(newValue, forKey: "artifactSites") }
    }

    /// By host, the fingerprint of a certificate to trust although iOS doesn't.
    private var trusted: [String: String] {
        get { defaults.dictionary(forKey: "trustedCertificates") as? [String: String] ?? [:] }
        set { defaults.set(newValue, forKey: "trustedCertificates") }
    }

    func trusts(_ certificate: Certificate) -> Bool { trusted[certificate.host] == certificate.fingerprint }
    func trust(_ fingerprint: String, on host: String) { trusted[host] = fingerprint }

    // MARK: Keychain

    private var item: Object {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "Yavlo", kSecAttrAccount as String: account]
    }

    private func readAuth() -> Auth? {
        var found: CFTypeRef?
        let query = item.merging([kSecReturnData as String: true]) { $1 }
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return try? JSONDecoder().decode(Auth.self, from: data)
    }

    /// If the Keychain refuses, the sign-in lasts until the app closes. It is never kept anywhere else.
    func setAuth(_ auth: Auth?) {
        self.auth = auth
        guard let auth, let data = try? JSONEncoder().encode(auth) else {
            SecItemDelete(item as CFDictionary)
            return
        }
        // Not in backups: a refresh token works once, so a copy on another iPhone would sign both out.
        let values: Object = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        if SecItemUpdate(item as CFDictionary, values as CFDictionary) == errSecItemNotFound {
            SecItemAdd(item.merging(values) { $1 } as CFDictionary, nil)
        }
    }
}
