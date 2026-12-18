import * as acorn from 'acorn';

/**
 * Acorn subclass that relaxes duplicate-identifier errors ONLY at the top-level Program scope
 * (`scopeStack.length === 1`, treating top-level bindings as redeclarable `BIND_VAR = 1`)
 * so compound cells containing two top-level `const t = ...` statements also rewrite cleanly,
 * while inner `{ ... }` blocks and function scopes keep strict ECMAScript duplicate checks.
 */
const ForgivingReplParser = class extends (acorn.Parser as unknown as {
  new (options: acorn.Options, input: string, startPos?: number): acorn.Parser & {
    scopeStack: unknown[];
    declareName(name: string, bindingType: number, pos: number): void;
  };
  parse(input: string, options: acorn.Options): acorn.Program;
}) {
  override declareName(name: string, bindingType: number, pos: number): void {
    if (this.scopeStack.length === 1) {
      super.declareName(name, 1, pos);
      return;
    }
    super.declareName(name, bindingType, pos);
  }
};

interface EstreeNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

function collectPatternNames(pattern: EstreeNode | null | undefined, out: string[]): void {
  if (!pattern || typeof pattern !== 'object') return;
  switch (pattern.type) {
    case 'Identifier':
      if (typeof pattern.name === 'string') out.push(pattern.name);
      return;
    case 'ObjectPattern': {
      const props = (pattern.properties as EstreeNode[] | undefined) ?? [];
      for (const prop of props) {
        if (prop.type === 'Property') {
          collectPatternNames(prop.value as EstreeNode, out);
        } else if (prop.type === 'RestElement') {
          collectPatternNames(prop.argument as EstreeNode, out);
        }
      }
      return;
    }
    case 'ArrayPattern': {
      const elems = (pattern.elements as Array<EstreeNode | null> | undefined) ?? [];
      for (const elem of elems) {
        if (elem) collectPatternNames(elem, out);
      }
      return;
    }
    case 'RestElement':
      collectPatternNames(pattern.argument as EstreeNode, out);
      return;
    case 'AssignmentPattern':
      collectPatternNames(pattern.left as EstreeNode, out);
      return;
    default:
      return;
  }
}

export interface TransformReplCellOptions {
  /** Mutable active-tab handle on `realm` (default `'page'`) that must never be lexically shadowed. */
  mutablePageGlobal?: string | undefined;
  /** Read-only REPL builtin globals (`tabs`, `browser`, `files`, `cryptpad`, `search`, ...) protected from TDZ & overwrite. */
  protectedGlobals: ReadonlySet<string>;
}

/**
 * Chrome DevTools Console-style AST preprocessor for multi-turn V8 `Runtime.evaluate` cells:
 * 1. Rewrites ONLY top-level (`Program.body`) `const` / `let` user bindings to global `var` so
 *    repeated declarations across cells (or within compound cells) never throw
 *    `SyntaxError: Identifier '...' has already been declared` or `Assignment to constant variable`,
 *    and mid-`await` exceptions never trap variables in permanent V8 Temporal Dead Zone (TDZ).
 * 2. Normalizes top-level `const/let page = expr` into `page = (expr)` so `Reflect.set(realm, 'page', ...)`
 *    active-tab synchronization stays live across turns.
 * 3. Isolates top-level shadowing of read-only REPL builtins (`const tabs = await tabs.list()`) inside a
 *    synthetic block after evaluating the RHS against the real global builtin, preventing both TDZ poisoning
 *    and global builtin overwrite while hoisting normal `var` bindings in the rest of the cell to `realm`.
 * 4. Leaves all inner `{ ... }` blocks, `for`/`while`/`if`/`try` scopes, and function closures 100% untouched.
 *    Falls back to returning `code` unmodified on any parse error so V8 reports native syntax diagnostics.
 */
export function transformReplCellCode(code: string, options: TransformReplCellOptions): string {
  if (!code || !/\b(?:const|let|class)\b/.test(code)) {
    return code;
  }

  let ast: EstreeNode & { body?: EstreeNode[] };
  try {
    ast = ForgivingReplParser.parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowAwaitOutsideFunction: true,
    }) as unknown as EstreeNode & { body?: EstreeNode[] };
  } catch {
    return code;
  }

  const body = ast.body;
  if (!Array.isArray(body) || body.length === 0) {
    return code;
  }

  const pageName = options.mutablePageGlobal ?? 'page';
  const protectedGlobals = options.protectedGlobals;

  let changed = false;
  let openBlocks = 0;
  let tmpCounter = 0;
  let cursor = 0;
  const chunks: string[] = [];

  for (const stmt of body) {
    // Preserve leading whitespace / comments between top-level statements verbatim.
    if (stmt.start > cursor) {
      chunks.push(code.slice(cursor, stmt.start));
    }

    if (stmt.type === 'VariableDeclaration' && (stmt.kind === 'const' || stmt.kind === 'let')) {
      const kind = stmt.kind as 'const' | 'let';
      const declarations = (stmt.declarations as EstreeNode[]) ?? [];
      const perDeclNames = declarations.map((decl) => {
        const names: string[] = [];
        collectPatternNames(decl.id as EstreeNode, names);
        return names;
      });

      const touchesPage = perDeclNames.some((names) => names.includes(pageName));
      const touchesProtected = perDeclNames.some((names) =>
        names.some((n) => n !== pageName && protectedGlobals.has(n)),
      );
      const hasUninitLet =
        kind === 'let' && declarations.some((decl) => decl.init === null || decl.init === undefined);

      if (!touchesPage && !touchesProtected && !hasUninitLet) {
        // Fast path: replace only the leading `const` / `let` keyword with `var`.
        chunks.push('var' + code.slice(stmt.start + kind.length, stmt.end));
        changed = true;
      } else {
        const pieces: string[] = [];
        for (let i = 0; i < declarations.length; i++) {
          const decl = declarations[i]!;
          const names = perDeclNames[i]!;
          const idNode = decl.id as EstreeNode;
          const initNode = (decl.init as EstreeNode | null | undefined) ?? null;
          const idSrc = code.slice(idNode.start, idNode.end);
          const initSrc = initNode ? code.slice(initNode.start, initNode.end) : undefined;

          const declTouchesProtected = names.some(
            (n) => n !== pageName && protectedGlobals.has(n),
          );
          const declTouchesPage = names.includes(pageName);

          if (declTouchesProtected) {
            const tmpVar = `__lex_p${tmpCounter++}`;
            pieces.push(`var ${tmpVar} = ${initSrc !== undefined ? `(${initSrc})` : 'undefined'};`);
            pieces.push(`{\nlet ${idSrc} = ${tmpVar};`);
            openBlocks += 1;
          } else if (declTouchesPage) {
            if (idNode.type === 'Identifier') {
              if (initSrc !== undefined) {
                pieces.push(`${pageName} = (${initSrc}); void 0;`);
              } else {
                pieces.push('void 0;');
              }
            } else {
              // Object/Array destructuring that includes `page` alongside other names:
              // declare any sibling names with `var` first, then destructure-assign.
              const otherNames = names.filter((n) => n !== pageName && !protectedGlobals.has(n));
              if (otherNames.length > 0) {
                pieces.push(`var ${otherNames.join(', ')};`);
              }
              pieces.push(
                `(${idSrc} = ${initSrc !== undefined ? `(${initSrc})` : 'undefined'}); void 0;`,
              );
            }
          } else {
            pieces.push(
              `var ${initSrc !== undefined ? code.slice(decl.start, decl.end) : `${idSrc} = undefined`};`,
            );
          }
        }
        chunks.push(pieces.join(' '));
        changed = true;
      }
    } else if (
      stmt.type === 'ClassDeclaration' &&
      stmt.id &&
      typeof (stmt.id as EstreeNode).name === 'string' &&
      (stmt.id as EstreeNode).name !== pageName &&
      !protectedGlobals.has((stmt.id as EstreeNode).name as string)
    ) {
      const clsName = (stmt.id as EstreeNode).name as string;
      chunks.push(`var ${clsName} = ${code.slice(stmt.start, stmt.end)};`);
      changed = true;
    } else if (
      openBlocks > 0 &&
      stmt.type === 'FunctionDeclaration' &&
      stmt.id &&
      typeof (stmt.id as EstreeNode).name === 'string' &&
      (stmt.id as EstreeNode).name !== pageName &&
      !protectedGlobals.has((stmt.id as EstreeNode).name as string)
    ) {
      const fnName = (stmt.id as EstreeNode).name as string;
      chunks.push(`${code.slice(stmt.start, stmt.end)}\nglobalThis.${fnName} = ${fnName};`);
      changed = true;
    } else {
      chunks.push(code.slice(stmt.start, stmt.end));
    }

    cursor = stmt.end;
  }

  if (cursor < code.length) {
    chunks.push(code.slice(cursor));
  }
  if (openBlocks > 0) {
    chunks.push('\n' + '}'.repeat(openBlocks));
    changed = true;
  }

  return changed ? chunks.join('') : code;
}
