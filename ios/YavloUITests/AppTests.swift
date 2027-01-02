import XCTest

/// The app as someone uses it, against the stand-in servers of ios/test/server.mjs. ios/README.md says how to start it.
final class AppTests: XCTestCase {
    @MainActor private func wait(for element: XCUIElement) -> XCUIElement {
        if !element.waitForExistence(timeout: 60) {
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

    /// The app with a fresh start on one of the servers, the page in it, and the server's address.
    @MainActor private func connect(to server: Int) throws -> (XCUIApplication, XCUIElement, String) {
        guard let servers = ProcessInfo.processInfo.environment["YAVLO_SERVERS"]?.split(separator: " ") else { throw XCTSkip("No servers to sign in to.") }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment["YAVLO_PROFILE"] = "ui-test-\(UUID().uuidString)"
        app.launch()
        let page = app.webViews.firstMatch
        let address = wait(for: page.textFields["Server address"])
        picture("connect")
        type(String(servers[server]), into: address)
        page.buttons["Connect"].tap()
        return (app, page, String(servers[server]))
    }

    /// Types once the keyboard is there, as people do. To a test, a box is ready as soon as the page has its cursor in it.
    /// WebKit only asks for the keyboard after that, and until then what is typed gets lost. On a slow machine that takes a while.
    @MainActor private func type(_ text: String, into box: XCUIElement) {
        box.tap()
        _ = wait(for: XCUIApplication().keyboards.firstMatch)
        box.typeText(text)
        // The page may take a moment to keep up. It shows a key as dots.
        let whole = NSPredicate(format: "value == %@ OR value == %@", text, String(repeating: "•", count: text.count))
        let typed = expectation(for: whole, evaluatedWith: box)
        if XCTWaiter().wait(for: [typed], timeout: 60) != .completed {
            picture("instead")
            XCTFail("\(box) has \(String(describing: box.value)) instead of \(text)")
        }
    }

    @MainActor private func send(_ message: String, in page: XCUIElement) {
        type(message, into: wait(for: page.textViews["Message"]))
        page.buttons["Send"].tap()
    }

    @MainActor private func text(_ text: String, in page: XCUIElement) -> XCUIElement {
        page.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    @MainActor func testOldServer() throws {
        let (app, page, _) = try connect(to: 0)
        wait(for: page.buttons["Use an API key"]).tap()
        type("sk-test-key", into: wait(for: page.secureTextFields.firstMatch))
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
        let (app, page, server) = try connect(to: 1)
        send("Hi there", in: page)
        _ = wait(for: text("You said: Hi there. That is all.", in: page))
        picture("live reply")
        // With the keyboard gone, there is only the strip below the page that iOS keeps for itself.
        XCTAssertTrue(page.wait(for: \.frame.maxY, toEqual: app.frame.maxY - 34, timeout: 60), "The page ends at \(page.frame.maxY).")

        send("Wait for me", in: page)
        _ = wait(for: page.buttons["Stop"])
        XCUIDevice.shared.press(.home)
        // The server breaks the connection, and takes no new one until it has finished the reply. An iPhone does as much to an
        // app that is away for long, but not while a test is using it.
        _ = try Data(contentsOf: XCTUnwrap(URL(string: "\(server)/finish")))
        app.activate()
        _ = wait(for: text("You said: Wait for me. That is all.", in: page))
        picture("back again")
        // And it goes on from there.
        send("Once more", in: page)
        _ = wait(for: text("You said: Once more. That is all.", in: page))
    }
}
