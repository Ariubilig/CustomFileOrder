import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { FileItem } from './models/fileItem';
import { ConfigManager } from './configManager';
import { isExcluded } from './exclude';
import {
    applyOrder,
    moveSelection,
    moveSelectionToEdge,
    placeItems,
    restoreToDefaultPosition,
    toPosix
} from './ordering';

/** Drives the `when` clause that hides Paste while the clipboard is empty. */
const CLIPBOARD_CONTEXT = 'customFileOrder.hasClipboard';

export class CustomFileOrderProvider implements vscode.TreeDataProvider<FileItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<FileItem | undefined | null | void> = new vscode.EventEmitter<FileItem | undefined | null | void>();
    readonly onDidChangeTreeData: vscode.Event<FileItem | undefined | null | void> = this._onDidChangeTreeData.event;

    private configManager: ConfigManager;
    private workspaceRoot: string;
    private clipboard: { items: FileItem[]; isCut: boolean } | null = null;

    constructor(workspaceRoot: string) {
        this.workspaceRoot = workspaceRoot;
        this.configManager = ConfigManager.getInstance();
    }

    refresh(): void {
        this.configManager.refresh();
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: FileItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: FileItem): Promise<FileItem[]> {
        const folderPath = element ? element.filePath : this.workspaceRoot;
        return Promise.resolve(this.getFilesAndFolders(folderPath));
    }

    private getFilesAndFolders(folderPath: string): FileItem[] {
        if (!fs.existsSync(folderPath)) {
            return [];
        }

        try {
            const customOrder = this.configManager.getOrderForFolder(folderPath);
            const dirents = fs.readdirSync(folderPath, { withFileTypes: true });
            const siblings = new Set(dirents.map((entry: fs.Dirent) => entry.name));
            const entries = dirents
                .filter((entry: fs.Dirent) => this.isVisible(entry.name, folderPath, customOrder, siblings))
                .map((entry: fs.Dirent) => ({ name: entry.name, isDirectory: entry.isDirectory() }));

            const ordered = applyOrder(entries, customOrder, this.configManager.getDefaultFoldersFirst());
            const showIndicator = this.configManager.getShowCustomOrderIndicator();

            return ordered.map(entry => {
                const fullPath = path.join(folderPath, entry.name);
                const item = new FileItem(
                    entry.name,
                    fullPath,
                    entry.isDirectory ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
                    entry.isDirectory,
                    folderPath
                );

                if (showIndicator && entry.isDirectory) {
                    // A folder is marked when it carries its own rule, not when
                    // its parent happens to have one.
                    item.updateContextValue(this.configManager.getOrderForFolder(fullPath).length > 0);
                }

                return item;
            });
        } catch (error) {
            vscode.window.showErrorMessage(`Error reading directory ${folderPath}: ${String(error)}`);
            return [];
        }
    }

    /**
     * Hidden entries follow `files.exclude` and `customFileOrder.exclude`, but
     * anything a folder's rule names explicitly is always shown.
     */
    private isVisible(name: string, folderPath: string, customOrder: string[], siblings: ReadonlySet<string>): boolean {
        if (customOrder.includes(name)) {
            return true;
        }
        const relative = toPosix(path.relative(this.workspaceRoot, path.join(folderPath, name)));
        return !isExcluded(relative, this.configManager.getExcludeRules(), sibling => siblings.has(sibling));
    }

    /**
     * Shift the given items one position up or down within their folder. A
     * multi-selection moves as a block; feedback goes to the status bar because
     * these run from a held keyboard shortcut.
     */
    async moveItems(items: readonly FileItem[], offset: -1 | 1): Promise<void> {
        await this.reorderSiblings(
            items,
            (order, selected) => moveSelection(order, selected, offset),
            offset < 0 ? 'up' : 'down',
            offset < 0 ? 'Already at the top' : 'Already at the bottom'
        );
    }

    /** Send the given items to the top or bottom of their folder. */
    async moveItemsToEdge(items: readonly FileItem[], edge: 'top' | 'bottom'): Promise<void> {
        await this.reorderSiblings(
            items,
            (order, selected) => moveSelectionToEdge(order, selected, edge),
            `to the ${edge}`,
            `Already at the ${edge}`
        );
    }

    /**
     * Rewrite the order of the first item's folder with `reorder`. Only items
     * sharing that folder take part, since siblings are all that can be
     * reordered against each other.
     */
    private async reorderSiblings(
        items: readonly FileItem[],
        reorder: (order: string[], selected: ReadonlySet<string>) => string[] | null,
        movedText: string,
        unchangedText: string
    ): Promise<void> {
        if (items.length === 0) {
            return;
        }

        const parentPath = items[0].parentPath;
        if (!parentPath) {
            vscode.window.showWarningMessage('Cannot move root level items');
            return;
        }

        const moving = items.filter((item: FileItem) => item.parentPath === parentPath);

        try {
            const newOrder = reorder(
                this.getFilesAndFolders(parentPath).map((sibling: FileItem) => sibling.fileName),
                new Set(moving.map((item: FileItem) => item.fileName))
            );

            if (!newOrder) {
                vscode.window.setStatusBarMessage(unchangedText, 1500);
                return;
            }

            await this.configManager.setOrderForFolder(parentPath, newOrder);
            this.refresh();
            vscode.window.setStatusBarMessage(`Moved ${this.describe(moving)} ${movedText}`, 1500);
        } catch (error) {
            vscode.window.showErrorMessage(`Error moving item: ${error}`);
        }
    }

    /**
     * Handle a drag and drop inside the view.
     *
     * By default a drop works like the built-in Explorer: onto a folder moves
     * into it, onto a file moves into that file's folder, onto empty space
     * moves to the workspace root. Nothing is reordered.
     *
     * With `reorder` (the "drag to reorder" mode):
     * - Onto an item in the same folder: reorder, taking the target's place
     *   (after it when dragging down, before it when dragging up).
     * - Onto a folder from elsewhere: move into that folder.
     * - Onto a file from elsewhere: move into that file's folder, just before it.
     * - Onto empty space: move to the workspace root, or to the bottom of it
     *   for items already there.
     */
    async dropItems(
        items: readonly FileItem[],
        target: FileItem | undefined,
        reorder: boolean = this.configManager.getDragToReorder()
    ): Promise<void> {
        const dragged = items.filter(item => item.filePath !== target?.filePath);
        if (dragged.length === 0) {
            return;
        }

        const intoFolder = !!target && target.isDirectory &&
            (!reorder || dragged.some(item => item.parentPath !== target.parentPath));
        const destFolder = !target
            ? this.workspaceRoot
            : intoFolder ? target.filePath : (target.parentPath || this.workspaceRoot);
        const anchor = reorder && target && !intoFolder ? target.fileName : undefined;

        const valid = this.withoutSelfNesting(dragged, destFolder);
        if (valid.length === 0) {
            return;
        }

        const local = valid.filter(item => item.parentPath === destFolder);
        const incoming = valid.filter(item => item.parentPath !== destFolder);

        try {
            const before = this.getFilesAndFolders(destFolder).map(item => item.fileName);

            // Dragging a block downwards past its target lands after it.
            const position: 'before' | 'after' = anchor && incoming.length === 0 &&
                before.indexOf(local[0].fileName) < before.indexOf(anchor) ? 'after' : 'before';

            const arrived = await this.moveIntoFolder(incoming, destFolder);
            const moved = [...local, ...arrived];
            if (moved.length === 0) {
                return;
            }
            const names = moved.map(item => item.fileName);

            let newOrder: string[] | null = null;
            const current = this.getFilesAndFolders(destFolder).map(item => item.fileName);
            if (anchor) {
                newOrder = placeItems(current, names, anchor, position);
            } else if (reorder && !target && arrived.length === 0) {
                newOrder = moveSelectionToEdge(current, new Set(names), 'bottom');
            }
            // Otherwise the items arrived without a position: moveIntoFolder
            // already appended them to any existing rule.

            if (newOrder) {
                await this.configManager.setOrderForFolder(destFolder, newOrder);
            }
            this.refresh();

            if (newOrder || arrived.length > 0) {
                vscode.window.setStatusBarMessage(`Moved ${this.describe(moved)}`, 1500);
            }
        } catch (error) {
            this.refresh();
            vscode.window.showErrorMessage(`Failed to move: ${error}`);
        }
    }

    /**
     * Move items into another folder, carrying their names across the two
     * folders' rules. Items whose name is already taken there are skipped
     * rather than overwritten. Returns the items as they are now.
     */
    private async moveIntoFolder(items: readonly FileItem[], destFolder: string): Promise<FileItem[]> {
        const arrived: FileItem[] = [];
        const clashes: string[] = [];

        for (const item of items) {
            const sourceFolder = item.parentPath || this.workspaceRoot;
            const destPath = path.join(destFolder, item.fileName);
            if (fs.existsSync(destPath)) {
                clashes.push(item.fileName);
                continue;
            }

            await moveResource(item.resourceUri!, vscode.Uri.file(destPath));
            await this.updateOrderOnDelete(sourceFolder, item.fileName);
            await this.updateOrderOnCreate(destFolder, item.fileName);
            arrived.push(new FileItem(
                item.fileName,
                destPath,
                item.collapsibleState ?? vscode.TreeItemCollapsibleState.None,
                item.isDirectory,
                destFolder
            ));
        }

        if (clashes.length > 0) {
            vscode.window.showWarningMessage(
                `Not moved, the destination already has ${clashes.map(name => `"${name}"`).join(', ')}.`
            );
        }
        return arrived;
    }

    /** Drop folders that would end up inside themselves, saying so once. */
    private withoutSelfNesting(items: readonly FileItem[], destFolder: string): FileItem[] {
        const valid = items.filter(item => !(item.isDirectory && isSameOrInside(destFolder, item.filePath)));
        if (valid.length < items.length) {
            vscode.window.showWarningMessage('A folder cannot be moved or copied into itself.');
        }
        return valid;
    }

    private describe(items: readonly FileItem[]): string {
        return items.length === 1 ? `"${items[0].fileName}"` : `${items.length} items`;
    }

    /** Put one item back where default sorting would place it. */
    async restoreItemPosition(item: FileItem): Promise<void> {
        const parentPath = item?.parentPath;
        if (!parentPath) {
            return;
        }

        const order = this.configManager.getOrderForFolder(parentPath);
        if (order.length === 0) {
            // The folder already uses default sorting, so there is nothing to undo.
            return;
        }

        try {
            const directories = new Set(
                fs.readdirSync(parentPath, { withFileTypes: true })
                    .filter((entry: fs.Dirent) => entry.isDirectory())
                    .map((entry: fs.Dirent) => entry.name)
            );

            const newOrder = restoreToDefaultPosition(
                order,
                { name: item.fileName, isDirectory: item.isDirectory },
                (name: string) => directories.has(name),
                this.configManager.getDefaultFoldersFirst()
            );

            await this.configManager.setOrderForFolder(parentPath, newOrder);
            this.refresh();
        } catch (error) {
            vscode.window.showErrorMessage(`Error restoring item: ${error}`);
        }
    }

    // File operations
    async createFile(target?: FileItem): Promise<void> {
        const folder = this.resolveFolder(target);
        const name = await this.askForName(folder, 'New file name', 'example.ts');
        if (name) {
            await this.createEntry(folder, name, 'file');
        }
    }

    async createFolder(target?: FileItem): Promise<void> {
        const folder = this.resolveFolder(target);
        const name = await this.askForName(folder, 'New folder name', 'new-folder');
        if (name) {
            await this.createEntry(folder, name, 'folder');
        }
    }

    /**
     * Create a file or folder. As in the Explorer, the name may include
     * subfolders (`lib/util.ts`), which are created along the way; a new file
     * opens in the editor.
     */
    async createEntry(folder: string, name: string, kind: 'file' | 'folder'): Promise<void> {
        const uri = vscode.Uri.file(path.join(folder, name));
        try {
            if (kind === 'file') {
                await vscode.workspace.fs.writeFile(uri, new Uint8Array());
            } else {
                await vscode.workspace.fs.createDirectory(uri);
            }
            // The folder's own list only knows its direct children.
            await this.updateOrderOnCreate(folder, name.split(/[\\/]/)[0]);
            this.refresh();
            if (kind === 'file') {
                await vscode.window.showTextDocument(uri);
            }
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to create ${kind}: ${error}`);
        }
    }

    async renameItem(item: FileItem): Promise<void> {
        const folder = item.parentPath || this.workspaceRoot;
        // Like the Explorer, select the name but not the extension.
        const dot = item.isDirectory ? -1 : item.fileName.lastIndexOf('.');
        const newName = await this.askForName(folder, 'Rename', undefined, item.fileName, [0, dot > 0 ? dot : item.fileName.length]);
        if (newName && newName !== item.fileName) {
            await this.renameTo(item, newName);
        }
    }

    /** Rename in place, keeping the item's spot in its folder's order. */
    async renameTo(item: FileItem, newName: string): Promise<void> {
        const folder = item.parentPath || this.workspaceRoot;
        try {
            await moveResource(item.resourceUri!, vscode.Uri.file(path.join(folder, newName)));
            await this.updateOrderOnRename(folder, item.fileName, newName);
            this.refresh();
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to rename: ${error}`);
        }
    }

    async deleteItems(items: readonly FileItem[]): Promise<void> {
        if (items.length === 0) {
            return;
        }

        const bin = process.platform === 'win32' ? 'Recycle Bin' : 'Trash';
        const message = items.length === 1
            ? `Are you sure you want to delete '${items[0].fileName}'?`
            : `Are you sure you want to delete these ${items.length} items?`;
        const listed = items.length === 1 ? '' : items.slice(0, 10).map(item => item.fileName).join('\n') +
            (items.length > 10 ? `\n...and ${items.length - 10} more` : '') + '\n\n';
        const confirm = await vscode.window.showWarningMessage(
            message,
            { modal: true, detail: `${listed}You can restore ${items.length === 1 ? 'it' : 'them'} from the ${bin}.` },
            `Move to ${bin}`
        );
        if (confirm !== `Move to ${bin}`) {
            return;
        }

        try {
            for (const item of items) {
                await vscode.workspace.fs.delete(item.resourceUri!, { recursive: true, useTrash: true });
                await this.updateOrderOnDelete(item.parentPath || this.workspaceRoot, item.fileName);
            }
            this.refresh();
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to delete: ${error}`);
        }
    }

    async duplicateItems(items: readonly FileItem[]): Promise<void> {
        for (const item of items) {
            const folder = item.parentPath || this.workspaceRoot;
            try {
                await this.copyInto(item, folder);
            } catch (error) {
                vscode.window.showErrorMessage(`Failed to duplicate "${item.fileName}": ${error}`);
            }
        }
        this.refresh();
    }

    copyItems(items: readonly FileItem[]): void {
        if (items.length === 0) {
            return;
        }
        this.setClipboard(items, false);
        vscode.window.setStatusBarMessage(`Copied ${this.describe(items)}`, 1500);
    }

    cutItems(items: readonly FileItem[]): void {
        if (items.length === 0) {
            return;
        }
        this.setClipboard(items, true);
        vscode.window.setStatusBarMessage(`Cut ${this.describe(items)}`, 1500);
    }

    /**
     * Paste into the target folder, or the target file's folder. Cut items
     * move, exactly like a drag; copies get a "copy" name when theirs is taken.
     */
    async pasteInto(target?: FileItem): Promise<void> {
        if (!this.clipboard || this.clipboard.items.length === 0) {
            return;
        }

        const { items, isCut } = this.clipboard;
        const destFolder = this.resolveFolder(target);
        const valid = this.withoutSelfNesting(items, destFolder);

        try {
            if (isCut) {
                await this.moveIntoFolder(valid.filter(item => item.parentPath !== destFolder), destFolder);
                this.clearClipboard();
            } else {
                for (const item of valid) {
                    await this.copyInto(item, destFolder);
                }
            }
            this.refresh();
        } catch (error) {
            this.refresh();
            vscode.window.showErrorMessage(`Failed to paste: ${error}`);
        }
    }

    async copyPath(item: FileItem): Promise<void> {
        await vscode.env.clipboard.writeText(item.filePath);
        vscode.window.setStatusBarMessage('Path copied to clipboard', 1500);
    }

    async copyRelativePath(item: FileItem): Promise<void> {
        const relative = path.relative(this.workspaceRoot, item.filePath);
        // Anything outside the workspace has no useful relative form.
        const value = !relative || relative.startsWith('..') ? item.filePath : relative;

        await vscode.env.clipboard.writeText(value);
        vscode.window.setStatusBarMessage('Relative path copied to clipboard', 1500);
    }

    async openToSide(item: FileItem): Promise<void> {
        if (item.isDirectory) {
            return;
        }

        try {
            await vscode.window.showTextDocument(item.resourceUri!, { viewColumn: vscode.ViewColumn.Beside });
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to open file: ${error}`);
        }
    }

    /** Opens a terminal in the folder itself, or in a file's parent folder. */
    async openInTerminal(target?: FileItem): Promise<void> {
        const folder = this.resolveFolder(target);
        try {
            // Prefer the built-in command so the user's terminal profile applies.
            await vscode.commands.executeCommand('openInIntegratedTerminal', vscode.Uri.file(folder));
        } catch {
            vscode.window.createTerminal({ cwd: folder, name: path.basename(folder) }).show();
        }
    }

    private setClipboard(items: readonly FileItem[], isCut: boolean): void {
        this.clipboard = { items: [...items], isCut };
        void vscode.commands.executeCommand('setContext', CLIPBOARD_CONTEXT, true);
    }

    private clearClipboard(): void {
        this.clipboard = null;
        void vscode.commands.executeCommand('setContext', CLIPBOARD_CONTEXT, false);
    }

    /** The folder an action should act on: the item itself, or its parent. */
    private resolveFolder(target?: FileItem): string {
        if (!target) {
            return this.workspaceRoot;
        }
        return target.isDirectory ? target.filePath : (target.parentPath || this.workspaceRoot);
    }

    /** Copy an item into a folder, naming it "x copy.ts" when "x.ts" is taken. */
    private async copyInto(item: FileItem, folder: string): Promise<void> {
        const name = availableName(folder, item.fileName);
        await vscode.workspace.fs.copy(item.resourceUri!, vscode.Uri.file(path.join(folder, name)), { overwrite: false });
        await this.updateOrderOnCreate(folder, name);
    }

    /** Ask for a name, flagging empty and taken names while the user types. */
    private askForName(
        folder: string,
        prompt: string,
        placeHolder?: string,
        value?: string,
        valueSelection?: [number, number]
    ): Thenable<string | undefined> {
        return vscode.window.showInputBox({
            prompt,
            placeHolder,
            value,
            valueSelection,
            validateInput: input => {
                const name = input.trim();
                if (!name) {
                    return 'A file or folder name must be provided.';
                }
                if (value !== undefined && /[\\/]/.test(name)) {
                    return 'A name cannot contain / or \\.';
                }
                // A case-only rename is fine even where the file system ignores case.
                const sameItem = value !== undefined && name.toLowerCase() === value.toLowerCase();
                if (!sameItem && fs.existsSync(path.join(folder, name))) {
                    return `A file or folder "${name}" already exists here. Choose a different name.`;
                }
                return undefined;
            }
        }).then(input => input?.trim());
    }

    private async updateOrderOnCreate(folderPath: string, name: string): Promise<void> {
        const order = this.configManager.getOrderForFolder(folderPath);
        // Folders without a rule stay on default sorting; adding a file should
        // not quietly opt them into a custom order.
        if (order.length === 0 || order.includes(name)) {
            return;
        }
        await this.configManager.setOrderForFolder(folderPath, [...order, name]);
    }

    private async updateOrderOnRename(folderPath: string, oldName: string, newName: string): Promise<void> {
        const order = this.configManager.getOrderForFolder(folderPath);
        if (order.length === 0 || !order.includes(oldName)) {
            return;
        }
        await this.configManager.setOrderForFolder(folderPath, order.map(n => (n === oldName ? newName : n)));
    }

    private async updateOrderOnDelete(folderPath: string, name: string): Promise<void> {
        const order = this.configManager.getOrderForFolder(folderPath);
        if (order.length === 0 || !order.includes(name)) {
            return;
        }
        await this.configManager.setOrderForFolder(folderPath, order.filter(n => n !== name));
    }
}

/**
 * Move or rename through a workspace edit: unlike a raw file system rename,
 * open editors follow the file and language servers can offer to update
 * imports. Never overwrites.
 */
async function moveResource(source: vscode.Uri, destination: vscode.Uri): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    edit.renameFile(source, destination, { overwrite: false });
    if (!await vscode.workspace.applyEdit(edit)) {
        throw new Error(`could not move "${path.basename(source.fsPath)}" to ${destination.fsPath}`);
    }
}

/** `name` if it is free in `folder`, else "name copy.ext", "name copy 2.ext", ... */
function availableName(folder: string, name: string): string {
    if (!fs.existsSync(path.join(folder, name))) {
        return name;
    }
    const ext = path.extname(name);
    const stem = ext ? name.slice(0, -ext.length) : name;
    for (let counter = 1; ; counter++) {
        const candidate = `${stem} copy${counter > 1 ? ' ' + counter : ''}${ext}`;
        if (!fs.existsSync(path.join(folder, candidate))) {
            return candidate;
        }
    }
}

/** True when `child` is `parent` itself or somewhere beneath it. */
function isSameOrInside(child: string, parent: string): boolean {
    const relative = path.relative(parent, child);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
