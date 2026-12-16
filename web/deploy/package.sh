#!/usr/bin/env bash
# Builds a release package of the web console from the committed tree:
#
#   bash web/deploy/package.sh    ->  dist-deploy/cdc-web-<date>-<commit>.tar.gz
#
# Copy it to the server with install.sh and run: sudo bash install.sh <package>
set -euo pipefail
cd "$(dirname "$0")/../.."      # repository root

if [ -n "$(git status --porcelain)" ]; then
    echo "Commit or stash your changes first; the package is built from HEAD." >&2
    exit 1
fi
runtime=desktop/scrcpy-runtime
[ -f "$runtime/scrcpy-server" ] || { echo "$runtime/scrcpy-server is missing." >&2; exit 1; }

version="$(date +%Y%m%d)-$(git rev-parse --short HEAD)"
(cd web/client && npm ci --no-audit --no-fund && npm run build)

out=dist-deploy
stage="$out/stage-$version"
rm -rf "$stage"
mkdir -p "$stage"
git archive HEAD | tar -x -C "$stage"
cp -r web/client/dist "$stage/web/client/dist"
mkdir -p "$stage/web/deploy/assets"
cp "$runtime/scrcpy-server" "$stage/web/deploy/assets/scrcpy-server"
tar -czf "$out/cdc-web-$version.tar.gz" -C "$stage" .
rm -rf "$stage"
echo "$out/cdc-web-$version.tar.gz"
