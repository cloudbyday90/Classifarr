/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */

/**
 * The small JSON path dialect used by the reference manifest:
 *
 * - `$` is the column value;
 * - `.key` and `["key with dots"]` name an object member;
 * - `.*` matches any object member;
 * - `[*]` matches any array element;
 * - `..key` matches `key` at any depth below the current position.
 *
 * Observed paths, built from sampled values, only contain member names and
 * `[*]`, so a declared pattern can be matched against them structurally.
 */

const SEGMENT = /\.\.([A-Za-z_][A-Za-z0-9_]*)|\.([A-Za-z_][A-Za-z0-9_]*)|\.\*|\[\*\]|\["([^"]{1,120})"\]/y;
const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Parse a manifest JSON path into segments, or throw `reference_manifest_json_path_invalid`. */
export function parseJsonPath(path) {
    if (typeof path !== 'string' || !path.startsWith('$')) throw new Error('reference_manifest_json_path_invalid');
    const segments = [];
    SEGMENT.lastIndex = 1;
    while (SEGMENT.lastIndex < path.length) {
        const start = SEGMENT.lastIndex;
        const match = SEGMENT.exec(path);
        if (!match || match.index !== start) throw new Error('reference_manifest_json_path_invalid');
        if (match[1] !== undefined) segments.push({ kind: 'descend', name: match[1] });
        else if (match[2] !== undefined) segments.push({ kind: 'key', name: match[2] });
        else if (match[3] !== undefined) segments.push({ kind: 'key', name: match[3] });
        else if (match[0] === '.*') segments.push({ kind: 'member' });
        else segments.push({ kind: 'element' });
    }
    return segments;
}

const sameSegment = (left, right) => left.kind === right.kind && left.name === right.name;

/** True when `prefix` names `path` itself or an object or array that contains it. */
export function isJsonPathPrefix(prefix, path) {
    const head = parseJsonPath(prefix);
    const full = parseJsonPath(path);
    return head.length <= full.length && head.every((segment, index) => sameSegment(segment, full[index]));
}

function matchesFrom(pattern, patternIndex, observed, observedIndex) {
    if (patternIndex === pattern.length) return observedIndex === observed.length;
    const segment = pattern[patternIndex];
    if (segment.kind === 'descend') {
        for (let index = observedIndex; index < observed.length; index += 1) {
            if (observed[index].kind === 'key' && observed[index].name === segment.name &&
                matchesFrom(pattern, patternIndex + 1, observed, index + 1)) return true;
        }
        return false;
    }
    const current = observed[observedIndex];
    if (!current) return false;
    const fits = (segment.kind === 'key' && current.kind === 'key' && current.name === segment.name) ||
        (segment.kind === 'member' && current.kind === 'key') ||
        (segment.kind === 'element' && current.kind === 'element');
    return fits && matchesFrom(pattern, patternIndex + 1, observed, observedIndex + 1);
}

/** Does the declared `pattern` cover the observed concrete path? */
export function jsonPathMatches(pattern, observedPath) {
    return matchesFrom(parseJsonPath(pattern), 0, parseJsonPath(observedPath), 0);
}

/** `jsonPathMatches`, or the observed member is the list whose elements `pattern` (ending in `[*]`) declares. */
export function jsonPathCovers(pattern, observedPath) {
    return jsonPathMatches(pattern, observedPath) ||
        (pattern.endsWith('[*]') && jsonPathMatches(pattern.slice(0, -3), observedPath));
}

const keySegment = key => (PLAIN_KEY.test(key) ? `.${key}` : `["${key}"]`);

/**
 * Walk a parsed JSON value and return the observed paths whose last member
 * name satisfies `isIdKey`. Array positions become `[*]`. The walk is bounded
 * by depth and node count; names that cannot be written in the dialect (for
 * example names containing a double quote) are skipped. `onLimit` is called when
 * a bound stops the walk, so a caller can report an incomplete result.
 */
export function collectIdLikeKeyPaths(value, isIdKey, { maxDepth = 24, maxNodes = 20000, onLimit = () => {} } = {}) {
    const found = new Set();
    let visited = 0;
    const walk = (node, path, depth) => {
        visited += 1;
        if (node === null || typeof node !== 'object') return;
        if (visited > maxNodes || depth > maxDepth) {
            onLimit();
            return;
        }
        if (Array.isArray(node)) {
            for (const element of node) walk(element, `${path}[*]`, depth + 1);
            return;
        }
        for (const [key, child] of Object.entries(node)) {
            if (key.includes('"') || key.length === 0 || key.length > 120) continue;
            const childPath = `${path}${keySegment(key)}`;
            if (isIdKey(key)) found.add(childPath);
            walk(child, childPath, depth + 1);
        }
    };
    walk(value, '$', 0);
    return found;
}
