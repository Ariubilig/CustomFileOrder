import * as vscode from 'vscode';
import { FileItem } from './models/fileItem';
import { CustomFileOrderProvider } from './treeProvider';

/** VS Code requires the view id, lower-cased, in a tree's own MIME type. */
const TREE_MIME = 'application/vnd.code.tree.customfileorder';

/**
 * Drag and drop inside the view: moves items like the Explorer, or reorders
 * them in drag to reorder mode (see `CustomFileOrderProvider.dropItems`).
 * Dragged items also carry their URIs, so they can be dropped into an editor
 * group to open them.
 */
export class CustomFileOrderDragAndDrop implements vscode.TreeDragAndDropController<FileItem> {
    readonly dragMimeTypes = ['text/uri-list'];
    readonly dropMimeTypes = [TREE_MIME];

    constructor(private readonly provider: CustomFileOrderProvider) {}

    handleDrag(source: readonly FileItem[], dataTransfer: vscode.DataTransfer): void {
        dataTransfer.set(TREE_MIME, new vscode.DataTransferItem(source));
        dataTransfer.set(
            'text/uri-list',
            new vscode.DataTransferItem(source.map(item => item.resourceUri!.toString()).join('\r\n'))
        );
    }

    async handleDrop(
        target: FileItem | undefined,
        dataTransfer: vscode.DataTransfer,
        token: vscode.CancellationToken
    ): Promise<void> {
        const items = dataTransfer.get(TREE_MIME)?.value as FileItem[] | undefined;
        if (!items || items.length === 0 || token.isCancellationRequested) {
            return;
        }
        await this.provider.dropItems(items, target);
    }
}
