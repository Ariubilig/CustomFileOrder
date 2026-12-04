/**
 * `files.exclude`-style hiding, deliberately free of any `vscode` import so it
 * can be unit tested on its own.
 */

/** A value in a `files.exclude`-shaped setting. */
export type ExcludeValue = boolean | { when?: string } | null | undefined;

export interface ExcludeMap {
    [glob: string]: ExcludeValue;
}

export interface ExcludeRule {
    regex: RegExp;
    /** Only exclude when a sibling with this name exists; `$(basename)` is substituted. */
    when?: string;
}

/**
 * Translate a VS Code glob into a regular expression over a workspace-relative
 * POSIX path. Supports `**`, `*`, `?`, `{a,b}` and `[...]`.
 */
export function globToRegExp(glob: string): RegExp {
    const pattern = glob.replace(/^\.\//, '').replace(/^\//, '');
    let source = '';
    let inGroup = false;

    for (let i = 0; i < pattern.length; i++) {
        const char = pattern[i];

        if (char === '*') {
            if (pattern[i + 1] === '*') {
                if (pattern[i + 2] === '/') {
                    // `**/` matches zero or more whole folders.
                    source += '(?:.*/)?';
                    i += 2;
                } else {
                    source += '.*';
                    i += 1;
                }
            } else {
                source += '[^/]*';
            }
            continue;
        }
        if (char === '?') {
            source += '[^/]';
            continue;
        }
        if (char === '{' && !inGroup) {
            source += '(?:';
            inGroup = true;
            continue;
        }
        if (char === '}' && inGroup) {
            source += ')';
            inGroup = false;
            continue;
        }
        if (char === ',' && inGroup) {
            source += '|';
            continue;
        }
        if (char === '[') {
            const close = pattern.indexOf(']', i + 2);
            if (close !== -1) {
                let body = pattern.slice(i + 1, close).replace(/\\/g, '\\\\');
                if (body.startsWith('!')) {
                    body = '^' + body.slice(1);
                }
                source += `[${body}]`;
                i = close;
                continue;
            }
        }
        source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }

    if (inGroup) {
        // An unclosed brace was meant literally.
        return new RegExp(`^${pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
    }
    return new RegExp(`^${source}$`);
}

/**
 * Compile one or more exclude maps. Later maps override earlier ones key by
 * key, so `false` in a later map switches an inherited glob off.
 */
export function compileExcludes(...maps: (ExcludeMap | undefined)[]): ExcludeRule[] {
    const merged: ExcludeMap = {};
    for (const map of maps) {
        if (map && typeof map === 'object') {
            Object.assign(merged, map);
        }
    }

    const rules: ExcludeRule[] = [];
    for (const [glob, value] of Object.entries(merged)) {
        if (!value) {
            continue;
        }
        if (value === true) {
            rules.push({ regex: globToRegExp(glob) });
        } else if (typeof value === 'object' && typeof value.when === 'string') {
            rules.push({ regex: globToRegExp(glob), when: value.when });
        }
    }
    return rules;
}

/**
 * True when `relativePath` (workspace-relative, POSIX) is hidden by a rule.
 * `siblingExists` answers `when` clauses against the entry's own folder.
 */
export function isExcluded(
    relativePath: string,
    rules: readonly ExcludeRule[],
    siblingExists: (name: string) => boolean
): boolean {
    const name = relativePath.slice(relativePath.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    const basename = dot > 0 ? name.slice(0, dot) : name;

    return rules.some(rule => {
        if (!rule.regex.test(relativePath)) {
            return false;
        }
        if (rule.when === undefined) {
            return true;
        }
        return siblingExists(rule.when.replace(/\$\(basename\)/g, basename));
    });
}
