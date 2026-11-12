import FixtureKit
import Foundation
import XCTest

// Unit tests on the iOS Simulator. One is slow and one fails on its first attempt in each run, so the
// CI report has a slowest test and a flaky test to find.
final class CatalogTests: XCTestCase {
    func testSummaryCountsBuilds() {
        XCTAssertTrue(Catalog.summary(Catalog.sample(count: 5)).hasPrefix("5 builds"))
    }

    func testSampleIsStable() {
        XCTAssertEqual(Catalog.sample(count: 4).map(\.mean), Catalog.sample(count: 4).map(\.mean))
    }

    func testLargeSampleIsSlow() {
        Thread.sleep(forTimeInterval: 2)
        XCTAssertEqual(Catalog.sample(count: 2_000).count, 2_000)
    }

    func testPassesOnRetry() throws {
        let marker = FileManager.default.temporaryDirectory
            .appendingPathComponent("warmbuild-retry-\(Catalog.stamp.replacingOccurrences(of: " ", with: "-"))")
        if !FileManager.default.fileExists(atPath: marker.path) {
            try Data().write(to: marker)
            XCTFail("first attempt in this run fails on purpose")
        }
    }
}
