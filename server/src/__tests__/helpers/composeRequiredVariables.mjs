/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { readFileSync } from 'node:fs';

/** `${NAME:?...}` variables in a launch's Compose files that its environment leaves unset. */
export function missingComposeVariables(calls) {
  return [...new Set(calls.filter(([, args]) => args[0] === 'compose').flatMap(([, args, options]) => args
    .filter((_value, index) => args[index - 1] === '--file')
    .flatMap(file => [...readFileSync(file, 'utf8').matchAll(/\$\{([A-Z_]+):\?/g)].map(match => match[1]))
    .filter(name => !options.env[name])))];
}
