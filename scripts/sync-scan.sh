#!/bin/bash
#
# Copies the part of scan4win that docscan runs in the browser: the pages, the
# search for the paper, the PDF and PNG files, and the made-up pictures that
# the tests look for paper in. It is not changed here, only the name of the
# module in the imports is:
#
#   ./scripts/sync-scan.sh [path to scan4win]
#
# Change that code in scan4win, and run this to take the change over.
set -e
cd "$(dirname "$0")/.."
from=${1:-../scan4win}
if [ ! -d "$from/internal/scan" ]; then
	echo "scan4win not found at $from" >&2
	exit 1
fi
for dir in scan demo device; do
	rm -rf "internal/$dir"
	mkdir -p "internal/$dir"
	for file in "$from/internal/$dir"/*.go; do
		sed 's#github.com/maussoft/scan4win/#github.com/maussoft/docscan/#' "$file" >"internal/$dir/$(basename "$file")"
	done
done
git -C "$from" rev-parse HEAD >internal/SCAN4WIN_COMMIT 2>/dev/null || true
echo "internal/scan, internal/demo and internal/device are those of scan4win $(cut -c1-7 internal/SCAN4WIN_COMMIT 2>/dev/null)"
