#!/bin/sh
# Installs the gitleaks secret scanner (Linux x64), checking its SHA-256 checksum.
# Usage: sh scripts/install-gitleaks.sh [install-dir]   (default: /usr/local/bin, or ~/.local/bin if not writable)
set -eu
VERSION="8.21.2"
BASE="https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}"
FILE="gitleaks_${VERSION}_linux_x64.tar.gz"
DIR="${1:-/usr/local/bin}"
[ -w "$DIR" ] || DIR="$HOME/.local/bin"
mkdir -p "$DIR"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
curl -sSfL -o "$TMP/$FILE" "$BASE/$FILE"
curl -sSfL -o "$TMP/checksums.txt" "$BASE/gitleaks_${VERSION}_checksums.txt"
expected=$(grep " $FILE\$" "$TMP/checksums.txt" | cut -d' ' -f1)
actual=$(sha256sum "$TMP/$FILE" | cut -d' ' -f1)
[ -n "$expected" ] && [ "$expected" = "$actual" ] || { echo "gitleaks checksum mismatch" >&2; exit 1; }
tar -xzf "$TMP/$FILE" -C "$TMP" gitleaks
install "$TMP/gitleaks" "$DIR/gitleaks"
echo "gitleaks $VERSION installed to $DIR/gitleaks"
