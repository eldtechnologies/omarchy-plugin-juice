// Run with: node --test tests/
import { test, after } from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { execFileSync, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const require = createRequire(import.meta.url)
const J = require("../qml/Juice.js")
const here = path.dirname(fileURLToPath(import.meta.url))
const tokyoNight = fs.readFileSync(path.join(here, "fixtures/tokyo-night.colors.toml"), "utf8")

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "juice-test-"))
after(() => fs.rmSync(scratch, { recursive: true, force: true }))
let counter = 0
function scratchFile(name, text) {
  const file = path.join(scratch, `${counter++}-${name}`)
  fs.writeFileSync(file, text)
  return file
}

function luacOk(text) {
  const r = spawnSync("luac", ["-p", scratchFile("juice.lua", text)], { encoding: "utf8" })
  return r.status === 0 ? "" : r.stderr
}

// Runs the generated Lua against a stub `hl` and returns what it recorded.
const harness = scratchFile("harness.lua", `
  local calls = {}
  local function dump(v)
    if type(v) ~= "table" then return tostring(v) end
    local entries = {}
    for k, val in pairs(v) do entries[#entries + 1] = { tostring(k), val } end
    table.sort(entries, function(a, b) return a[1] < b[1] end)
    local out = {}
    for _, e in ipairs(entries) do out[#out + 1] = e[1] .. "=" .. dump(e[2]) end
    return "{" .. table.concat(out, ",") .. "}"
  end
  hl = {
    config = function(t) calls[#calls + 1] = "config" .. dump(t) end,
    animation = function(t) calls[#calls + 1] = "animation" .. dump(t) end,
    curve = function(name, t) calls[#calls + 1] = "curve:" .. name end,
  }
  dofile(arg[1])
  for _, c in ipairs(calls) do print(c) end
`)
function runLua(text) {
  return execFileSync("lua", [harness, scratchFile("juice.lua", text)], { encoding: "utf8" })
}

test("the Lua stub prints false values", () => {
  assert.match(runLua("hl.config({ shadow = { enabled = false } })"), /enabled=false/)
})

test("parseColors reads key = \"#hex\" lines only", () => {
  const c = J.parseColors(tokyoNight)
  assert.equal(c.accent, "7aa2f7")
  assert.equal(c.bright_magenta, "bb9af7")
  assert.equal(c.mode, undefined)
  const odd = J.parseColors([
    "accent = '#ABCDEF' # comment",
    "blue = \"#11223344\"",
    "bad = \"#12345\"",
    "worse = \"#123456\"\nos.execute(\"rm -rf ~\")",
    "  spaced   =   \"#000000\"  ",
    "[section]",
    "evil = \"#123456\" ; os.exit()"
  ].join("\n"))
  assert.deepEqual(odd, { accent: "abcdef", blue: "112233", worse: "123456", spaced: "000000" })
})

test("parseColors accepts unquoted values (and, unlike Omarchy, drops a trailing comment)", () => {
  assert.deepEqual(J.parseColors("accent = #7AA2F7\nblue = #112233 # note\nbad = #12\nx = \"#112233'"),
    { accent: "7aa2f7", blue: "112233" })
})

test("themePalette resolves Omarchy's aliases, canonical names first", () => {
  // An ANSI-only (legacy) theme.
  const ansi = J.themePalette([1, 2, 3, 4, 5, 6, 7, 9, 13, 14].map(n => `color${n} = "#0000${String(n).padStart(2, "0")}"`).join("\n"))
  assert.equal(ansi.magenta, "000005")
  assert.equal(ansi.cyan, "000006")
  assert.equal(ansi.bright_magenta, "000013")
  assert.equal(ansi.foreground, "000007")
  assert.equal(ansi.accent, "000004", "no accent: falls back to blue")
  assert.deepEqual(J.gradientStops(ansi, "aurora"), ["000004", "000013", "000014", "000004"])

  // purple instead of magenta, legacy fg/bg, canonical beats alias.
  const p = J.themePalette(['accent = "#aa0000"', 'purple = "#bb00bb"', 'fg = "#eeeeee"', 'magenta = "#cc00cc"', 'color5 = "#010101"'].join("\n"))
  assert.equal(p.magenta, "cc00cc", "canonical wins over color5 and purple")
  assert.equal(p.foreground, "eeeeee")
  assert.equal(p.light_foreground, "eeeeee")
  assert.equal(p.accent, "aa0000")

  // Omarchy sets light_foreground from foreground, not from color7.
  const fg = J.themePalette('foreground = "#aaaaaa"\ncolor7 = "#bbbbbb"')
  assert.equal(fg.light_foreground, "aaaaaa")
  assert.equal(fg.foreground, "aaaaaa")
  assert.equal(J.themePalette('color7 = "#bbbbbb"').light_foreground, "bbbbbb", "color7 only: via foreground")

  // bright_foreground: color15 first, then foreground.
  assert.equal(J.themePalette('foreground = "#aaaaaa"\ncolor15 = "#cccccc"').bright_foreground, "cccccc")
  assert.equal(J.themePalette('foreground = "#aaaaaa"').bright_foreground, "aaaaaa")
  assert.equal(J.themePalette('bright_fg = "#dddddd"\ncolor15 = "#cccccc"').bright_foreground, "dddddd", "legacy short name wins")

  // A sparse theme: no invented greys, stops fall back to real colours.
  const sparse = J.themePalette('accent = "#ff8800"\nbackground = "#000000"\nforeground = "#ffffff"')
  assert.deepEqual(J.gradientStops(sparse, "aurora"), ["ff8800", "ff8800", "ff8800", "ff8800"])
  assert.equal(sparse.bright_magenta, undefined)
})

test("Tokyo Night resolves to the same gradient as before", () => {
  assert.deepEqual(J.gradientStops(J.themePalette(tokyoNight), "aurora"), ["7aa2f7", "bb9af7", "0db9d7", "7aa2f7"])
})

test("resolveSettings fills from the preset and clamps", () => {
  assert.deepEqual(J.resolveSettings(null), { preset: "juicy", ...J.PRESETS.juicy })
  const s = J.resolveSettings({ preset: "max", borderSize: 99, rounding: -4, rotateSeconds: "7.6", glow: "yes" })
  assert.equal(s.preset, "max")
  assert.equal(s.borderSize, 8)
  assert.equal(s.rounding, 0)
  assert.equal(s.rotateSeconds, 8, "whole seconds")
  assert.equal(s.glow, true, "non-boolean falls back to the preset")
  assert.equal(J.resolveSettings({ preset: "__proto__" }).preset, "juicy")
  assert.equal(J.resolveSettings({ palette: "constructor" }).palette, "aurora")
  assert.equal(J.resolveSettings({ borderSize: NaN }).borderSize, 3)
  assert.equal(J.resolveSettings({ borderSize: Infinity }).borderSize, 3)
})

test("findEntry finds the plugin in the bar layout", () => {
  assert.equal(J.findEntry(null), null)
  assert.equal(J.findEntry({ layout: "nope" }), null)
  assert.equal(J.findEntry({ layout: { right: "nope" } }), null)
  const bar = { id: J.PLUGIN_ID, preset: "subtle" }
  assert.equal(J.findEntry({ layout: { left: [{ id: "omarchy.menu" }], right: [{ id: "x" }, bar] } }), bar)
  assert.deepEqual(J.findEntry({ layout: { right: ["x", J.PLUGIN_ID] } }), { id: J.PLUGIN_ID }, "bare string entry")
})

test("panel helpers keep entries valid", () => {
  const entry = { id: J.PLUGIN_ID, preset: "max", showIcon: false, future: 1 }
  assert.deepEqual(J.entrySettings(entry), { preset: "max", showIcon: false, future: 1 })
  assert.equal(J.isCustom(entry), false)

  const bigger = J.withSetting(entry, "borderSize", 99)
  assert.deepEqual(bigger, { preset: "max", showIcon: false, future: 1, borderSize: 8 }, "clamped, no id")
  assert.equal(J.isCustom(bigger), true)
  assert.equal(J.withSetting(entry, "borderSize", "junk").borderSize, undefined, "bad value: the preset's, so not stored")
  assert.deepEqual(J.withSetting(entry, "palette", "nope"), J.entrySettings(entry), "bad choice refused")
  assert.deepEqual(J.withSetting(entry, "__proto__", 1), J.entrySettings(entry), "unknown key refused")
  assert.equal(J.withSetting(entry, "glow", "yes").glow, false, "booleans must be booleans")
  assert.equal(J.withSetting(entry, "showIcon", true).showIcon, true)

  // A value equal to the preset's own is not stored (max: borderSize 4,
  // palette aurora), and clears an existing override.
  assert.deepEqual(J.withSetting(entry, "borderSize", 4), J.entrySettings(entry))
  assert.deepEqual(J.withSetting(entry, "palette", "aurora"), J.entrySettings(entry))
  assert.deepEqual(J.withSetting(bigger, "borderSize", 4), J.entrySettings(entry), "override back to the preset value: gone")
  assert.equal(J.isCustom(J.withSetting({ preset: "juicy" }, "glow", true)), false)
  assert.equal(J.isCustom({ preset: "subtle", rotateSeconds: 30 }), false, "clamps to subtle's 10 s: not custom")
  assert.equal(J.isCustom({ preset: "subtle", rotateSeconds: 4 }), true)

  const back = J.withPreset({ ...bigger, glow: false, palette: "ocean" }, "subtle")
  assert.deepEqual(back, { preset: "subtle", showIcon: false, future: 1 })
  assert.equal(J.withPreset(entry, "bogus").preset, "juicy")
  assert.equal(J.showIcon({}), true)
  assert.equal(J.showIcon({ showIcon: false }), false)
  assert.equal(J.showIcon(null), true)
})

test("generate produces valid Lua for every preset, palette and motion", () => {
  const colors = J.parseColors(tokyoNight)
  for (const preset of Object.keys(J.PRESETS))
    for (const palette of Object.keys(J.PALETTES))
      for (const windowMotion of Object.keys(J.WINDOW_MOTION))
        for (const workspaceMotion of Object.keys(J.WORKSPACE_MOTION)) {
          const lua = J.generate(colors, { preset, palette, windowMotion, workspaceMotion })
          assert.equal(luacOk(lua), "", `${preset}/${palette}/${windowMotion}/${workspaceMotion}`)
        }
})

test("generate output runs against a stub hl and sets the expected values", () => {
  const out = runLua(J.generate(J.parseColors(tokyoNight), {}))
  assert.match(out, /border_size=3/)
  assert.match(out, /rounding=8/)
  assert.match(out, /rgba\(7aa2f7ff\)/)
  assert.match(out, /rgba\(bb9af7ff\)/)
  assert.match(out, /rgba\(0db9d7ff\)/)
  assert.match(out, /color_inactive=rgba\(00000000\)/)
  assert.match(out, /leaf=borderangle.*speed=80.*style=loop/)
  assert.match(out, /leaf=shadowangle.*speed=80.*style=loop/)
  assert.doesNotMatch(out, /leaf=workspaces/)
})

test("toggles leave Omarchy's own values alone", () => {
  const lua = J.generate({}, { glow: false, rotate: false, dimInactive: 0 })
  assert.doesNotMatch(lua, /shadow|borderangle|shadowangle|dim_inactive|windowsIn|workspaces/)
  assert.equal(luacOk(lua), "")
})

test("missing palette keys fall back to accent, missing accent to a fixed colour", () => {
  assert.deepEqual(J.gradientStops({ accent: "112233" }, "aurora"), ["112233", "112233", "112233", "112233"])
  assert.deepEqual(J.gradientStops({}, "mono"), ["7aa2f7", "7aa2f7", "7aa2f7"])
})

test("hostile settings and colours never reach the Lua", () => {
  const hostile = "\"]] os.execute('touch /tmp/pwned') --[[\n"
  const settings = {}
  for (const key of ["preset", "palette", "windowMotion", "workspaceMotion", ...Object.keys(J.RANGES), "glow", "rotate"])
    settings[key] = hostile
  const lua = J.generate({ accent: hostile, magenta: "zz" }, settings)
  assert.equal(lua, J.generate({}, {}))
  assert.doesNotMatch(lua, /execute|pwned/)
  // Every quoted string is a known token: rgba(), a curve, a leaf or a style.
  const allowed = /^(rgba\([0-9a-f]{8}\)|juiceLinear|juiceOut|bezier|borderangle|shadowangle|windowsIn|windowsOut|workspaces|loop|popin 80%|slide|gnomed|slidevert|slidefade 20%)$/
  for (const preset of Object.keys(J.PRESETS))
    for (const m of J.generate(J.parseColors(tokyoNight), { preset, windowMotion: "slide", workspaceMotion: "slidefade" }).matchAll(/"([^"]*)"/g))
      assert.match(m[1], allowed)
})

test("every palette is a closed loop, so shimmer has no seam", () => {
  for (const [name, spec] of Object.entries(J.PALETTES))
    assert.deepEqual(spec[0], spec[spec.length - 1], name)
})

test("shimmerStops starts and ends at the base gradient and blends in between", () => {
  const colors = J.parseColors(tokyoNight)
  for (const palette of Object.keys(J.PALETTES)) {
    const base = J.gradientStops(colors, palette)
    assert.deepEqual(J.shimmerStops(colors, palette, 0), base, palette)
    assert.deepEqual(J.shimmerStops(colors, palette, 1), base, palette)
    assert.deepEqual(J.shimmerStops(colors, palette, 2.5), J.shimmerStops(colors, palette, 0.5), palette)
    for (let phase = 0; phase < 1; phase += 0.05) {
      const stops = J.shimmerStops(colors, palette, phase)
      assert.equal(stops.length, base.length)
      assert.equal(stops[0], stops[stops.length - 1], `${palette} @ ${phase}: first = last`)
      for (const hex of stops) assert.match(hex, /^[0-9a-f]{6}$/)
    }
  }
  // Halfway between accent (7aa2f7) and bright_magenta (bb9af7) on aurora.
  assert.equal(J.shimmerStops(colors, "aurora", 1 / 6)[0], "9b9ef7")
})

test("shimmerStops shrugs off a bad phase", () => {
  const colors = J.parseColors(tokyoNight)
  const base = J.gradientStops(colors, "aurora")
  for (const bad of [NaN, Infinity, -Infinity, "x", null, undefined])
    assert.deepEqual(J.shimmerStops(colors, "aurora", bad), base, String(bad))
  assert.deepEqual(J.shimmerStops(colors, "aurora", -0.25), J.shimmerStops(colors, "aurora", 0.75))
})

test("shimmerLua is valid Lua that only touches the border, group border and glow", () => {
  const colors = J.parseColors(tokyoNight)
  for (const preset of Object.keys(J.PRESETS))
    for (const palette of Object.keys(J.PALETTES))
      for (const phase of [0, 0.3, 0.999]) {
        const lua = J.shimmerLua(colors, { preset, palette }, phase)
        assert.equal(luacOk(lua), "", `${preset}/${palette}/${phase}`)
        for (const m of lua.matchAll(/"([^"]*)"/g)) assert.match(m[1], /^rgba\([0-9a-f]{8}\)$/)
      }
  const out = runLua(J.shimmerLua(colors, {}, 0.5))
  assert.match(out, /^config\{decoration=\{shadow=\{color=.*general=\{col=\{active_border=.*group=\{col=\{border_active=/)
  assert.doesNotMatch(J.shimmerLua(colors, { glow: false }, 0.5), /shadow/)
})

test("shimmer settings resolve per preset and clamp", () => {
  assert.equal(J.resolveSettings({ preset: "subtle" }).shimmer, false)
  assert.equal(J.resolveSettings({}).shimmer, true)
  assert.equal(J.resolveSettings({ shimmerSeconds: 1 }).shimmerSeconds, 6)
  assert.equal(J.resolveSettings({ shimmer: "on" }).shimmer, true, "non-boolean falls back")
})

// Hyprland 0.56's own limits (src/config/values/ConfigValues.cpp and
// LuaBindingsConfigRules.cpp: animation speed 0 < s <= 100). A value outside
// them is a config error on the user's screen.
const HYPRLAND_LIMITS = {
  border_size: [0, 20], rounding: [0, 20], rounding_power: [2, 10],
  range: [0, 100], render_power: [1, 4], dim_strength: [0, 1], speed: [0.0001, 100],
  angle: [0, 359]
}
// Hyprland's Int options reject a decimal (juice also keeps angles whole).
const INTEGER_OPTIONS = ["border_size", "rounding", "range", "render_power", "angle"]
// Which options must appear for given settings, so a regression that drops
// one (the glow block, the rotation) fails here instead of passing silently.
function expectedOptions(settings) {
  const s = J.resolveSettings(settings)
  const out = ["border_size", "rounding", "rounding_power", "angle"]
  if (s.glow && s.glowStrength > 0) out.push("range", "render_power")
  if (s.dimInactive > 0) out.push("dim_strength")
  if (s.rotate) out.push("speed")
  return out
}

test("every generated value is inside Hyprland's limits, for presets and extremes", () => {
  const colors = J.themePalette(tokyoNight)
  const cases = Object.keys(J.PRESETS).map((preset) => ({ preset }))
  for (const key of Object.keys(J.RANGES))
    for (const v of [-1e9, J.RANGES[key][0], J.RANGES[key][1], 1e9])
      cases.push({ preset: "max", windowMotion: "slide", workspaceMotion: "slide", [key]: v })
  for (const settings of cases) {
    const lua = J.generate(colors, settings) + "\n" + J.shimmerLua(colors, settings, 0.3)
    for (const [option, [min, max]] of Object.entries(HYPRLAND_LIMITS)) {
      const found = [...lua.matchAll(new RegExp(`\\b${option} = ([^,\\s}]+)`, "g"))]
      if (expectedOptions(settings).includes(option)) assert.ok(found.length > 0, `${option} missing for ${JSON.stringify(settings)}`)
      for (const m of found) {
        const n = Number(m[1])
        assert.ok(Number.isFinite(n) && n >= min && n <= max, `${option} = ${m[1]} for ${JSON.stringify(settings)}`)
        if (INTEGER_OPTIONS.includes(option)) assert.ok(Number.isInteger(n), `${option} = ${m[1]} must be an integer`)
      }
    }
  }
})
