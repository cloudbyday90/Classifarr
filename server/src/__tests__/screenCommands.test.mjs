/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
// Everything an operator needs is in the app, so no screen and no text from the server may show a terminal command.
// Such a command also assumes one kind of installation: a container name, a folder or a tool that others do not have.
import { expect, test } from '@jest/globals';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const sources = [
  { directory: join(root, 'client/src'), skip: ['__tests__'] },
  // server/src/scripts holds the command line tools themselves.
  { directory: join(root, 'server/src'), skip: ['__tests__', 'scripts'] },
];

const command = new RegExp([
  String.raw`\bdocker(?:-compose|\s+compose)?\s+(?:exec|run|restart|logs|pull|cp|start|stop|up|down|build|inspect)\b`,
  String.raw`\b(?:npm|npx|yarn|pnpm)\s+(?:run|install|ci|exec)\b`,
  String.raw`\bnode\s+(?:--?\w[\w-]*\s+)*[\w./-]+\.[cm]?js\b`,
  String.raw`\bollama\s+(?:pull|run|serve|list|show|ps|rm|cp|create)\b`,
  String.raw`\b(?:psql|pg_dump|pg_restore|curl|wget|chmod|chown|systemctl|kubectl)\s+[-"'/\d]`,
  String.raw`\b(?:sudo|apt|apt-get|apk|brew)\s+(?:-|install\b|add\b|docker\b|systemctl\b)`,
].join('|'));

// Strings are matched first, so that the slashes of a web address do not start a comment.
const tokens = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
const blank = text => text.replace(/[^\n]/g, ' ');
const withoutComments = source => source.replace(/<!--[\s\S]*?-->/g, blank)
  .replace(tokens, token => /^\/[/*]/.test(token) ? blank(token) : token);

function commandsIn(source) {
  return withoutComments(source).split('\n').flatMap((line, index) => {
    const found = command.exec(line);
    return found ? [`${index + 1}: ${found[0]}`] : [];
  });
}

function files(directory, skip) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    if (skip.includes(entry.name)) return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return files(path, skip);
    return /\.(?:vue|[cm]?js)$/.test(entry.name) ? [path] : [];
  });
}

test('no screen and no text from the server shows a terminal command', () => {
  const paths = sources.flatMap(({ directory, skip }) => files(directory, skip));
  expect(paths.filter(path => path.endsWith('.vue')).length).toBeGreaterThan(50);
  expect(paths.filter(path => path.endsWith('.mjs')).length).toBeGreaterThan(200);
  expect(paths.flatMap(path => commandsIn(readFileSync(path, 'utf8'))
    .map(found => `${relative(root, path).replaceAll('\\', '/')}:${found}`))).toEqual([]);
});

test('the check finds commands in texts and leaves comments, tool names and file examples alone', () => {
  for (const source of [
    '<p>Run <code>docker exec my-container node server/src/scripts/task.js</code>.</p>',
    '<pre><code>node /app/src/scripts/task.mjs --status</code></pre>',
    "const help = 'See https://example.org/help, then run docker compose restart app';",
    "const help = 'Install the model with ollama pull some-model';",
    'const help = `Run npm run migrate and try again`;',
    "throw new Error('Run psql -U postgres to repair it');",
    "const help = 'Use sudo chown -R 1000 /data';",
  ]) expect(commandsIn(source)).toHaveLength(1);
  for (const source of [
    '<!-- docker exec my-container node task.js -->\n<p>Classifarr does this by itself.</p>',
    '/** Runs `pg_restore --list`. */\n// node scripts/task.mjs\nconst tool = "pg_restore";',
    '<p>Update your docker-compose.yml to mount the certificate files.</p>',
    '<p>Install the model on your Ollama server, then restart Classifarr.</p>',
    "const help = 'The node with the most links comes first.';",
  ]) expect(commandsIn(source)).toEqual([]);
});
