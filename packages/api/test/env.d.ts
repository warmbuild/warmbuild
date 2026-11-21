// Fixtures are read with Vite's `import.meta.glob`, so this package needs no Node types.
interface ImportMeta {
  glob<T>(
    pattern: string,
    options: { readonly query: "?raw"; readonly import: "default"; readonly eager: true },
  ): Record<string, T>;
}
