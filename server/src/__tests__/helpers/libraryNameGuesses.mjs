/* Classifarr - Copyright (C) 2024-2026 Classifarr Contributors - GPL-3.0 */
import { Linter } from 'eslint';

/**
 * Finds code that compares a library's name with words written in the code. It reads the syntax tree, follows
 * variables, and ignores names that are shown, sorted, checked for being empty, or compared with other data.
 * It does not follow a name through a function of another file.
 */
const LIBRARY = /^lib$|librar(?:y|ies)/i;
const WRAPPERS = new Set(['rows', 'row', 'data', 'value', 'item']);
const NAME_KEY = /librar(?:y|ies)_?(?:name|title|lower)/i;
const WORD = /[\p{L}\p{N}]{2,}/u;
const CONSTANT = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/;
const SAME_TEXT = new Set(['toLowerCase', 'toUpperCase', 'toLocaleLowerCase', 'toLocaleUpperCase', 'trim', 'normalize',
  'replace', 'replaceAll', 'split', 'slice', 'substring', 'toString', 'concat', 'filter', 'map', 'at']);
const CLEANERS = /^String$|normali[sz]e|lower|clean|token|fold|trim|compact|words/i;
const SEARCHES = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'search', 'match', 'matchAll', 'has']);
const LOOKUPS = new Set(['includes', 'has', 'indexOf', 'get', 'test', 'exec']);
const COLUMN = String.raw`(?:LOWER|TRIM|UPPER)?\(*\s*(?:\w+\.)?name\b\s*\)*(?:::text)?`;
const FIXED_SQL = String.raw`\s*(?:NOT\s+)?(?:I?LIKE|SIMILAR\s+TO|!?~\*?|=|<>|!=|IN)\s*\(?\s*E?'[^']*[\p{L}\p{N}]{2,}`;
const SQL_GUESSES = [
  new RegExp(String.raw`\b(?:l|lib|library|libraries)\.name\b\s*\)*(?:::text)?${FIXED_SQL}`, 'iu'),
  new RegExp(String.raw`\bFROM\s+libraries\s+WHERE\b[^;]*?\b${COLUMN}${FIXED_SQL}`, 'iu'),
];

const unwrap = node => (['ChainExpression', 'AwaitExpression', 'SpreadElement'].includes(node?.type)
  ? unwrap(node.expression ?? node.argument) : node);
const method = node => (node.callee?.type === 'MemberExpression' && !node.callee.computed ? node.callee.property.name : null);
const regexWords = source => WORD.test(source.replace(/\\[pPu]\{[^}]*\}|\\./g, ' ').replace(/\[[^\]]*\]/g, ' '));

function createReader(sourceCode) {
  const variableOf = node => {
    for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
      const variable = scope.set.get(node.name);
      if (variable) return variable;
    }
    return null;
  };
  // What a variable stands for: its first value, or one entry of the list that a callback or loop goes through.
  const originOf = (node, seen) => {
    const variable = variableOf(node);
    const definition = variable?.defs[0];
    if (!definition || seen.has(variable)) return null;
    seen.add(variable);
    const own = definition.name;
    if (definition.type === 'Variable') {
      const declaration = definition.node.parent;
      const loop = /^For(?:Of|In)Statement$/.test(declaration.parent.type) && declaration.parent.left === declaration;
      return { value: loop ? declaration.parent.right : definition.node.init, entry: loop, key: keyOf(own, definition.node.id) };
    }
    const call = definition.type === 'Parameter' && unwrap(definition.node.parent);
    if (call?.type !== 'CallExpression' || !call.arguments.includes(definition.node) || !method(call)) return null;
    return { value: call.callee.object, entry: true, key: keyOf(own, definition.node.params[0]) };
  };
  const keyOf = (identifier, pattern) => {
    if (pattern === identifier) return null;
    const property = pattern?.type === 'ObjectPattern' && pattern.properties.find(({ value }) =>
      value === identifier || value?.left === identifier);
    return property ? property.key?.name ?? property.key?.value : undefined;
  };

  const isLibrary = (node, seen = new Set()) => {
    const value = unwrap(node);
    if (value?.type === 'Identifier') {
      if (LIBRARY.test(value.name)) return true;
      const origin = originOf(value, seen);
      return Boolean(origin?.value) && origin.key === null && isLibrary(origin.value, seen);
    }
    if (value?.type === 'MemberExpression') {
      return (!value.computed && LIBRARY.test(value.property.name))
        || ((value.computed || WRAPPERS.has(value.property.name)) && isLibrary(value.object, seen));
    }
    return value?.type === 'CallExpression' && Boolean(method(value)) && isLibrary(value.callee.object, seen);
  };

  const isName = (node, seen = new Set()) => {
    const value = unwrap(node);
    switch (value?.type) {
      case 'Identifier': {
        if (NAME_KEY.test(value.name)) return true;
        const origin = originOf(value, seen);
        if (!origin?.value) return false;
        if (origin.key === null) return isName(origin.value, seen);
        return origin.key === 'name' ? isLibrary(origin.value) : NAME_KEY.test(origin.key ?? '');
      }
      case 'MemberExpression':
        if (value.computed) return isName(value.object, seen);
        return NAME_KEY.test(value.property.name) || (value.property.name === 'name' && isLibrary(value.object));
      case 'CallExpression':
        if (method(value)) {
          return (SAME_TEXT.has(method(value)) && isName(value.callee.object, seen))
            || (CLEANERS.test(method(value)) && !SAME_TEXT.has(method(value)) && value.arguments.some(item => isName(item, seen)));
        }
        return CLEANERS.test(value.callee.name ?? '') && value.arguments.some(item => isName(item, seen));
      case 'NewExpression': return value.callee.name === 'Set' && value.arguments.some(item => isName(item, seen));
      case 'ArrayExpression': return value.elements.some(item => item?.type === 'SpreadElement' && isName(item, seen));
      case 'LogicalExpression': return isName(value.left, seen) || isName(value.right, seen);
      case 'ConditionalExpression': return isName(value.consequent, seen) || isName(value.alternate, seen);
      case 'TemplateLiteral': return value.expressions.some(item => isName(item, seen));
      default: return false;
    }
  };

  const isFixed = (node, seen = new Set()) => {
    const value = unwrap(node);
    switch (value?.type) {
      case 'Literal': return value.regex ? regexWords(value.regex.pattern) : typeof value.value === 'string' && WORD.test(value.value);
      case 'TemplateLiteral': return value.quasis.some(({ value: { cooked } }) => WORD.test(cooked ?? ''))
        && !value.expressions.some(item => !isFixed(item, seen));
      case 'ArrayExpression': return value.elements.some(item => isFixed(item, seen));
      case 'ObjectExpression': return value.properties.some(item => WORD.test(item.key?.name ?? item.key?.value ?? '') || isFixed(item.value, seen));
      case 'NewExpression': return value.arguments.some(item => isFixed(item, seen));
      case 'CallExpression': return method(value) === 'freeze' ? isFixed(value.arguments[0], seen)
        : (SAME_TEXT.has(method(value)) || method(value) === 'keys' || method(value) === 'entries')
          && isFixed(value.callee.object.name === 'Object' ? value.arguments[0] : value.callee.object, seen);
      case 'LogicalExpression': return isFixed(value.left, seen) || isFixed(value.right, seen);
      case 'ConditionalExpression': return isFixed(value.consequent, seen) || isFixed(value.alternate, seen);
      case 'MemberExpression': {
        const table = value.object.type === 'Identifier' && !value.computed && originOf(value.object, new Set())?.value;
        const source = unwrap(table?.type === 'CallExpression' && method(table) === 'freeze' ? table.arguments[0] : table);
        return source?.type === 'ObjectExpression'
          ? isFixed(source.properties.find(({ key }) => (key?.name ?? key?.value) === value.property.name)?.value, seen)
          : isFixed(value.object, seen);
      }
      case 'Identifier': {
        const imported = variableOf(value)?.defs[0]?.type === 'ImportBinding';
        const origin = imported ? null : originOf(value, seen);
        return origin?.value ? isFixed(origin.value, seen) : imported && CONSTANT.test(value.name);
      }
      default: return false;
    }
  };
  return { isName, isFixed };
}

const rule = {
  create({ report, sourceCode }) {
    const { isName, isFixed } = createReader(sourceCode);
    const found = node => report({ node, message: '{{text}}', data: { text: sourceCode.getText(node).replace(/\s+/g, ' ') } });
    const sql = (node, text) => { if (SQL_GUESSES.some(guess => guess.test(text))) found(node); };
    return {
      CallExpression(node) {
        const [argument] = node.arguments;
        if (!argument || !method(node)) return;
        const { object } = node.callee;
        if ((SEARCHES.has(method(node)) && isFixed(argument) && isName(object))
          || (LOOKUPS.has(method(node)) && isName(argument) && isFixed(object))) found(node);
      },
      BinaryExpression(node) {
        if (!/^[!=]==?$/.test(node.operator)) return;
        if ((isFixed(node.right) && isName(node.left)) || (isFixed(node.left) && isName(node.right))) found(node);
      },
      MemberExpression(node) {
        if (node.computed && isName(node.property) && isFixed(node.object)) found(node);
      },
      SwitchStatement(node) {
        if (isName(node.discriminant) && node.cases.some(({ test }) => test && isFixed(test))) found(node.discriminant);
      },
      Literal(node) { if (typeof node.value === 'string') sql(node, node.value); },
      TemplateLiteral(node) { sql(node, node.quasis.map(({ value }) => value.cooked ?? '').join('$1')); },
    };
  },
};

const linter = new Linter();
const config = [{
  files: ['**/*.mjs'],
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  linterOptions: { noInlineConfig: true },
  plugins: { names: { rules: { guess: rule } } },
  rules: { 'names/guess': 'error' },
}];

/** @returns {string[]} the source text of every guess; a file that cannot be parsed throws. */
export function findLibraryNameGuesses(code) {
  const messages = linter.verify(code, config, { filename: 'source.mjs' });
  const failure = messages.find(({ fatal }) => fatal);
  if (failure) throw new Error(`Could not read the source: ${failure.message}`);
  return messages.filter(({ ruleId }) => ruleId === 'names/guess').map(({ message }) => message);
}
