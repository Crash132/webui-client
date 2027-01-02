import Foundation
import Network
import Testing
import WebKit
@testable import Yavlo

/// What an artifact may reach, and how. The tests in ios/YavloUITests try what a page can do.
@Suite(.serialized)
struct ArtifactTests {
    /// The same ones as in test/gate.test.ts.
    @Test func onlyAddressesOutOnTheInternetCountAsPublic() {
        for address in ["93.184.216.34", "1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700::1111", "64:ff9b::5db8:d822"] {
            #expect(Address(address)?.isPublic == true, "\(address)")
        }
        for address in [
            "0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "127.9.9.9", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.0.1", "198.18.0.1", "224.0.0.251",
            "255.255.255.255", "::", "::1", "fe80::1", "fc00::1", "fd12::1", "ff02::fb", "::ffff:192.168.1.1", "::ffff:8.8.8.8", "64:ff9b::c0a8:101", "64:ff9b::7f00:1",
            "2002:c0a8:101::1", "2001:0:1::1", "fec0::1"
        ] {
            #expect(Address(address)?.isPublic == false, "\(address)")
        }
        #expect(Address("") == nil && Address("example.com") == nil)
    }

    @Test func theGateConnectsToWhatWasChecked() async throws {
        let server = try await LocalServer { .json("\($0.path) at \($0.headers["host"] ?? "")") }
        let port = try #require(URL(string: server.url)?.port)
        var asked: [String] = []
        // None of these names exist, so it can only work with the address from here.
        let gate = Gate { host, port in
            asked.append("\(host):\(port)")
            return host == "fine.test" ? [Address("127.0.0.1")!] : []
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.proxyConfigurations = [try await gate.start()]
        let session = URLSession(configuration: configuration)
        func open(_ address: String) async throws -> String { String(decoding: try await session.data(from: URL(string: address)!).0, as: UTF8.self) }

        #expect(try await open("http://fine.test:\(port)/a") == "/a at fine.test:\(port)")
        await #expect(throws: URLError.self) { try await open("http://evil.test:\(port)/") }
        #expect(asked == ["fine.test:\(port)", "evil.test:\(port)"])
        #expect(server.asked.count == 1)
        gate.close()
        await #expect(throws: URLError.self) { try await open("http://fine.test:\(port)/b") }
        #expect(server.asked.count == 1)
    }

    @Test func onlyItsOwnFilesAreItsOwn() throws {
        let page = try #require(ArtifactPage(["key": "k", "path": "/api/v1/artifacts/view/secret/", "look": "theme=light", "isClosed": false, "sites": [String]()]))
        let files = ArtifactFiles(page, client: Client(store: freshStore()))
        func isOwn(_ address: String) -> Bool { files.isOwn(URL(string: address)!) }
        #expect(isOwn("yavlo-artifact://files/api/v1/artifacts/view/secret/"))
        #expect(isOwn("yavlo-artifact://files/api/v1/artifacts/view/secret/a%20b/c.js?d=../e"))
        for address in [
            "yavlo-artifact://files/api/v1/artifacts/view/other/", "yavlo-artifact://files/api/v1/chats/", "yavlo-artifact://host/api/v1/artifacts/view/secret/",
            "yavlo-artifact://files/api/v1/artifacts/view/secret/../other/", "yavlo-artifact://files/api/v1/artifacts/view/secret/%2e%2E/other/",
            "yavlo-artifact://files/api/v1/artifacts/view/secret/..%2f..%2Fother", "yavlo-artifact://files/api/v1/artifacts/view/secret/..%5Cother",
            "https://files/api/v1/artifacts/view/secret/"
        ] {
            #expect(!isOwn(address), "\(address)")
        }
    }
}
