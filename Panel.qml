import QtQuick
import Quickshell
import Quickshell.Wayland
import qs.Commons
import qs.Commons as Commons
import qs.Ui
import "qml/Juice.js" as Juice

// Juice settings popup.
//
// Every change is written straight back to Juice's own entry in shell.json
// (bar.shell.updateEntryInline replaces the whole entry, so the full merged
// settings go every time). The service picks it up from the shell's bar
// config and applies it. Slider drags are written at most every 250 ms and
// once more on release.
//
// Laid out in two columns so it usually fits. On a short screen it scrolls,
// with two guards for the sliders inside: the wheel over a slider scrolls
// the panel instead of moving the slider, and scrolling is off while a
// slider is being dragged (or the drag would be stolen mid-slide).
Panel {
  id: root
  moduleName: "com.eldtechnologies.juice"
  manageIpc: false

  property Item anchorItem: null
  property var hostWidget: null

  // The bar's entry, which updates the moment the panel writes it. Only
  // right after an enable, while that entry is still unmarked, the
  // service's restored settings are used instead, so an early change isn't
  // undone by the restore. (Not always the service's: its copy arrives
  // later, and a slider edited from it snapped back to the old value.)
  readonly property var entry: root.settings && root.settings.settingsVersion !== Juice.SETTINGS_VERSION
    && root.service && root.service.settings ? root.service.settings : root.settings
  readonly property var resolved: Juice.resolveSettings(root.entry)
  readonly property bool custom: Juice.isCustom(root.entry)
  readonly property var myLooks: Juice.userPresets(root.entry)
  readonly property string myLook: Juice.currentUserPreset(root.entry)
  // The gradient as it is now (without the closing stop), for the swatches.
  readonly property var stops: {
    var all = Juice.gradientStops(root.service ? root.service.palette : {}, root.resolved.palette,
      root.resolved.customColors)
    return all.slice(0, all.length - 1)
  }
  readonly property var paletteNames: ["aurora", "sunset", "ocean", "prism", "mono", "custom"]
  readonly property var paletteLabels: ({ aurora: "Aurora", sunset: "Sunset", ocean: "Ocean", prism: "Prism",
    mono: "Mono", custom: "Custom" })

  // The theme palettes' colours (without the closing stop), computed only
  // when the theme changes, not on every write; custom's follow its colours.
  readonly property var themeStops: {
    var colors = root.service ? root.service.palette : {}
    var out = {}
    var names = ["aurora", "sunset", "ocean", "prism", "mono"]
    for (var i = 0; i < names.length; i++) {
      var all = Juice.gradientStops(colors, names[i])
      out[names[i]] = all.slice(0, all.length - 1)
    }
    return out
  }
  readonly property var customStops: root.resolved.customColors

  function paletteStops(name) {
    return name === "custom" ? root.customStops : (root.themeStops[name] || [])
  }

  // True when the theme's own palettes (aurora, sunset, ocean) all land in
  // one narrow band of hue: then they look alike. Hue is a circle, so this
  // is the shortest arc holding every coloured stop (greys and very pale
  // colours carry no usable hue and are skipped).
  readonly property bool palettesAlike: {
    var hues = []
    var names = ["aurora", "sunset", "ocean"]
    for (var i = 0; i < names.length; i++) {
      var stops = root.themeStops[names[i]] || []
      for (var j = 0; j < stops.length; j++) {
        var c = Qt.color("#" + stops[j])
        if (c.hsvHue >= 0 && c.hsvSaturation >= 0.15) hues.push(c.hsvHue)
      }
    }
    if (hues.length < 2) return true
    hues.sort(function(a, b) { return a - b })
    // The arc is the circle minus the largest gap between neighbours.
    var gap = hues[0] + 1 - hues[hues.length - 1]
    for (var k = 1; k < hues.length; k++) gap = Math.max(gap, hues[k] - hues[k - 1])
    return 1 - gap < 0.1
  }

  // Custom starts from the colours in use, so choosing it changes nothing
  // until you edit them (instead of silently falling back to Aurora).
  function choosePalette(name) {
    var base = root.pendingSettings || root.entry
    commitTimer.stop()
    root.pendingSettings = null
    if (name === "custom" && root.resolved.customColors.length === 0)
      base = Juice.withSetting(base, "customColors", root.stops.map(function(hex) { return "#" + hex }).join(" "))
    root.write(Juice.withSetting(base, "palette", name))
  }

  // The focused app (the panel itself is a layer, not a window), offered as
  // a plain app.
  readonly property string focusedApp: ToplevelManager.activeToplevel
    ? String(ToplevelManager.activeToplevel.appId || "") : ""
  // The service of this plugin, for its status line; null until it exists.
  readonly property var service: root.bar && root.bar.shell ? root.bar.shell.serviceFor(root.moduleName) : null
  readonly property bool iconShown: Juice.showIcon(root.entry)

  readonly property color foreground: root.bar ? root.bar.foreground : Commons.Color.foreground
  readonly property color dim: Qt.darker(root.foreground, 1.55)
  readonly property string fontFamily: root.bar ? root.bar.fontFamily : Style.font.family
  readonly property int cardWidth: Style.space(560)

  // Shown in the lower right corner, from the manifest the shell gave the
  // service (manifest.json is the only place the version is written).
  readonly property string pluginVersion: root.service && root.service.manifest
    ? String(root.service.manifest.version || "") : ""
  readonly property real columnGap: Style.space(18)

  property var pendingSettings: null
  // "saved" shows for a moment after a save finishes.
  property bool justSaved: false
  readonly property bool serviceSaving: root.service ? root.service.saving === true : false
  onServiceSavingChanged: {
    if (root.serviceSaving) {
      root.justSaved = false
    } else if (!(root.service && root.service.saveFailed)) {
      root.justSaved = true
      savedTimer.restart()
    }
  }
  Timer {
    id: savedTimer
    interval: 1500
    onTriggered: root.justSaved = false
  }
  property int slidersDragging: 0
  // The popout owner, fixed when the panel opens: the bar tracks the open
  // panel by its owner, so changing it while open (by hiding or showing the
  // icon) would strand the bar's state. With the icon hidden, its zero-width
  // slot would still draw the bar's open-panel dash, so the panel owns the
  // popout itself.
  // Kept current while closed, so it is already right when the panel
  // opens (whatever order the open handlers run in), and frozen while open.
  readonly property var liveOwner: root.hostWidget && root.iconShown ? root.hostWidget : root
  property var ownerAtOpen: null

  onLiveOwnerChanged: if (!root.opened) root.ownerAtOpen = root.liveOwner
  onOpenedChanged: {
    if (root.opened) return
    // A drag the closing window cancelled never sees its release.
    root.slidersDragging = 0
    // Later: KeyboardPanel releases the popout under the owner it used, in
    // its own handler for this same change, which may run after this one.
    Qt.callLater(function() { if (!root.opened) root.ownerAtOpen = root.liveOwner })
  }
  Component.onCompleted: root.ownerAtOpen = root.liveOwner

  // Whether shell.json took it (false when nothing changed, or the entry is
  // a bare string Omarchy can't write settings into).
  function write(next) {
    if (!root.bar || !root.bar.shell) return false
    return root.bar.shell.updateEntryInline(root.moduleName, next) === true
  }

  function set(key, value) {
    var base = root.pendingSettings || root.entry
    commitTimer.stop()
    root.pendingSettings = null
    return root.write(Juice.withSetting(base, key, value))
  }

  // Slider moves: coalesce, so a drag doesn't rewrite juice.lua per pixel.
  function setSoon(key, value) {
    root.pendingSettings = Juice.withSetting(root.pendingSettings || root.entry, key, value)
    if (!commitTimer.running) commitTimer.start()
  }

  function applyPreset(name) {
    commitTimer.stop()
    root.pendingSettings = null
    root.write(Juice.withPreset(root.entry, name))
  }

  // Whole-entry changes from helpers that take the current entry.
  function writeWith(helper, arg) {
    commitTimer.stop()
    root.pendingSettings = null
    return root.write(helper(root.entry, arg))
  }

  // A text setting: true when it was valid (stored, or already the value).
  function setText(key, text) {
    var parsed = key === "customColors" ? Juice.parseCustomColors(text) : Juice.parsePlainApps(text)
    if (!parsed) return false
    root.set(key, text)
    return true
  }

  // True when the look is saved under that name (also when it already was).
  function saveLook(text) {
    var name = Juice.cleanPresetName(text)
    if (name === "") return false
    root.writeWith(Juice.withUserPreset, name)
    var saved = Juice.userPresets(Juice.withUserPreset(root.entry, name))
    return saved.some(function(p) { return p.name === name })
  }

  function addPlainApp(name) {
    root.setText("plainApps", root.resolved.plainApps.concat([name]).join(", "))
  }

  // Close first: the icon's slot is the popout owner while it is shown.
  function setIconShown(shown) {
    root.close()
    if (shown) root.set("showIcon", true)
    else root.hideIcon()
  }

  function hideIcon() {
    if (!root.set("showIcon", false)) return
    Quickshell.execDetached(["notify-send", "-a", "Juice", "Juice icon hidden",
      "Juice keeps running. Bring the icon back with:\n"
      + "omarchy bar set com.eldtechnologies.juice showIcon true --json\n"
      + "or open this panel with:\n"
      + "omarchy-shell shell toggle com.eldtechnologies.juice"])
  }

  Timer {
    id: commitTimer
    interval: 250
    onTriggered: {
      if (!root.pendingSettings) return
      root.write(root.pendingSettings)
      root.pendingSettings = null
    }
  }

  // A labelled slider bound to one numeric setting.
  component SettingSlider: Column {
    id: row
    property string label: ""
    property string key: ""
    property string unit: ""
    // The range comes from Juice.RANGES, which matches Hyprland's limits.
    // (A key missing from RANGES is a bug: it fails loudly here.)
    readonly property real minimum: Juice.RANGES[row.key][0]
    readonly property real maximum: Juice.RANGES[row.key][1]
    property real step: 1
    property bool active: true
    readonly property real shown: slider.dragging ? slider.liveValue : root.resolved[row.key]

    spacing: Style.space(2)
    opacity: row.active ? 1 : 0.45

    Item {
      width: parent.width
      height: labelText.implicitHeight

      Text {
        id: labelText
        textFormat: Text.PlainText
        text: row.label
        color: root.foreground
        font.family: root.fontFamily
        font.pixelSize: Style.font.body
      }

      Text {
        anchors.right: parent.right
        textFormat: Text.PlainText
        text: Math.round(row.shown) + row.unit
        color: root.dim
        font.family: root.fontFamily
        font.pixelSize: Style.font.caption
        font.bold: true
      }
    }

    PanelSlider {
      id: slider
      width: parent.width
      onDraggingChanged: root.slidersDragging = Math.max(0, root.slidersDragging + (dragging ? 1 : -1))
      bar: root.bar
      minimum: row.minimum
      maximum: row.maximum
      step: row.step
      integer: true
      enabled: row.active
      value: root.resolved[row.key]
      onMoved: function(v) { root.setSoon(row.key, v) }
      onReleased: function(v) { root.set(row.key, v) }

      // When the panel scrolls, the wheel over a slider scrolls the panel
      // (the slider would otherwise take it and change the setting on every
      // notch). When it fits, the wheel adjusts the slider as usual.
      Item {
        anchors.fill: parent
        z: 1
        WheelHandler {
          enabled: root.overflowing
          onWheel: function(event) {
            root.scrollBy(event.pixelDelta.y !== 0 ? -event.pixelDelta.y
                                                     : -event.angleDelta.y / 120 * Style.space(48))
          }
        }
      }

      // Closing the window mid-drag cancels the press without a release,
      // which would leave the slider dragging (and writing on hover).
      Connections {
        target: root
        function onOpenedChanged() { if (!root.opened) slider.dragging = false }
      }
    }
  }

  component SettingToggle: Toggle {
    property string key: ""
    checked: root.resolved[key] === true
    foreground: root.foreground
    fontFamily: root.fontFamily
    onClicked: root.set(key, !checked)
  }

  component SettingChoice: Column {
    id: choice
    property string label: ""
    property string key: ""
    property var options: []
    spacing: Style.space(4)

    Text {
      textFormat: Text.PlainText
      text: choice.label
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
    }

    ButtonGroup {
      width: parent.width
      options: choice.options
      value: root.resolved[choice.key]
      foreground: root.foreground
      fontFamily: root.fontFamily
      onChanged: function(v) { root.set(choice.key, v) }
    }
  }

  // A text field for a list setting: committed on Enter or when it loses
  // focus; an invalid value is refused and the hint says why.
  component SettingText: Column {
    id: field
    property string label: ""
    property string hint: ""
    property string errorText: ""
    property string placeholder: ""
    property string value: ""
    property var commit: null
    property bool invalid: false
    // Live: a valid value applies shortly after you stop typing (an invalid
    // one waits for Enter, so half-typed text isn't flagged).
    property bool live: false
    spacing: Style.space(4)

    Timer {
      id: liveTimer
      interval: 350
      onTriggered: if (field.commit && input.text !== field.value) field.commit(input.text)
    }

    function reset() { input.text = field.value }
    onValueChanged: if (!input.activeFocus) field.reset()
    // Hidden (another palette chosen, panel closed): drop unfinished text
    // and its error, so it isn't there when the field comes back.
    onVisibleChanged: {
      if (field.visible) return
      liveTimer.stop()
      field.invalid = false
      field.reset()
    }

    Text {
      visible: field.label !== ""
      textFormat: Text.PlainText
      text: field.label
      color: root.foreground
      font.family: root.fontFamily
      font.pixelSize: Style.font.body
    }

    TextField {
      id: input
      width: parent.width
      foreground: root.foreground
      font.family: root.fontFamily
      placeholderText: field.placeholder
      // A writable text field reads the clipboard to know whether it can
      // paste, and on some Qt builds reads all of it, however large. Only
      // the field in use is writable: the panel open, and the field focused
      // or under the pointer. (Hover counts so that a click lands where it
      // was aimed: Qt moves the cursor to the end when a field becomes
      // writable.)
      readOnly: !(root.opened && field.visible && (activeFocus || hovered))
      Component.onCompleted: text = field.value
      onTextEdited: {
        field.invalid = false
        if (field.live) liveTimer.restart()
      }
      onEditingFinished: {
        liveTimer.stop()
        if (input.text === field.value) return
        field.invalid = field.commit ? !field.commit(input.text) : false
        if (!field.invalid) Qt.callLater(field.reset)
      }
    }

    Text {
      width: parent.width
      visible: text !== ""
      wrapMode: Text.Wrap
      textFormat: Text.PlainText
      text: field.invalid ? field.errorText : field.hint
      color: field.invalid ? (root.bar ? root.bar.urgent : Commons.Color.urgent) : root.dim
      font.family: root.fontFamily
      font.pixelSize: Style.font.caption
    }
  }

  component SmallButton: Button {
    bordered: true
    foreground: root.foreground
    fontFamily: root.fontFamily
    fontSize: Style.font.caption
  }

  component Section: PanelSectionHeader {
    foreground: root.dim
    fontFamily: root.fontFamily
    topPadding: Style.space(4)
  }

  // Two equal columns; children get `width: grid.cellWidth`.
  component Pair: Grid {
    id: grid
    readonly property real cellWidth: (width - columnSpacing) / 2
    width: parent ? parent.width : 0
    columns: 2
    columnSpacing: root.columnGap
    rowSpacing: Style.space(8)
  }

  readonly property bool overflowing: flick.contentHeight > flick.height

  function scrollBy(delta) {
    var max = Math.max(0, flick.contentHeight - flick.height)
    flick.contentY = Math.max(0, Math.min(max, flick.contentY + delta))
  }

  KeyboardPanel {
    id: panel
    anchorItem: root.anchorItem
    owner: root.ownerAtOpen || root
    bar: root.bar
    open: root.opened
    focusTarget: keyCatcher
    contentWidth: panel.fittedContentWidth(root.cardWidth)
    contentHeight: panel.fittedContentHeight(body.implicitHeight)

    PanelKeyCatcher {
      id: keyCatcher
      anchors.fill: parent
      onCloseRequested: root.close()
      onMoveRequested: function(dx, dy) { if (dy !== 0) root.scrollBy(dy * Style.space(60)) }
      // The bar finds the slot by the widget, not by this panel item.
      onTabRequested: function(direction) {
        if (root.bar) root.bar.switchPanelFrom(root.hostWidget || root, direction)
      }

      Flickable {
        id: flick
        anchors.fill: parent
        contentWidth: width
        contentHeight: body.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        interactive: root.overflowing && root.slidersDragging === 0

      Column {
        id: body
        width: parent.width
        spacing: Style.space(8)

        Item {
          width: parent.width
          height: title.implicitHeight

          Text {
            id: title
            textFormat: Text.PlainText
            text: "JUICE" + (root.myLook !== "" ? "  ·  " + root.myLook.toUpperCase()
              : root.custom ? "  ·  CUSTOM" : "")
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.subtitle
            font.bold: true
          }

          Row {
            anchors.right: parent.right
            anchors.verticalCenter: title.verticalCenter
            spacing: Style.space(14)

            Text {
              visible: root.custom
              textFormat: Text.PlainText
              text: "reset"
              color: resetHover.hovered ? root.foreground : root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
              font.underline: resetHover.hovered

              HoverHandler { id: resetHover; cursorShape: Qt.PointingHandCursor }
              TapHandler { onTapped: root.applyPreset(root.resolved.preset) }
            }

            // In the header so it stays reachable even when the panel has
            // to scroll.
            Text {
              textFormat: Text.PlainText
              text: root.iconShown ? "hide bar icon" : "show bar icon"
              color: iconHover.hovered ? root.foreground : root.dim
              font.family: root.fontFamily
              font.pixelSize: Style.font.caption
              font.underline: iconHover.hovered

              HoverHandler { id: iconHover; cursorShape: Qt.PointingHandCursor }
              TapHandler { onTapped: root.setIconShown(!root.iconShown) }
            }
          }
        }

        Text {
          width: parent.width
          visible: root.service !== null && root.service.juiceActive === false
          wrapMode: Text.Wrap
          textFormat: Text.PlainText
          text: "Not loaded: Juice could not write its hook or juice.lua. See the shell log."
          color: root.bar ? root.bar.urgent : Commons.Color.urgent
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }

        Text {
          width: parent.width
          visible: root.service !== null && root.service.batterySaving === true
          wrapMode: Text.Wrap
          textFormat: Text.PlainText
          text: "On battery: turning and shimmer are paused until you plug in (battery saver)."
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }

        ButtonGroup {
          width: parent.width
          options: [
            { value: "subtle", label: "Subtle" },
            { value: "juicy", label: "Juicy" },
            { value: "max", label: "Max" }
          ]
          value: root.resolved.preset
          foreground: root.foreground
          fontFamily: root.fontFamily
          onChanged: function(v) { root.applyPreset(v) }
        }

        Section { text: "BORDER" }
        Pair {
          id: borderPair
          SettingSlider { width: borderPair.cellWidth; label: "Thickness"; key: "borderSize"; unit: " px" }
          SettingSlider { width: borderPair.cellWidth; label: "Rounding"; key: "rounding"; unit: " px" }
          SettingSlider {
            width: borderPair.cellWidth; label: "Unfocused border"; key: "inactiveBorder"; unit: "%"
            step: 5
          }
        }
        // Each choice shows its own colours in the current theme: some
        // themes use the same hue for every slot, and then the palettes
        // look alike, which is worth seeing before clicking.
        Column {
          width: parent.width
          spacing: Style.space(4)

          Text {
            textFormat: Text.PlainText
            text: "Colours"
            color: root.foreground
            font.family: root.fontFamily
            font.pixelSize: Style.font.body
          }

          Row {
            id: paletteRow
            width: parent.width
            spacing: Style.space(6)

            Repeater {
              model: root.paletteNames
              Item {
                id: chip
                required property string modelData
                readonly property bool chosen: root.resolved.palette === modelData
                readonly property var chipStops: root.paletteStops(modelData)
                width: (paletteRow.width - paletteRow.spacing * (root.paletteNames.length - 1)) / root.paletteNames.length
                height: chipColumn.implicitHeight + Style.space(12)

                Rectangle {
                  anchors.fill: parent
                  radius: Style.cornerRadius
                  color: chip.chosen ? Qt.rgba(root.foreground.r, root.foreground.g, root.foreground.b, 0.12) : "transparent"
                  border.width: chip.chosen ? 2 : 1
                  border.color: chip.chosen || chipHover.hovered ? root.foreground : root.dim
                }

                Column {
                  id: chipColumn
                  anchors.centerIn: parent
                  width: parent.width - Style.space(14)
                  spacing: Style.space(5)

                  Row {
                    id: chipSwatches
                    width: parent.width
                    height: Style.space(10)
                    spacing: Style.space(2)
                    Repeater {
                      model: chip.chipStops
                      Rectangle {
                        required property var modelData
                        width: (chipSwatches.width - chipSwatches.spacing * (chip.chipStops.length - 1)) / chip.chipStops.length
                        height: chipSwatches.height
                        radius: height / 2
                        color: "#" + modelData
                      }
                    }
                    Text {
                      visible: chip.chipStops.length === 0
                      width: parent.width
                      horizontalAlignment: Text.AlignHCenter
                      textFormat: Text.PlainText
                      text: "your own"
                      color: root.dim
                      font.family: root.fontFamily
                      font.pixelSize: Style.font.caption
                    }
                  }

                  Text {
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    elide: Text.ElideRight
                    textFormat: Text.PlainText
                    text: root.paletteLabels[chip.modelData]
                    color: root.foreground
                    font.family: root.fontFamily
                    font.pixelSize: Style.font.caption
                    font.bold: chip.chosen
                  }
                }

                HoverHandler { id: chipHover; cursorShape: Qt.PointingHandCursor }
                TapHandler { onTapped: root.choosePalette(chip.modelData) }
              }
            }
          }

          Text {
            width: parent.width
            visible: root.palettesAlike
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            text: "This theme uses much the same colours for every palette. Try Prism or Custom for more colour."
            color: root.dim
            font.family: root.fontFamily
            font.pixelSize: Style.font.caption
          }
        }

        SettingText {
          width: parent.width
          visible: root.resolved.palette === "custom"
          live: true
          placeholder: "#ff5f6d #ffc371 #47cacc"
          value: root.resolved.customColors.map(function(hex) { return "#" + hex }).join(" ")
          hint: "2 to 5 colours as #rrggbb, separated by spaces. Applies as you type."
          errorText: "Use 2 to 5 colours written as #rrggbb, separated by spaces."
          commit: function(text) { return root.setText("customColors", text) }
        }

        Section { text: "MOTION AND GLOW" }
        Pair {
          id: motionPair
          SettingToggle { width: motionPair.cellWidth; key: "rotate"; label: "Rotate" }
          SettingToggle { width: motionPair.cellWidth; key: "shimmer"; label: "Shimmer" }
          SettingSlider {
            width: motionPair.cellWidth; label: "One turn every"; key: "rotateSeconds"; unit: " s"
            active: root.resolved.rotate
          }
          SettingSlider {
            width: motionPair.cellWidth; label: "One colour loop every"; key: "shimmerSeconds"; unit: " s"
            active: root.resolved.shimmer
          }
          SettingToggle { width: motionPair.cellWidth; key: "glow"; label: "Glow" }
          SettingToggle {
            width: motionPair.cellWidth; key: "batterySaver"; label: "Battery saver"
            description: "No turning or shimmer on battery"
          }
          SettingSlider {
            width: motionPair.cellWidth; label: "Glow size"; key: "glowRange"; unit: " px"
            active: root.resolved.glow
          }
          SettingSlider {
            width: motionPair.cellWidth; label: "Glow strength"; key: "glowStrength"; unit: "%"
            step: 5; active: root.resolved.glow
          }
        }

        Section { text: "WINDOWS" }
        Pair {
          id: windowPair
          SettingChoice {
            width: windowPair.cellWidth
            label: "Open and close"
            key: "windowMotion"
            options: [
              { value: "stock", label: "Stock" },
              { value: "popin", label: "Pop" },
              { value: "slide", label: "Slide" },
              { value: "gnomed", label: "Gnome" }
            ]
          }
          SettingChoice {
            width: windowPair.cellWidth
            label: "Workspace switch"
            key: "workspaceMotion"
            options: [
              { value: "off", label: "Off" },
              { value: "slide", label: "Slide" },
              { value: "slidevert", label: "Vert" },
              { value: "slidefade", label: "Fade" }
            ]
          }
          SettingSlider {
            width: windowPair.cellWidth; label: "Dim unfocused"; key: "dimInactive"; unit: "%"
            step: 5
          }
        }

        Section { text: "PLAIN APPS" }
        SettingText {
          width: parent.width
          placeholder: "steam_app_570, mpv"
          value: root.resolved.plainApps.join(", ")
          hint: "Window classes that get a plain border and no glow (games, video). Press Enter to apply. "
            + "hyprctl activewindow shows a window's class."
          errorText: "Use window class names (letters, digits, space . _ + -), separated by commas, up to "
            + Juice.PLAIN_APPS_MAX + "."
          commit: function(text) { return root.setText("plainApps", text) }
        }
        SmallButton {
          readonly property bool offer: Juice.parsePlainApps([root.focusedApp]) !== null
            && root.focusedApp !== "" && root.resolved.plainApps.indexOf(root.focusedApp) < 0
            && root.resolved.plainApps.length < Juice.PLAIN_APPS_MAX
          visible: offer
          text: "Add " + root.focusedApp
          onClicked: root.addPlainApp(root.focusedApp)
        }

        Section { text: "MY LOOKS" }
        Flow {
          width: parent.width
          spacing: Style.space(6)
          visible: root.myLooks.length > 0
          Repeater {
            model: root.myLooks
            SmallButton {
              required property var modelData
              text: modelData.name
              selected: modelData.name === root.myLook
              tooltipText: "Click to apply, right-click to delete"
              onClicked: root.writeWith(Juice.withUserPresetApplied, modelData.name)
              onRightClicked: root.writeWith(Juice.withoutUserPreset, modelData.name)
            }
          }
        }
        SettingText {
          width: parent.width
          placeholder: "Name this look and press Enter"
          value: ""
          hint: root.myLooks.length >= Juice.USER_PRESETS_MAX
            ? "Full (" + Juice.USER_PRESETS_MAX + "): delete one with a right-click first, or reuse a name."
            : "Saves the current look. Click a look to apply it, right-click to delete it."
          errorText: "Couldn't save: give it a name, or delete a look first (right-click)."
          commit: function(text) { return root.saveLook(text) }
        }

        // Changes show at once; this says when they are also saved
        // (juice.lua is written once you pause, to spare reloads).
        Text {
          width: parent.width
          visible: root.pluginVersion !== "" || text !== ""
          horizontalAlignment: Text.AlignRight
          textFormat: Text.PlainText
          text: (root.service && root.service.saveFailed ? "not saved, retrying…"
              : root.service && root.service.saving ? "saving…" : root.justSaved ? "saved" : "")
            + (root.pluginVersion !== "" ? "   " + root.pluginVersion : "")
          color: root.dim
          font.family: root.fontFamily
          font.pixelSize: Style.font.caption
        }
      }
      }
    }
  }
}
