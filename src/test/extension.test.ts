import * as assert from 'assert';
import * as vscode from 'vscode';

const EXTENSION_ID = 'RARI.custom-file-order';

suite('Extension Test Suite', () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);

    test('the extension is present', () => {
        assert.ok(extension, `${EXTENSION_ID} was not found`);
    });

    test('keybindings are contributed', () => {
        // They used to sit outside "contributes", where VS Code ignored them.
        const keybindings = extension!.packageJSON.contributes?.keybindings;
        assert.ok(Array.isArray(keybindings) && keybindings.length > 0);
    });

    test('no shortcut fires while typing, and each has a Mac equivalent where it needs one', () => {
        for (const binding of extension!.packageJSON.contributes.keybindings) {
            // Typing in the view's find box must never copy, paste or delete files.
            assert.ok(binding.when.includes('!inputFocus'), `${binding.key} can fire while typing`);
            // Ctrl shortcuts are Cmd on a Mac, and Mac laptops have no Delete, Home, End or easy F2.
            if (/ctrl\+|\b(delete|home|end|f2)\b/.test(binding.key)) {
                assert.ok(binding.mac && !binding.mac.includes('ctrl'), `${binding.key} has no Mac equivalent`);
            }
        }
    });

    test('every contributed keybinding and menu points at a real command', () => {
        const contributes = extension!.packageJSON.contributes;
        const declared = new Set<string>(contributes.commands.map((command: any) => command.command));

        const referenced: string[] = [
            ...contributes.keybindings.map((binding: any) => binding.command),
            ...Object.values(contributes.menus as Record<string, any[]>)
                .flat()
                .map((entry: any) => entry.command)
                // Submenu entries point at a submenu, not a command.
                .filter((command: string | undefined) => command !== undefined)
        ];

        for (const command of referenced) {
            assert.ok(declared.has(command), `${command} is referenced but never declared`);
        }
    });

    test('activating registers every contributed command', async () => {
        await extension!.activate();
        const registered = new Set(await vscode.commands.getCommands(true));

        for (const command of extension!.packageJSON.contributes.commands) {
            assert.ok(registered.has(command.command), `${command.command} was not registered`);
        }
    });
});
