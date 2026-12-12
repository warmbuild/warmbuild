import { defineConfig } from "vite-plus";

// The workspace's one toolchain config: format (Oxfmt), lint (Oxlint), tests (Vitest projects) and
// the task runner. Packages keep their own vite.config.ts or vitest.config.ts for build and test
// settings; lint and format settings live here only.

// A file a reviewer can hold in their head in one read.
const MAX_FILE_LINES = 250;

const ignored = [
  "**/dist/**",
  "action/client/**",
  "fixtures/**",
  "**/test/fixtures/**",
  "**/.alchemy/**",
  "**/.wrangler/**",
  "pnpm-lock.yaml",
];

export default defineConfig({
  fmt: {
    printWidth: 100,
    // Tests read the text of these hand-written pages (the CLI reference, the agent prompt).
    ignorePatterns: [...ignored, "apps/web/**/*.html"],
  },

  lint: {
    ignorePatterns: ignored,
    plugins: ["typescript", "unicorn", "oxc", "import"],
    jsPlugins: ["eslint-plugin-sonarjs"],
    categories: {
      correctness: "error",
      suspicious: "warn",
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      // React 17+ JSX transform; TypeScript already reports real redeclarations, and Effect code
      // declares a schema value and its type under one name.
      "react/react-in-jsx-scope": "off",
      "no-redeclare": "off",

      // Rules the owner asked for.
      "no-sequences": "error",
      complexity: ["warn", { max: 15 }],
      "sonarjs/cognitive-complexity": ["warn", 15],
      "max-lines-per-function": ["warn", { max: 80, skipBlankLines: true, skipComments: true }],
      "max-lines": ["warn", { max: MAX_FILE_LINES, skipBlankLines: true }],
      // Warn while the files are renamed in a follow-up PR.
      "unicorn/filename-case": ["warn", { case: "kebabCase" }],

      // A pedantic subset that catches bugs rather than enforcing taste.
      "array-callback-return": "error",
      "no-fallthrough": "error",
      "no-self-compare": "error",
      "no-case-declarations": "error",
      "no-loop-func": "warn",
      "no-useless-return": "warn",
      "no-lonely-if": "warn",
      "max-depth": ["warn", 4],
      "typescript/no-misused-promises": "error",
      "typescript/switch-exhaustiveness-check": "error",
      "typescript/restrict-plus-operands": "error",
      "typescript/prefer-includes": "warn",
      "typescript/no-deprecated": "warn",
      "unicorn/no-instanceof-array": "error",
      "unicorn/no-new-buffer": "error",
      "unicorn/prefer-type-error": "warn",
      "unicorn/prefer-date-now": "warn",
      "unicorn/prefer-regexp-test": "warn",
      "unicorn/prefer-array-some": "warn",
      "unicorn/prefer-string-slice": "warn",
      "unicorn/no-useless-promise-resolve-reject": "warn",
      "unicorn/no-unnecessary-slice-end": "warn",
    },
    overrides: [
      {
        files: ["cli/**", "packages/api/**"],
        rules: {
          "max-lines": ["error", { max: MAX_FILE_LINES, skipBlankLines: true }],
        },
      },
      {
        files: ["apps/web/ui/**/*.tsx", "apps/web/ui/**/*.ts"],
        plugins: ["react"],
        rules: {
          "react/react-in-jsx-scope": "off",
          "react/rules-of-hooks": "error",
          "react/jsx-no-target-blank": "error",
          "react/jsx-no-useless-fragment": "warn",
        },
      },
      {
        files: ["**/test/**", "**/*.test.ts"],
        plugins: ["vitest"],
        rules: {
          // Test bodies are long scenario scripts by design.
          "max-lines-per-function": "off",
          "vitest/no-standalone-expect": [
            "error",
            { additionalTestBlockFunctions: ["it.effect", "it.live", "it.effect.each"] },
          ],
          // Vitest's expect takes an optional message.
          "vitest/valid-expect": ["error", { maxArgs: 2 }],
        },
      },
    ],
  },

  test: {
    projects: ["apps/*", "packages/*", "cli/*"],
  },
});
