import SwiftUI

@main
struct YavloApp: App {
    private let screen = Screen()

    var body: some Scene {
        WindowGroup { ScreenView(screen: screen).ignoresSafeArea() }
    }
}

private struct ScreenView: UIViewControllerRepresentable {
    let screen: Screen
    func makeUIViewController(context: Context) -> Screen { screen }
    func updateUIViewController(_ screen: Screen, context: Context) {}
}
