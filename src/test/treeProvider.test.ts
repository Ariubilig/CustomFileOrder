import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ConfigManager } from '../configManager';
import { FileItem } from '../models/fileItem';
import { CustomFileOrderProvider } from '../treeProvider';

/**
 * Exercises drops, moves and file operations against real files in the
 * fixture workspace. Each test builds its own scratch folder and everything
 * is removed afterwards.
 */
suite('Tree provider', () => {
    const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
    const scratch = path.join(root, 'dnd');
    const settingsDir = path.join(root, '.vscode');
    let hadSettingsDir = false;
    let provider: CustomFileOrderProvider;

    const children = async (folder?: string): Promise<FileItem[]> => {
        const items = await provider.getChildren();
        if (!folder) {
            return items;
        }
        const parent = await findIn(items, folder);
        return provider.getChildren(parent);
    };

    const findIn = async (items: FileItem[], relative: string): Promise<FileItem> => {
        let current = items;
        const parts = relative.split('/');
        let found: FileItem | undefined;
        for (const [index, part] of parts.entries()) {
            found = current.find(item => item.fileName === part);
            assert.ok(found, `${relative} is not in the view`);
            if (index < parts.length - 1) {
                current = await provider.getChildren(found);
            }
        }
        return found!;
    };

    const item = async (relative: string) => findIn(await provider.getChildren(), relative);
    const names = async (folder: string) => (await children(folder)).map(entry => entry.fileName);

    suiteSetup(async () => {
        await vscode.extensions.getExtension('RARI.custom-file-order')!.activate();
        hadSettingsDir = fs.existsSync(settingsDir);
        provider = new CustomFileOrderProvider(root);
    });

    setup(() => {
        fs.mkdirSync(path.join(scratch, 'box'), { recursive: true });
        for (const name of ['a.txt', 'b.txt', 'c.txt']) {
            fs.writeFileSync(path.join(scratch, name), name);
        }
        provider.refresh();
    });

    teardown(async () => {
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        const config = ConfigManager.getInstance();
        await config.resetOrderForFolder(scratch);
        await config.resetOrderForFolder(path.join(scratch, 'box'));
        fs.rmSync(scratch, { recursive: true, force: true });
    });

    suiteTeardown(() => {
        if (!hadSettingsDir) {
            fs.rmSync(settingsDir, { recursive: true, force: true });
        }
    });

    test('by default, dropping onto a sibling folder moves into it', async () => {
        await provider.dropItems([await item('dnd/a.txt')], await item('dnd/box'), false);

        assert.ok(fs.existsSync(path.join(scratch, 'box', 'a.txt')));
        assert.deepStrictEqual(await names('dnd'), ['box', 'b.txt', 'c.txt']);
    });

    test('by default, dropping onto a sibling file reorders nothing', async () => {
        await provider.dropItems([await item('dnd/a.txt')], await item('dnd/c.txt'), false);

        assert.deepStrictEqual(await names('dnd'), ['box', 'a.txt', 'b.txt', 'c.txt']);
        assert.deepStrictEqual(ConfigManager.getInstance().getOrderForFolder(scratch), []);
    });

    test('by default, dropping onto a file elsewhere moves into its folder', async () => {
        fs.writeFileSync(path.join(scratch, 'box', 'x.txt'), 'x');
        provider.refresh();

        await provider.dropItems([await item('dnd/c.txt')], await item('dnd/box/x.txt'), false);
        assert.deepStrictEqual(await names('dnd/box'), ['c.txt', 'x.txt']);
        assert.deepStrictEqual(ConfigManager.getInstance().getOrderForFolder(path.join(scratch, 'box')), []);
    });

    test('in reorder mode, dragging down onto a sibling lands after it', async () => {
        assert.deepStrictEqual(await names('dnd'), ['box', 'a.txt', 'b.txt', 'c.txt']);
        await provider.dropItems([await item('dnd/a.txt')], await item('dnd/c.txt'), true);
        assert.deepStrictEqual(await names('dnd'), ['box', 'b.txt', 'c.txt', 'a.txt']);
    });

    test('in reorder mode, dragging up onto a sibling folder lands before it', async () => {
        await provider.dropItems([await item('dnd/c.txt')], await item('dnd/box'), true);
        assert.deepStrictEqual(await names('dnd'), ['c.txt', 'box', 'a.txt', 'b.txt']);
    });

    test('in reorder mode, a multi-selection moves as one block', async () => {
        await provider.dropItems([await item('dnd/c.txt'), await item('dnd/a.txt')], await item('dnd/box'), true);
        assert.deepStrictEqual(await names('dnd'), ['a.txt', 'c.txt', 'box', 'b.txt']);
    });

    test('dropping onto a folder from elsewhere moves the file into it', async () => {
        // Give the source folder a rule first, so its entry must be dropped from it.
        await provider.moveItemsToEdge([await item('dnd/c.txt')], 'top');
        await provider.dropItems([await item('dnd/c.txt')], await item('lib'));

        assert.ok(fs.existsSync(path.join(root, 'lib', 'c.txt')));
        assert.ok(!fs.existsSync(path.join(scratch, 'c.txt')));
        assert.ok(!ConfigManager.getInstance().getOrderForFolder(scratch).includes('c.txt'));

        fs.rmSync(path.join(root, 'lib', 'c.txt'));
    });

    test('in reorder mode, dropping onto a file elsewhere moves in just before it', async () => {
        fs.writeFileSync(path.join(scratch, 'box', 'x.txt'), 'x');
        fs.writeFileSync(path.join(scratch, 'box', 'y.txt'), 'y');
        provider.refresh();

        await provider.dropItems([await item('dnd/c.txt')], await item('dnd/box/y.txt'), true);
        assert.deepStrictEqual(await names('dnd/box'), ['x.txt', 'c.txt', 'y.txt']);
        assert.deepStrictEqual(await names('dnd'), ['box', 'a.txt', 'b.txt']);
    });

    test('a folder is never moved into itself', async () => {
        fs.writeFileSync(path.join(scratch, 'box', 'x.txt'), 'x');
        provider.refresh();

        await provider.dropItems([await item('dnd/box')], await item('dnd/box/x.txt'));
        assert.ok(fs.existsSync(path.join(scratch, 'box', 'x.txt')));
        assert.deepStrictEqual(await names('dnd'), ['box', 'a.txt', 'b.txt', 'c.txt']);
    });

    test('a name clash leaves both files alone', async () => {
        fs.writeFileSync(path.join(scratch, 'box', 'a.txt'), 'other');
        provider.refresh();

        await provider.dropItems([await item('dnd/a.txt')], await item('dnd/box/a.txt'));
        assert.strictEqual(fs.readFileSync(path.join(scratch, 'a.txt'), 'utf8'), 'a.txt');
        assert.strictEqual(fs.readFileSync(path.join(scratch, 'box', 'a.txt'), 'utf8'), 'other');
    });

    test('move to top and bottom keep a selection together', async () => {
        await provider.moveItemsToEdge([await item('dnd/b.txt'), await item('dnd/c.txt')], 'top');
        assert.deepStrictEqual(await names('dnd'), ['b.txt', 'c.txt', 'box', 'a.txt']);

        await provider.moveItemsToEdge([await item('dnd/b.txt')], 'bottom');
        assert.deepStrictEqual(await names('dnd'), ['c.txt', 'box', 'a.txt', 'b.txt']);
    });

    test('dot folders show unless excluded', async () => {
        fs.mkdirSync(path.join(scratch, '.github'));
        fs.mkdirSync(path.join(scratch, 'node_modules'));
        provider.refresh();

        const shown = await names('dnd');
        assert.ok(shown.includes('.github'), '.github should be visible');
        assert.ok(!shown.includes('node_modules'), 'node_modules should be hidden');
    });

    test('cut and paste moves like a drag', async () => {
        provider.cutItems([await item('dnd/a.txt')]);
        await provider.pasteInto(await item('dnd/box'));

        assert.ok(fs.existsSync(path.join(scratch, 'box', 'a.txt')));
        assert.ok(!fs.existsSync(path.join(scratch, 'a.txt')));
    });

    test('copy and paste beside the original names it "copy"', async () => {
        provider.copyItems([await item('dnd/a.txt')]);
        await provider.pasteInto(await item('dnd/b.txt'));
        await provider.pasteInto(await item('dnd/b.txt'));

        assert.deepStrictEqual(await names('dnd'), ['box', 'a copy 2.txt', 'a copy.txt', 'a.txt', 'b.txt', 'c.txt']);
    });

    test('a folder is never pasted into itself', async () => {
        provider.copyItems([await item('dnd/box')]);
        await provider.pasteInto(await item('dnd/box'));

        assert.deepStrictEqual(fs.readdirSync(path.join(scratch, 'box')), []);
    });

    test('renaming keeps the item in its place', async () => {
        await provider.moveItemsToEdge([await item('dnd/c.txt')], 'top');
        await provider.renameTo(await item('dnd/c.txt'), 'z.txt');

        assert.deepStrictEqual(await names('dnd'), ['z.txt', 'box', 'a.txt', 'b.txt']);
    });

    test('a new file under a new subfolder adds the subfolder to the order', async () => {
        await provider.moveItemsToEdge([await item('dnd/c.txt')], 'top');
        await provider.createEntry(scratch, 'sub/new.txt', 'file');

        assert.ok(fs.existsSync(path.join(scratch, 'sub', 'new.txt')));
        const order = ConfigManager.getInstance().getOrderForFolder(scratch);
        assert.ok(order.includes('sub') && !order.includes('sub/new.txt'), `order was ${order.join(', ')}`);
    });
});
