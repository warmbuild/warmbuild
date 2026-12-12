export const GAVE_UP =
  "/Users/runner/work/app/app/packages/ios/features/Sources/FeatureUs/ListScreen.swift:104:15: error: the compiler is unable to type-check this expression in reasonable time; try breaking up the expression into distinct sub-expressions";

export const TIMED = [
  "/tmp/warmbuild/src/packages/ios/features/Sources/FeatureUs/ListScreen.swift:20:20: warning: getter for property 'body' took 1520ms to type-check (limit: 100ms)",
  "/tmp/warmbuild/src/packages/ios/features/Sources/FeatureUs/ListScreen.swift:24:9: warning: expression took 812ms to type-check (limit: 100ms)",
  "/tmp/warmbuild/src/packages/ios/features/Sources/FeatureUs/ListScreen.swift:4:20: warning: getter for property 'body' took 240ms to type-check (limit: 100ms)",
  "/tmp/warmbuild/src/packages/ios/features/Sources/FeatureUs/ListRow.swift:3:8: warning: instance method 'render(a:)' took 130ms to type-check (limit: 100ms)",
];

export const SCREEN_BASE = `import SwiftUI

struct Header: View {
  var body: some View {
    Text("Groceries")
  }
}

struct ListScreen: View {
  @State var items: [Int] = []
  var body: some View {
    VStack {
      Header()
    }
  }
}
`;

export const SCREEN_HEAD = `import SwiftUI

struct Header: View {
  var body: some View {
    Text("Groceries")
  }
}

struct ListScreen: View {
  @State var items: [Int] = []
  @State var scroll = 0
  var total: Double { 1 }

  func top() {}

  var other: Int { 2 }

  // The new body.
  var body: some View {
    VStack {
      Header()
      Button("Top") { withAnimation(.spring(duration: 0.25)) { scroll = items.count * 2 + 1 - items.count / 3 } }
    }
  }
}
`;

export const PACKAGE = `// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "Features", targets: [
  .target(name: "FeatureUs"),
  .target(name: "Legacy", path: "Old/LegacyCode"),
])
`;
