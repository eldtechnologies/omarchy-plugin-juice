import QtQuick
import Quickshell
import Quickshell.Io
import Quickshell.Hyprland
import Quickshell.Wayland
import Quickshell.Services.UPower
import "qml/Juice.js" as Juice

// Headless juice service. Reads this plugin's inline settings from
// shell.json and the current theme palette, writes ~/.config/hypr/juice.lua,
// and keeps the one-line hook in hyprland.lua (both through bin/juice-hook).
// Disabling or removing the plugin deletes both again.
//
// Reloads: a settings change is shown at once over `/eval` (liveLua, no
// reload: a reload stalls the compositor and restarts every animation), and
// juice.lua is written once changes settle. Hyprland's own autoreload then
// loads it. Juice reloads itself only when autoreload is off
// (misc:disable_autoreload), or when no reload follows a write within
// 700 ms (the watcher is blind to a file that was missing at its last load).
//
// While a window is focused it also "shimmers" the border: every second it
// sends the next step of a slow colour flow to Hyprland's request socket
// (`/eval`, what `hyprctl eval` sends), and Hyprland eases each step. A
// reload drops eval changes; the next tick simply sends again.
Item {
  id: root

  // Nothing from outside is taken into the shell whole. This process is
  // shared with the bar and the lock screen, so what a file or a child
  // process can make it allocate is capped here, before the allocation.

  // What a child prints, kept only up to `limit` bytes. It arrives in
  // pipe-sized pieces, each already decoded; once the total would pass the
  // limit everything is dropped and `over` says so. The bytes are counted
  // from the decoded text, never below what was read (a character split
  // between two pieces is lost and counts for more), so a file `head` cut
  // at limit + 1 bytes is always over. (Quickshell's own collector keeps all of it.)
  component CappedText: SplitParser {
    property int limit: 65536
    property string text: ""
    property int bytes: 0
    property bool over: false
    splitMarker: ""
    function reset() {
      text = ""
      bytes = 0
      over = false
    }
    // UTF-8 length; half of a surrogate pair counts two, the pair four.
    function utf8Length(s) {
      var n = 0
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i)
        n += c < 0x80 ? 1 : c < 0x800 ? 2 : (c >= 0xD800 && c <= 0xDFFF) ? 2 : 3
      }
      return n
    }
    onRead: function(data) {
      if (over) return
      bytes += utf8Length(data)
      if (bytes > limit) {
        over = true
        text = ""
      } else {
        text += data
      }
    }
  }

  // Output nobody reads. A stream without a parser is kept whole by the shell
  // for as long as the Process lives, whatever the child prints, so every
  // stream of every Process here has one: CappedText, or this.
  component Discard: SplitParser {
    splitMarker: ""
    onRead: function(data) {}
  }

  // A child is asked to stop when its time is up, and killed two seconds
  // later if it is still there, so one that hangs cannot wedge what waits
  // for it. The kill is for the run that was asked to stop and no other: it
  // is called off the moment that run ends.
  component Watchdog: Timer {
    id: watchdog
    property var process: null
    property int seconds: 10
    property Timer kill: Timer {
      interval: 2000
      onTriggered: if (watchdog.process && watchdog.process.running) watchdog.process.signal(9)
    }
    property Connections ended: Connections {
      target: watchdog.process
      function onRunningChanged() { if (!watchdog.process.running) watchdog.kill.stop() }
      // A process started again from its own onExited never reads as
      // stopped: the run that ended takes its kill with it, and the next
      // gets a full time of its own.
      function onExited() {
        watchdog.kill.stop()
        if (watchdog.process.running) watchdog.restart()
      }
    }
    interval: seconds * 1000
    running: process !== null && process.running
    onTriggered: {
      if (!process) return
      process.running = false
      kill.restart()
    }
  }

  // A file read with a hard size limit: `head` hands over at most `limit`
  // bytes and one more, and a file that turns out larger is not parsed at
  // all. A file view has no such cap, so it is used only to notice a change
  // (it is told not to load). Changes are read once they settle, one read at
  // a time.
  component CappedFile: Item {
    id: capped
    property string path: ""
    property int limit: 262144
    property bool watch: false
    property bool again: false
    property bool pending: false
    signal loaded(string text)
    signal failed(bool tooLarge)

    function read() {
      if (capped.path === "") return
      if (reader.running) { capped.again = true; return }
      readerOut.reset()
      reader.command = ["head", "-c", String(capped.limit + 1), "--", capped.path]
      capped.pending = true
      reader.running = true
    }

    onPathChanged: read()

    FileView {
      path: capped.watch ? capped.path : ""
      preload: false
      watchChanges: true
      printErrors: false
      onFileChanged: settle.restart()
    }

    Timer {
      id: settle
      interval: 50
      onTriggered: capped.read()
    }

    Process {
      id: reader
      running: false
      stdout: CappedText { id: readerOut; limit: capped.limit }
      stderr: Discard {}
      // A child that could not be started stops without exiting: that is a
      // failed read too, or whoever waits for this file waits for ever.
      onRunningChanged: {
        if (running || !capped.pending) return
        capped.pending = false
        capped.failed(false)
      }
      onExited: function(exitCode, exitStatus) {
        capped.pending = false
        if (exitCode === 0 && exitStatus === 0 && !readerOut.over) capped.loaded(readerOut.text)
        else capped.failed(readerOut.over)
        readerOut.reset()
        if (capped.again) {
          capped.again = false
          settle.restart()
        }
      }
    }

    Watchdog { process: reader }
  }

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
  // Empty unless it is clearly the plugin folder: teardown deletes the saved
  // settings only when a folder it was given is gone.
  readonly property string pluginDir: /\/bin\/juice-hook$/.test(hookScriptPath)
    ? hookScriptPath.replace(/\/bin\/juice-hook$/, "") : ""
  // A copy of the settings outside shell.json: disabling deletes the bar
  // entry (and the settings on it), so the next enable restores them from
  // here. `omarchy plugin remove` deletes it (see juice-hook teardown).
  readonly property string savedPath: home + "/.local/state/" + Juice.PLUGIN_ID + "/settings.json"

  // Settings come from Juice's bar entry, through the shell facade's
  // barConfig (Omarchy refreshes it on every config change). Watching
  // shell.json instead misses Omarchy's own writes: they are atomic
  // renames. An entry from before the bar icon (plugins[]) isn't visible
  // here; install.sh moves it into the bar.
  readonly property var barConfig: root.shell ? root.shell.barConfig : null
  property var settings: null
  property string settingsJson: ""
  readonly property var resolved: settings ? Juice.resolveSettings(settings) : null
  // Battery saver: what is generated and shimmered while on battery.
  readonly property bool onBattery: UPower.onBattery === true
  readonly property bool batterySaving: resolved !== null && resolved.batterySaver && onBattery
    && (resolved.rotate || resolved.shimmer)
  readonly property var effective: resolved && batterySaving ? Juice.onBatterySettings(resolved) : resolved
  // The saved copy, as last read or written; savedLoaded once it was read
  // (or found missing).
  property bool savedLoaded: false
  property var savedOnDisk: null
  property string savedText: ""
  // Writes of restored settings into a fresh entry so far (see updateSettings).
  property int restoreAttempts: 0
  // Each problem is reported once per service lifetime.
  property var notified: ({})
  property var palette: ({})
  property bool configLoaded: false
  property bool colorsLoaded: false
  property bool juiceLoaded: false

  // juiceExists follows the disk through the watcher in juiceFile; hookOk is
  // the result of the last hook check. Both must hold before anything is
  // sent to Hyprland: without them it isn't running juice.lua.
  property bool juiceExists: false
  // juice.lua as last read from disk, or as just written.
  property string juiceText: ""
  // bin/juice-hook, read once at startup; hookReady once that read ended.
  property string hookScript: ""
  property bool hookReady: false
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
  readonly property bool shimmerRunning: effective !== null && effective.shimmer && colorsLoaded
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
    // Not before the hook script is in memory: the save below runs it.
    if (!root.barConfig || !root.hookReady) return
    var entry = Juice.findEntry(root.barConfig)
    // A fresh entry (just enabled, or from 0.1) gets the saved settings
    // back. The look uses them at once; writing them into shell.json waits
    // for the config to settle (enabling writes it several times, and an
    // early write gets overwritten), and is retried until it sticks.
    if (entry && entry.settingsVersion !== Juice.SETTINGS_VERSION) {
      if (!root.savedLoaded) return
      var restored = Juice.restoredEntry(entry, root.savedOnDisk || entry)
      restored.id = Juice.PLUGIN_ID
      entry = restored
      if (root.restoreAttempts < 5) restoreWriteTimer.restart()
    } else {
      restoreWriteTimer.stop()
      root.restoreAttempts = 0
    }
    var json = JSON.stringify(entry)
    root.configLoaded = true
    if (json === root.settingsJson) return
    root.settingsJson = json
    root.settings = entry
    // Only a marked entry is saved: a fresh one must not overwrite what it
    // is about to restore.
    if (entry && Juice.findEntry(root.barConfig).settingsVersion === Juice.SETTINGS_VERSION)
      root.saveSettings(entry)
    root.lookChanged()
  }

  Timer {
    id: restoreWriteTimer
    interval: 1000
    onTriggered: {
      var current = Juice.findEntry(root.barConfig)
      if (!current || current.settingsVersion === Juice.SETTINGS_VERSION) return
      root.restoreAttempts++
      root.shell.updateEntryInline(Juice.PLUGIN_ID, Juice.restoredEntry(current, root.savedOnDisk || current))
      // If it doesn't come back marked, try again (updateSettings restarts
      // this timer on the next change; this covers no change at all).
      if (root.restoreAttempts < 5) restart()
    }
  }

  // A settings change shows at once (liveLua over /eval, no reload), and
  // is written to juice.lua once changes stop for a moment: a reload stalls
  // the compositor and restarts every animation, so a burst of changes (a
  // slider drag) costs one. Before anything was generated, the first write
  // goes straight away.
  function lookChanged() {
    if (root.lastGenerated === "") {
      regenTimer.restart()
      return
    }
    root.liveRetries = 0
    liveTimer.restart()
    settleTimer.restart()
  }

  // True while a change is shown but not yet in juice.lua.
  // Only the save itself: not the routine re-check after every reload.
  readonly property bool saving: settleTimer.running || writeProcess.running || writeAgain
  readonly property bool saveFailed: writeBlocked

  // misc:disable_autoreload, read at startup. Until known, Juice reloads
  // itself after a write, as if autoreload were off.
  property bool autoreload: false
  property bool reloadDuringWrite: false
  property int liveRetries: 0
  property bool liveReplyLogged: false

  Process {
    id: autoreloadProcess
    running: true
    command: ["hyprctl", "getoption", "misc:disable_autoreload", "-j"]
    stdout: CappedText { id: autoreloadOut; limit: 4096 }
    stderr: Discard {}
    onExited: function(exitCode, exitStatus) {
      try {
        var option = JSON.parse(autoreloadOut.text)
        var off = option.bool !== undefined ? option.bool : option.int
        root.autoreload = exitCode === 0 && exitStatus === 0 && (off === false || off === 0)
      } catch (e) {
        root.autoreload = false
      }
      autoreloadOut.reset()
    }
  }

  Watchdog { process: autoreloadProcess }

  property string pendingLiveLua: ""
  property bool liveApplied: false
  // What liveLua gives for the look in juice.lua, and whether a chunk other
  // than that went out since the last reload. Such a chunk may have set
  // things the file leaves out (dim, glow, unfocused border, animations),
  // which only a reload clears; the same chunk again (shimmer off, a
  // setting the file does not hold) changes nothing a reload would.
  property string fileLiveLua: ""
  property bool liveDirty: false
  property var liveSocket: null

  function sendLive() {
    if (!root.juiceActive || !root.effective) return
    root.pendingLiveLua = Juice.liveLua(root.palette, root.effective)
    if (!root.liveSocket) root.sendPendingLive()
  }

  function sendPendingLive() {
    if (root.pendingLiveLua === "" || !root.juiceActive) return
    var request = "/eval " + root.pendingLiveLua
    if (root.pendingLiveLua !== root.fileLiveLua) root.liveDirty = true
    root.pendingLiveLua = ""
    // The live chunk sets the border too: the next shimmer step must be
    // sent even if it equals the last one. It is not a shimmer step itself
    // (marking it as one made every change with shimmer off reload), but it
    // is live state a reload must clear if juice stops being loaded.
    root.sentShimmerLua = ""
    root.liveApplied = true
    liveWatchdog.restart()
    root.liveSocket = liveSocketComponent.createObject(root, { path: Hyprland.requestSocketPath, request: request })
    root.liveSocket.connected = true
  }

  function finishLive(socket) {
    if (!socket || socket !== root.liveSocket) return
    root.liveSocket = null
    socket.connected = false
    var written = socket.written
    socket.destroy()
    liveWatchdog.stop()
    if (written) {
      root.liveRetries = 0
    } else if (root.pendingLiveLua === "" && root.liveRetries < 3) {
      // Never reached Hyprland (turning shimmer off depends on it): try
      // again shortly, not at once (a refused connect fails synchronously).
      root.liveRetries++
      liveTimer.restart()
      return
    }
    root.sendPendingLive()
  }

  Timer {
    id: liveTimer
    interval: 30
    // Also the retry of a chunk that never reached Hyprland: always the
    // current look, never a stale one.
    onTriggered: root.sendLive()
  }

  Timer {
    id: settleTimer
    interval: 1200
    onTriggered: root.regenerate()
  }

  Timer {
    id: liveWatchdog
    interval: 2000
    onTriggered: root.finishLive(root.liveSocket)
  }

  Component {
    id: liveSocketComponent
    Socket {
      id: live
      property string request: ""
      property bool written: false
      parser: SplitParser {
        splitMarker: ""
        onRead: function(data) {
          if (data.trim() === "ok" || root.liveReplyLogged) return
          root.liveReplyLogged = true
          console.warn("juice: Hyprland rejected a live change (logged once): " + data.slice(0, 400))
        }
      }
      onError: function(error) {
        if (error !== 1 && !connected) root.finishLive(live)
      }
      onConnectedChanged: {
        if (connected) {
          if (written) return
          write(request)
          flush()
          written = true
        } else {
          root.finishLive(live)
        }
      }
    }
  }

  // After juice.lua is written, Hyprland's own watcher normally reloads it
  // (misc:disable_autoreload off). Reloading as well cost a second stall,
  // so reload only if its reload doesn't arrive.
  property bool awaitingReload: false

  function expectReload() {
    if (!root.autoreload) {
      root.requestReload()
      return
    }
    // A reload while the write ran is the watcher's (autoreload is on; one
    // from before the rename is followed by the watcher's own).
    if (root.reloadDuringWrite) return
    root.awaitingReload = true
    reloadFallbackTimer.restart()
  }

  Timer {
    id: reloadFallbackTimer
    interval: 700
    onTriggered: {
      if (!root.awaitingReload) return
      root.awaitingReload = false
      root.requestReload()
    }
  }

  function saveSettings(entry) {
    var text = JSON.stringify(Juice.savedSettings(entry), null, 2) + "\n"
    // While a save runs, the newest text is what must end up on disk:
    // queue it, or drop the queue if the running save already is it.
    if (saveProcess.running) {
      saveProcess.queuedText = text === saveProcess.pendingText ? "" : text
      return
    }
    if (text === root.savedText) return
    var command = hookCommand(["save", root.savedPath, text])
    if (!command) return
    saveProcess.pendingText = text
    saveProcess.command = command
    saveProcess.running = true
  }

  function notifyOnce(key, title, body) {
    if (root.notified[key]) return
    var next = ({})
    for (var k in root.notified) next[k] = root.notified[k]
    next[key] = true
    root.notified = next
    Quickshell.execDetached(["notify-send", "-a", "Juice", "-u", "normal", title, body])
  }

  onBarConfigChanged: updateSettings()

  // Runs bin/juice-hook from memory (see hookScriptFile).
  function hookCommand(args) {
    var script = root.hookScript
    return script === "" ? null : ["sh", "-c", script, "juice-hook"].concat(args)
  }

  // Hook first, then juice.lua (writeJuice runs when the hook check exits).
  // Doing both at once raced: a reload between them missed the hook.
  function regenerate() {
    if (!configLoaded || !colorsLoaded || !juiceLoaded || !hookReady || !settings) return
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
    var text = Juice.generate(root.palette, root.effective)
    var live = Juice.liveLua(root.palette, root.effective)
    root.lastGenerated = text
    if (root.juiceExists && text === root.juiceText) {
      // Already on disk, so any earlier write failure is over. Hyprland may
      // still be running without it.
      root.writeBlocked = false
      root.writeFailLogged = false
      writeRetryTimer.stop()
      // A change made and undone before the settle leaves the file as it
      // was, but a live chunk in between may have set things the file
      // leaves out: only a reload clears them (see liveDirty).
      if (!root.liveDirty) root.fileLiveLua = live
      if (hookAdded || root.hyprlandMissedJuice || root.liveDirty) root.requestReload()
      return
    }
    var command = hookCommand(["write", root.juiceLuaPath, text])
    if (!command) return
    root.reloadDuringWrite = false
    writeProcess.writing = text
    writeProcess.writingLive = live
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
    var lua = Juice.shimmerLua(root.palette, root.effective, phase)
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
  onEffectiveChanged: {
    if (!effective || effective.shimmer || !(shimmerApplied || evalBusy)) return
    // The live chunk puts back the exact colours shimmer changes, so it
    // undoes a step without a reload. A step still in flight could land
    // after it, so then reload as before.
    if (juiceActive && !evalBusy) {
      shimmerApplied = false
      pendingShimmerLua = ""
      shimmerPhase = 0
      liveRetries = 0
      liveTimer.restart()
    } else {
      clearShimmer()
    }
  }

  // Plugged in or unplugged: show and write with or without the motion.
  onBatterySavingChanged: if (settings) root.lookChanged()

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
      if (root.juiceActive || !(root.shimmerApplied || root.evalBusy || root.liveApplied || root.liveSocket)) return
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
  CappedFile {
    id: hookScriptFile
    path: root.hookScriptPath
    limit: 65536
    onLoaded: function(text) {
      root.hookScript = text
      root.hookReady = true
      root.updateSettings()
      regenTimer.restart()
    }
    onFailed: function(tooLarge) {
      // regenerate() logs that the script could not be read.
      root.hookReady = true
      root.updateSettings()
      regenTimer.restart()
    }
  }

  // theme-set swaps the whole theme folder, then rewrites theme.name, so a
  // change here means colors.toml is new: re-read it rather than watching it
  // (a watch on the old folder's file would be gone). Only the change
  // signal matters; the name itself is never read.
  FileView {
    id: themeNameFile
    path: root.themeNamePath
    preload: false
    watchChanges: true
    printErrors: false
    onFileChanged: colorsFile.read()
  }

  // Parsed with the alias steps of Omarchy's own resolver (Juice.themePalette).
  // A missing, unreadable or oversized palette is no palette.
  CappedFile {
    id: colorsFile
    path: root.colorsPath
    limit: 262144
    onLoaded: function(text) {
      root.palette = Juice.themePalette(text)
      root.colorsLoaded = true
      regenTimer.restart()
    }
    onFailed: function(tooLarge) {
      root.palette = ({})
      root.colorsLoaded = true
      regenTimer.restart()
    }
  }

  // Read and watched only; writes go through `juice-hook write`.
  CappedFile {
    id: juiceFile
    path: root.juiceLuaPath
    limit: 262144
    watch: true
    onLoaded: function(text) {
      root.juiceExists = true
      // Our own writes come back here through the watcher; only a file that
      // differs from what we generated, or one Hyprland missed (deleted and
      // put back by someone else), needs the full regenerate.
      var current = root.settings && root.juiceLoaded && text === root.lastGenerated
      root.juiceText = text
      root.juiceLoaded = true
      if ((!current || root.hyprlandMissedJuice) && !root.writeBlocked) regenTimer.restart()
    }
    onFailed: function(tooLarge) {
      // Too large to be ours: there, but to be replaced. Otherwise missing
      // (or unreadable, which the write that follows will report).
      root.juiceExists = tooLarge
      root.juiceText = ""
      if (!tooLarge) root.hyprlandMissedJuice = true
      root.juiceLoaded = true
      if (!root.writeBlocked) regenTimer.restart()
    }
  }

  // The saved settings: read once at startup (only a fresh entry needs
  // them), then written by saveSettings. A missing, unreadable or oversized
  // file is no saved settings.
  CappedFile {
    id: savedFile
    path: root.savedPath
    limit: 65536
    onLoaded: function(text) {
      try {
        var parsed = JSON.parse(text)
        root.savedOnDisk = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null
      } catch (e) {
        root.savedOnDisk = null
      }
      root.savedText = text
      root.savedLoaded = true
      root.updateSettings()
    }
    onFailed: function(tooLarge) {
      root.savedOnDisk = null
      root.savedLoaded = true
      root.updateSettings()
    }
  }

  Process {
    id: saveProcess
    property string pendingText: ""
    property string queuedText: ""
    stdout: Discard {}
    stderr: Discard {}
    onExited: function(exitCode, exitStatus) {
      if (exitCode === 0 && exitStatus === 0) {
        root.savedText = pendingText
        root.savedOnDisk = JSON.parse(pendingText)
      } else {
        console.warn("juice: could not save settings to " + root.savedPath)
      }
      pendingText = ""
      if (queuedText !== "") {
        var next = queuedText
        queuedText = ""
        var command = root.hookCommand(["save", root.savedPath, next])
        if (!command) return
        pendingText = next
        saveProcess.command = command
        running = true
      }
    }
  }

  Watchdog { process: saveProcess }

  // juice-hook write: temp file + mv, so nobody reads a half-written file,
  // and a definite exit code (a file view save's completion signal can go
  // missing when a reload overlaps it, which wedged the service).
  Process {
    id: writeProcess
    property string writing: ""
    property string writingLive: ""
    stdout: Discard {}
    stderr: Discard {}
    onExited: function(exitCode, exitStatus) {
      var written = exitCode === 0 && exitStatus === 0
      // juiceText and juiceExists must reflect the disk before the reload's
      // regenerate compares against them: a write that worked put `writing`
      // there, and the file is read again either way.
      if (written) {
        root.juiceText = writing
        root.juiceExists = true
        root.fileLiveLua = writingLive
      }
      writing = ""
      juiceFile.read()
      if (written) {
        root.writeBlocked = false
        root.writeFailLogged = false
        writeRetryTimer.stop()
        // Hyprland loads the new file with its own reload, or ours.
        root.hyprlandMissedJuice = false
        root.expectReload()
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

  Watchdog { process: writeProcess }

  Timer {
    id: shimmerTimer
    interval: Juice.SHIMMER_TICK_MS
    repeat: true
    running: root.shimmerRunning
    onTriggered: {
      var step = Juice.SHIMMER_TICK_MS / 1000 / root.effective.shimmerSeconds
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
          console.warn("juice: Hyprland rejected a shimmer step (logged once): " + data.slice(0, 400))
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
    stdout: Discard {}
    stderr: Discard {}
    onExited: {
      if (root.reloadPending) {
        root.reloadPending = false
        running = true
      }
    }
  }

  Watchdog { process: reloadProcess }

  // juice-hook add exits 0 (hook present), 10 (added), 11 (no
  // hyprland.lua) or 1 (error).
  Process {
    id: hookProcess
    stdout: Discard {}
    stderr: Discard {}
    onExited: function(exitCode, exitStatus) {
      // Killed (by the watchdog, or anything else) is an error like any other.
      if (exitStatus !== 0) exitCode = 1
      root.hookOk = exitCode === 0 || exitCode === 10
      if (exitCode === 1) {
        console.warn("juice: could not add the hook to " + root.hyprlandLuaPath)
        root.notifyOnce("hook", "Juice could not start",
          "It could not add its hook to ~/.config/hypr/hyprland.lua (is the file writable?). See the shell log.")
      } else if (exitCode === 11) {
        root.notifyOnce("nolua", "Juice needs a newer Omarchy",
          "It needs Hyprland's Lua config (~/.config/hypr/hyprland.lua), which isn't there. "
          + "Update Omarchy, or disable Juice: omarchy plugin disable " + Juice.PLUGIN_ID)
      }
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

  Watchdog { process: hookProcess }

  Process {
    id: configErrorsProcess
    command: ["hyprctl", "configerrors"]
    stdout: CappedText { id: configErrorsOut; limit: 16384 }
    stderr: Discard {}
    onExited: {
      // More than the cap is not kept, so whether it names Juice is not
      // known: it is logged as such, and nobody is notified.
      var errors = configErrorsOut.text.trim()
      if (configErrorsOut.over) console.warn("juice: hyprctl configerrors after reload is too long to show; run it for details")
      else if (errors !== "") console.warn("juice: hyprctl configerrors after reload:\n" + errors)
      if (/juice/i.test(errors))
        root.notifyOnce("configerrors", "Hyprland reported a problem with Juice",
          "Run hyprctl configerrors for details. This Hyprland may be newer or older than Juice supports.")
      configErrorsOut.reset()
    }
  }

  Watchdog { process: configErrorsProcess }

  // After any reload (ours, the user's, a theme switch) the eval'd shimmer is
  // gone, unless a request was still in flight and lands after it; and an
  // `omarchy refresh hyprland` may have dropped the hook, so re-check it.
  Connections {
    target: Hyprland
    function onRawEvent(event) {
      if (!event || event.name !== "configreloaded") return
      if (writeProcess.running) root.reloadDuringWrite = true
      if (root.awaitingReload) {
        root.awaitingReload = false
        reloadFallbackTimer.stop()
      }
      root.shimmerApplied = root.evalBusy
      root.liveApplied = root.liveSocket !== null
      if (root.liveSocket === null) root.liveDirty = false
      root.sentShimmerLua = ""
      if (!configErrorsProcess.running) configErrorsProcess.running = true
      if (!root.settings) return
      // A change is waiting to be written: the reload just put Hyprland back
      // to the file, so show the change again and let the settle write it
      // (writing now would restart the cycle mid-drag).
      if (settleTimer.running) liveTimer.restart()
      else regenTimer.restart()
    }
  }

  Component.onDestruction: {
    var command = hookCommand(["teardown", root.shellJsonPath, root.juiceLuaPath,
      root.hyprlandLuaPath, Juice.PLUGIN_ID, "1", root.savedPath, root.pluginDir])
    if (command) Quickshell.execDetached(command)
  }
}
