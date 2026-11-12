// Vite replaces `import.meta.env.DEV` at build time: true under `vite` (dev server), false in builds.
interface ImportMeta {
  readonly env: { readonly DEV: boolean };
}
