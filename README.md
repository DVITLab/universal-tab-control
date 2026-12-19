# Universal Tab Control

A Chrome extension: push your pointer through the edge of a tab to control the open tab on your other computer. It works inside tab content only, not the whole screen. No companion app, no server.

## Install (on both computers)
1. Clone this repo. Keep the `key` line in `manifest.json`: both computers must share the same extension ID.
2. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and choose the folder.
3. Sign in to Chrome with the same Google account and turn on Sync, including Extensions.
4. Open the popup and drag the other device to the side you want. On the computer you want to control, turn on **Allow control from other devices**. It is off at first, and your choice is saved. While it is off, that computer also doesn't accept or hand over tabs.
5. On any web page, hold `Shift` and push the pointer through that edge. Without `Shift`, the pointer leaves the page as usual, so you can still reach the tab strip, the Dock or another screen. To cross without it, turn off **Hold ⇧ Shift to cross** in the popup; `Shift` then does the opposite and lets the pointer leave the page without crossing. Push back or press `Esc` to return.

Copy and paste work across both computers while you control the other tab, with the keyboard or the right-click menu. That menu can also switch and close tabs on the other computer.

Rest the pointer at the edge and your pointer appears in it: click it to cross, or click **⋯** below it to send or move this tab to the other device, get the tab open there, or turn the edge off on this page. The tab opens where you left it, at the same scroll position and video time. Only the page's address, that position and a short piece of the text you were reading (to find the spot again) are passed on, directly to the other device. Pages that load as you scroll may not land in the same place, and Chrome may ask you to press play.

If the computers don't find each other, open **Pair with a Code** in the popup.

To update, run `git pull` and reload the extension on both computers.

Pick your pointer's shape and color under **Pointer** in the popup. The other device shows it with this device's name. Both devices need the same version.

## Files
- `content.js`: edge detection, pointer lock, event forwarding, virtual pointer
- `cursors.js`: pointer shapes and colors
- `frame.js`: hands right-clicks to the virtual pointer's own menu, in every frame
- `place.js`: keeps the scroll position and video time when a tab moves to another device
- `offscreen.js`: WebRTC connection
- `background.js`: device discovery via `storage.sync`, permissions, input replay via `chrome.debugger`
- `popup.*`: tab arrangement and settings

## What another device can't do
- Open files: every file dialog is refused while a tab is being controlled. You can still choose files on that computer yourself.
- Copy passwords: copying, cutting and dragging text out of a password field is refused, also after "show password". A page's own "Copy" button is not covered.

## Limits
- Web pages only: not `chrome://` pages, the Chrome Web Store, or the tab strip.
- Browser and system shortcuts (such as Cmd+T and Cmd+W) still act on the computer you're typing on.
- Only text is shared between clipboards, not images or files. Text copied by a page's own “Copy” button may stay on that computer.
- Networks that isolate devices (guest and some office Wi-Fi) block the connection.

## Roadmap
Nothing here is started yet. Each step waits for the one before it.

1. **Prepare for the Chrome Web Store**
   - [ ] Register a Chrome Web Store developer account (one-time fee)
   - [ ] Settle on a name ("Universal Tab Control" is close to Apple's "Universal Control")
   - [ ] Write the privacy policy, the store description and a reason for each permission, above all `debugger` and access to all sites
   - [ ] Make screenshots and the upload package
2. **Unlisted release:** only people with the link can install it
   - [ ] Check on two real computers that Chrome Sync installs and updates the extension on both
   - [ ] Check that they find each other without a pairing code, including Mac with Windows
3. **Public release, free**
   - [ ] Collect feedback for one to two months
4. **Pro version, one-time purchase:** only if a few hundred people use it regularly
   - [ ] Decide what stays free. Idea: control between two computers, text copy and paste, and Send Tab stay free; three or more computers, Move Tab, Get Tab, pointer styles, and copying images and files are Pro
   - [ ] Choose a payment provider that pays out to the seller's country (the store doesn't handle payments)
   - [ ] Decide whether the source code stays public
