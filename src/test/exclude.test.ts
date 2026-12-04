import * as assert from 'assert';
import { compileExcludes, globToRegExp, isExcluded } from '../exclude';

const none = () => false;

suite('globToRegExp', () => {
    const matches = (glob: string, path: string) => globToRegExp(glob).test(path);

    test('matches at any depth with a leading **/', () => {
        assert.ok(matches('**/.git', '.git'));
        assert.ok(matches('**/.git', 'packages/app/.git'));
        assert.ok(!matches('**/.git', '.github'));
    });

    test('anchors a pattern without **/ to the root', () => {
        assert.ok(matches('out', 'out'));
        assert.ok(!matches('out', 'src/out'));
    });

    test('keeps a single * within one folder', () => {
        assert.ok(matches('*.log', 'debug.log'));
        assert.ok(!matches('*.log', 'logs/debug.log'));
    });

    test('matches everything below with a trailing /**', () => {
        assert.ok(matches('build/**', 'build/a/b.js'));
        assert.ok(!matches('build/**', 'build'));
    });

    test('supports braces, ? and character classes', () => {
        assert.ok(matches('**/*.{js,map}', 'out/a.map'));
        assert.ok(!matches('**/*.{js,map}', 'out/a.ts'));
        assert.ok(matches('file?.txt', 'file1.txt'));
        assert.ok(matches('[ab].txt', 'b.txt'));
        assert.ok(!matches('[!ab].txt', 'b.txt'));
    });

    test('treats dots literally', () => {
        assert.ok(!matches('**/.DS_Store', 'x/aDS_Store'));
    });
});

suite('compileExcludes / isExcluded', () => {
    test('hides what a true entry matches', () => {
        const rules = compileExcludes({ '**/node_modules': true });
        assert.ok(isExcluded('node_modules', rules, none));
        assert.ok(!isExcluded('src', rules, none));
    });

    test('lets a later map switch a glob off', () => {
        const rules = compileExcludes({ '**/.git': true, '**/out': true }, { '**/out': false });
        assert.ok(isExcluded('.git', rules, none));
        assert.ok(!isExcluded('out', rules, none));
    });

    test('shows dot files nobody excluded', () => {
        const rules = compileExcludes({ '**/.git': true });
        assert.ok(!isExcluded('.github', rules, none));
        assert.ok(!isExcluded('.husky', rules, none));
    });

    test('honours a when clause against siblings', () => {
        const rules = compileExcludes({ '**/*.js': { when: '$(basename).ts' } });
        assert.ok(isExcluded('src/app.js', rules, name => name === 'app.ts'));
        assert.ok(!isExcluded('src/tool.js', rules, name => name === 'app.ts'));
    });

    test('ignores a missing or malformed map', () => {
        assert.deepStrictEqual(compileExcludes(undefined, { a: null, b: { when: 3 } as any }), []);
    });
});
