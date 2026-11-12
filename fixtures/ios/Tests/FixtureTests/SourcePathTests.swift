import FixtureKit
import Foundation
import XCTest

// Tests that find their files next to their sources, the way fixture and snapshot tests do.
// They break when the compiler maps the source tree to a path that does not exist.
final class SourcePathTests: XCTestCase {
    private var here: URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent() }

    func testReadsAFixtureNextToItsSource() throws {
        print("warmbuild-e2e #filePath=\(#filePath)")
        let data = try Data(contentsOf: here.appendingPathComponent("Fixtures/answer.json"))
        let decoded = try JSONDecoder().decode([String: Int].self, from: data)
        XCTAssertEqual(decoded["answer"], 42)
    }

    func testWritesNextToItsSource() throws {
        let dir = here.appendingPathComponent("Recorded")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("\(UUID().uuidString).txt")
        try Catalog.summary(Catalog.sample(count: 3)).write(to: file, atomically: true, encoding: .utf8)
        XCTAssertEqual(try String(contentsOf: file, encoding: .utf8), Catalog.summary(Catalog.sample(count: 3)))
        try FileManager.default.removeItem(at: file)
    }
}
