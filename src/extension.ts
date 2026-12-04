import * as vscode from 'vscode';
import { CustomFileOrderProvider } from './treeProvider';
import { ConfigManager } from './configManager';
import { CustomFileOrderDragAndDrop } from './dragAndDrop';

/** Collapses bursts of file system events into a single tree refresh. */
const REFRESH_DEBOUNCE_MS = 300;

export function activate(context: vscode.ExtensionContext) {
    // Get workspace root
    const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
    if (!workspaceRoot) {
        return;
    }

    const configManager = ConfigManager.getInstance();
    configManager.setWorkspaceRoot(workspaceRoot);

    // Create tree data provider
    const provider = new CustomFileOrderProvider(workspaceRoot);

    // Register tree data provider
    const treeView = vscode.window.createTreeView('customFileOrder', {
        treeDataProvider: provider,
        showCollapseAll: true,
        canSelectMany: true,
        dragAndDropController: new CustomFileOrderDragAndDrop(provider)
    });

    /** The items a command should act on: the clicked item, or the selection. */
    const targets = (item?: any): any[] => {
        if (treeView.selection.length > 1) {
            return [...treeView.selection];
        }
        return item ? [item] : [...treeView.selection];
    };

    // Register existing commands
    const refreshCommand = vscode.commands.registerCommand('customFileOrder.refresh', () => {
        provider.refresh();
    });

    const openFileCommand = vscode.commands.registerCommand('customFileOrder.openFile', (resource: vscode.Uri) => {
        vscode.window.showTextDocument(resource);
    });

    const revealInExplorerCommand = vscode.commands.registerCommand('customFileOrder.revealInExplorer', (item: any) => {
        if (item && item.resourceUri) {
            vscode.commands.executeCommand('revealFileInOS', item.resourceUri);
        }
    });

    // Register new commands. A keyboard shortcut passes no item, so these fall
    // back to the view's selection via targets().
    const moveUpCommand = vscode.commands.registerCommand('customFileOrder.moveUp', async (item?: any) => {
        await provider.moveItems(targets(item), -1);
    });

    const moveDownCommand = vscode.commands.registerCommand('customFileOrder.moveDown', async (item?: any) => {
        await provider.moveItems(targets(item), 1);
    });

    const moveToTopCommand = vscode.commands.registerCommand('customFileOrder.moveToTop', async (item?: any) => {
        await provider.moveItemsToEdge(targets(item), 'top');
    });

    const moveToBottomCommand = vscode.commands.registerCommand('customFileOrder.moveToBottom', async (item?: any) => {
        await provider.moveItemsToEdge(targets(item), 'bottom');
    });

    const resetOrderCommand = vscode.commands.registerCommand('customFileOrder.resetOrder', async (item: any) => {
        // Always use parentPath to reset the list containing the item.
        // If item is undefined (command palette), default to workspace root.
        const targetPath = item ? (item.parentPath || workspaceRoot) : workspaceRoot;

        await configManager.resetOrderForFolder(targetPath);
        provider.refresh();
    });

    const restoreItemCommand = vscode.commands.registerCommand('customFileOrder.restoreItem', async (item: any) => {
        if (!item) {
            return;
        }
        await provider.restoreItemPosition(item);
    });

    // Drag to reorder: off, drops move things like the Explorer; on, drops
    // reorder. VS Code does not tell a drop which keys are held, so this is a
    // mode with a shortcut rather than a modifier on the drag itself.
    const showDragMode = () => {
        treeView.description = configManager.getDragToReorder() ? 'Drag to reorder' : undefined;
    };
    showDragMode();

    const setDragToReorder = async (on: boolean) => {
        await vscode.workspace.getConfiguration('customFileOrder').update(
            'dragToReorder', on, vscode.ConfigurationTarget.Global
        );
        vscode.window.setStatusBarMessage(
            on ? 'Drag to reorder: on, drop onto a sibling to take its place'
                : 'Drag to reorder: off, drops move items like the Explorer',
            3000
        );
    };
    const enableDragCommand = vscode.commands.registerCommand('customFileOrder.enableDragToReorder', () =>
        setDragToReorder(true)
    );
    const disableDragCommand = vscode.commands.registerCommand('customFileOrder.disableDragToReorder', () =>
        setDragToReorder(false)
    );

    // File operation commands
    const newFileCommand = vscode.commands.registerCommand('customFileOrder.newFile', (item?: any) => {
        provider.createFile(item);
    });
    const newFolderCommand = vscode.commands.registerCommand('customFileOrder.newFolder', (item?: any) => {
        provider.createFolder(item);
    });
    const renameCommand = vscode.commands.registerCommand('customFileOrder.rename', async (item?: any) => {
        const target = item ?? treeView.selection[0];
        if (target) {
            await provider.renameItem(target);
        }
    });
    const deleteCommand = vscode.commands.registerCommand('customFileOrder.delete', async (item?: any) => {
        await provider.deleteItems(targets(item));
    });
    const duplicateCommand = vscode.commands.registerCommand('customFileOrder.duplicate', async (item?: any) => {
        await provider.duplicateItems(targets(item));
    });
    const copyCommand = vscode.commands.registerCommand('customFileOrder.copy', (item?: any) => {
        provider.copyItems(targets(item));
    });
    const cutCommand = vscode.commands.registerCommand('customFileOrder.cut', (item?: any) => {
        provider.cutItems(targets(item));
    });
    const pasteCommand = vscode.commands.registerCommand('customFileOrder.paste', async (item?: any) => {
        await provider.pasteInto(item);
    });
    const copyPathCommand = vscode.commands.registerCommand('customFileOrder.copyPath', async (item?: any) => {
        const target = item ?? treeView.selection[0];
        if (target) {
            await provider.copyPath(target);
        }
    });
    const copyRelativePathCommand = vscode.commands.registerCommand('customFileOrder.copyRelativePath', async (item?: any) => {
        const target = item ?? treeView.selection[0];
        if (target) {
            await provider.copyRelativePath(target);
        }
    });
    const openToSideCommand = vscode.commands.registerCommand('customFileOrder.openToSide', async (item?: any) => {
        const target = item ?? treeView.selection[0];
        if (target) {
            await provider.openToSide(target);
        }
    });
    const openInTerminalCommand = vscode.commands.registerCommand('customFileOrder.openInTerminal', async (item?: any) => {
        // No item means the view title menu, which acts on the workspace root.
        await provider.openInTerminal(item);
    });

    // Watch for configuration changes
    const configWatcher = vscode.workspace.onDidChangeConfiguration((e: vscode.ConfigurationChangeEvent) => {
        // files.exclude decides what the view hides, so it counts too.
        if (e.affectsConfiguration('customFileOrder') || e.affectsConfiguration('files.exclude')) {
            provider.refresh();
            showDragMode();
        }
    });

    // Watch for file system changes. Content edits are ignored because they
    // cannot change the tree, and bursts are debounced into one refresh.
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

    const pendingRefresh = new vscode.Disposable(() => {
        if (refreshTimer) {
            clearTimeout(refreshTimer);
        }
    });

    // Add to subscriptions
    context.subscriptions.push(
        treeView,
        refreshCommand,
        openFileCommand,
        revealInExplorerCommand,
        moveUpCommand,
        moveDownCommand,
        moveToTopCommand,
        moveToBottomCommand,
        enableDragCommand,
        disableDragCommand,
        resetOrderCommand,
        restoreItemCommand,
        newFileCommand,
        newFolderCommand,
        renameCommand,
        deleteCommand,
        duplicateCommand,
        copyCommand,
        cutCommand,
        pasteCommand,
        copyPathCommand,
        copyRelativePathCommand,
        openToSideCommand,
        openInTerminalCommand,
        configWatcher,
        fileWatcher,
        pendingRefresh
    );

    // Rules written by older versions were keyed by absolute path, which only
    // ever matched on the machine they were created on.
    void configManager.migrateLegacyRules().then(changed => {
        if (changed) {
            provider.refresh();
        }
    });
}

export function deactivate() {}
