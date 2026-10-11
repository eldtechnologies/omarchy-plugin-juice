import QtQuick
import qs.Commons
import qs.Ui
import "qml/Juice.js" as Juice

// Bar entry for Juice: a sparkle that opens the settings panel.
//
// The entry also carries Juice's settings, and Omarchy treats a plugin as
// enabled while its entry exists, so hiding the icon is a setting
// (showIcon), not removing it from the bar: removing it turns Juice off.
// Hidden, it takes no space, and `omarchy-shell shell toggle
// com.eldtechnologies.juice` still opens the panel.
BarWidget {
  id: root
  moduleName: "com.eldtechnologies.juice"

  // nf-md-creation (sparkles)
  readonly property string icon: String.fromCodePoint(0xF0674)
  readonly property bool iconShown: Juice.showIcon(root.settings)

  // Shape contract for Bar.findPanelWidget popout routing (and summon).
  readonly property bool opened: panelLoader.item ? panelLoader.item.opened === true : false
  readonly property bool popoutSwitchClosing: panelLoader.item
    ? panelLoader.item.popoutSwitchClosing === true : false

  function open() { if (panelLoader.item) panelLoader.item.open() }
  function close() { if (panelLoader.item) panelLoader.item.close() }
  function toggle() { if (panelLoader.item) panelLoader.item.toggle() }
  function closeForPopoutSwitch() {
    if (panelLoader.item) panelLoader.item.closeForPopoutSwitch()
  }

  function injectPanel() {
    var target = panelLoader.item
    if (!target) return
    if ("bar" in target) target.bar = root.bar
    if ("settings" in target) target.settings = root.settings
    if ("anchorItem" in target) target.anchorItem = button
    if ("hostWidget" in target) target.hostWidget = root
  }

  // The bar sizes the slot from visibility, so hidden means zero width and
  // no gap.
  visible: root.iconShown
  implicitWidth: root.iconShown ? button.implicitWidth : 0
  implicitHeight: button.implicitHeight

  onBarChanged: injectPanel()
  onSettingsChanged: injectPanel()

  Loader {
    id: panelLoader
    active: true
    source: Qt.resolvedUrl("Panel.qml")
    visible: false
    onLoaded: {
      root.injectPanel()
      Qt.callLater(root.injectPanel)
    }
  }

  WidgetButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: root.icon
    labelVisible: true
    hasVisualContent: true
    horizontalMargin: 9.625
    verticalPadding: 8.75
    // (No `active` while open: WidgetButton paints active in bar.urgent,
    // which reads as an alarm; the bar already underlines open panels.)
    tooltipText: "Juice"

    onPressed: function(buttonCode) {
      if (buttonCode === Qt.LeftButton) root.toggle()
    }
  }
}
