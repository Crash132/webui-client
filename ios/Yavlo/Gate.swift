import Foundation
import Network

/// The one way out for an artifact, as in src/main/gate.ts on the desktop: a small SOCKS proxy on this iPhone that every
/// connection of its web view has to go through, so nothing depends on having thought of each thing in a page that can make
/// one. It gets names, not addresses. `reach` decides whether a name may be reached, and the connection goes to the very
/// addresses it has checked. A name that leads somewhere else the next time can't get around that.
final class Gate {
    /// Throws to refuse.
    private let reach: (_ host: String, _ port: UInt16) async throws -> [Address]
    private var port: LocalPort?
    private var open: [ObjectIdentifier: NWConnection] = [:]

    private nonisolated struct Refused: Error {}
    private static let ok: UInt8 = 0, refused: UInt8 = 2

    init(_ reach: @escaping (_ host: String, _ port: UInt16) async throws -> [Address]) { self.reach = reach }

    /// Returns what a web view has to be told to go through it.
    func start() async throws -> ProxyConfiguration {
        let port = try await LocalPort { [weak self] socket in
            guard let self else { return socket.cancel() }
            track(socket)
            socket.start(queue: .global())
            Task {
                try? await self.serve(socket)
                self.end(socket)
            }
        }
        self.port = port
        return ProxyConfiguration(socksv5Proxy: .hostPort(host: .ipv4(.loopback), port: port.number))
    }

    /// Also ends every connection there is.
    func close() {
        port?.close()
        for socket in open.values { socket.cancel() }
        open = [:]
    }

    private func track(_ socket: NWConnection) { open[ObjectIdentifier(socket)] = socket }
    private func end(_ socket: NWConnection) {
        socket.cancel()
        open[ObjectIdentifier(socket)] = nil
    }

    private func serve(_ socket: NWConnection) async throws {
        let hello = try await socket.take(2)
        guard hello[0] == 5 else { throw Refused() }
        _ = try await socket.take(Int(hello[1]))
        try await socket.put([5, 0])
        let request = try await socket.take(4)
        let host: String
        switch request[3] {
        case 3: host = String(decoding: try await socket.take(Int(try await socket.take(1)[0])), as: UTF8.self)
        case 1: host = try await socket.take(4).map(String.init).joined(separator: ".")
        case 4: host = IPv6Address(Data(try await socket.take(16)))?.debugDescription ?? ""
        default: throw Refused()
        }
        let number = try await socket.take(2), port = UInt16(number[0]) << 8 | UInt16(number[1])
        let addresses = request[1] == 1 ? (try? await reach(host, port)) ?? [] : []
        func answer(_ code: UInt8) async throws { try await socket.put([5, code, 0, 1, 0, 0, 0, 0, 0, 0]) }
        guard !addresses.isEmpty, let out = await Self.connect(to: addresses.compactMap(\.host), port) else { return try await answer(Self.refused) }
        track(out)
        defer { end(out) }
        try await answer(Self.ok)
        await Self.join(socket, out)
    }

    /// The first of these that answers. Each gets a moment before the next one is tried as well.
    private nonisolated static func connect(to hosts: [NWEndpoint.Host], _ port: UInt16) async -> NWConnection? {
        await withTaskGroup(of: NWConnection?.self) { attempts in
            for (index, host) in hosts.enumerated() {
                attempts.addTask {
                    guard (try? await Task.sleep(for: .milliseconds(250 * index))) != nil, let port = NWEndpoint.Port(rawValue: port) else { return nil }
                    let parameters = NWParameters.tcp
                    parameters.preferNoProxies = true
                    let connection = NWConnection(host: host, port: port, using: parameters)
                    return await withTaskCancellationHandler { await connection.opens() ? connection : nil } onCancel: { connection.cancel() }
                }
            }
            var found: NWConnection?
            for await connection in attempts {
                guard let connection else { continue }
                if found == nil { found = connection } else { connection.cancel() }
                attempts.cancelAll()
            }
            return found
        }
    }

    /// Passes on everything until one of them hangs up.
    private nonisolated static func join(_ one: NWConnection, _ other: NWConnection) async {
        await withTaskGroup(of: Void.self) { ways in
            for (from, to) in [(one, other), (other, one)] {
                ways.addTask {
                    do {
                        while let data = try await from.read() { try await to.write(data) }
                        try await to.write(nil)
                    } catch {} // It was cut off.
                }
            }
            await ways.next()
            one.cancel()
            other.cancel()
        }
    }
}

private nonisolated extension NWConnection {
    /// Starts it. Returns whether it came about.
    func opens() async -> Bool {
        let states = AsyncStream<State> { states in
            stateUpdateHandler = { state in
                states.yield(state)
                if case .cancelled = state { states.finish() }
            }
            start(queue: .global())
        }
        for await state in states {
            switch state {
            case .ready: return true
            // Waiting is for a better network, or for a computer that has said no.
            case .failed, .waiting: cancel()
            default: break
            }
        }
        return false
    }

    /// What comes in next, or nil at the end.
    func read(_ least: Int = 1, _ most: Int = 1 << 16) async throws -> Data? {
        try await withCheckedThrowingContinuation { done in
            receive(minimumIncompleteLength: least, maximumLength: most) { data, _, _, error in
                if let data, !data.isEmpty { done.resume(returning: data) }
                else if let error { done.resume(throwing: error) }
                else { done.resume(returning: nil) }
            }
        }
    }

    /// Exactly this much.
    func take(_ count: Int) async throws -> [UInt8] {
        guard count > 0 else { return [] }
        guard let data = try await read(count, count), data.count == count else { throw URLError(.networkConnectionLost) }
        return Array(data)
    }

    /// Without any data, this was all.
    func write(_ data: Data?) async throws {
        try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, any Error>) in
            send(content: data, contentContext: data == nil ? .finalMessage : .defaultMessage, isComplete: data == nil, completion: .contentProcessed { error in
                if let error { done.resume(throwing: error) } else { done.resume() }
            })
        }
    }

    func put(_ bytes: [UInt8]) async throws { try await write(Data(bytes)) }
}
