# Changelog

All notable changes to this plugin. The version is set in `manifest.json`;
the panel shows it from there.

## 0.1.0 — 2026-10-11

First release.

- A gradient border in your theme's colours that turns around the focused
  window, with a glow in the same colours that turns with it.
- Shimmer: the border and glow colours slowly flow along the border. Pauses
  when nothing is focused, in fullscreen, and when you are idle.
- Rounded corners, window open and close motion, workspace switch motion,
  and dimming of unfocused windows.
- Presets Subtle, Juicy and Max, with every setting adjustable on top.
- Palettes Aurora, Sunset, Ocean and Mono, resolved from the theme the way
  Omarchy resolves it; a theme switch updates Juice.
- A sparkle in the bar opens the settings panel; the icon can be hidden,
  and the panel still opens with `omarchy-shell shell toggle`.
- Pure Hyprland configuration: one generated `~/.config/hypr/juice.lua` and
  a two-line hook in `hyprland.lua` (backed up first). Disabling or removing
  the plugin takes both out again.
