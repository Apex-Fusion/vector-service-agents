// agents/policy-desk/test/dockerfile.test.ts
// The image is built from the repository root and cannot be built everywhere these tests run (a test machine can have no Docker daemon), so the Dockerfile is held here to what it has to say: that it
// copies what exists and all of what the service imports, that the install comes between the manifests and the sources, and that the final image is the workspace, node and tini, with no Python and no
// other package, a data volume that node owns, run as node, on the port of the code, and starts index.ts.
import { describe, test, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORT_DEFAULT, STATE_DIR_DEFAULT } from '../src/serve/settings.ts';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const service = 'agents/policy-desk';
const dockerfile = readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
const instructions = dockerfile.split('\n').filter((line) => line.trim() !== '' && !line.startsWith('#'));
const stages = instructions.reduce<string[][]>((all, line) => { if (/^FROM /.test(line)) all.push([line]); else all.at(-1)?.push(line); return all; }, []);
const [builder, final] = stages as [string[], string[]];
const copies = instructions.map((line, at) => ({ line, at })).filter(({ line }) => /^COPY /.test(line) && !/--from=/.test(line));
const sourcesOf = (copy: string): string[] => copy.replace(/^COPY (--chown=\S+ )?/, '').split(/\s+/).slice(0, -1).map((path) => path.replace(/^\.\//, ''));
const packageJson = (dir: string): { name: string; dependencies?: Record<string, string> } => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));

/** Every workspace package `dir` depends on, and those depend on, as directories. */
function workspaceClosure(dir: string): string[] {
  const byName = new Map<string, string>();
  for (const parent of ['packages', 'agents']) for (const name of readdirSync(join(root, parent))) if (existsSync(join(root, parent, name, 'package.json'))) byName.set(packageJson(`${parent}/${name}`).name, `${parent}/${name}`);
  const seen = new Set<string>();
  const visit = (at: string) => {
    if (seen.has(at)) return;
    seen.add(at);
    for (const [name, range] of Object.entries(packageJson(at).dependencies ?? {})) if (range.startsWith('workspace:')) visit(byName.get(name) ?? (() => { throw new Error(`no workspace package ${name}`); })());
  };
  visit(dir);
  return [...seen].sort();
}

describe('agents/policy-desk/Dockerfile', () => {
  test('two stages on node:22-bookworm-slim, and every path that it copies from the build context exists in the repository', () => {
    expect(stages.map((stage) => stage[0])).toStrictEqual(['FROM node:22-bookworm-slim AS builder', 'FROM node:22-bookworm-slim']);
    expect(copies).toHaveLength(16);
    for (const { line } of copies) for (const source of sourcesOf(line)) expect(existsSync(join(root, source)), `${source} (${line})`).toBe(true);
    expect(final.filter((line) => /^COPY /.test(line))).toStrictEqual(['COPY --from=builder --chown=node:node /repo /repo']);
  });

  test('the builder installs the service and every workspace package it depends on: the manifests, then the install from the lockfile, then the sources', () => {
    const closure = workspaceClosure(service);
    expect(closure).toStrictEqual([service, 'packages/buyer-core', 'packages/hire-kit', 'packages/id-kit', 'packages/service-kit', 'packages/usecase-kit', 'packages/vector-read']);
    const install = instructions.findIndex((line) => /^RUN pnpm install /.test(line));
    expect(instructions[install]).toBe("RUN pnpm install --frozen-lockfile --filter '@vsa/policy-desk...'");
    for (const dir of closure) {
      const manifest = copies.find(({ line }) => sourcesOf(line).includes(`${dir}/package.json`));
      const sources = copies.find(({ line }) => sourcesOf(line).includes(dir === service ? `${dir}/src` : dir));
      expect(manifest!.at, `${dir}/package.json comes before the install`).toBeLessThan(install);
      expect(sources!.at, `${dir} comes after the install`).toBeGreaterThan(install);
    }
    for (const file of ['pnpm-workspace.yaml', 'pnpm-lock.yaml', 'package.json', 'tsconfig.base.json']) expect(copies.some(({ line, at }) => sourcesOf(line).includes(file) && at < install), file).toBe(true);
    expect(builder).toContain('RUN corepack enable && corepack prepare pnpm@10.33.2 --activate');
  });

  test('the image holds no test file of the service and no setting of a deployment: only its manifest, its tsconfig.json and its src folder come from the build context', () => {
    const fromService = copies.flatMap(({ line }) => sourcesOf(line)).filter((source) => source === service || source.startsWith(`${service}/`));
    expect(fromService.sort()).toStrictEqual([`${service}/package.json`, `${service}/src`, `${service}/tsconfig.json`]);
    const brought = readdirSync(join(root, service, 'src'), { recursive: true }).map((file) => `src/${String(file)}`);
    expect(brought.filter((file) => /(^|\/)(test|tests|support)(\/|$)|\.test\./.test(file))).toStrictEqual([]);
    expect(instructions.filter((line) => /POLICY_DESK_|MOCK_|FAULT_MODE|PRIV_KEY/.test(line))).toStrictEqual([]);
  });

  test('the final image: tini from Debian and no other package, no Python, no model, a data volume that node owns, run as node', () => {
    const at = (line: string) => final.indexOf(line);
    expect(instructions.filter((line) => /apt-get|apk |pip3? /.test(line))).toStrictEqual(['RUN apt-get update && apt-get install -y --no-install-recommends tini && rm -rf /var/lib/apt/lists/*']);
    expect(instructions.join('\n')).not.toMatch(/python|venv|models?\//i);
    expect(final.filter((line) => /^VOLUME /.test(line))).toStrictEqual([`VOLUME ${STATE_DIR_DEFAULT}`]);
    expect(at('COPY --from=builder --chown=node:node /repo /repo')).toBeLessThan(at('RUN mkdir -p /data && chown node:node /data'));
    expect(at('RUN mkdir -p /data && chown node:node /data')).toBeLessThan(at('VOLUME /data'));
    expect(at('VOLUME /data')).toBeLessThan(at('USER node'));
  });

  test('the environment, the port and the health check are the ones of the code: 9111, and it starts index.ts with node and tsx under tini', () => {
    expect(PORT_DEFAULT).toBe(9111);
    expect(final).toContain('WORKDIR /repo');
    expect(final).toContain(`ENV NODE_ENV=production PORT=${PORT_DEFAULT} HOST=0.0.0.0`);
    expect(final).toContain(`EXPOSE ${PORT_DEFAULT}`);
    expect(final).toContain(`HEALTHCHECK --interval=20s --timeout=5s --retries=3 CMD ["node", "-e", "fetch('http://127.0.0.1:${PORT_DEFAULT}/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]`);
    expect(final).toContain('ENTRYPOINT ["/usr/bin/tini", "--"]');
    expect(final.at(-1)).toBe('CMD ["node", "--import", "tsx", "agents/policy-desk/src/index.ts"]');
    expect(existsSync(join(root, service, 'src/index.ts'))).toBe(true);
    const rootManifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { devDependencies?: Record<string, string> };
    expect(packageJson(service).dependencies?.tsx, 'the agent asks for the range of the root').toBe(rootManifest.devDependencies?.tsx);
  });
});
