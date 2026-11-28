#!/bin/sh
set -eu

: "${GALLERY_ROOT:=/data/library}"
: "${GALLERY_DATA_DIR:=/data/app}"

# A bind mount at /data hides the image's prepared folders, so create the
# persistent layout on every start.
mkdir -p "$GALLERY_ROOT" "$GALLERY_DATA_DIR"

exec "$@"
