import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { CustomFileOrderProvider } from './treeProvider';
import { ConfigManager } from './configManager';
import { CustomFileOrderDragAndDrop } from './dragAndDrop';
import { FileItem } from './models/fileItem';
import { NativeExplorerSync } from './nativeExplorer';

/** Collapses bursts of file system events into a single tree refresh. */
const REFRESH_DEBOUNCE_MS = 300;

/**
 * What a command receives: an item of this view (context menu), a URI and
 * the selected URIs (the built-in Explorer's context menu), or nothing
 * (a keyboard shortcut).
 */
type CommandTarget = FileItem | vscode.Uri | undefined;

export function activate(context: vscode.ExtensionContext) {
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
        return;
    }

    const configManager = ConfigManager.getInstance();
    configManager.setWorkspaceRoot(workspaceRoot);

    const provider = new CustomFileOrderProvider(workspaceRoot);
    const treeView = vscode.window.createTreeView('customFileOrder', {
        treeDataProvider: provider,
        showCollapseAll: true,
        canSelectMany: true,
        dragAndDropController: new CustomFileOrderDragAndDrop(provider)
    });
    context.subscriptions.push(treeView);

    const register = (id: string, handler: (target?: CommandTarget, selected?: readonly unknown[]) => unknown) => {
        context.subscriptions.push(vscode.commands.registerCommand(id, handler));
    };

    /**
     * The items a command acts on: the Explorer's selection, this view's
     * selection when several items are selected, or else the clicked item.
     */
    const targets = (target?: CommandTarget, selected?: readonly unknown[]): FileItem[] => {
        if (target instanceof vscode.Uri) {
            const uris = selected?.length ? selected.filter((uri): uri is vscode.Uri => uri instanceof vscode.Uri) : [target];
            return uris.map(itemForUri).filter((item): item is FileItem => !!item);
        }
        if (treeView.selection.length > 1) {
            return [...treeView.selection];
        }
        return target ? [target] : [...treeView.selection];
    };

    /** The one item a single-item command acts on. */
    const firstTarget = (target?: CommandTarget): FileItem | undefined => targets(target)[0];

    /**
     * The item that was right-clicked, ignoring the selection: title bar
     * buttons pass nothing and act on the workspace root.
     */
    const clicked = (target?: CommandTarget): FileItem | undefined =>
        target instanceof FileItem ? target : undefined;

    // Opening and revealing
    register('customFileOrder.refresh', () => provider.refresh());
    register('customFileOrder.openFile', target => {
        if (target instanceof vscode.Uri) {
            return vscode.window.showTextDocument(target);
        }
    });
    const revealInOS = (target?: CommandTarget) => {
        const item = firstTarget(target);
        if (item) {
            return vscode.commands.executeCommand('revealFileInOS', item.resourceUri);
        }
    };
    // One handler, labelled the way each platform labels it.
    register('customFileOrder.revealInExplorer', revealInOS);
    register('customFileOrder.revealInFinder', revealInOS);
    register('customFileOrder.openContainingFolder', revealInOS);
    register('customFileOrder.openToSide', target => {
        const item = firstTarget(target);
        return item && provider.openToSide(item);
    });
    register('customFileOrder.openInTerminal', target => provider.openInTerminal(clicked(target)));

    // Reordering
    register('customFileOrder.moveUp', (target, selected) => provider.moveItems(targets(target, selected), -1));
    register('customFileOrder.moveDown', (target, selected) => provider.moveItems(targets(target, selected), 1));
    register('customFileOrder.moveToTop', (target, selected) => provider.moveItemsToEdge(targets(target, selected), 'top'));
    register('customFileOrder.moveToBottom', (target, selected) => provider.moveItemsToEdge(targets(target, selected), 'bottom'));
    register('customFileOrder.restoreItem', target => {
        const item = firstTarget(target);
        return item && provider.restoreItemPosition(item);
    });
    register('customFileOrder.resetOrder', async target => {
        // Resets the folder holding the item; the workspace root without one.
        const item = firstTarget(target);
        await configManager.resetOrderForFolder(item?.parentPath ?? workspaceRoot);
        provider.refresh();
    });

    // File operations
    register('customFileOrder.newFile', target => provider.createFile(clicked(target)));
    register('customFileOrder.newFolder', target => provider.createFolder(clicked(target)));
    register('customFileOrder.rename', target => {
        const item = firstTarget(target);
        return item && provider.renameItem(item);
    });
    register('customFileOrder.delete', (target, selected) => provider.deleteItems(targets(target, selected)));
    register('customFileOrder.duplicate', (target, selected) => provider.duplicateItems(targets(target, selected)));
    register('customFileOrder.copy', (target, selected) => provider.copyItems(targets(target, selected)));
    register('customFileOrder.cut', (target, selected) => provider.cutItems(targets(target, selected)));
    // Into the clicked or selected item, like the Explorer; the title bar's
    // Paste has its own command because it always means the workspace root.
    register('customFileOrder.paste', target => provider.pasteInto(clicked(target) ?? treeView.selection[0]));
    register('customFileOrder.pasteToRoot', () => provider.pasteInto(undefined));
    register('customFileOrder.copyPath', target => {
        const item = firstTarget(target);
        return item && provider.copyPath(item);
    });
    register('customFileOrder.copyRelativePath', target => {
        const item = firstTarget(target);
        return item && provider.copyRelativePath(item);
    });

    // Drag to reorder. Off, a drop moves items like the Explorer; on, it
    // reorders. VS Code does not tell a drop which keys are held, so this is a
    // mode with a shortcut rather than a modifier on the drag itself.
    const showDragMode = () => {
        treeView.description = configManager.getDragToReorder() ? 'Drag to reorder' : undefined;
    };
    showDragMode();

    const setDragToReorder = async (on: boolean) => {
        await updateSetting('dragToReorder', on, vscode.ConfigurationTarget.Global);
        vscode.window.setStatusBarMessage(
            on ? 'Drag to reorder: on, drop onto a sibling to take its place'
                : 'Drag to reorder: off, drops move items like the Explorer',
            3000
        );
    };
    register('customFileOrder.enableDragToReorder', () => setDragToReorder(true));
    register('customFileOrder.disableDragToReorder', () => setDragToReorder(false));

    // Showing the order in the built-in Explorer
    const nativeSync = new NativeExplorerSync(workspaceRoot, context.workspaceState, configManager);
    context.subscriptions.push(nativeSync);

    register('customFileOrder.toggleNativeExplorer', () =>
        updateSetting('nativeExplorer', !configManager.getNativeExplorer(), vscode.ConfigurationTarget.Workspace)
    );

    /** Start or stop following the setting, asking once before anything is rewritten. */
    const applyNativeSetting = async (askFirst: boolean) => {
        configManager.refresh();
        if (!configManager.getNativeExplorer()) {
            if (nativeSync.isRunning) {
                await nativeSync.stop();
                vscode.window.setStatusBarMessage('Custom order is no longer applied to the Explorer', 3000);
            }
            return;
        }
        if (nativeSync.isRunning) {
            return;
        }

        if (askFirst) {
            const choice = await vscode.window.showWarningMessage(
                'Show your custom order in the built-in Explorer?',
                {
                    modal: true,
                    detail: 'VS Code cannot sort its Explorer for extensions, so this sets "Explorer: Sort Order" ' +
                        'to "modified" for this workspace and rewrites the modification times of entries in ' +
                        'folders that have a custom order. Times only ever move forward; file contents are never ' +
                        'touched. Tools that watch modification times may rebuild or re-sync those files.\n\n' +
                        'Folders without a custom order will sort by date modified. Turning this off restores ' +
                        'your previous sort order.'
                },
                'Enable'
            );
            if (choice !== 'Enable') {
                await updateSetting('nativeExplorer', false, vscode.ConfigurationTarget.Workspace);
                return;
            }
        }

        await nativeSync.start();
        vscode.window.setStatusBarMessage('Custom order is now applied to the Explorer', 3000);
    };

    context.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
        // files.exclude decides what the view hides, so it counts too.
        if (e.affectsConfiguration('customFileOrder') || e.affectsConfiguration('files.exclude')) {
            provider.refresh();
            showDragMode();
        }
        if (e.affectsConfiguration('customFileOrder.nativeExplorer')) {
            void applyNativeSetting(true);
        } else if (e.affectsConfiguration('customFileOrder.rules') && nativeSync.isRunning) {
            void nativeSync.syncAll();
        }
    }));

    // Content edits cannot change the tree, so only creates and deletes
    // refresh it, and bursts are debounced into one refresh.
    let refreshTimer: NodeJS.Timeout | undefined;
    const scheduleRefresh = () => {
        if (!configManager.getAutoRefreshEnabled()) {
            return;
        }
        if (refreshTimer) {
            clearTimeout(refreshTimer);
        }
        refreshTimer = setTimeout(() => {
            refreshTimer = undefined;
            provider.refresh();
        }, REFRESH_DEBOUNCE_MS);
    };

    const fileWatcher = vscode.workspace.createFileSystemWatcher('**/*', false, true, false);
    fileWatcher.onDidCreate(scheduleRefresh);
    fileWatcher.onDidDelete(scheduleRefresh);
    context.subscriptions.push(fileWatcher, new vscode.Disposable(() => {
        if (refreshTimer) {
            clearTimeout(refreshTimer);
        }
    }));

    // Rules written by older versions were keyed by absolute path, which only
    // ever matched on the machine they were created on.
    void configManager.migrateLegacyRules().then(changed => {
        if (changed) {
            provider.refresh();
        }
        // Already agreed to when it was switched on.
        return applyNativeSetting(false);
    });
}

export function deactivate() {}

/**
 * Write one of this extension's settings. A workspace value overrides the
 * user value, so when one exists it is the one written; otherwise a toggle
 * aimed at user settings would look like it did nothing.
 */
async function updateSetting(key: string, value: unknown, preferred: vscode.ConfigurationTarget): Promise<void> {
    const config = vscode.workspace.getConfiguration('customFileOrder');
    const target = preferred === vscode.ConfigurationTarget.Global && config.inspect(key)?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace
        : preferred;
    await config.update(key, value, target);
}

/** A tree item standing in for a resource picked in the built-in Explorer. */
function itemForUri(uri: vscode.Uri): FileItem | undefined {
    try {
        const isDirectory = fs.statSync(uri.fsPath).isDirectory();
        return new FileItem(
            path.basename(uri.fsPath),
            uri.fsPath,
            isDirectory ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None,
            isDirectory,
            path.dirname(uri.fsPath)
        );
    } catch {
        return undefined;
    }
}
