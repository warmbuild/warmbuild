// Xcode reads an xcconfig `#include` path relative to the including file, so the committed line
// names a per-Mac file beside it, which includes ~/.warmbuild/warmbuild.xcconfig by its absolute
// path. Both includes are optional, so a Mac without Warmbuild builds exactly as before.

export const LOCAL_NAME = "warmbuild.local.xcconfig";
export const INCLUDE_LINE = `#include? "${LOCAL_NAME}"`;
export const INCLUDE_BLOCK =
  `\n// Warmbuild compilation cache, on Macs that run it (warmbuild start writes ${LOCAL_NAME}; ` +
  `elsewhere nothing changes).\n${INCLUDE_LINE}\n`;
export const CREATED_NAME = "Warmbuild.xcconfig";

const INCLUDES_WARMBUILD = /^\s*#include\??\s*"([^"]*\/)?warmbuild\.local\.xcconfig"/m;

export const includesWarmbuild = (text: string | undefined) =>
  text !== undefined && INCLUDES_WARMBUILD.test(text);
