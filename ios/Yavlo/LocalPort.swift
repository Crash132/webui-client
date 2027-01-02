import Network
import UIKit

/// A port that only this iPhone can reach.
final class LocalPort {
    private(set) var number = NWEndpoint.Port.any
    private let take: (NWConnection) -> Void
    private var listener: NWListener?
    private var comeBack: (any NSObjectProtocol)?

    /// `take` gets every connection, and has to start it.
    init(_ take: @escaping (NWConnection) -> Void) async throws {
        self.take = take
        try await listen()
        // iOS can close it while someone is in another app.
        comeBack = NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { _ = Task { try? await self?.listen() } }
        }
    }

    func close() {
        listener?.cancel()
        if let comeBack { NotificationCenter.default.removeObserver(comeBack) }
    }

    private func listen() async throws {
        listener?.cancel()
        let parameters = NWParameters.tcp
        parameters.allowLocalEndpointReuse = true
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: number) // Nothing for the network.
        let listener = try NWListener(using: parameters)
        self.listener = listener
        listener.newConnectionHandler = { [weak self] connection in MainActor.assumeIsolated { self?.take(connection) } }
        for await state in Self.states(of: listener) {
            if case .failed(let error) = state { throw error }
            guard case .ready = state else { continue }
            number = listener.port ?? number
            return
        }
    }

    private static func states(of listener: NWListener) -> AsyncStream<NWListener.State> {
        AsyncStream { states in
            listener.stateUpdateHandler = { state in
                states.yield(state)
                if case .cancelled = state { states.finish() }
            }
            listener.start(queue: .main)
        }
    }
}
