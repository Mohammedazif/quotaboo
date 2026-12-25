#!/usr/bin/env bash
# Installs the VS Code extension and the Cinnamon desktop widget for the current user.
set -euo pipefail
cd "$(dirname "$0")"
# Use the bundled PNGs when the editable assets aren't present.
if [ -f media/logo.svg ] && [ -f logo-options/render-icons.sh ]; then
  bash logo-options/render-icons.sh --app-only
fi
npx --yes @vscode/vsce package --allow-missing-repository --skip-license --out quotaboo.vsix
code --install-extension quotaboo.vsix --force
shared="accounts.js activity.js journal.js notifications.js collector.js insights.js settings.js compact.js storage.js handoff.js platform.js search.js antigravity.js sync.js grok.js"
# The two need different names: Cinnamon tells add-ons apart by name only.
install_addon() { mkdir -p "$2" && cp "$1"/* $shared "$2/" && cp media/logo.png "$2/icon.png"; }
install_addon desklet/quotaboo@local "$HOME/.local/share/cinnamon/desklets/quotaboo@local"
install_addon applet/quotaboo-panel@local "$HOME/.local/share/cinnamon/applets/quotaboo-panel@local"
# Alerts, folder limits and the status line inside Claude Code and Codex. The setup page in VS Code asks before
# adding them; this only updates what you already have. Undo with: node claude-code/setup.js --remove
data="${QUOTABOO_DATA_DIR:-$HOME/.local/share/quotaboo}"
mkdir -p "$data/claude-code" && cp claude-code/*.js $shared media/logo.png "$data/claude-code/"
node claude-code/setup.js --update
echo "Done. Reload VS Code. Widget: right-click the desktop > Add Desklets. Panel icon: right-click the panel > Applets. Look for QuotaBoo."
