import SwiftUI

@main
struct YavloApp: App {
    var body: some Scene {
        WindowGroup { ScreenView().ignoresSafeArea() }
    }
}

private struct ScreenView: UIViewControllerRepresentable {
    // Not any earlier, such as in `YavloApp`: that is made before iOS has set up the application, and a web view needs it.
    func makeUIViewController(context: Context) -> Screen { Screen() }
    func updateUIViewController(_ screen: Screen, context: Context) {}
}
