import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Hyprland
import Quickshell.Wayland
import "qml/Juice.js" as Juice

// Headless juice service. Reads this plugin's inline settings from
// shell.json and the current theme palette, writes ~/.config/hypr/juice.lua,
// and keeps the one-line hook in hyprland.lua (both through bin/juice-hook).
// Disabling or removing the plugin deletes both again.
//
// One rule for reloads: after every change the service makes (writing
// juice.lua, adding the hook), it reloads Hyprland itself. Hyprland's own
// autoreload may reload as well; one redundant reload per settings or theme
// change buys not depending on its watcher (off when misc:disable_autoreload
// is set, blind to a file that was missing at its last load, and tied to
// inodes an editor's rename can swap).
//
// While a window is focused it also "shimmers" the border: every second it
// sends the next step of a slow colour flow to Hyprland's request socket
// (`/eval`, what `hyprctl eval` sends), and Hyprland eases each step. A
// reload drops eval changes; the next tick simply sends again.
Item {
  id: root

  // Injected by omarchy-shell (capability-scoped for third-party plugins).
  property var shell: null
  property var manifest: null

  // Omarchy's Hyprland bootstrap hard-codes $HOME/.config for `require`, and
  // theme-set hard-codes $HOME/.local/state, so these do too.
  readonly property string home: Quickshell.env("HOME")
  // Only for the teardown, which checks whether the plugin is still enabled.
  readonly property string shellJsonPath: home + "/.config/omarchy/shell.json"
  readonly property string hyprlandLuaPath: home + "/.config/hypr/hyprland.lua"
  readonly property string juiceLuaPath: home + "/.config/hypr/juice.lua"
  readonly property string themeNamePath: home + "/.local/state/omarchy/current/theme.name"
  readonly property string colorsPath: home + "/.local/state/omarchy/current/theme/colors.toml"
  readonly property string hookScriptPath: decodeURIComponent(
    String(Qt.resolvedUrl("bin/juice-hook")).replace(/^file:\/\//, ""))

  // Settings come from Juice's bar entry, through the shell facade's
  // barConfig (Omarchy refreshes it on every config change). Watching
  // shell.json instead misses Omarchy's own writes: they are atomic
  // renames. An entry from before the bar icon (plugins[]) isn't visible
  // here; install.sh moves it into the bar.
  readonly property var barConfig: root.shell ? root.shell.barConfig : null
  property var settings: null
  property string settingsJson: ""
  readonly property var resolved: settings ? Juice.resolveSettings(settings) : null
  property var palette: ({})
  property bool configLoaded: false
  property bool colorsLoaded: false
  property bool juiceLoaded: false

  // juiceExists follows the disk through the watcher on juiceFile; hookOk is
  // the result of the last hook check. Both must hold before anything is
  // sent to Hyprland: without them it isn't running juice.lua.
  property bool juiceExists: false
  property bool hookOk: false
  readonly property bool juiceActive: juiceExists && hookOk

  property bool regenPending: false
  property bool reloadPending: false
  property bool reloadAfterEval: false
  // A regenerate during a write waits for it (writeAgain) instead of
  // overlapping.
  property bool writeAgain: false
  // A save failed: until the retry, the watcher's echo of that failure must
  // not regenerate (and fail again) every 150 ms.
  property bool writeBlocked: false
  property bool writeFailLogged: false
  // What the service last generated, to recognise its own writes coming
  // back through the watcher.
  property string lastGenerated: ""
  // juice.lua went missing, so Hyprland's last reload ran without it. If
  // the file comes back unchanged (someone restored it), it still needs a
  // reload.
  property bool hyprlandMissedJuice: false

  readonly property var activeToplevel: ToplevelManager.activeToplevel
  // Nothing loaded, no focused window, a fullscreen one (no border drawn) or
  // an idle user: nothing to shimmer for.
  readonly property bool shimmerRunning: resolved !== null && resolved.shimmer && colorsLoaded
    && juiceActive && activeToplevel !== null && !activeToplevel.fullscreen && !idleMonitor.isIdle
  property real shimmerPhase: 0
  // True when the live border may differ from juice.lua (an eval was sent).
  // Starts true: a previous instance (shell restart, hot-reload) may have
  // left a step live. With shimmer off that costs one reload per shell
  // start; a probe comparing Hyprland's printed gradient was tried and
  // dropped (its angle printing truncates, and user config can differ).
  property bool shimmerApplied: true
  // Sent: the last chunk handed to Hyprland (live, or about to be).
  // Pending: the next one, sent when the request in flight finishes.
  property string sentShimmerLua: ""
  property string pendingShimmerLua: ""
  // The Socket of the request in flight. One per request: a Socket that
  // failed to connect never reconnects (Quickshell keeps the dead
  // QLocalSocket), so each request gets a fresh one.
  property var evalSocket: null
  readonly property bool evalBusy: evalSocket !== null
  property bool evalReplyLogged: false
  property bool evalSocketLogged: false

  // No entry means the plugin is being disabled: leave the files alone and
  // let the teardown decide. barConfig is replaced on every config change
  // anywhere, so only a change to Juice's own entry goes further.
  function updateSettings() {
    if (!root.barConfig) return
    var entry = Juice.findEntry(root.barConfig)
    var json = JSON.stringify(entry)
    root.configLoaded = true
    if (json === root.settingsJson) return
    root.settingsJson = json
    root.settings = entry
    regenTimer.restart()
  }

  onBarConfigChanged: updateSettings()

  // Runs bin/juice-hook from memory (see hookScriptFile).
  function hookCommand(args) {
    var script = hookScriptFile.text()
    return script === "" ? null : ["sh", "-c", script, "juice-hook"].concat(args)
  }

  // Hook first, then juice.lua (writeJuice runs when the hook check exits).
  // Doing both at once raced: a reload between them missed the hook.
  function regenerate() {
    if (!configLoaded || !colorsLoaded || !juiceLoaded || !settings) return
    if (hookProcess.running) {
      root.regenPending = true
      return
    }
    var command = hookCommand(["add", root.hyprlandLuaPath])
    if (!command) {
      console.warn("juice: could not read " + root.hookScriptPath)
      return
    }
    hookProcess.command = command
    hookProcess.running = true
  }

  function writeJuice(hookAdded) {
    if (!root.settings) return
    if (writeProcess.running) {
      root.writeAgain = true
      return
    }
    var text = Juice.generate(root.palette, root.resolved)
    root.lastGenerated = text
    if (root.juiceExists && text === juiceFile.text()) {
      // Already on disk, so any earlier write failure is over. Hyprland may
      // still be running without it.
      root.writeBlocked = false
      root.writeFailLogged = false
      writeRetryTimer.stop()
      if (hookAdded || root.hyprlandMissedJuice) root.requestReload()
      return
    }
    var command = hookCommand(["write", root.juiceLuaPath, text])
    if (!command) return
    writeProcess.command = command
    writeProcess.running = true
  }

  function requestReload() {
    if (root.juiceExists) root.hyprlandMissedJuice = false
    if (reloadProcess.running) root.reloadPending = true
    else reloadProcess.running = true
  }

  function pushShimmer(phase) {
    if (!root.juiceActive) return
    var lua = Juice.shimmerLua(root.palette, root.resolved, phase)
    var target = root.pendingShimmerLua !== "" ? root.pendingShimmerLua : root.sentShimmerLua
    if (lua === target) return
    // Back to what is already going out: just drop the queued step.
    root.pendingShimmerLua = lua === root.sentShimmerLua ? "" : lua
    if (!root.evalBusy) root.sendPendingShimmer()
  }

  function sendPendingShimmer() {
    if (root.pendingShimmerLua === "" || !root.juiceActive || root.evalSocket) return
    root.sentShimmerLua = root.pendingShimmerLua
    root.pendingShimmerLua = ""
    evalWatchdog.restart()
    root.evalSocket = evalSocketComponent.createObject(root, {
      path: Hyprland.requestSocketPath,
      request: "/eval " + root.sentShimmerLua
    })
    root.evalSocket.connected = true
  }

  // Ends the request on `socket`; late signals from an older socket are
  // ignored. A request that was never written didn't reach Hyprland: forget
  // it, and the next tick sends a fresh step. Never resend at once: a
  // refused connect fails synchronously and would recurse.
  function finishEval(socket) {
    if (!socket || socket !== root.evalSocket) return
    root.evalSocket = null
    // Drop the target state first, or Quickshell reconnects on close and
    // sends the request again.
    socket.connected = false
    socket.destroy()
    evalWatchdog.stop()
    if (!socket.written) root.sentShimmerLua = ""
    if (root.reloadAfterEval) {
      root.reloadAfterEval = false
      root.requestReload()
    }
    root.sendPendingShimmer()
  }

  // Drops any live shimmer step by reloading (a reload restores the file's
  // colours exactly), after the request in flight, if any, has landed.
  function clearShimmer() {
    root.shimmerApplied = false
    root.pendingShimmerLua = ""
    root.shimmerPhase = 0
    if (root.evalBusy) root.reloadAfterEval = true
    else root.requestReload()
  }

  // Shimmer switched off in the settings. (When the plugin is being
  // disabled, settings is null and the teardown reload restores everything.)
  onResolvedChanged: {
    if (resolved && !resolved.shimmer && (shimmerApplied || evalBusy)) clearShimmer()
  }

  // Juice stopped being loaded (hook gone, file gone). Usually the service
  // puts it back within a moment (and that reload drops any eval), so only
  // if it stays gone does a reload put the user's own colours back.
  onJuiceActiveChanged: {
    if (juiceActive) {
      restoreTimer.stop()
    } else {
      pendingShimmerLua = ""
      restoreTimer.restart()
    }
  }

  Timer {
    id: restoreTimer
    interval: 1500
    onTriggered: {
      if (root.juiceActive || !(root.shimmerApplied || root.evalBusy)) return
      root.clearShimmer()
    }
  }

  Timer {
    id: regenTimer
    interval: 150
    onTriggered: root.regenerate()
  }

  // A failed write is retried once things have had a moment to settle.
  Timer {
    id: writeRetryTimer
    interval: 5000
    onTriggered: {
      root.writeBlocked = false
      regenTimer.restart()
    }
  }

  // Read once, at startup, and kept in memory: `omarchy plugin remove`
  // deletes the plugin folder before the teardown in onDestruction runs.
  FileView {
    id: hookScriptFile
    path: root.hookScriptPath
    blockLoading: true
  }

  // theme-set swaps the whole theme folder, then rewrites theme.name, so a
  // change here means colors.toml is new: re-read it rather than watching it
  // (a watch on the old folder's file would be gone). Only the change
  // signal matters; the name itself is never used.
  FileView {
    id: themeNameFile
    path: root.themeNamePath
    watchChanges: true
    printErrors: false
    onFileChanged: colorsFile.reload()
  }

  // Parsed with the alias steps of Omarchy's own resolver (Juice.themePalette).
  FileView {
    id: colorsFile
    path: root.colorsPath
    watchChanges: false
    printErrors: false
    onLoaded: {
      root.palette = Juice.themePalette(text())
      root.colorsLoaded = true
      regenTimer.restart()
    }
    onLoadFailed: {
      root.palette = ({})
      root.colorsLoaded = true
      regenTimer.restart()
    }
  }

  // Read and watched only; writes go through `juice-hook write`.
  FileView {
    id: juiceFile
    path: root.juiceLuaPath
    watchChanges: true
    printErrors: false
    onFileChanged: reload()
    onLoaded: {
      root.juiceExists = true
      // Our own writes come back here through the watcher; only a file that
      // differs from what we generated, or one Hyprland missed (deleted and
      // put back by someone else), needs the full regenerate.
      var current = root.settings && root.juiceLoaded && text() === root.lastGenerated
      root.juiceLoaded = true
      if ((!current || root.hyprlandMissedJuice) && !root.writeBlocked) regenTimer.restart()
    }
    onLoadFailed: {
      root.juiceExists = false
      root.hyprlandMissedJuice = true
      root.juiceLoaded = true
      if (!root.writeBlocked) regenTimer.restart()
    }
  }

  // juice-hook write: temp file + mv, so nobody reads a half-written file,
  // and a definite exit code (a FileView save's completion signal can go
  // missing when a reload overlaps it, which wedged the service).
  Process {
    id: writeProcess
    onExited: function(exitCode) {
      // Re-read either way: text() and juiceExists must reflect the disk
      // before the reload's regenerate compares against them.
      juiceFile.reload()
      if (exitCode === 0) {
        root.writeBlocked = false
        root.writeFailLogged = false
        writeRetryTimer.stop()
        // Hyprland loads the new file with this reload.
        root.hyprlandMissedJuice = false
        root.requestReload()
      } else {
        root.writeBlocked = true
        if (!root.writeFailLogged)
          console.warn("juice: could not write " + root.juiceLuaPath + " (retrying every 5 s, logged once)")
        root.writeFailLogged = true
        writeRetryTimer.restart()
      }
      if (root.writeAgain) {
        root.writeAgain = false
        regenTimer.restart()
      }
    }
  }

  Timer {
    id: shimmerTimer
    interval: Juice.SHIMMER_TICK_MS
    repeat: true
    running: root.shimmerRunning
    onTriggered: {
      var step = Juice.SHIMMER_TICK_MS / 1000 / root.resolved.shimmerSeconds
      root.shimmerPhase = (root.shimmerPhase + step) % 1
      root.shimmerApplied = true
      root.pushShimmer(root.shimmerPhase)
    }
  }

  IdleMonitor {
    id: idleMonitor
    timeout: 60
    respectInhibitors: true
  }

  // One short connection per request, like hyprctl: write, and Hyprland
  // replies ("ok" or an error) and closes.
  Component {
    id: evalSocketComponent
    Socket {
      id: socket
      property string request: ""
      property bool written: false
      parser: SplitParser {
        splitMarker: ""
        onRead: function(data) {
          if (data.trim() === "ok" || root.evalReplyLogged) return
          root.evalReplyLogged = true
          console.warn("juice: Hyprland rejected a shimmer step (logged once): " + data)
        }
      }
      onError: function(error) {
        // 1 = QLocalSocket::PeerClosedError: Hyprland closing after its
        // reply, which is how every request ends; onConnectedChanged has it.
        if (error === 1) return
        if (!root.evalSocketLogged) {
          root.evalSocketLogged = true
          console.warn("juice: shimmer socket error " + error + " on " + path + " (logged once)")
        }
        // A failed connect never flips `connected`; a dropped connection
        // does, and onConnectedChanged finishes that request.
        if (!connected) root.finishEval(socket)
      }
      onConnectedChanged: {
        if (connected) {
          if (written) return
          write(request)
          flush()
          written = true
        } else {
          root.finishEval(socket)
        }
      }
    }
  }

  // A request that never connects or never gets closed must not wedge the
  // shimmer.
  Timer {
    id: evalWatchdog
    interval: 2000
    onTriggered: root.finishEval(root.evalSocket)
  }

  Process {
    id: reloadProcess
    command: ["hyprctl", "reload"]
    onExited: {
      if (root.reloadPending) {
        root.reloadPending = false
        running = true
      }
    }
  }

  // juice-hook add exits 0 (hook present), 10 (added), 11 (no
  // hyprland.lua) or 1 (error).
  Process {
    id: hookProcess
    onExited: function(exitCode) {
      root.hookOk = exitCode === 0 || exitCode === 10
      if (exitCode === 1) console.warn("juice: could not add the hook to " + root.hyprlandLuaPath)
      root.writeJuice(exitCode === 10)
      // Not loaded (no hook, no hyprland.lua): a step left live by a
      // previous instance would never be cleared, since juiceActive never
      // changes. restoreTimer reloads if one may be.
      if (!root.juiceActive) restoreTimer.restart()
      if (root.regenPending) {
        root.regenPending = false
        regenTimer.restart()
      }
    }
  }

  Process {
    id: configErrorsProcess
    command: ["hyprctl", "configerrors"]
    stdout: StdioCollector {
      waitForEnd: true
      onStreamFinished: {
        var errors = text.trim()
        if (errors !== "") console.warn("juice: hyprctl configerrors after reload:\n" + errors)
      }
    }
  }

  // After any reload (ours, the user's, a theme switch) the eval'd shimmer is
  // gone, unless a request was still in flight and lands after it; and an
  // `omarchy refresh hyprland` may have dropped the hook, so re-check it.
  Connections {
    target: Hyprland
    function onRawEvent(event) {
      if (!event || event.name !== "configreloaded") return
      root.shimmerApplied = root.evalBusy
      root.sentShimmerLua = ""
      if (!configErrorsProcess.running) configErrorsProcess.running = true
      if (root.settings) regenTimer.restart()
    }
  }

  Component.onDestruction: {
    var command = hookCommand(["teardown", root.shellJsonPath, root.juiceLuaPath,
      root.hyprlandLuaPath, Juice.PLUGIN_ID])
    if (command) Quickshell.execDetached(command)
  }
}
