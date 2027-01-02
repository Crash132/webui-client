import UIKit
import UserNotifications

/// Says that a reply is ready to someone who is in another app.
final class Notices {
    private let center = UNUserNotificationCenter.current()
    /// iOS asks whether that is wanted, and only while someone is in this app.
    private var mustAsk = false

    /// Someone left while a reply was being written. That is when these are good for something.
    func leaveDuringReply() { mustAsk = true }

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
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = text
        content.sound = .default
        try? await center.add(UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)) // Nothing comes of it without leave.
    }
}
