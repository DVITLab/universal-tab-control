# Universal Tab Control

A Chrome extension: push your pointer through the edge of a tab to control the open tab on your other computer. It works inside tab content only, not the whole screen. No companion app, no server.

## Install (on both computers)
1. Clone this repo. Keep the `key` line in `manifest.json`: both computers must share the same extension ID.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose the folder.
3. Sign in to Chrome with the same Google account and turn on Sync, including Extensions.
4. Open the popup and drag the other device to the side you want. The other computer accepts automatically. To block it, turn off **Allow control of this tab** there.
5. On any web page, push the pointer through that edge. Push back or press `Esc` to return.

Rest the pointer at the edge to open it: click the blue pointer to cross, or use the buttons to send the current tab or turn the edge off on that page.

If the computers don't find each other, open **Can't find your other device?** in the popup and pair with a code.

To update, run `git pull` and reload the extension on both computers.

Pick your pointer's shape and color under **Pointer style** in the popup. The other device shows it with this device's name. Both devices need the same version.

## Files
- `content.js`: edge detection, pointer lock, event forwarding, virtual pointer
- `cursors.js`: pointer shapes and colors
- `frame.js`: hands right-clicks to the virtual pointer's own menu, in every frame
- `offscreen.js`: WebRTC connection
- `background.js`: device discovery via `storage.sync`, permissions, input replay via `chrome.debugger`
- `popup.*`: tab arrangement and settings

## Limits
- Web pages only: not `chrome://` pages, the Chrome Web Store, or the tab strip.
- Browser and system shortcuts (such as Cmd+T and Cmd+W) still act on the computer you're typing on.
- The clipboard isn't shared.
- Networks that isolate devices (guest and some office Wi-Fi) block the connection.
