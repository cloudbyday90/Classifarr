/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { StringDecoder } from 'node:string_decoder';

/**
 * The server sends this warning to every new connection after the operating system's collation
 * version changed (for example a new C library under an existing database). It is sent before
 * any client setting applies, so the tools cannot be told to leave it out, and it says nothing
 * about the tool's own work. Each line is matched whole, in the server's untranslated text.
 */
const LINES = Object.freeze({
  warning: { head: 'WARNING:  database "', line: /^WARNING: {2}database ".+" has a collation version mismatch$/ },
  detail: { head: 'DETAIL:  The database was created using collation version ',
    line: /^DETAIL: {2}The database was created using collation version \S+, but the operating system provides version \S+\.$/ },
  hint: { head: 'HINT:  Rebuild all objects in this database that use the default collation and run ALTER DATABASE ',
    line: /^HINT: {2}Rebuild all objects in this database that use the default collation and run ALTER DATABASE .+ REFRESH COLLATION VERSION, or build PostgreSQL with the right library version\.$/ },
});
const AFTER = Object.freeze({ start: ['warning'], warning: ['detail', 'hint', 'warning'], detail: ['hint', 'warning'], hint: ['warning'] });
const MAX_LINE_LENGTH = 1024;

/**
 * Follows one tool's stderr. `accept(chunk)` is false as soon as anything but the collation
 * version warning appears, a line that cannot become it included; `finish()` is false when the
 * output stopped inside a line. The text is never kept. One filter per tool run.
 */
export function createCollationWarningFilter() {
  const decoder = new StringDecoder('utf8');
  let last = 'start';
  let pending = '';
  let refused = false;

  function acceptLine(text) {
    const kind = AFTER[last].find(name => LINES[name].line.test(text.replace(/\r$/, '')));
    if (!kind) return false;
    last = kind;
    return true;
  }
  const possible = text => AFTER[last].some(name => LINES[name].head.startsWith(text) || text.startsWith(LINES[name].head));

  return {
    accept(chunk) {
      if (refused) return false;
      const lines = (pending + decoder.write(chunk)).split('\n');
      pending = lines.pop();
      refused = !lines.every(acceptLine) || pending.length > MAX_LINE_LENGTH || (pending !== '' && !possible(pending));
      return !refused;
    },
    finish: () => !refused && (pending === '' || acceptLine(pending)),
  };
}
