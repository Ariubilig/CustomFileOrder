# Custom File Order

Put your files and folders in the order you want in VS Code, not just A–Z.

![Dragging src to the bottom and README.md to the top of the Custom File Order view](images/hero.gif)

## Features

### Drag to Reorder

Press `Shift+Alt+O` (`⇧⌥O` on Mac) and drag items into place, as shown above.

### Move Up, Down, to the Top or Bottom

![Moving vite.config.ts to the top and back to the bottom with the keyboard](images/move-to-top-bottom.gif)

### Move Several Items at Once

![Moving App.tsx and main.tsx up and down together with the keyboard](images/multi-select.gif)

### Works in the Built-in Explorer Too

Turn on `customFileOrder.nativeExplorer` to get the same order in VS Code's own Explorer.

![The Custom Order menu in VS Code's built-in Explorer moving tests above src](images/native-explorer.gif)

### More

- Restore one item's position, or reset a whole folder to A–Z
- Natural sorting: `file2` comes before `file10`
- Respects `files.exclude`
- The same right-click menu and shortcuts as the built-in Explorer

## Keyboard Shortcuts

| Action | Windows / Linux | Mac |
| --- | --- | --- |
| Move up / down | `Shift+Alt+↑` / `Shift+Alt+↓` | `⇧⌥↑` / `⇧⌥↓` |
| Move to top / bottom | `Shift+Alt+Home` / `Shift+Alt+End` | `⇧⌥⌘↑` / `⇧⌥⌘↓` |
| Drag to reorder on / off | `Shift+Alt+O` | `⇧⌥O` |

## Built-in Explorer Mode

VS Code doesn't let extensions sort its Explorer, so this mode sets `explorer.sortOrder` to
`modified` and adjusts file modification times to match your order (file contents are never
touched). Turn it off before uninstalling to get your old sort order back.

## Settings

Your order is saved in the workspace settings, and you can also write it by hand:

```json
{
  "customFileOrder.rules": {
    ".": { "order": ["package.json", "README.md", "src"] },
    "src/components": { "order": ["index.ts", "*.tsx", "*.css"] }
  }
}
```

| Setting | Default | Description |
| --- | --- | --- |
| `customFileOrder.dragToReorder` | `false` | Drop onto an item to take its place |
| `customFileOrder.nativeExplorer` | `false` | Show the order in the built-in Explorer |
| `customFileOrder.defaultFoldersFirst` | `true` | Folders before files when no custom order is set |
| `customFileOrder.showCustomOrderIndicator` | `true` | Label folders that have a custom order |
| `customFileOrder.enableAutoRefresh` | `true` | Refresh when files change |
| `customFileOrder.useFilesExclude` | `true` | Hide what `files.exclude` hides |
| `customFileOrder.exclude` | `.git`, `node_modules` | More patterns to hide |

## License

[MIT](./LICENSE)
