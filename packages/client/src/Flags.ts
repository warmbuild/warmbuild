// The xcodebuild build settings that route Xcode's compilation cache through the server.
// Prefix mapping makes cache keys independent of the checkout and DerivedData paths, so hits
// carry across runners and machines.
export const xcodebuildSettings = (options: { readonly socket: string; readonly casPath: string; readonly workspace: string }) => {
  const map = `$(PROJECT_TEMP_DIR)=/^derived $(BUILT_PRODUCTS_DIR)=/^built $(OBJROOT)/../..=/^dd ${options.workspace}=/^workspace`;
  return [
    "COMPILATION_CACHE_ENABLE_CACHING=YES",
    `COMPILATION_CACHE_CAS_PATH=${options.casPath}`,
    "COMPILATION_CACHE_ENABLE_PLUGIN=YES",
    `COMPILATION_CACHE_REMOTE_SERVICE_PATH=${options.socket}`,
    "COMPILATION_CACHE_ENABLE_DETACHED_KEY_QUERIES=YES",
    "SWIFT_ENABLE_PREFIX_MAPPING=YES",
    "CLANG_ENABLE_PREFIX_MAPPING=YES",
    "SWIFT_ENABLE_PROJECT_PREFIX_MAPPING=YES",
    "CLANG_ENABLE_PROJECT_PREFIX_MAPPING=YES",
    `SWIFT_OTHER_PREFIX_MAPPINGS=${map}`,
    `CLANG_OTHER_PREFIX_MAPPINGS=${map}`,
    "CLANG_MODULES_BUILD_SESSION_FILE=",
  ];
};
