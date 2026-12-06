#!/bin/bash
# Install the Juice plugin into the Omarchy shell.
#
#   ./install.sh          copy the plugin into ~/.config/omarchy/plugins
#   ./install.sh --link   symlink this checkout instead (for development)

set -euo pipefail

source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
plugin_id="com.eldtechnologies.juice"
plugins_root="$HOME/.config/omarchy/plugins"
plugin_dir="$plugins_root/$plugin_id"

omarchy plugin validate "$source_dir"
# Everything below talks to the running shell; check before touching files.
if ! omarchy-shell shell listPlugins >/dev/null 2>&1; then
  echo "omarchy-shell isn't running (or isn't answering); nothing was changed." >&2
  exit 1
fi
mkdir -p "$plugins_root"

if [[ ${1:-} == "--link" ]]; then
  if [[ -e $plugin_dir && ! -L $plugin_dir ]]; then
    echo "$plugin_dir exists and is not a symlink; remove it first." >&2
    exit 1
  fi
  ln -sfn "$source_dir" "$plugin_dir"
  echo "Linked. The shell does not watch through symlinks: run 'omarchy restart shell' after QML edits."
  echo "For development only: 'omarchy plugin update' fails for a linked plugin and resets the checkout (see README, Developing)."
else
  # Start clean so files dropped from newer versions don't linger.
  if [[ -L $plugin_dir ]]; then rm "$plugin_dir"; else rm -rf "$plugin_dir"; fi
  mkdir -p "$plugin_dir/qml" "$plugin_dir/bin"
  for file in Service.qml BarWidget.qml Panel.qml qml/Juice.js; do
    install -m 644 "$source_dir/$file" "$plugin_dir/$file"
  done
  install -m 755 "$source_dir/bin/juice-hook" "$plugin_dir/bin/juice-hook"
  for file in LICENSE README.md CHANGELOG.md DISCLAIMER.md SECURITY.md; do
    if [[ -f $source_dir/$file ]]; then install -m 644 "$source_dir/$file" "$plugin_dir/$file"; fi
  done
  # Last: the folder hot-reloads, and without a manifest it isn't a plugin
  # yet, so the shell never loads a half-copied one.
  install -m 644 "$source_dir/manifest.json" "$plugin_dir/manifest.json"
fi

omarchy-shell shell rescanPlugins
# The rescan is asynchronous; wait until the shell knows the plugin, and
# stop before touching shell.json if it never does.
known=""
for _ in {1..50}; do
  if omarchy-shell shell listPlugins | jq -e --arg id "$plugin_id" 'any(.[]; .id == $id)' >/dev/null; then
    known=1
    break
  fi
  sleep 0.1
done
if [[ -z $known ]]; then
  echo "The plugin files are in place, but the shell didn't pick up $plugin_id;" >&2
  echo "your shell.json was not changed. Check the shell log, then run this again." >&2
  exit 1
fi

# Juice's one shell.json entry (which holds its settings) is its bar icon.
# Installs from before the icon have it in plugins[], where `omarchy plugin
# enable` and `omarchy bar put` leave it (they act only when the id is
# absent). Move it through Omarchy's own CLI, never by editing shell.json:
# remember its settings (read-only), disable (drops the plugins[] entry),
# enable (creates the bar entry), then put each setting back. The service's
# teardown waits 1 s and finds the plugin enabled again, so the look stays.
# If a step fails, the saved settings and the commands to restore them are
# printed, since the old entry is gone by then.
shell_json="$HOME/.config/omarchy/shell.json"
legacy=""
if [[ -f $shell_json ]]; then
  legacy=$(jq -c --arg id "$plugin_id" '
    if any(.bar.layout? | objects | .[] | arrays | .[]; (type == "object" and .id == $id) or . == $id)
    then empty
    else ([.plugins[]? | select(type == "object" and .id == $id)] | first // empty | del(.id))
    end' "$shell_json" 2>/dev/null || true)
fi
restore_commands() {
  jq -r --arg id "$plugin_id" 'to_entries[] | "  omarchy bar set \($id) \(.key) \(.value | tojson | @sh) --json"' <<<"$legacy"
}

if [[ -n $legacy ]]; then
  omarchy plugin disable "$plugin_id" >/dev/null
fi
if ! omarchy plugin enable "$plugin_id"; then
  if [[ -n $legacy && $legacy != "{}" ]]; then
    echo "Enabling failed. Your Juice settings were: $legacy" >&2
    echo "Once it is enabled, restore them with:" >&2
    restore_commands >&2
  fi
  exit 1
fi
if [[ -n $legacy && $legacy != "{}" ]]; then
  failed=""
  while IFS= read -r key; do
    omarchy bar set "$plugin_id" "$key" "$(jq -c --arg k "$key" '.[$k]' <<<"$legacy")" --json >/dev/null || failed=1
  done < <(jq -r 'keys[]' <<<"$legacy")
  if [[ -n $failed ]]; then
    echo "Some Juice settings could not be restored. They were: $legacy" >&2
    echo "Restore them with:" >&2
    restore_commands >&2
  fi
fi
if [[ -n $legacy ]]; then echo "Moved Juice's settings from plugins[] to its bar icon."; fi

printf '\n%s\n' "Juice is on, with its icon in the bar."
printf '%s\n' "Hide the icon from its panel; bring it back with: omarchy bar set $plugin_id showIcon true --json"
printf '%s\n' "Turn Juice off with: omarchy plugin disable $plugin_id"
