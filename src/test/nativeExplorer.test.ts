import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { ConfigManager } from '../configManager';
import { NativeExplorerSync } from '../nativeExplorer';

/** A workspaceState stand-in that keeps values in memory. */
class MemoryMemento implements vscode.Memento {
    private readonly values = new Map<string, unknown>();
    keys(): readonly string[] {
        return [...this.values.keys()];
    }
    get<T>(key: string, defaultValue?: T): T | undefined {
        return this.values.has(key) ? (this.values.get(key) as T) : defaultValue;
    }
    async update(key: string, value: unknown): Promise<void> {
        if (value === undefined) {
            this.values.delete(key);
        } else {
            this.values.set(key, value);
        }
    }
}

suite('Native Explorer sync', () => {
    const root = vscode.workspace.workspaceFolders![0].uri.fsPath;
    const scratch = path.join(root, 'native');
    const settingsDir = path.join(root, '.vscode');
    const config = ConfigManager.getInstance();
    let hadSettingsDir = false;

    /** Entry names sorted the way the Explorer sorts in `modified` mode. */
    const explorerOrder = (folder: string): string[] => {
        const entries = fs.readdirSync(folder, { withFileTypes: true }).map(entry => ({
            name: entry.name,
            isDirectory: entry.isDirectory(),
            mtime: fs.statSync(path.join(folder, entry.name)).mtimeMs
        }));
        entries.sort((a, b) =>
            a.isDirectory !== b.isDirectory ? (a.isDirectory ? -1 : 1) : b.mtime - a.mtime
        );
        return entries.map(entry => entry.name);
    };

    suiteSetup(async () => {
        await vscode.extensions.getExtension('RARI.custom-file-order')!.activate();
        hadSettingsDir = fs.existsSync(settingsDir);
    });

    setup(() => {
        fs.mkdirSync(path.join(scratch, 'one'), { recursive: true });
        fs.mkdirSync(path.join(scratch, 'two'), { recursive: true });
        // Written oldest first, so default newest-first puts c.txt on top.
        const base = Date.now() / 1000 - 3600;
        ['a.txt', 'b.txt', 'c.txt'].forEach((name, index) => {
            const file = path.join(scratch, name);
            fs.writeFileSync(file, name);
            fs.utimesSync(file, base + index, base + index);
        });
        fs.utimesSync(path.join(scratch, 'one'), base, base);
        fs.utimesSync(path.join(scratch, 'two'), base + 1, base + 1);
    });

    teardown(async () => {
        await config.resetOrderForFolder(scratch);
        fs.rmSync(scratch, { recursive: true, force: true });
    });

    suiteTeardown(() => {
        if (!hadSettingsDir) {
            fs.rmSync(settingsDir, { recursive: true, force: true });
        }
    });

    /** Run a command the way the Explorer's context menu does: the URI plus the selection. */
    const fromExplorerMenu = (command: string, name: string) => {
        const uri = vscode.Uri.file(path.join(scratch, name));
        return vscode.commands.executeCommand(`customFileOrder.${command}`, uri, [uri]);
    };

    test('Explorer menu: Restore Item Position puts the item back', async () => {
        const sync = new NativeExplorerSync(root, new MemoryMemento(), config);
        await fromExplorerMenu('moveToTop', 'c.txt');
        await sync.syncAll();
        assert.deepStrictEqual(explorerOrder(scratch), ['one', 'two', 'c.txt', 'a.txt', 'b.txt']);

        await fromExplorerMenu('restoreItem', 'c.txt');
        await sync.syncAll();
        assert.deepStrictEqual(explorerOrder(scratch), ['one', 'two', 'a.txt', 'b.txt', 'c.txt']);
    });

    test('Explorer menu: Reset to Default Order shows the folder sorted by name again', async () => {
        const sync = new NativeExplorerSync(root, new MemoryMemento(), config);
        await fromExplorerMenu('moveToTop', 'c.txt');
        await sync.syncAll();

        await fromExplorerMenu('resetOrder', 'c.txt');
        await sync.syncAll();
        assert.deepStrictEqual(config.getOrderForFolder(scratch), []);
        assert.deepStrictEqual(explorerOrder(scratch), ['one', 'two', 'a.txt', 'b.txt', 'c.txt']);

        // Saving a file makes it the newest; the folder still keeps name order.
        fs.writeFileSync(path.join(scratch, 'c.txt'), 'saved');
        await sync.syncFolder(scratch);
        assert.deepStrictEqual(explorerOrder(scratch), ['one', 'two', 'a.txt', 'b.txt', 'c.txt']);
    });

    test('stopping forgets which folders were arranged', async () => {
        const state = new MemoryMemento();
        const sync = new NativeExplorerSync(root, state, config);
        await config.setOrderForFolder(scratch, ['c.txt']);
        await sync.syncAll();
        assert.ok(state.keys().length > 0);

        await sync.stop();
        assert.deepStrictEqual(state.keys(), []);
    });

    test('rewrites times so the Explorer shows the custom order', async () => {
        await config.setOrderForFolder(scratch, ['b.txt', 'one', 'a.txt']);
        const sync = new NativeExplorerSync(root, new MemoryMemento(), config);

        const before = fs.readFileSync(path.join(scratch, 'a.txt'), 'utf8');
        assert.strictEqual(await sync.syncFolder(scratch), true);

        assert.deepStrictEqual(explorerOrder(scratch), ['one', 'two', 'b.txt', 'a.txt', 'c.txt']);
        assert.strictEqual(fs.readFileSync(path.join(scratch, 'a.txt'), 'utf8'), before);
    });

    test('a folder already in order is left alone', async () => {
        await config.setOrderForFolder(scratch, ['c.txt', 'b.txt']);
        const sync = new NativeExplorerSync(root, new MemoryMemento(), config);

        await sync.syncFolder(scratch);
        assert.strictEqual(await sync.syncFolder(scratch), false);
    });

    test('folders without a rule are never touched', async () => {
        const sync = new NativeExplorerSync(root, new MemoryMemento(), config);
        const before = fs.statSync(path.join(scratch, 'a.txt')).mtimeMs;

        assert.strictEqual(await sync.syncFolder(scratch), false);
        assert.strictEqual(fs.statSync(path.join(scratch, 'a.txt')).mtimeMs, before);
    });

    test('times only move forward', async () => {
        await config.setOrderForFolder(scratch, ['a.txt', 'b.txt', 'c.txt']);
        const times = () => ['a.txt', 'b.txt', 'c.txt'].map(n => fs.statSync(path.join(scratch, n)).mtimeMs);
        const before = times();

        await new NativeExplorerSync(root, new MemoryMemento(), config).syncFolder(scratch);
        times().forEach((time, index) => assert.ok(time >= before[index], `time ${index} went backwards`));
    });

    test('starting switches the sort order and stopping restores it', async () => {
        const explorer = () => vscode.workspace.getConfiguration('explorer');
        const original = explorer().inspect<string>('sortOrder')?.workspaceValue;
        const sync = new NativeExplorerSync(root, new MemoryMemento(), config);

        await sync.start();
        assert.strictEqual(explorer().get('sortOrder'), 'modified');
        assert.ok(sync.isRunning);

        await sync.stop();
        assert.strictEqual(explorer().inspect<string>('sortOrder')?.workspaceValue, original);
        assert.ok(!sync.isRunning);
    });
});
