# Change Log

All notable changes to the "custom-file-order" extension will be documented in this file.

Check [Keep a Changelog](http://keepachangelog.com/) for recommendations on how to structure this file.

## [1.4.0]

### Added

- **Drag and drop.** By default it works like the built-in Explorer: drop onto a folder to move
  items into it, onto a file to move them into its folder, or onto empty space to move them to
  the workspace root. Moves update both folders' ordering rules, let open editors follow the
  file and let language servers offer to update imports; a name that is already taken is
  skipped rather than overwritten. Dragged items can also be dropped into an editor to open
  them.
- **Drag to reorder** mode, toggled with `Shift+Alt+O` or the title bar button and shown in
  the view's header. Dropping onto a sibling then takes its place (dragging down lands after
  it, dragging up before it), a multi-selection moves as one block, and dropping onto a file
  elsewhere moves items in just above it. VS Code does not tell extensions which keys are held
  during a drop, so this is a mode rather than a modifier key.
- **Move to Top / Move to Bottom**, in the context menu and on `Shift+Alt+Home` /
  `Shift+Alt+End`, for one item or a whole selection.
- **Native Explorer mode** (`customFileOrder.nativeExplorer`, or the *Toggle Custom Order in
  Native Explorer* command). The custom order also shows in VS Code's built-in Explorer, which
  gains a **Custom Order** context submenu with Move Up/Down/Top/Bottom, Restore and Reset. VS
  Code cannot sort its Explorer for extensions, so the mode sets `explorer.sortOrder` to
  `modified` for the workspace and keeps modification times in ordered folders matching the
  order; a folder whose order is reset goes back to name order. Times only move forward and contents are never touched; VS Code asks before enabling
  it, and turning it off restores the previous sort order. Both views share the same rules.
- `customFileOrder.useFilesExclude` and `customFileOrder.exclude` settings.
- **Mac shortcuts** matching the built-in Explorer: `⌘C` / `⌘X` / `⌘V`, `⌘⌫` to delete,
  `Enter` to rename, and `⇧⌥⌘↑` / `⇧⌥⌘↓` for Move to Top / Bottom, since Mac laptops have no
  Home or End keys.
- **Reveal in Finder** on Mac and **Open Containing Folder** on Linux, in place of "Reveal in
  File Explorer".
- New files open in the editor, and New File accepts a path such as `lib/util.ts`, creating
  the folders on the way.
- Name prompts flag empty or taken names while you type, and Rename selects the name without
  its extension.

### Changed

- **Rename and cut and paste now move files through VS Code**, as dragging does: open editors
  follow the file and language servers can offer to update imports. Cut and paste never
  overwrites or renames; a name that is taken is skipped with a warning.
- A copy pasted next to its original is named `name copy.ext`, as with Duplicate, instead of
  `name (1).ext`.
- `Ctrl+V` / `⌘V` pastes into the selected folder, like the Explorer, instead of always the
  workspace root. The title bar's Paste still targets the root.
- The delete confirmation says where items go (Recycle Bin or Trash) and lists them.
- Command Palette entries are prefixed with "Custom File Order:".
- **The view now hides what `files.exclude` hides**, instead of a built-in list. Dot folders
  such as `.github` and `.husky` used to be hidden no matter what and now show up, and so do
  `dist`, `build` and `out`, as in the Explorer. `.git` and `node_modules` stay hidden by
  default through `customFileOrder.exclude`.

### Fixed

- Two ordering changes in one operation (such as cut and paste across folders) could undo each
  other, because the second one started from settings read before the first was saved.
- **No shortcut fires while you type in the view's find box.** Before, `Delete` or `Ctrl+V`
  pressed there could act on the selected files.
- Copy, Cut, Paste, Delete and Rename shortcuts did nothing on Mac, where they were bound to
  Windows keys only.
- New File with a subfolder in its name recorded `sub/file` in the folder's order instead of
  `sub`.
- The compiled tests are no longer shipped inside the extension package.
- The Marketplace badge linked to a placeholder publisher.

## [1.3.0]

### Added

- **`Shift+Alt+Up` / `Shift+Alt+Down` reorder the selected items** while the view has focus.
  Plain arrow keys still navigate as before.
- **Reordering works on a multi-selection.** Selected items move as one block and keep their
  relative order; anything already against the top or bottom holds while the rest keep moving,
  the way moving lines works in the editor. Items are only reordered against siblings in the
  same folder.
- Tree items now carry a stable id, so selection and expansion survive a refresh and a moved
  item stays selected for the next keystroke.

### Changed

- Move feedback goes to the status bar rather than a notification, since the shortcut can
  repeat quickly.

## [1.2.0]

### Added

- **Explorer-style context menu.** New File and New Folder now appear on files as well as
  folders (creating siblings, as the built-in Explorer does), joined by Open to the Side,
  Open in Integrated Terminal and Copy Relative Path. Entries are grouped in the same order
  the Explorer uses.
- New File, New Folder and Refresh are now icons in the view's toolbar, with Open in
  Integrated Terminal and Paste in its `...` menu. These act on the workspace root, standing in
  for the empty-space menu that VS Code does not let extensions contribute
  ([microsoft/vscode#188259](https://github.com/microsoft/vscode/issues/188259)).
- Paste is hidden until something has been cut or copied.

## [1.1.0]

### Changed

- **Ordering rules are now keyed by workspace-relative path** (`.` for the root, `src/models`
  for a nested folder). Rules used to be stored under either an absolute path or a bare folder
  name, so two folders sharing a name shared one ordering, and a rule stopped applying as soon
  as the project moved. Existing rules are migrated automatically the first time the extension
  loads; rules pointing outside the workspace are dropped because they can never apply.
- A glob in an order list (`*.css`) now claims every entry it matches instead of just the first.
- Sorting is digit-aware, so `file2` comes before `file10`.
- Cut and paste moves files instead of copying them and then deleting the original.
- The "(custom order)" label now marks folders that carry their own rule, rather than every
  folder inside an ordered parent.

### Fixed

- Keybindings (F2, Delete, Ctrl+C/X/V) were declared outside `contributes` and were never
  registered by VS Code.
- Creating a file no longer silently switches its folder into custom-order mode.
- The tree no longer refreshes on every file save; create and delete events are debounced and
  the `enableAutoRefresh` setting is honoured.
- "Restore Item Position" is no longer offered in the command palette, where it did nothing.
- Duplicate is now available on folders, not just files.
- `npm test` runs again, via `@vscode/test-cli`.

### Removed

- Pattern rules (`"type": "pattern"`), which never produced an ordering.
- Leftover project-template code from a feature that was removed earlier.

## [Unreleased]

- Initial release
