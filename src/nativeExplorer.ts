import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { ConfigManager } from './configManager';
import { applyOrder, keyForFolder, planTimestamps, ROOT_KEY } from './ordering';

/** Gap between neighbouring entries when a time has to change, in ms. */
const STAMP_STEP_MS = 10;

/** Collapses bursts of file system events into a single pass. */
const SYNC_DEBOUNCE_MS = 300;

/** Where the workspace's own `explorer.sortOrder` is kept while we override it. */
const SAVED_SORT_ORDER_KEY = 'customFileOrder.savedExplorerSortOrder';

/**
 * Folders whose times this mode has arranged, as rule keys. A folder stays on
 * the list after its rule is reset, so it is put back in name order instead of
 * keeping the stale custom order its times still describe.
 */
const MANAGED_FOLDERS_KEY = 'customFileOrder.nativeManagedFolders';

/** Marks a saved value of "not set at workspace level". */
const UNSET = '__unset__';

/**
 * Shows the custom order in the built-in Explorer.
 *
 * VS Code gives extensions no way to sort the Explorer, so this switches the
 * workspace's `explorer.sortOrder` to `modified` (newest first) and rewrites
 * modification times inside ordered folders until newest-first matches the
 * custom order. The rules stay the single source of truth, so the extension's
 * own view and the Explorer always agree.
 */
export class NativeExplorerSync implements vscode.Disposable {
    private watcher: vscode.FileSystemWatcher | undefined;
    private timer: NodeJS.Timeout | undefined;
    private readonly pending = new Set<string>();

    constructor(
        private readonly workspaceRoot: string,
        private readonly state: vscode.Memento,
        private readonly config: ConfigManager
    ) {}

    get isRunning(): boolean {
        return this.watcher !== undefined;
    }

    async start(): Promise<void> {
        if (this.isRunning) {
            return;
        }

        const explorer = vscode.workspace.getConfiguration('explorer');
        if (this.state.get<string>(SAVED_SORT_ORDER_KEY) === undefined) {
            const own = explorer.inspect<string>('sortOrder')?.workspaceValue;
            await this.state.update(SAVED_SORT_ORDER_KEY, own ?? UNSET);
        }
        if (explorer.get<string>('sortOrder') !== 'modified') {
            await explorer.update('sortOrder', 'modified', vscode.ConfigurationTarget.Workspace);
        }

        // Saving, creating or deleting anything can bump a time out of order:
        // the entry's own, and its folder's within the folder above.
        this.watcher = vscode.workspace.createFileSystemWatcher('**/*');
        const onEvent = (uri: vscode.Uri) => {
            const folder = path.dirname(uri.fsPath);
            this.schedule(folder);
            this.schedule(path.dirname(folder));
        };
        this.watcher.onDidChange(onEvent);
        this.watcher.onDidCreate(onEvent);
        this.watcher.onDidDelete(onEvent);

        await this.syncAll();
    }

    /** Stop following changes and give the workspace its own sort order back. */
    async stop(): Promise<void> {
        this.disposeWatcher();

        const saved = this.state.get<string>(SAVED_SORT_ORDER_KEY);
        if (saved !== undefined) {
            await vscode.workspace.getConfiguration('explorer').update(
                'sortOrder',
                saved === UNSET ? undefined : saved,
                vscode.ConfigurationTarget.Workspace
            );
            await this.state.update(SAVED_SORT_ORDER_KEY, undefined);
        }
        await this.state.update(MANAGED_FOLDERS_KEY, undefined);
    }

    /** Bring every folder that has a rule, or had one, into order. */
    async syncAll(): Promise<void> {
        const keys = new Set([...Object.keys(this.config.getOrderRules()), ...this.managedFolders()]);
        let changed = false;
        for (const key of keys) {
            const folder = key === ROOT_KEY ? this.workspaceRoot : path.join(this.workspaceRoot, key);
            changed = (await this.syncFolder(folder)) || changed;
        }
        if (changed) {
            await this.refreshExplorer();
        }
    }

    /**
     * Rewrite times in one folder so newest-first matches its rule, or name
     * order once its rule has been reset. Folders and files are planned
     * separately because the Explorer always lists folders first in this
     * mode. Returns true when anything was written.
     */
    async syncFolder(folder: string): Promise<boolean> {
        if (!fs.existsSync(folder)) {
            return false;
        }

        const order = this.config.getOrderForFolder(folder);
        const key = keyForFolder(this.workspaceRoot, folder);
        const managed = this.managedFolders();
        if (order.length === 0 && !managed.includes(key)) {
            // Never arranged here: leave the Explorer's own date order alone.
            return false;
        }
        if (!managed.includes(key)) {
            await this.state.update(MANAGED_FOLDERS_KEY, [...managed, key]);
        }

        const entries: { name: string; isDirectory: boolean; stat: fs.Stats }[] = [];
        for (const dirent of await fs.promises.readdir(folder, { withFileTypes: true })) {
            try {
                const stat = await fs.promises.stat(path.join(folder, dirent.name));
                entries.push({ name: dirent.name, isDirectory: stat.isDirectory(), stat });
            } catch {
                // Gone already, or a broken link: nothing to place.
            }
        }

        const ordered = applyOrder(entries, order, true);
        let changed = false;
        for (const group of [ordered.filter(e => e.isDirectory), ordered.filter(e => !e.isDirectory)]) {
            const times = planTimestamps(group.map(e => e.stat.mtimeMs), STAMP_STEP_MS);
            for (const [index, entry] of group.entries()) {
                if (times[index] === entry.stat.mtimeMs) {
                    continue;
                }
                try {
                    await fs.promises.utimes(path.join(folder, entry.name), entry.stat.atime, new Date(times[index]));
                    changed = true;
                } catch {
                    // Read-only or locked: leave it where the Explorer puts it.
                }
            }
        }
        return changed;
    }

    private managedFolders(): string[] {
        return this.state.get<string[]>(MANAGED_FOLDERS_KEY, []);
    }

    dispose(): void {
        this.disposeWatcher();
    }

    private schedule(folder: string): void {
        const relative = path.relative(this.workspaceRoot, folder);
        if (relative.startsWith('..') || path.isAbsolute(relative)) {
            return;
        }

        this.pending.add(folder);
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => void this.flush(), SYNC_DEBOUNCE_MS);
    }

    private async flush(): Promise<void> {
        this.timer = undefined;
        const folders = [...this.pending];
        this.pending.clear();

        let changed = false;
        for (const folder of folders) {
            // Our own writes come back as change events; a folder already in
            // order writes nothing, so that echo stops here.
            changed = (await this.syncFolder(folder)) || changed;
        }
        if (changed) {
            await this.refreshExplorer();
        }
    }

    private async refreshExplorer(): Promise<void> {
        // Not every platform reports a time-only change to the Explorer.
        try {
            await vscode.commands.executeCommand('workbench.files.action.refreshFilesExplorer');
        } catch {
            // Older builds without the command still pick changes up eventually.
        }
    }

    private disposeWatcher(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = undefined;
        }
        this.pending.clear();
        this.watcher?.dispose();
        this.watcher = undefined;
    }
}
