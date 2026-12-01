#!/usr/bin/env bun
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { formatViolations, lintSource, type Violation } from './index';

function collect(path: string, out: string[]): void {
  const stat = statSync(path);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(path)) {
      if (entry === 'node_modules' || entry === 'dist' || entry.startsWith('.')) {
        continue;
      }
      collect(join(path, entry), out);
    }
    return;
  }
  if (path.endsWith('.ts') || path.endsWith('.tsx')) out.push(path);
}

function main(argv: readonly string[]): number {
  const targets = argv.filter((arg) => !arg.startsWith('-'));
  if (targets.length === 0) {
    console.error('usage: lint-game <file-or-dir>...');
    return 2;
  }

  const files: string[] = [];
  for (const target of targets) collect(resolve(target), files);
  if (files.length === 0) {
    console.error('no TypeScript files found');
    return 2;
  }

  const violations: Violation[] = [];
  for (const file of files.sort()) {
    violations.push(...lintSource(file, readFileSync(file, 'utf8')));
  }

  if (violations.length > 0) {
    console.error(formatViolations(violations));
    console.error(
      `\n${violations.length} violation(s) across ${files.length} file(s)`,
    );
    return 1;
  }

  console.log(`determinism lint clean: ${files.length} file(s)`);
  return 0;
}

process.exit(main(process.argv.slice(2)));
