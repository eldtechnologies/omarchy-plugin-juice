// Pure functions behind the juice service: parse the theme palette, resolve
// settings against presets, and generate ~/.config/hypr/juice.lua.
//
// Nothing a user or theme supplies is ever copied into the Lua as text. The
// output holds only clamped numbers, rgba() strings rebuilt from parsed hex,
// and values picked from the fixed tables below. Keep it that way.
//
// Plain JS (no .pragma) so node can require it for the tests.

var PLUGIN_ID = "com.eldtechnologies.juice"

// Gradient stops by palette key. Each stop is a list of colors.toml keys
// tried in order; "accent" is the last resort for every stop.
var PALETTES = {
  aurora: [["accent"], ["bright_magenta", "magenta"], ["bright_cyan", "cyan"], ["accent"]],
  sunset: [["red", "bright_red"], ["orange", "bright_yellow"], ["yellow"], ["red", "bright_red"]],
  ocean: [["blue", "bright_blue"], ["cyan", "bright_cyan"], ["green", "bright_green"], ["blue", "bright_blue"]],
  mono: [["accent"], ["light_foreground", "foreground"], ["accent"]]
}

// Window open/close styles. "stock" leaves Omarchy's popin in place.
var WINDOW_MOTION = {
  stock: null,
  popin: "popin 80%",
  slide: "slide",
  gnomed: "gnomed"
}

// Workspace switch styles. "off" leaves Omarchy's default (no animation).
var WORKSPACE_MOTION = {
  off: null,
  slide: "slide",
  slidevert: "slidevert",
  slidefade: "slidefade 20%"
}

var PRESETS = {
  subtle: {
    borderSize: 2, rounding: 6, roundingPower: 2,
    glow: false, glowRange: 12, glowStrength: 25,
    rotate: true, rotateSeconds: 10, angle: 45, palette: "aurora",
    shimmer: false, shimmerSeconds: 30,
    windowMotion: "stock", workspaceMotion: "off", dimInactive: 0
  },
  juicy: {
    borderSize: 3, rounding: 8, roundingPower: 2,
    glow: true, glowRange: 18, glowStrength: 47,
    rotate: true, rotateSeconds: 8, angle: 45, palette: "aurora",
    shimmer: true, shimmerSeconds: 24,
    windowMotion: "stock", workspaceMotion: "off", dimInactive: 0
  },
  max: {
    borderSize: 4, rounding: 12, roundingPower: 2.5,
    glow: true, glowRange: 28, glowStrength: 60,
    rotate: true, rotateSeconds: 5, angle: 45, palette: "aurora",
    shimmer: true, shimmerSeconds: 12,
    windowMotion: "popin", workspaceMotion: "slide", dimInactive: 10
  }
}

var DEFAULT_PRESET = "juicy"

// [min, max, decimals] for every numeric setting. Each must stay inside
// what Hyprland 0.56 accepts for the option it feeds (tests check the
// generated values against HYPRLAND_LIMITS there): rounding 0-20,
// rounding_power 2-10, and an animation speed of at most 100, in 100 ms
// units, so one border turn can take at most 10 s.
var RANGES = {
  borderSize: [1, 8, 0],
  rounding: [0, 20, 0],
  roundingPower: [2, 10, 1],
  glowRange: [1, 60, 0],
  glowStrength: [0, 100, 0],
  rotateSeconds: [2, 10, 0],
  shimmerSeconds: [6, 120, 0],
  angle: [0, 359, 0],
  dimInactive: [0, 50, 0]
}

var FALLBACK_ACCENT = "7aa2f7"

function _has(obj, key) {
  return obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key)
}

// colors.toml -> { key: "rrggbb" }. Only `key = "#rrggbb"` lines count,
// quoted or not (#rrggbbaa has its alpha dropped); anything else is
// ignored. Omarchy also accepts unquoted values, but keeps a trailing
// `# comment` on them as part of the value; juice drops it. Omarchy also
// counts non-hex values (rgb(), bare words) as set; juice ignores those
// keys, so for them its alias fallbacks can differ from Omarchy's.
function parseColors(text) {
  var out = {}
  var lines = String(text || "").split(/\r?\n/)
  var re = /^\s*([A-Za-z0-9_]+)\s*=\s*(["']?)#([0-9A-Fa-f]{6})(?:[0-9A-Fa-f]{2})?\2\s*(?:#.*)?$/
  for (var i = 0; i < lines.length; i++) {
    var m = re.exec(lines[i])
    if (m) out[m[1]] = m[3].toLowerCase()
  }
  return out
}

// The alias steps of Omarchy's own resolver (bin/omarchy-theme-color,
// resolve_theme_colors), applied in its order: [canonical, alias] pairs,
// and a canonical name always wins over its alias. Its derived shades
// (bright_* mixed from the base colour) are left out on purpose: for a
// missing base it mixes an empty value into #333333, and juice's palettes
// already fall back from bright_* to the base colour.
var COLOR_ALIASES = [
  ["background", "bg"], ["dark_background", "dark_bg"], ["darker_background", "darker_bg"],
  ["lighter_background", "lighter_bg"], ["foreground", "fg"], ["dark_foreground", "dark_fg"],
  ["light_foreground", "light_fg"], ["bright_foreground", "bright_fg"],
  ["background", "color0"], ["foreground", "color7"],
  ["red", "color1"], ["green", "color2"], ["yellow", "color3"], ["blue", "color4"],
  ["magenta", "color5"], ["cyan", "color6"], ["bright_red", "color9"], ["bright_green", "color10"],
  ["bright_yellow", "color11"], ["bright_blue", "color12"], ["bright_magenta", "color13"],
  ["bright_cyan", "color14"],
  ["magenta", "purple"], ["bright_magenta", "bright_purple"],
  // Omarchy overwrites color7 with foreground before this step, so
  // foreground (itself filled from color7 above) is what light_foreground
  // gets.
  ["light_foreground", "foreground"],
  ["bright_foreground", "color15"], ["bright_foreground", "foreground"],
  ["orange", "yellow"],
  // Not Omarchy's: a theme without an accent gets its blue rather than
  // juice's fixed fallback colour.
  ["accent", "blue"]
]

function resolveAliases(colors) {
  var out = {}
  for (var key in colors) if (_has(colors, key)) out[key] = colors[key]
  for (var i = 0; i < COLOR_ALIASES.length; i++) {
    var canonical = COLOR_ALIASES[i][0]
    var alias = COLOR_ALIASES[i][1]
    if (!_has(out, canonical) && _has(out, alias)) out[canonical] = out[alias]
  }
  return out
}

// colors.toml text -> the palette juice uses.
function themePalette(text) {
  return resolveAliases(parseColors(text))
}

function clampNumber(value, key, fallback) {
  var range = RANGES[key]
  var n = typeof value === "number" ? value : (typeof value === "string" && value.trim() !== "" ? Number(value) : NaN)
  if (!isFinite(n)) n = fallback
  n = Math.min(range[1], Math.max(range[0], n))
  var factor = Math.pow(10, range[2])
  return Math.round(n * factor) / factor
}

function _bool(value, fallback) {
  return typeof value === "boolean" ? value : fallback
}

function _choice(value, table, fallback) {
  return typeof value === "string" && _has(table, value) ? value : fallback
}

// Inline shell.json entry -> complete, clamped settings. Unknown keys and
// bad values fall back to the chosen preset.
function resolveSettings(entry) {
  var raw = entry !== null && typeof entry === "object" ? entry : {}
  var presetName = _choice(raw.preset, PRESETS, DEFAULT_PRESET)
  var base = PRESETS[presetName]
  var s = { preset: presetName }
  for (var key in RANGES) s[key] = clampNumber(_has(raw, key) ? raw[key] : base[key], key, base[key])
  s.glow = _bool(raw.glow, base.glow)
  s.rotate = _bool(raw.rotate, base.rotate)
  s.shimmer = _bool(raw.shimmer, base.shimmer)
  s.palette = _choice(raw.palette, PALETTES, base.palette)
  s.windowMotion = _choice(raw.windowMotion, WINDOW_MOTION, base.windowMotion)
  s.workspaceMotion = _choice(raw.workspaceMotion, WORKSPACE_MOTION, base.workspaceMotion)
  return s
}

// Finds this plugin's entry in a bar config (shell.json's `bar`, as the
// shell facade's barConfig hands it over), or null when absent (absent means
// disabled). Omarchy also accepts a bare "com.eldtechnologies.juice" string
// in the layout: that reads as an entry with no settings (Omarchy's
// updateEntryInline can't write to it, so the panel's changes don't stick
// until it is an object).
function findEntry(barConfig) {
  var layout = barConfig && barConfig.layout
  if (!layout || typeof layout !== "object") return null
  for (var section in layout) {
    if (!_has(layout, section) || !Array.isArray(layout[section])) continue
    for (var i = 0; i < layout[section].length; i++) {
      var entry = layout[section][i]
      if (entry === PLUGIN_ID) return { id: PLUGIN_ID }
      if (entry && entry.id === PLUGIN_ID) return entry
    }
  }
  return null
}

// Settings a user can override on top of a preset.
var OVERRIDE_KEYS = Object.keys(RANGES).concat(["glow", "rotate", "shimmer", "palette", "windowMotion", "workspaceMotion"])

// The inline settings of an entry, without its id (what updateEntryInline
// wants: it replaces the whole entry).
function entrySettings(entry) {
  var out = {}
  if (entry && typeof entry === "object")
    for (var key in entry) if (_has(entry, key) && key !== "id") out[key] = entry[key]
  return out
}

// The entry with one setting changed. Values go through the same checks as
// resolveSettings, so the panel can't store anything the generator wouldn't
// accept; unknown keys are refused. A value equal to the preset's own is
// dropped rather than stored, so a click that changes nothing doesn't pin
// an override that would outlive a later preset change.
function withSetting(entry, key, value) {
  var out = _withSetting(entry, key, value)
  var preset = PRESETS[resolveSettings(entry).preset]
  if (_has(preset, key) && out[key] === preset[key]) delete out[key]
  return out
}

function _withSetting(entry, key, value) {
  var out = entrySettings(entry)
  if (key === "showIcon") {
    out.showIcon = value === true
  } else if (_has(RANGES, key)) {
    out[key] = clampNumber(value, key, resolveSettings(entry)[key])
  } else if (key === "glow" || key === "rotate" || key === "shimmer") {
    out[key] = value === true
  } else if (key === "palette" && _choice(value, PALETTES, null)) {
    out[key] = value
  } else if (key === "windowMotion" && _choice(value, WINDOW_MOTION, null)) {
    out[key] = value
  } else if (key === "workspaceMotion" && _choice(value, WORKSPACE_MOTION, null)) {
    out[key] = value
  }
  return out
}

// The entry switched to a preset: every override goes, other keys
// (showIcon, anything newer) stay.
function withPreset(entry, preset) {
  var out = entrySettings(entry)
  for (var i = 0; i < OVERRIDE_KEYS.length; i++) delete out[OVERRIDE_KEYS[i]]
  out.preset = _choice(preset, PRESETS, DEFAULT_PRESET)
  return out
}

// Whether the look differs from the preset's: an override counts only if
// its (clamped) value differs, so an old out-of-range value that now clamps
// to the preset's doesn't show as custom.
function isCustom(entry) {
  var s = resolveSettings(entry)
  var preset = PRESETS[s.preset]
  for (var i = 0; i < OVERRIDE_KEYS.length; i++)
    if (s[OVERRIDE_KEYS[i]] !== preset[OVERRIDE_KEYS[i]]) return true
  return false
}

function showIcon(entry) {
  return !(entry && entry.showIcon === false)
}

function _hex2(n) {
  var v = Math.min(255, Math.max(0, Math.round(n)))
  return (v < 16 ? "0" : "") + v.toString(16)
}

function rgba(hex, alpha) {
  if (!/^[0-9a-f]{6}$/.test(hex)) hex = FALLBACK_ACCENT
  return "rgba(" + hex + _hex2(alpha * 255) + ")"
}

function gradientStops(colors, paletteName) {
  var accent = _has(colors, "accent") ? colors.accent : FALLBACK_ACCENT
  var spec = PALETTES[_has(PALETTES, paletteName) ? paletteName : "aurora"]
  var stops = []
  for (var i = 0; i < spec.length; i++) {
    var hex = accent
    for (var j = 0; j < spec[i].length; j++) {
      if (_has(colors, spec[i][j])) { hex = colors[spec[i][j]]; break }
    }
    stops.push(hex)
  }
  return stops
}

function _mixHex(a, b, t) {
  var out = ""
  for (var i = 0; i < 6; i += 2) {
    var x = parseInt(a.substr(i, 2), 16)
    var y = parseInt(b.substr(i, 2), 16)
    out += _hex2(x + (y - x) * t)
  }
  return out
}

// Every palette is a closed loop (last stop = first stop). Shimmer slides
// the stops along that loop: phase 0 is exactly gradientStops(), and phase
// 1 comes back round to it, so the colours flow without a seam.
function shimmerStops(colors, paletteName, phase) {
  var stops = gradientStops(colors, paletteName)
  var loop = stops.slice(0, stops.length - 1)
  var m = loop.length
  var p = Number(phase)
  if (!isFinite(p)) p = 0
  p = p - Math.floor(p)
  var out = []
  for (var i = 0; i < m; i++) {
    var pos = (i / m + p) * m
    var k = Math.floor(pos + 1e-9)
    var f = pos - k
    if (f < 1e-9) f = 0
    out.push(f === 0 ? loop[k % m] : _mixHex(loop[k % m], loop[(k + 1) % m], f))
  }
  out.push(out[0])
  return out
}

// One `hyprctl eval` chunk that moves the focused border (and glow) to the
// given shimmer phase. Hyprland eases each change under the `border` leaf.
function shimmerLua(colors, settings, phase) {
  var s = resolveSettings(settings)
  var stops = shimmerStops(colors || {}, s.palette, phase)
  var border = _luaGradient(stops, 1, s.angle, "")
  var lua = "hl.config({ general = { col = { active_border = " + border + " } }, "
    + "group = { col = { border_active = " + border + " } }"
  if (s.glow && s.glowStrength > 0)
    lua += ", decoration = { shadow = { color = " + _luaGradient(stops, s.glowStrength / 100, s.angle, "") + " } }"
  return lua + " })"
}

// One shimmer step per second; a full loop takes shimmerSeconds.
var SHIMMER_TICK_MS = 1000

function _fmt(n) {
  return String(n)
}

function _luaGradient(stops, alpha, angle, indent) {
  var parts = []
  for (var i = 0; i < stops.length; i++) parts.push("\"" + rgba(stops[i], alpha) + "\"")
  return "{\n" + indent + "  colors = { " + parts.join(", ") + " },\n"
    + indent + "  angle = " + _fmt(angle) + ",\n" + indent + "}"
}

function _animation(leaf, speed, bezier, style) {
  return "hl.animation({ leaf = \"" + leaf + "\", enabled = true, speed = " + _fmt(speed)
    + ", bezier = \"" + bezier + "\"" + (style ? ", style = \"" + style + "\"" : "") + " })"
}

// colors (from parseColors) + settings (from resolveSettings) -> juice.lua text.
function generate(colors, settings) {
  var s = resolveSettings(settings)
  var stops = gradientStops(colors || {}, s.palette)
  var L = []

  L.push("-- Generated by " + PLUGIN_ID + ". Do not edit: the plugin rewrites this file.")
  L.push("-- Change the look in the Juice panel, or disable the plugin to get stock Omarchy back.")
  L.push("")
  L.push("local active_border = " + _luaGradient(stops, 1, s.angle, ""))
  L.push("")
  L.push("hl.config({")
  L.push("  general = {")
  L.push("    border_size = " + _fmt(s.borderSize) + ",")
  L.push("    col = { active_border = active_border },")
  L.push("  },")
  L.push("")
  L.push("  group = {")
  L.push("    col = { border_active = active_border },")
  L.push("  },")
  L.push("")
  L.push("  decoration = {")
  L.push("    rounding = " + _fmt(s.rounding) + ",")
  L.push("    rounding_power = " + _fmt(s.roundingPower) + ",")
  if (s.dimInactive > 0) {
    L.push("    dim_inactive = true,")
    L.push("    dim_strength = " + _fmt(s.dimInactive / 100) + ",")
  }
  if (s.glow && s.glowStrength > 0) {
    L.push("")
    L.push("    shadow = {")
    L.push("      enabled = true,")
    L.push("      range = " + _fmt(s.glowRange) + ",")
    L.push("      render_power = 3,")
    L.push("      color = " + _luaGradient(stops, s.glowStrength / 100, s.angle, "      ") + ",")
    L.push("      color_inactive = \"rgba(00000000)\",")
    L.push("    },")
  }
  L.push("  },")
  L.push("})")

  L.push("")
  L.push("hl.curve(\"juiceLinear\", { type = \"bezier\", points = { { 0, 0 }, { 1, 1 } } })")
  L.push("hl.curve(\"juiceOut\", { type = \"bezier\", points = { { 0.23, 1 }, { 0.32, 1 } } })")
  if (s.rotate) {
    // Hyprland's animation speed is in units of 100 ms.
    var speed = Math.round(s.rotateSeconds * 10)
    L.push(_animation("borderangle", speed, "juiceLinear", "loop"))
    if (s.glow && s.glowStrength > 0) L.push(_animation("shadowangle", speed, "juiceLinear", "loop"))
  }
  var windowStyle = WINDOW_MOTION[s.windowMotion]
  if (windowStyle) {
    L.push(_animation("windowsIn", 4.1, "juiceOut", windowStyle))
    L.push(_animation("windowsOut", 1.49, "juiceLinear", windowStyle))
  }
  var workspaceStyle = WORKSPACE_MOTION[s.workspaceMotion]
  if (workspaceStyle) L.push(_animation("workspaces", 4, "juiceOut", workspaceStyle))
  L.push("")
  return L.join("\n")
}

if (typeof module !== "undefined") {
  module.exports = {
    PLUGIN_ID: PLUGIN_ID,
    PALETTES: PALETTES, PRESETS: PRESETS, RANGES: RANGES,
    WINDOW_MOTION: WINDOW_MOTION, WORKSPACE_MOTION: WORKSPACE_MOTION,
    parseColors: parseColors, resolveAliases: resolveAliases, themePalette: themePalette,
    OVERRIDE_KEYS: OVERRIDE_KEYS, entrySettings: entrySettings, withSetting: withSetting,
    withPreset: withPreset, isCustom: isCustom, showIcon: showIcon,
    resolveSettings: resolveSettings, findEntry: findEntry,
    clampNumber: clampNumber, rgba: rgba, gradientStops: gradientStops, generate: generate,
    shimmerStops: shimmerStops, shimmerLua: shimmerLua, SHIMMER_TICK_MS: SHIMMER_TICK_MS
  }
}
