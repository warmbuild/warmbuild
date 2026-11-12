@testable import CrashFixture
import XCTest

// Fails on purpose: the test host (the app) crashes in Ledger.entry(at:).
final class LedgerTests: XCTestCase {
    func testSettlingCrashesTheHost() {
        Ledger.sample.settle()
    }
}
