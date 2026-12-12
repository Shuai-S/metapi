import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROUTES_ROOT = resolve('src/server/routes');

/**
 * 欠债 allowlist：这些模块级容器仍是路由文件自持的横切状态，后续切片应迁到服务层。
 * 新代码不允许再进这张表——缓存/去重状态请交给 src/server/services/**，并在服务内部管理 TTL。
 */
const MODULE_STATE_ALLOWLIST: Record<string, string> = {
  'src/server/routes/proxy/responsesWebsocket.ts::installedApps':
    '欠债：WebSocket 应用安装去重集合（WeakSet），最终归 proxy-core 的安装注册表；本切片只收敛模型目录缓存，暂留。',
};

const CONTAINER_CONSTRUCTORS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet']);

type ModuleStateViolation = {
  file: string;
  name: string;
  line: number;
  kind: 'container' | 'cacheName';
};

function listRouteSources(dir: string): string[] {
  const collected: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collected.push(...listRouteSources(full));
    } else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      collected.push(full);
    }
  }
  return collected.sort();
}

function declaresContainer(initializer: ts.Expression): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      CONTAINER_CONSTRUCTORS.has(node.expression.text)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(initializer);
  return found;
}

function scanModuleState(file: string): ModuleStateViolation[] {
  const sourceText = readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);
  const violations: ModuleStateViolation[] = [];
  const relativePath = relative(process.cwd(), file).split('\\').join('/');
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue;
      const name = declaration.name.text;
      const kind: ModuleStateViolation['kind'] | null = declaresContainer(declaration.initializer)
        ? 'container'
        : /(?:cache|memo)/i.test(name)
          ? 'cacheName'
          : null;
      if (kind === null) continue;
      violations.push({
        file: relativePath,
        name,
        line: sourceFile.getLineAndCharacterOfPosition(declaration.getStart(sourceFile)).line + 1,
        kind,
      });
    }
  }
  return violations;
}

describe('route module state ownership', () => {
  it('禁止 src/server/routes/** 声明模块级 Map/缓存常量（装配与 TTL 归 services）', () => {
    const violations = listRouteSources(ROUTES_ROOT)
      .flatMap(scanModuleState)
      .filter((violation) => !(`${violation.file}::${violation.name}` in MODULE_STATE_ALLOWLIST));
    const detail = violations
      .map((violation) => {
        const kindLabel = violation.kind === 'container' ? '模块级 Map/Set/WeakMap 容器' : '模块级缓存常量';
        return `  - ${violation.file}:${violation.line} ${kindLabel} "${violation.name}"`;
      })
      .join('\n');
    expect(
      violations,
      `路由是适配器，不得持有模块级缓存状态。把组装与 TTL 迁到 src/server/services/**（例如 connectedModelsMarketplaceService），路由只解析参数并返回：\n${detail}`,
    ).toEqual([]);
  });

  it('stats.ts 的模型广场展示缓存由 connectedModelsMarketplaceService 持有，两档 TTL 不被合并', () => {
    const statsSource = readFileSync(resolve('src/server/routes/api/stats.ts'), 'utf8');
    const routeIdentifiers = new Set(statsSource.match(/[A-Za-z_$][A-Za-z0-9_$]*/g) ?? []);
    const leftoverCacheIdentifiers = [
      'modelsMarketplaceCache',
      'readModelsMarketplaceCache',
      'writeModelsMarketplaceCache',
      'ModelsMarketplaceCacheEntry',
    ].filter((identifier) => routeIdentifiers.has(identifier));
    const leftoverTtlIdentifiers = [...routeIdentifiers].filter((identifier) =>
      /^MODELS_MARKETPLACE_[A-Z_]*TTL_MS$/.test(identifier),
    );
    expect([...leftoverCacheIdentifiers, ...leftoverTtlIdentifiers], 'stats.ts 不得再持有模型目录缓存符号，缓存与 TTL 归 connectedModelsMarketplaceService').toEqual([]);
    expect(statsSource).toContain('getConnectedModelsMarketplace(');
    expect(statsSource).toContain('invalidateConnectedModelsMarketplaceCache(');
    expect(statsSource).toContain('peekConnectedModelsMarketplaceCache(');

    const serviceSource = readFileSync(
      resolve('src/server/services/connectedModelsMarketplaceService.ts'),
      'utf8',
    );
    expect(serviceSource).toMatch(/CONNECTED_MODELS_CACHE_TTL_MS[\s\S]*?base:\s*15_000[\s\S]*?pricing:\s*90_000/);
  });
});
