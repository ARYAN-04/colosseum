import ts from 'typescript';

export interface Violation {
  file: string;
  line: number;
  column: number;
  rule: string;
  message: string;
}

export interface LintOptions {
  /** Extra bare module specifiers the game may import. */
  allowedModules?: readonly string[];
}

/** Globals that make a simulation non-deterministic or DOM-bound. */
export const BANNED_GLOBALS: Readonly<Record<string, string>> = {
  document: 'game code must render through the provided canvas context',
  window: 'game code must not reach the browser window',
  navigator: 'browser environment access is not allowed',
  localStorage: 'persistent browser storage is not allowed',
  sessionStorage: 'persistent browser storage is not allowed',
  indexedDB: 'persistent browser storage is not allowed',
  fetch: 'network access is not allowed inside a game',
  XMLHttpRequest: 'network access is not allowed inside a game',
  WebSocket: 'network access is not allowed inside a game',
  RTCPeerConnection: 'networking is owned by the platform',
  requestAnimationFrame: 'the platform owns the frame loop',
  cancelAnimationFrame: 'the platform owns the frame loop',
  setTimeout: 'timers are non-deterministic; use simulation ticks',
  clearTimeout: 'timers are non-deterministic; use simulation ticks',
  setInterval: 'timers are non-deterministic; use simulation ticks',
  clearInterval: 'timers are non-deterministic; use simulation ticks',
  queueMicrotask: 'microtasks are non-deterministic; use simulation ticks',
  performance: 'wall-clock time is non-deterministic',
  Date: 'wall-clock time is non-deterministic',
  crypto: 'cryptographic randomness is non-deterministic; use TickContext.rng',
  Worker: 'workers are owned by the platform',
  SharedWorker: 'workers are owned by the platform',
  Audio: 'media APIs are not allowed',
  Image: 'game code must render through the provided canvas context',
  globalThis: 'global object access is not allowed',
  process: 'host process access is not allowed',
  Deno: 'host runtime access is not allowed',
  Bun: 'host runtime access is not allowed',
  require: 'use static ESM imports only',
  eval: 'eval defeats static analysis',
  Function: 'dynamic code generation is not allowed',
};

/** Math members whose results are not guaranteed identical across JS engines. */
export const BANNED_MATH = new Set([
  'random',
  'pow',
  'exp',
  'expm1',
  'log',
  'log1p',
  'log2',
  'log10',
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'atan2',
  'sinh',
  'cosh',
  'tanh',
  'asinh',
  'acosh',
  'atanh',
  'cbrt',
  'hypot',
]);

/** Math members that are bit-exact or integer operations. */
export const SAFE_MATH = new Set([
  'abs',
  'sign',
  'min',
  'max',
  'floor',
  'ceil',
  'round',
  'trunc',
  'sqrt',
  'fround',
  'clz32',
  'imul',
  'E',
  'PI',
  'LN2',
  'LN10',
  'LOG2E',
  'LOG10E',
  'SQRT1_2',
  'SQRT2',
]);

export const DEFAULT_ALLOWED_MODULES: readonly string[] = [
  '@colosseum/sandbox',
  '@dimforge/rapier2d-deterministic-compat',
];

const DEFAULT_OPTIONS: LintOptions = {
  allowedModules: DEFAULT_ALLOWED_MODULES,
};

const isRelative = (specifier: string): boolean =>
  specifier.startsWith('./') ||
  specifier.startsWith('../') ||
  specifier.startsWith('/');

const isTypeOnlyImport = (node: ts.ImportDeclaration): boolean => {
  const clause = node.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const bindings = clause.namedBindings;
  if (!bindings) return clause.name !== undefined && clause.isTypeOnly;
  if (ts.isNamespaceImport(bindings)) return false;
  if (bindings.elements.length === 0) return false;
  return bindings.elements.every((element) => element.isTypeOnly);
};

function violation(
  file: string,
  source: ts.SourceFile,
  node: ts.Node,
  rule: string,
  message: string,
): Violation {
  const { line, character } = source.getLineAndCharacterOfPosition(
    node.getStart(source),
  );
  return { file, line: line + 1, column: character + 1, rule, message };
}

function isPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return true;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
  if (
    (ts.isVariableDeclaration(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isEnumMember(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  return false;
}

/**
 * Lints one TypeScript source. Returns every determinism/DOM violation found.
 * The gate is intentionally strict; the escape hatch is a platform update,
 * not a per-game comment.
 */
export function lintSource(
  file: string,
  sourceText: string,
  options: LintOptions = DEFAULT_OPTIONS,
): Violation[] {
  const allowedModules = options.allowedModules ?? DEFAULT_ALLOWED_MODULES;
  const source = ts.createSourceFile(
    file,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const violations: Violation[] = [];
  const report = (node: ts.Node, rule: string, message: string): void => {
    violations.push(violation(file, source, node, rule, message));
  };

  const visit = (node: ts.Node): void => {
    if (ts.isTypeNode(node)) return;

    if (ts.isImportDeclaration(node)) {
      const specifier = node.moduleSpecifier;
      if (
        ts.isStringLiteral(specifier) &&
        !isTypeOnlyImport(node) &&
        !isRelative(specifier.text) &&
        !allowedModules.includes(specifier.text)
      ) {
        report(
          node,
          'import',
          `game modules may not import "${specifier.text}" at runtime`,
        );
      }
    }

    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      report(node, 'dynamic-import', 'dynamic import breaks static analysis');
    }

    if (ts.isAwaitExpression(node)) {
      report(node, 'async', 'game hooks must be synchronous');
    }

    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node)
    ) {
      if (node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)) {
        report(node, 'async', 'game hooks must be synchronous');
      }
    }

    if (ts.isIdentifier(node) && !isPropertyName(node)) {
      if (ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) {
        // handled by the Math check below; never a global reference
      } else {
        const banned = BANNED_GLOBALS[node.text];
        if (banned) report(node, 'browser-global', banned);

        if (node.text === 'Math') {
          const parent = node.parent;
          const isMathAccess =
            (ts.isPropertyAccessExpression(parent) && parent.expression === node) ||
            (ts.isElementAccessExpression(parent) && parent.expression === node);
          if (!isMathAccess) {
            report(
              node,
              'math-alias',
              'alias Math through a direct member call so the linter can verify it',
            );
          }
        }
      }
    }

    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Math'
    ) {
      const name = node.name.text;
      if (BANNED_MATH.has(name)) {
        report(
          node,
          'math',
          `Math.${name} is not bit-exact across engines; use integer math or vector algebra`,
        );
      } else if (!SAFE_MATH.has(name)) {
        report(node, 'math', `Math.${name} is not on the deterministic allowlist`);
      }
    }

    if (
      ts.isElementAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Math'
    ) {
      report(
        node,
        'math',
        'computed Math access bypasses the deterministic allowlist',
      );
    }

    ts.forEachChild(node, visit);
  };

  visit(source);
  return violations;
}

export function formatViolations(violations: readonly Violation[]): string {
  return violations
    .map(
      (v) => `${v.file}:${v.line}:${v.column}  ${v.rule}  ${v.message}`,
    )
    .join('\n');
}
