import XCTest

/// The app as someone uses it, against the stand-in servers of ios/test/server.mjs. ios/README.md says how to start it.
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

    /// The app, and the page in it, with a fresh start on one of the servers.
    @MainActor private func connect(to server: Int) throws -> (XCUIApplication, XCUIElement) {
        guard let servers = ProcessInfo.processInfo.environment["YAVLO_SERVERS"]?.split(separator: " ") else { throw XCTSkip("No servers to sign in to.") }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["YAVLO_PROFILE"] = "ui-test-\(UUID().uuidString)"
        app.launch()
        let page = app.webViews.firstMatch
        let address = wait(for: page.textFields["Server address"])
        picture("connect")
        address.tap()
        address.typeText(String(servers[server]))
        page.buttons["Connect"].tap()
        return (app, page)
    }

    @MainActor private func send(_ message: String, in page: XCUIElement) {
        let box = wait(for: page.textViews["Message"])
        box.tap()
        box.typeText(message)
        // The page may take a moment to keep up.
        let typed = expectation(for: NSPredicate(format: "value == %@", message), evaluatedWith: box)
        if XCTWaiter().wait(for: [typed], timeout: 30) != .completed {
            picture("instead")
            XCTFail("The message box has \(String(describing: box.value)) instead of \(message)")
        }
        page.buttons["Send"].tap()
    }

    @MainActor private func text(_ text: String, in page: XCUIElement) -> XCUIElement {
        page.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    @MainActor func testOldServer() throws {
        let (app, page) = try connect(to: 0)
        wait(for: page.buttons["Use an API key"]).tap()
        let key = wait(for: page.secureTextFields.firstMatch)
        key.tap()
        key.typeText("sk-test-key")
        picture("sign in")
        page.buttons["Sign in"].tap()

        send("Hi", in: page)
        _ = wait(for: text("Hello.", in: page))
        picture("reply")
        wait(for: page.buttons["Show sidebar"]).tap()
        _ = wait(for: page.buttons.matching(NSPredicate(format: "label CONTAINS 'Test User'")).firstMatch)
        picture("signed in")

        app.terminate()
        app.launch()
        _ = wait(for: page.buttons["Show sidebar"])
        picture("opened again")
    }

    @MainActor func testNewServer() throws {
        let (app, page) = try connect(to: 1)
        send("Hi there", in: page)
        _ = wait(for: text("You said: Hi there. That is all.", in: page))
        picture("live reply")

        // By the time the app is back, iOS has made it hang up, and the server has finished the reply.
        send("Wait for me", in: page)
        _ = wait(for: page.buttons["Stop"])
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 45)
        app.activate()
        _ = wait(for: text("You said: Wait for me. That is all.", in: page))
        picture("back again")
        // And it goes on from there.
        send("Once more", in: page)
        _ = wait(for: text("You said: Once more. That is all.", in: page))
    }
}
