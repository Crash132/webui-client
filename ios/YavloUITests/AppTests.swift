import XCTest

/// The app as someone uses it, against the stand-in server of ios/test/server.mjs. ios/README.md says how to start it.
final class AppTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() async throws {
        continueAfterFailure = false
        app.launchEnvironment["YAVLO_PROFILE"] = "ui-test-\(UUID().uuidString)"
    }

    private func wait(for element: XCUIElement) -> XCUIElement {
        XCTAssertTrue(element.waitForExistence(timeout: 30), "\(element) isn't there")
        return element
    }

    private func picture(_ name: String) {
        let picture = XCTAttachment(screenshot: app.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    func testSignIn() throws {
        guard let server = ProcessInfo.processInfo.environment["YAVLO_SERVER"] else { throw XCTSkip("No server to sign in to.") }
        app.launch()
        let page = app.webViews.firstMatch
        let address = wait(for: page.textFields["Server address"])
        picture("1 connect")
        address.tap()
        address.typeText(server)
        page.buttons["Connect"].tap()

        wait(for: page.buttons["Use an API key"]).tap()
        let key = wait(for: page.secureTextFields.firstMatch)
        key.tap()
        key.typeText("sk-test-key")
        picture("2 sign in")
        page.buttons["Sign in"].tap()

        wait(for: page.buttons["Show sidebar"]).tap()
        _ = wait(for: page.staticTexts["Test User"])
        picture("3 signed in")

        app.terminate()
        app.launch()
        _ = wait(for: page.buttons["Show sidebar"])
        picture("4 opened again")
    }
}
