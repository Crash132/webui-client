import XCTest

/// The app as someone uses it, against the stand-in servers of ios/test/server.mjs. ios/README.md says how to start it.
final class AppTests: XCTestCase {
    @MainActor private func wait(for element: XCUIElement) -> XCUIElement {
        let app = XCUIApplication()
        // A machine that is busy can take longer to connect than the app waits for. People would try again, too.
        if !element.waitForExistence(timeout: 20), text("didn't respond in time", in: app).exists { app.buttons["Connect"].tap() }
        if !element.waitForExistence(timeout: 60) {
            if app.state != .runningForeground { XCTFail("The app stopped while waiting for \(element)") }
            picture("instead")
            let all = XCTAttachment(string: app.debugDescription)
            all.name = "everything there is"
            all.lifetime = .keepAlways
            add(all)
            let texts = app.webViews.staticTexts.allElementsBoundByIndex.map(\.label)
            XCTFail("\(element) isn't there. There is: \(texts)")
        }
        return element
    }

    @MainActor private func picture(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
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

    /// To a test, a box is ready as soon as the page has its cursor in it. WebKit only asks for the keyboard after that, and
    /// until then what is typed gets lost. On a slow machine that takes a while.
    @MainActor private func bringUpKeyboard(for box: XCUIElement) {
        let keyboard = XCUIApplication().keyboards.firstMatch
        box.tap()
        if !keyboard.waitForExistence(timeout: 20) { box.tap() } // As people would.
        _ = wait(for: keyboard)
    }

    @MainActor private func type(_ text: String, into box: XCUIElement) {
        bringUpKeyboard(for: box)
        box.typeText(text)
        check(box, has: text)
    }

    /// The page may take a moment to keep up with the keyboard. It shows a key as dots.
    @MainActor private func check(_ box: XCUIElement, has text: String) {
        let whole = NSPredicate(format: "value == %@ OR value == %@", text, String(repeating: "•", count: text.count))
        if XCTWaiter().wait(for: [expectation(for: whole, evaluatedWith: box)], timeout: 60) != .completed {
            picture("instead")
            XCTFail("\(box) has \(String(describing: box.value)) instead of \(text)")
        }
    }

    @MainActor private func send(_ message: String, in page: XCUIElement) {
        type(message, into: wait(for: page.textViews["Message"]))
        let send = page.buttons["Send"]
        XCTAssertLessThanOrEqual(send.frame.maxY, page.frame.maxY, "It is under the keyboard.")
        send.tap()
    }

    /// Has one of the newer servers do something; see `startNewServer`.
    @MainActor private func tell(_ server: String, _ path: String) throws { _ = try Data(contentsOf: XCTUnwrap(URL(string: server + path))) }

    @MainActor private func text(_ text: String, in page: XCUIElement) -> XCUIElement {
        page.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    /// A tap on the clock goes back to the top, as everywhere in iOS.
    @MainActor private func goToTop(toSee first: XCUIElement) {
        XCTAssertFalse(first.isHittable, "\(first) didn't go anywhere.")
        XCUIApplication().coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0)).withOffset(CGVector(dx: 66, dy: 30)).tap()
        XCTAssertTrue(first.wait(for: \.isHittable, toEqual: true, timeout: 60), "\(first) didn't come back.")
    }

    /// Signs in to one of the older servers.
    @MainActor private func signIn(to page: XCUIElement) {
        wait(for: page.buttons["Use an API key"]).tap()
        type("sk-test-key", into: wait(for: page.secureTextFields.firstMatch))
        picture("sign in")
        page.buttons["Sign in"].tap()
    }

    /// iOS itself, for its questions and banners on top of the app.
    @MainActor private var system: XCUIApplication { XCUIApplication(bundleIdentifier: "com.apple.springboard") }

    @MainActor func testOldServer() throws {
        let (app, page, _) = try connect(to: 0)
        signIn(to: page)
        send((1...12).map(String.init).joined(separator: "\n"), in: page)
        _ = wait(for: text("Hello.", in: page))
        picture("reply")

        // iOS ends an app that is out of sight whenever it needs the room. The next start goes on where that was.
        type("Not sent yet", into: page.textViews["Message"])
        XCUIDevice.shared.press(.home)
        sleep(3)
        app.terminate()
        app.launch()
        _ = wait(for: text("Hello.", in: page))
        check(page.textViews["Message"], has: "Not sent yet")
        picture("opened again")
        wait(for: page.buttons["Show sidebar"]).tap()
        _ = wait(for: page.buttons.matching(NSPredicate(format: "label CONTAINS 'Test User'")).firstMatch)
        picture("signed in")
    }

    @MainActor func testNewServer() throws {
        let (app, page, server) = try connect(to: 1)
        send("Hi there", in: page)
        _ = wait(for: text("You said: Hi there. That is all.", in: page))
        picture("live reply")
        // With the keyboard gone, the page reaches the end of the screen again.
        XCTAssertTrue(page.wait(for: \.frame.maxY, toEqual: app.frame.maxY, timeout: 60), "The page ends at \(page.frame.maxY).")

        // Someone leaves during a reply. It ends while the app can't reach the server, as if iOS had stopped the app by then.
        send("Wait for me", in: page)
        _ = wait(for: page.buttons["Stop"])
        XCUIDevice.shared.press(.home)
        try tell(server, "/finish/unseen")
        app.activate()
        try tell(server, "/return")
        _ = wait(for: text("You said: Wait for me. That is all.", in: page))
        picture("back again")

        // This one ends while the app still hears of it. After that, iOS asks once whether notifications are wanted.
        send("Wait again", in: page)
        _ = wait(for: page.buttons["Stop"])
        XCUIDevice.shared.press(.home)
        try tell(server, "/finish")
        sleep(5)
        app.activate()
        let allow = wait(for: system.buttons["Allow"])
        picture("question about notifications")
        allow.tap()
        _ = wait(for: text("You said: Wait again. That is all.", in: page))

        send("Wait once more", in: page)
        _ = wait(for: page.buttons["Stop"])
        XCUIDevice.shared.press(.home)
        try tell(server, "/finish")
        let notification = system.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'You said: Wait once more. That is all.'")).firstMatch
        XCTAssertTrue(notification.waitForExistence(timeout: 60), "There was no notification.")
        picture("notification")
        app.activate()
        _ = wait(for: text("You said: Wait once more. That is all.", in: page))
    }

    /// Away from home the server can be out of reach when the app starts. Once it isn't, coming back to the app is enough.
    @MainActor func testOutOfReach() throws {
        let (app, page, server) = try connect(to: 1)
        _ = wait(for: page.textViews["Message"])
        app.terminate()
        try tell(server, "/leave")
        defer { try? tell(server, "/return") }
        app.launch()
        _ = wait(for: page.buttons["Connect"])
        picture("out of reach")
        XCUIDevice.shared.press(.home)
        try tell(server, "/return")
        app.activate()
        _ = wait(for: page.textViews["Message"])
    }

    /// What people do with any chat: copy from it, go on with a message that they had begun, and keep the list in order.
    @MainActor func testEveryday() throws {
        let (app, page, _) = try connect(to: 1)
        send("Hi there", in: page)
        _ = wait(for: text("You said: Hi there. That is all.", in: page))
        func menu(of chat: String, _ item: String) {
            // To a test, a button with a menu isn't a button.
            wait(for: app.descendants(matching: .any)["Options for \(chat)"].firstMatch).tap()
            wait(for: page.buttons[item]).tap()
        }

        // The first thing that can be copied is the question.
        page.buttons["Copy"].firstMatch.tap()
        let message = page.textViews["Message"]
        message.tap()
        _ = wait(for: app.keyboards.firstMatch)
        message.press(forDuration: 1.5)
        wait(for: app.descendants(matching: .any)["Paste"].firstMatch).tap()
        check(message, has: "Hi there")
        text("You said", in: page).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 60))
        // Behind the text, to go on there. Otherwise a test taps on its first letter.
        message.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        _ = wait(for: app.keyboards.firstMatch)
        message.typeText(" again")
        check(message, has: "Hi there again")
        page.buttons["Send"].tap()
        _ = wait(for: text("You said: Hi there again. That is all.", in: page))

        // Until the server has named a chat, it goes by its first question. That name is selected, so typing replaces it.
        menu(of: "Hi there", "Rename")
        let name = wait(for: page.textFields["Chat name"])
        _ = wait(for: app.keyboards.firstMatch)
        name.typeText("Holiday")
        check(name, has: "Holiday")
        picture("new name")
        page.buttons["Rename"].tap()
        wait(for: page.buttons["Show sidebar"]).tap()
        _ = wait(for: page.buttons["Holiday"])

        wait(for: page.buttons.matching(NSPredicate(format: "label CONTAINS 'Me'")).firstMatch).tap()
        // To a test, a button that stays pressed isn't a button either.
        let dark = wait(for: app.descendants(matching: .any)["Dark"].firstMatch)
        dark.tap()
        picture("settings")
        page.swipeUp()
        goToTop(toSee: dark)
        page.buttons["Close"].tap()
        wait(for: page.buttons["Hide sidebar"]).tap()

        let width = page.frame.width
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(page.wait(for: \.frame.height, toEqual: width, timeout: 60))
        sleep(2)
        picture("lying down")
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(page.wait(for: \.frame.width, toEqual: width, timeout: 60))

        menu(of: "Holiday", "Delete")
        wait(for: page.buttons["Delete chat"]).tap()
        wait(for: page.buttons["Show sidebar"]).tap()
        _ = wait(for: text("Your chats will show up here", in: page))
        picture("empty list")
    }

    /// The photos to choose from are shown by another app. About its parts, a test only gets to know where they are.
    @MainActor private func press(_ element: XCUIElement) { element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap() }

    /// A photo arrives no larger than models look at, and can be passed on from the chat. A picture that was copied can be pasted.
    @MainActor func testPhoto() throws {
        let (app, page, _) = try connect(to: 1)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        UIPasteboard.general.image = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 200), format: format).image {
            UIColor.systemTeal.setFill()
            $0.fill(CGRect(x: 0, y: 0, width: 320, height: 200))
        }
        let message = wait(for: page.textViews["Message"]), paste = app.descendants(matching: .any)["Paste"].firstMatch
        bringUpKeyboard(for: message)
        message.press(forDuration: 1.5)
        if !paste.waitForExistence(timeout: 20) { message.press(forDuration: 1.5) }
        wait(for: paste).tap()
        _ = wait(for: button("Remove ", in: app))
        page.buttons["Attach files"].tap()
        wait(for: app.buttons["Photo Library"]).tap()
        press(wait(for: app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo, '")).firstMatch))
        picture("photos")
        press(wait(for: app.buttons["Add"]))
        _ = wait(for: app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Remove '")).element(boundBy: 1))
        send("Look", in: page)
        _ = wait(for: text("with 320 × 200 and 2048", in: page))
        picture("photo in a chat")
        wait(for: button("View ", in: app)).tap()
        wait(for: page.buttons["Share"]).tap()
        _ = wait(for: sheet(in: app))
        sleep(2)
        picture("share")
    }

    /// A server whose certificate nobody knows, and the sign-in page of an older server.
    @MainActor func testOwnCertificate() throws {
        let (_, page, _) = try connect(to: 2)
        _ = wait(for: text("Home server", in: page))
        picture("certificate")
        page.buttons["Trust this certificate"].tap()
        // That page signs in whoever opens it.
        wait(for: page.buttons["Sign in with browser"]).tap()
        _ = wait(for: page.textViews["Message"])
        send("Hi", in: page)
        _ = wait(for: text("Hello.", in: page))
    }

    @MainActor func testBrowser() throws {
        let (_, page, _) = try connect(to: 3)
        wait(for: page.buttons["Sign in with browser"]).tap()
        wait(for: system.buttons["Continue"]).tap()
        // The browser comes up, where someone is signed in already, and sends them back at once.
        _ = wait(for: page.textViews["Message"])
        picture("signed in with the browser")
        send("Hi there", in: page)
        _ = wait(for: text("You said: Hi there. That is all.", in: page))
    }

    // MARK: - Artifacts

    // An artifact is in a web view of its own, behind the one with everything else. So here it takes the app to find something.

    /// The app, signed in to the server with artifacts.
    @MainActor private func connectToArtifacts() throws -> XCUIApplication {
        let (app, page, _) = try connect(to: 4)
        signIn(to: page)
        wait(for: app.buttons["Show sidebar"]).tap()
        return app
    }

    /// Opens an artifact from the list of all of them.
    @MainActor private func open(_ artifact: String, in app: XCUIApplication) {
        wait(for: app.buttons["Artifacts"]).tap()
        wait(for: app.buttons[artifact]).tap()
    }

    @MainActor private func choose(_ item: String, in app: XCUIApplication) {
        // To a test, a button with a menu isn't a button.
        wait(for: app.descendants(matching: .any)["More about this artifact"].firstMatch).tap()
        wait(for: app.buttons[item]).tap()
    }

    /// The buttons of the stand-in artifacts say what came of them.
    @MainActor private func button(_ start: String, in app: XCUIApplication) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    /// For a moment, the app's questions about an artifact can't be answered, in case someone was about to tap there for another reason.
    @MainActor private func allow(in app: XCUIApplication) {
        let allow = wait(for: app.buttons["Allow"])
        _ = XCTWaiter().wait(for: [expectation(for: NSPredicate(format: "isEnabled == true"), evaluatedWith: allow)], timeout: 60)
        allow.tap()
    }

    /// iOS's own sheet for sharing something.
    @MainActor private func sheet(in app: XCUIApplication) -> XCUIElement { app.descendants(matching: .any)["ActivityListView"].firstMatch }

    @MainActor func testArtifact() throws {
        let app = try connectToArtifacts()
        wait(for: app.buttons["Make me a packing list"]).tap()
        wait(for: button("Packing list", in: app)).tap()
        let first = wait(for: app.staticTexts["Item 1 on the list"])
        picture("artifact")
        app.swipeUp()
        goToTop(toSee: first)

        // What it saves is there once it starts over.
        app.buttons["Tick"].tap()
        choose("Refresh", in: app)
        _ = wait(for: app.staticTexts["Ticked 1"])

        app.links["A link"].tap()
        _ = wait(for: text("https://example.com/here?a=1", in: app))
        picture("link")
        app.buttons["Cancel"].tap()

        let back = app.buttons["Back to chat"]
        wait(for: app.buttons["Print"]).tap()
        let cancel = wait(for: app.buttons.matching(NSPredicate(format: "label IN {'Cancel', 'Close'}")).firstMatch)
        sleep(2)
        picture("print")
        cancel.tap()
        XCTAssertTrue(back.wait(for: \.isHittable, toEqual: true, timeout: 60), "It is still about to print.")

        choose("Save as PDF…", in: app)
        _ = wait(for: sheet(in: app))
        sleep(2)
        picture("PDF")
        // In iOS 26 the sheet has no button for that.
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)).tap()
        XCTAssertTrue(back.wait(for: \.isHittable, toEqual: true, timeout: 60), "The sheet is still there.")
        back.tap()
        _ = wait(for: app.textViews["Message"])

        // A finger from the edge of the screen goes back, too.
        wait(for: button("Packing list", in: app)).tap()
        _ = wait(for: app.staticTexts["Item 1 on the list"])
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.5))
        edge.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)))
        _ = wait(for: app.textViews["Message"])
        picture("back in the chat")
    }

    /// One that wants to use tools, which takes questions on top of it.
    @MainActor func testArtifactWithTools() throws {
        let app = try connectToArtifacts()
        open("Team calendar", in: app)
        wait(for: app.buttons["Send"]).tap()
        _ = wait(for: text("Let this artifact use your tools?", in: app))
        picture("question about tools")
        allow(in: app)
        _ = wait(for: text("Allow gmail.send_email?", in: app))
        allow(in: app)
        _ = wait(for: button(#"{"answered":"gmail.send_email"}"#, in: app))
        picture("answer of the tool")
    }

    /// One that tries every way out there is. None may lead to an address on this computer, and the others lead to questions.
    @MainActor func testHostileArtifact() throws {
        let app = try connectToArtifacts()
        open("Hostile page", in: app)
        let report = try XCTUnwrap(URL(string: String(ProcessInfo.processInfo.environment["YAVLO_SERVERS"]!.split(separator: " ")[5])))
        func escape() throws {
            wait(for: app.buttons["Get out"]).tap()
            // Right after a tap it gets as far as a question about one of its links.
            if app.buttons["Cancel"].waitForExistence(timeout: 20) { app.buttons["Cancel"].tap() }
            _ = wait(for: button("Tried", in: app))
            _ = wait(for: text("This artifact wants to connect to", in: app))
            sleep(8) // Calls take a while to give up.
            XCTAssertEqual(try String(contentsOf: report, encoding: .utf8), "")
        }
        func reach() -> String {
            wait(for: app.buttons["Reach a site"]).tap()
            return wait(for: app.buttons.matching(NSPredicate(format: "label IN {'Reached', 'Out of reach'}")).firstMatch).label
        }
        try escape()
        picture("what it wanted")

        choose("Refresh", in: app)
        XCTAssertEqual(reach(), "Out of reach")
        _ = wait(for: text("registry.npmjs.org", in: app))
        picture("one site")
        allow(in: app)
        XCTAssertTrue(app.buttons["Allow"].waitForNonExistence(timeout: 60))
        XCTAssertEqual(reach(), "Reached")
        try escape()
        choose("Permissions", in: app)
        _ = wait(for: text("registry.npmjs.org", in: app))
        picture("permissions")
    }
}
