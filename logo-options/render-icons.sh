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

# The icon on a phone's home screen. Phones fill what is see-through with black or white, so the ghost gets the logo's own dark
# purple up to the edges. Android cuts a circle out of the big one, so the ghost is smaller there.
phone=../quotaboo-web/public
if [ -d "$phone" ]; then
  tile() {
    python3 - "$1" > "$tmp/tile.svg" <<'PY'
import sys
size = int(sys.argv[1]); at = 128 - size / 2
s = open('media/logo.svg').read()
s = s.replace('viewBox="28 27 200 200"', f'viewBox="{at} {at} {size} {size}"')
s = s.replace('</defs>', f'<linearGradient id="night" x2="0" y2="1"><stop stop-color="#3a2b73"/><stop offset="1" stop-color="#1b1238"/></linearGradient></defs>\n  <rect x="{at}" y="{at}" width="{size}" height="{size}" fill="url(#night)"/>', 1)
s = s.replace('<use id="edge" xlink:href="#buddy" fill="none" stroke="#27194c" stroke-width="17" stroke-linejoin="round"/>', '')
print(s)
PY
    render "$tmp/tile.svg" "$2" "$tmp/tile.png"
    python3 -c "from PIL import Image; import sys; Image.open(sys.argv[1]).convert('RGB').save(sys.argv[2], optimize=True)" "$tmp/tile.png" "$3"
  }
  tile 255 180 "$phone/apple-touch-icon.png"
  tile 297 512 "$phone/icon-512.png"
fi
