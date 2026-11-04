#!/bin/bash
# Remove the Juice plugin. Disabling it lets the running service delete
# ~/.config/hypr/juice.lua and its hook line in hyprland.lua; the purge at the
# end does the same from this checkout in case the shell wasn't running.

set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
plugin_id="com.eldtechnologies.juice"
plugin_dir="$HOME/.config/omarchy/plugins/$plugin_id"

if ! omarchy plugin disable "$plugin_id" 2>/dev/null; then
  echo "Could not disable $plugin_id through the shell; cleaning up directly." >&2
fi
if [[ -L $plugin_dir ]]; then rm "$plugin_dir"; else rm -rf "$plugin_dir"; fi
omarchy-shell shell rescanPlugins 2>/dev/null || true

sh "$source_dir/bin/juice-hook" purge "$HOME/.config/hypr/juice.lua" "$HOME/.config/hypr/hyprland.lua"
# Removed, not just disabled: the settings kept for the next enable go too.
rm -rf "$HOME/.local/state/$plugin_id"

echo "Removed. Hyprland is back to your own look."
