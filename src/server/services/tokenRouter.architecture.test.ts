import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const services = fileURLToPath(new URL('.', import.meta.url));
const edges = new Map<string, string[]>();

function eagerDependencies(file: string): string[] {
  const cached = edges.get(file);
  if (cached) return cached;
  const ast = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);
  const files: string[] = [];
  for (const node of ast.statements) {
    if (!ts.isImportDeclaration(node) && !ts.isExportDeclaration(node)) continue;
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      if (clause?.isTypeOnly || (!clause?.name && bindings && ts.isNamedImports(bindings)
        && bindings.elements.length && bindings.elements.every((item) => item.isTypeOnly))) continue;
    } else if (node.isTypeOnly || (node.exportClause && ts.isNamedExports(node.exportClause)
      && node.exportClause.elements.length && node.exportClause.elements.every((item) => item.isTypeOnly))) continue;
    if (!node.moduleSpecifier || !ts.isStringLiteral(node.moduleSpecifier)) continue;
    const name = node.moduleSpecifier.text;
    if (!name.startsWith('.') && !name.startsWith('@services/')) continue;
    const path = name.startsWith('@services/') ? resolve(services, name.slice('@services/'.length)) : resolve(dirname(file), name);
    const dependency = path.replace(/\.js$/, '.ts');
    if (existsSync(dependency)) files.push(dependency);
  }
  edges.set(file, files);
  return files;
}

function dependenciesOf(name: string) {
  const files = new Set(eagerDependencies(resolve(services, `${name}.ts`)));
  for (const file of files) {
    for (const dependency of eagerDependencies(file)) files.add(dependency);
  }
  return [...files].map((file) => relative(services, file).replaceAll('\\', '/').replace(/\.ts$/, ''));
}

it('keeps routing, model discovery and OAuth workflows out of eager import cycles', () => {
  const servicesUnderTest = [
    'accountIdentityService', 'siteConfigurationService', 'tokenRouter', 'oauth/routeUnitService',
    'routeRefreshWorkflow', 'modelService', 'patternRouteChannelSyncService', 'oauth/service',
    'runtimeModelProbe', 'oauth/refreshSingleflight', 'oauth/localCallbackServer',
    'siteConfigurationCache', 'tokenRouterCache', 'tokenRouterModelAlias', 'accountIdentityError',
    'oauth/localCallbackState', 'oauth/routeUnitQueries', 'oauth/providerHeaders',
  ];
  expect(servicesUnderTest.filter((name) => dependenciesOf(name).includes(name))).toEqual([]);
});

it('does not load workflow owners to invalidate caches, read route units or probe models', () => {
  expect(dependenciesOf('accountIdentityService')).not.toContain('siteConfigurationService');
  expect(dependenciesOf('oauth/service')).not.toContain('oauth/localCallbackServer');
  for (const name of ['siteConfigurationService', 'oauth/routeUnitService', 'patternRouteChannelSyncService', 'modelService']) {
    expect(dependenciesOf(name), name).not.toContain('tokenRouter');
  }
  for (const name of ['tokenRouter', 'modelService']) {
    const dependencies = dependenciesOf(name);
    expect(dependencies, name).not.toContain('oauth/routeUnitService');
    expect(dependencies, name).not.toContain('routeRefreshWorkflow');
    expect(dependencies, name).not.toContain('oauth/service');
  }
});
