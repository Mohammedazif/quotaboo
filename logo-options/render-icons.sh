#!/usr/bin/env bash
# Render the shared app icon and both dashboard tab icons from one SVG.
set -euo pipefail
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

render() {
  if command -v rsvg-convert >/dev/null; then
    rsvg-convert -w "$2" -h "$2" "$1" -o "$3"
  elif command -v gdk-pixbuf-thumbnailer >/dev/null; then
    gdk-pixbuf-thumbnailer -s "$2" "$1" "$3"
  else
    # Keep the original Cinnamon installer fallback for systems without either CLI.
    python3 -c "import gi, sys; gi.require_version('GdkPixbuf','2.0'); from gi.repository import GdkPixbuf as G; G.Pixbuf.new_from_file_at_size(sys.argv[1], int(sys.argv[2]), int(sys.argv[2])).savev(sys.argv[3], 'png', [], [])" "$@"
  fi
}

render media/logo.svg 256 media/logo.png
for theme in light dark; do
  sed "s/<svg /<svg class=\"$theme\" /" media/logo.svg > "$tmp/$theme.svg"
  render "$tmp/$theme.svg" 64 "media/logo-$theme.png"
done

# Linux looks for the app's icon in folders of these sizes only. A single big one is never found.
if [ -d app ]; then
  mkdir -p app/icons
  for size in 16 24 32 48 64 128 256 512; do render media/logo.svg "$size" "app/icons/${size}x${size}.png"; done
fi

if [[ ${1:-} != --app-only ]]; then
  render media/logo.svg 1024 logo-options/5-buddy-transparent.png
  render "$tmp/light.svg" 1024 logo-options/5-buddy-light.png
  render "$tmp/dark.svg" 1024 logo-options/5-buddy-dark.png
fi
