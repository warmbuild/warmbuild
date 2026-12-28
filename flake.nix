# The toolchain for this repository, and the warmbuild CLI for a developer's Mac.
#   nix develop                  Node.js and pnpm, the same builds CI runs (flake.lock pins them)
#   nix build .#warmbuild        the released CLI, pinned to one release (nix/release.json)
{
  description = "warmbuild: the Xcode compilation cache on a developer's Mac";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";

  outputs = { nixpkgs, ... }:
    let
      release = builtins.fromJSON (builtins.readFile ./nix/release.json);
      toolchainSystems = [ "aarch64-darwin" "x86_64-linux" "aarch64-linux" ];
      # Release assets are named with Node.js's architecture names. Intel Macs keep install.sh:
      # Nixpkgs 26.11 dropped x86_64-darwin.
      assetArch = {
        aarch64-darwin = "arm64";
      };

      # Node.js and pnpm move with `nix flake update`. scripts/build-binary.sh embeds the same
      # Node.js version, and package.json's packageManager names this pnpm.
      toolchainFor = system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        {
          node = pkgs.nodejs_26;
          # nixpkgs builds pnpm on its default Node.js; this one runs on ours.
          pnpm = pkgs.pnpm_12.override { nodejs-slim = pkgs.nodejs-slim_26; };
        };

      releaseFor = system:
        let
          warmbuild = nixpkgs.legacyPackages.${system}.callPackage ./nix/warmbuild.nix {
            inherit release;
            arch = assetArch.${system};
          };
        in
        {
          inherit warmbuild;
          default = warmbuild;
        };

      packagesFor = system:
        toolchainFor system
        // nixpkgs.lib.optionalAttrs (assetArch ? ${system}) (releaseFor system);

      devShellFor = system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          toolchain = toolchainFor system;
        in
        {
          default = pkgs.mkShellNoCC {
            packages = [ toolchain.node toolchain.pnpm ];
            # vp comes from the vite-plus devDependency, so `vp` works after `pnpm install`.
            shellHook = ''
              export PATH="$PWD/node_modules/.bin:$PATH"
            '';
          };
        };
    in
    {
      packages = nixpkgs.lib.genAttrs toolchainSystems packagesFor;
      devShells = nixpkgs.lib.genAttrs toolchainSystems devShellFor;
    };
}
