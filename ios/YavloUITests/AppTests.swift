import XCTest

/// The app as someone uses it, against the stand-in server of ios/test/server.mjs. ios/README.md says how to start it.
final class AppTests: XCTestCase {
    @MainActor private func wait(for element: XCUIElement) -> XCUIElement {
        if !element.waitForExistence(timeout: 30) {
            if XCUIApplication().state != .runningForeground { XCTFail("The app stopped while waiting for \(element)") }
            picture("instead")
            let texts = XCUIApplication().webViews.firstMatch.staticTexts.allElementsBoundByIndex.map(\.label)
            XCTFail("\(element) isn't there. There is: \(texts)")
        }
        return element
    }

    @MainActor private func picture(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIApplication().screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    @MainActor func testSignIn() throws {
        guard let server = ProcessInfo.processInfo.environment["YAVLO_SERVER"] else { throw XCTSkip("No server to sign in to.") }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["YAVLO_PROFILE"] = "ui-test-\(UUID().uuidString)"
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
        _ = wait(for: page.buttons.matching(NSPredicate(format: "label CONTAINS 'Test User'")).firstMatch)
        picture("3 signed in")

        app.terminate()
        app.launch()
        _ = wait(for: page.buttons["Show sidebar"])
        picture("4 opened again")
    }
}
