import UIKit
import UserNotifications

/// Says that a reply is ready to someone who is in another app.
final class Notices {
    private let center = UNUserNotificationCenter.current()
    /// There was something to say while someone was away. iOS asks whether that is wanted, but only while they are in this app.
    private var mustAsk = false

    func comeBack() {
        center.removeAllDeliveredNotifications()
        guard mustAsk else { return }
        mustAsk = false
        Task { await ask() }
    }

    /// Whether they may be shown. After the first time iOS doesn't ask again, and it is up to its Settings app.
    @discardableResult
    func ask() async -> Bool { (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false }

    func tell(_ title: String, _ text: String) async {
        guard UIApplication.shared.applicationState != .active else { return }
        mustAsk = true
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = text
        content.sound = .default
        try? await center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) // Nothing comes of it without leave.
    }
}
