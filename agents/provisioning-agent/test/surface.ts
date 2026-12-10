// agents/provisioning-agent/test/surface.ts: what the surface test of each work folder shares. A work folder exports a fixed list of names, has a fixed list of files, imports a fixed list of modules and
// no file of another folder of the agent, and reads no file, no environment variable and no time of day of its own.
import { readdirSync, readFileSync } from 'node:fs';
import { expect } from 'vitest';

export interface Import {
  /** True for `import type` and `export type`. */
  readonly typeOnly: boolean;
  readonly module: string;
}

/** The imports and the re-exports of a source: whether each is type-only, and the module that it names. */
export const importsOf = (text: string): Import[] => [...text.matchAll(/^(?:import|export)( type)?\b[^;]*?\bfrom '([^']+)';/gm)].map((match) => ({ typeOnly: match[1] !== undefined, module: match[2]! }));

/** What a work folder may not hold: a read of a file, of the environment or of the time of day, a network call of its own, and a timer that is not the clock port. */
export const FORBIDDEN = [/node:fs/, /node:child_process/, /process\.env/, /\breadFile/, /\bfetch\(/, /\bXMLHttpRequest\b/, /\bDate\b/, /\bsetTimeout\b/, /\bsetInterval\b/, /\bMath\.random\b/, /\bPromise\.all\b/];

export interface Folder {
  readonly files: readonly string[];
  readonly textOf: (name: string) => string;
}

/** The sources of the folder `src/<name>/`. */
export function folderOf(name: string): Folder {
  const at = new URL(`../src/${name}/`, import.meta.url);
  return { files: readdirSync(at).filter((file) => file.endsWith('.ts')).sort(), textOf: (file) => readFileSync(new URL(file, at), 'utf8') };
}

/** Each source imports only the modules of `allowed` and its own files, takes each module of `typeOnly` as a type only, and matches no pattern of `FORBIDDEN`. */
export function expectContained(folder: Folder, allowed: readonly string[], typeOnly: readonly string[] = []): void {
  const own = folder.files.map((file) => `./${file}`);
  for (const name of folder.files) {
    const text = folder.textOf(name);
    for (const { typeOnly: asType, module } of importsOf(text)) {
      expect(module.startsWith('..'), `${name} imports a file of another folder: ${module}`).toBe(false);
      expect([...allowed, ...typeOnly, ...own].includes(module), `${name} imports ${module}`).toBe(true);
      if (typeOnly.includes(module)) expect(asType, `${name} imports ${module} as a value`).toBe(true);
    }
    for (const pattern of FORBIDDEN) expect(text, `${name} matches ${pattern}`).not.toMatch(pattern);
  }
  expect(importsOf(folder.textOf('index.ts')).length).toBeGreaterThan(0);
}
