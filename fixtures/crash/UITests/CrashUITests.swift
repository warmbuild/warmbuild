import XCTest

// Fails on purpose: the app crashes when the button is tapped.
final class CrashUITests: XCTestCase {
    func testTappingCrashCrashesTheApp() {
        let app = XCUIApplication()
        app.launch()
        app.buttons["crash"].tap()
        XCTAssertTrue(app.staticTexts["never there"].waitForExistence(timeout: 10))
    }
}
