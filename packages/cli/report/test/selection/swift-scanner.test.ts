import { describe, expect, it } from "@effect/vitest";
import { targetOf } from "@warmbuild/selection/test-targets";
import { scanSwift, stripSwift } from "@warmbuild/selection/swift-source";

describe("Swift scanner", () => {
  it("blanks comments and strings, nested comments and raw strings included", () => {
    const out = stripSwift(
      `let a = "Foo \\"Bar\\"" // Baz\n/* Qux /* Nested */ Still */ let b = #"Raw "Quoted""#\nlet c = """\nMulti\n"""`,
    );
    expect(out).not.toMatch(/Foo|Bar|Baz|Qux|Nested|Still|Raw|Quoted|Multi/);
    expect(out.split("\n")).toHaveLength(5);
  });

  it("finds top-level declarations, extensions and suites, not nested types", () => {
    const facts = scanSwift(`
import Testing
@testable import App

@Suite("Pricing")
struct PriceTests {
  enum CodingKeys: String { case a }
  @Test func roundsDown() { #expect(Price(cents: 1).value == 0) }
  @Test(arguments: [1, 2])
  func adds(_ n: Int) {}
}

extension PriceTests {
  @Test func more() {}
}

@Test func freeStanding() { _ = Cart() }
`);
    expect(facts.declares).toEqual(["PriceTests"]);
    expect(facts.extends).toEqual(["PriceTests"]);
    expect([...facts.suites].sort()).toEqual(["PriceTests", "freeStanding()"]);
    expect(facts.tests).toBe(4);
    expect(facts.mentions).toEqual(expect.arrayContaining(["Price", "Cart"]));
    expect(facts.mentions).not.toContain("Pricing");
  });

  it("counts XCTest methods only in XCTest files, and spots UI tests", () => {
    const xc = scanSwift(
      `import XCTest\nfinal class LoginUITests: XCTestCase {\n  func testSignIn() throws {\n    let app = XCUIApplication()\n  }\n  func helper() {}\n}\n`,
    );
    expect([xc.suites, xc.tests, xc.ui]).toEqual([["LoginUITests"], 1, true]);
    expect(scanSwift(`struct Model {\n  func testable() {}\n  func test() {}\n}\n`).tests).toBe(0);
  });
});

describe("targets", () => {
  it("takes the nearest directory named like a test target", () => {
    expect(targetOf("ios/AppTests/Sub/FooTests.swift", new Map())).toBe("AppTests");
    expect(targetOf("pkg/Tests/CoreTests/BarTests.swift", new Map())).toBe("CoreTests");
    expect(targetOf("ios/Specs/FooTests.swift", new Map([["ios/Specs", "AppSpecs"]]))).toBe(
      "AppSpecs",
    );
  });
});
