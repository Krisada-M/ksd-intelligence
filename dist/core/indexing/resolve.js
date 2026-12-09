import { isAbsolute, posix, relative, sep } from 'node:path';
import { MODULE_NAME, enclosingKey, fileDeclarations, } from './declarations.js';
import { KeyAccess } from './keys.js';
import { surfaceOf } from './surface.js';
const TEST_FILE = /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
export function isTestFile(path) {
    return TEST_FILE.test(path);
}
/** Scripts (no module symbol), ambient modules and global augmentations affect every file. */
export function isGlobalFile(ts, checker, sf) {
    if (checker.getSymbolAtLocation(sf) === undefined)
        return true;
    return sf.statements.some((statement) => ts.isModuleDeclaration(statement) &&
        (!ts.isIdentifier(statement.name) ||
            (statement.flags & ts.NodeFlags.GlobalAugmentation) !== 0));
}
/** Resolves the files of one program (phase 3). Caches per-file facts it touches. */
export class Resolver {
    ts;
    program;
    scope;
    declarationCache = new Map();
    fileCache = new Map();
    checkerInstance;
    keyAccessInstance;
    sharedMembersInstance;
    declarationKinds;
    constructor(ts, program, scope) {
        this.ts = ts;
        this.program = program;
        this.scope = scope;
        const k = ts.SyntaxKind;
        // Nodes whose `name` is a name being declared, not a use.
        this.declarationKinds = new Set([
            k.VariableDeclaration,
            k.FunctionDeclaration,
            k.FunctionExpression,
            k.ClassDeclaration,
            k.ClassExpression,
            k.InterfaceDeclaration,
            k.TypeAliasDeclaration,
            k.EnumDeclaration,
            k.EnumMember,
            k.ModuleDeclaration,
            k.Parameter,
            k.PropertyDeclaration,
            k.PropertySignature,
            k.MethodDeclaration,
            k.MethodSignature,
            k.GetAccessor,
            k.SetAccessor,
            k.PropertyAssignment,
            k.BindingElement,
            k.TypeParameter,
            k.ImportEqualsDeclaration,
            k.NamespaceExportDeclaration,
            k.ImportSpecifier,
            k.ImportClause,
            k.NamespaceImport,
            k.NamespaceExport,
            k.ExportSpecifier,
            k.JsxAttribute,
        ]);
    }
    // Created on first use: the declaration pass needs syntax only, and a checker is the bulk of a
    // program's memory.
    get checker() {
        this.checkerInstance ??= this.program.getTypeChecker();
        return this.checkerInstance;
    }
    get keys() {
        this.keyAccessInstance ??= new KeyAccess(this.ts, this.checker, {
            indexedTargets: (property) => {
                const keys = new Set();
                for (const node of this.targetNodes(property)) {
                    const target = this.targetOfDeclaration(node);
                    if (typeof target === 'object')
                        keys.add(target.key);
                }
                return [...keys];
            },
            ownerKey: (declaration) => {
                // Anonymous types have no key of their own (D51); scope the gap to their indexed parent.
                // This also covers `keyof typeof obj`, whose literal belongs to its variable declaration.
                let node = declaration;
                while (node !== undefined) {
                    const target = this.targetOfDeclaration(node);
                    if (typeof target === 'object')
                        return target.key;
                    if (target === 'outside' || target === 'external')
                        return null;
                    node = node.parent;
                }
                return null;
            },
        });
        return this.keyAccessInstance;
    }
    repoPath(fileName) {
        const rel = relative(this.scope.root, fileName);
        const posixRel = sep === '/' ? rel : rel.split(sep).join('/');
        if (posixRel.startsWith('..') || isAbsolute(posixRel))
            return null;
        if (posixRel.startsWith('node_modules/') || posixRel.includes('/node_modules/'))
            return null;
        return posixRel;
    }
    infoOf(sf) {
        let info = this.fileCache.get(sf);
        if (info === undefined) {
            const path = this.repoPath(sf.fileName);
            info = {
                path,
                inScope: path !== null && this.scope.indexable.has(path),
                library: path === null || this.program.isSourceFileDefaultLibrary(sf),
            };
            this.fileCache.set(sf, info);
        }
        return info;
    }
    declarationsOf(sf) {
        let found = this.declarationCache.get(sf);
        if (found === undefined) {
            found = fileDeclarations(this.ts, sf, this.repoPath(sf.fileName) ?? sf.fileName);
            this.declarationCache.set(sf, found);
        }
        return found;
    }
    targetOfDeclaration(node) {
        const sf = node.getSourceFile();
        const info = this.infoOf(sf);
        if (info.library)
            return 'external';
        if (!info.inScope || info.path === null)
            return 'outside';
        const key = this.declarationsOf(sf).keyOf.get(node);
        return key === undefined ? 'local' : { key, file: info.path };
    }
    resolveAliases(symbol) {
        return symbol.flags & this.ts.SymbolFlags.Alias
            ? this.checker.getAliasedSymbol(symbol)
            : symbol;
    }
    /** Declarations of a symbol: root symbols of union/mapped properties, aliases followed. */
    targetNodes(symbol) {
        const resolved = this.resolveAliases(symbol);
        const roots = resolved.flags & this.ts.SymbolFlags.Transient
            ? this.checker.getRootSymbols(resolved)
            : [resolved];
        // One use of a declaration is one target, however many instantiations reach it.
        const nodes = new Set();
        for (const root of roots) {
            const first = this.resolveAliases(root).declarations?.[0];
            if (first !== undefined)
                nodes.add(first);
        }
        return [...nodes];
    }
    /** Roots of a symbol with no declaration: a `Record` or other mapped key, not a written member. */
    declarationlessRoots(symbol) {
        return this.checker
            .getRootSymbols(this.resolveAliases(symbol))
            .filter((root) => (root.declarations ?? []).length === 0);
    }
    /** Declaration-less roots of the contextual property an object-literal member implements. */
    contextualRoots(node) {
        const ts = this.ts;
        if (!(ts.isPropertyAssignment(node) ||
            ts.isShorthandPropertyAssignment(node) ||
            ts.isMethodDeclaration(node) ||
            ts.isGetAccessorDeclaration(node) ||
            ts.isSetAccessorDeclaration(node)) ||
            !ts.isObjectLiteralExpression(node.parent)) {
            return [];
        }
        const name = node.name;
        if (!ts.isIdentifier(name) && !ts.isStringLiteralLike(name) && !ts.isNumericLiteral(name)) {
            return [];
        }
        const type = this.checker.getContextualType(node.parent);
        if (type === undefined)
            return [];
        const roots = [];
        for (const part of type.isUnion() ? type.types : [type]) {
            const property = this.checker.getPropertyOfType(this.checker.getApparentType(part), name.text);
            if (property !== undefined)
                roots.push(...this.declarationlessRoots(property));
        }
        return roots;
    }
    /**
     * Indexed literal members by the declaration-less root of their contextual property. TypeScript
     * relates every use of a symbol built from such a root (`Readonly<T & Partial<Shape>>` over
     * `Record` keys) to each member that root types, so the index records those uses as edges too.
     */
    sharedTargets(symbol) {
        const roots = this.declarationlessRoots(symbol);
        if (roots.length === 0)
            return [];
        if (this.sharedMembersInstance === undefined) {
            const members = new Map();
            for (const sf of this.program.getSourceFiles()) {
                if (!this.infoOf(sf).inScope)
                    continue;
                for (const [node, key] of this.declarationsOf(sf).keyOf) {
                    for (const root of this.contextualRoots(node))
                        members.set(root, [...(members.get(root) ?? []), key]);
                }
            }
            this.sharedMembersInstance = members;
        }
        const members = this.sharedMembersInstance;
        return [...new Set(roots.flatMap((root) => members.get(root) ?? []))];
    }
    /** Names of this file's literal members typed by a declaration-less root (see sharedTargets). */
    sharedMemberNames(sf) {
        const declarations = this.declarationsOf(sf);
        const keys = new Set();
        for (const [node, key] of declarations.keyOf) {
            if (this.contextualRoots(node).length > 0)
                keys.add(key);
        }
        return declarations.declarations.filter((d) => keys.has(d.key)).map((d) => d.simple);
    }
    moduleTarget(spec, sf) {
        const ts = this.ts;
        const declaration = this.checker.getSymbolAtLocation(spec)?.declarations?.[0];
        let fileName;
        if (declaration !== undefined && ts.isSourceFile(declaration))
            fileName = declaration.fileName;
        else if (declaration !== undefined)
            return { kind: 'external' }; // `declare module "x"`
        else {
            const resolved = ts.resolveModuleName(spec.text, sf.fileName, this.program.getCompilerOptions(), ts.sys, undefined, undefined, this.program.getModeForUsageLocation(sf, spec));
            fileName = resolved.resolvedModule?.resolvedFileName;
        }
        if (fileName === undefined) {
            return { kind: this.isInRepoSpecifier(spec.text) ? 'unresolved' : 'bare' };
        }
        const path = this.repoPath(fileName);
        if (path === null)
            return { kind: 'external' };
        return this.scope.indexable.has(path) ? { kind: 'file', path } : { kind: 'outside' };
    }
    /** Relative, `paths` alias or workspace package specifiers point into the repository. */
    isInRepoSpecifier(text) {
        if (text.startsWith('.') || text.startsWith('/'))
            return true;
        for (const pattern of Object.keys(this.program.getCompilerOptions().paths ?? {})) {
            const star = pattern.indexOf('*');
            if (star === -1 ? text === pattern : text.startsWith(pattern.slice(0, star)))
                return true;
        }
        for (const name of this.scope.workspacePackages) {
            if (text === name || text.startsWith(`${name}/`))
                return true;
        }
        return false;
    }
    resolveFile(sf) {
        const ts = this.ts;
        const checker = this.checker;
        const file = this.repoPath(sf.fileName) ?? sf.fileName;
        const declarations = this.declarationsOf(sf);
        const edges = new Map();
        const unresolved = new Map();
        const gaps = new Map();
        const externalImports = new Map();
        const counts = {
            indexed: 0,
            local: 0,
            external: 0,
            externalUnresolved: 0,
            unresolvedOther: 0,
            outsideScope: 0,
        };
        const test = isTestFile(file);
        const line = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
        const addEdge = (source, target, kind, at) => {
            const id = `${source}\u0000${target}\u0000${kind}`;
            const existing = edges.get(id);
            if (existing === undefined) {
                edges.set(id, { source, target, kind, strength: 'compiler', lines: [at] });
            }
            else if (!existing.lines.includes(at)) {
                existing.lines.push(at);
            }
        };
        const addUnresolved = (record) => {
            unresolved.set(`${record.line}\u0000${record.name}\u0000${record.reason}`, record);
        };
        const addGap = (record) => {
            gaps.set(`${record.line}\u0000${record.code}\u0000${record.detail}`, record);
        };
        const markers = new Map();
        const addMarker = (kind, at) => {
            const record = { file, line: line(at), kind };
            markers.set(`${record.line}\u0000${kind}`, record);
        };
        const edgeTo = (source, node, kind, at) => {
            const target = this.targetOfDeclaration(node);
            if (target === 'external')
                counts.external++;
            else if (target === 'outside')
                counts.outsideScope++;
            else if (target === 'local')
                counts.local++;
            else {
                counts.indexed++;
                addEdge(source, target.key, kind, at);
            }
            return target;
        };
        /** File-level IMPORTS (and TESTS) edge, or a record of why there is none. */
        const fileImport = (spec, at) => {
            const target = this.moduleTarget(spec, sf);
            if (target.kind === 'file') {
                const moduleKey = `${target.path}#${MODULE_NAME}`;
                counts.indexed++;
                addEdge(declarations.moduleKey, moduleKey, 'IMPORTS', line(at));
                if (test)
                    addEdge(declarations.moduleKey, moduleKey, 'TESTS', line(at));
                return target.path;
            }
            if (target.kind === 'unresolved') {
                addUnresolved({
                    file,
                    line: line(at),
                    name: spec.text,
                    reason: 'unresolved-import',
                    source: enclosingKey(at, declarations),
                });
                return null;
            }
            if (target.kind === 'outside')
                counts.outsideScope++;
            else if (target.kind === 'external')
                counts.external++;
            else
                counts.externalUnresolved++;
            if (target.kind !== 'outside' && !spec.text.startsWith('.')) {
                externalImports.set(`${spec.text}\u0000${line(at)}`, {
                    file,
                    specifier: spec.text,
                    line: line(at),
                });
            }
            return null;
        };
        const staticImport = (spec, at) => {
            const targetKind = this.moduleTarget(spec, sf).kind;
            const trackBindings = targetKind === 'file' || targetKind === 'unresolved';
            const target = fileImport(spec, at);
            if (target !== null)
                addMarker(`static-import:${target}`, at);
            return { path: target, trackBindings };
        };
        const brokenImports = new Map();
        /** An import or re-export binding is unresolved when the module or export fails to resolve. */
        const binding = (name, names, at) => {
            const symbol = checker.getSymbolAtLocation(name);
            if (symbol === undefined)
                return;
            if ((this.resolveAliases(symbol).declarations ?? []).length > 0)
                return;
            const filtered = [...new Set(names.filter((entry) => entry !== 'default' && entry !== ''))];
            if (filtered.length === 0)
                return;
            brokenImports.set(symbol, filtered);
            for (const imported of filtered) {
                addUnresolved({
                    file,
                    line: line(at),
                    name: imported,
                    reason: 'unresolved-import',
                    source: declarations.moduleKey,
                });
            }
        };
        const kindOfUse = (id, targetIsClass) => {
            let expr = id;
            const parent = id.parent;
            if ((ts.isPropertyAccessExpression(parent) && parent.name === id) ||
                (ts.isQualifiedName(parent) && parent.right === id) ||
                (ts.isElementAccessExpression(parent) && parent.argumentExpression === id)) {
                expr = parent;
            }
            while (ts.isParenthesizedExpression(expr.parent) ||
                ts.isNonNullExpression(expr.parent) ||
                ts.isAsExpression(expr.parent) ||
                ts.isSatisfiesExpression(expr.parent)) {
                expr = expr.parent;
            }
            const user = expr.parent;
            if (ts.isNewExpression(user) && user.expression === expr) {
                return targetIsClass ? 'CONSTRUCTS' : 'CALLS';
            }
            if (ts.isCallExpression(user) && user.expression === expr)
                return 'CALLS';
            if (ts.isTaggedTemplateExpression(user) && user.tag === expr)
                return 'CALLS';
            if (ts.isDecorator(user) && user.expression === expr)
                return 'CALLS';
            return 'REFERENCES';
        };
        const isAbstractOrInterfaceMember = (node) => ((ts.isMethodSignature(node) || ts.isPropertySignature(node)) &&
            ts.isInterfaceDeclaration(node.parent)) ||
            ((ts.isMethodDeclaration(node) || ts.isPropertyDeclaration(node)) &&
                (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Abstract) !== 0);
        /** Names being declared, labels and syntax are not uses. */
        const isNotUse = (id) => {
            const parent = id.parent;
            if (ts.isShorthandPropertyAssignment(parent))
                return false;
            if (ts.isMetaProperty(parent) || ts.isLabeledStatement(parent))
                return true;
            if (ts.isBreakOrContinueStatement(parent) || ts.isTypePredicateNode(parent))
                return true;
            if (ts.isNamedTupleMember(parent) || ts.isJSDocParameterTag(parent))
                return true;
            // `exports.x = …`, `module.exports.x = …`: the CommonJS declaration's own name
            if (ts.isPropertyAccessExpression(parent) && parent.name === id) {
                return declarations.keyOf.has(parent);
            }
            return (this.declarationKinds.has(parent.kind) &&
                'name' in parent &&
                parent.name === id);
        };
        // `shared`: also the literal members a declaration-less root relates (off where the use is
        // itself a literal member's name, which implements the root rather than reading it).
        const use = (id, symbol, shared = true) => {
            const at = line(id);
            if ((this.resolveAliases(symbol).declarations ?? []).length === 0) {
                const names = brokenImports.get(symbol);
                if (names === undefined)
                    return;
                const source = enclosingKey(id, declarations);
                if (ts.isPropertyAccessExpression(id.parent) && id.parent.expression === id) {
                    const prop = id.parent.name;
                    const propReason = kindOfUse(prop, false) === 'CALLS' ? 'unresolved-name-match' : 'unresolved-import';
                    addUnresolved({ file, line: line(prop), name: prop.text, reason: propReason, source });
                    return;
                }
                const reason = kindOfUse(id, false) === 'CALLS' ? 'unresolved-name-match' : 'unresolved-import';
                for (const imported of names) {
                    addUnresolved({ file, line: at, name: imported, reason, source });
                }
                return;
            }
            const source = enclosingKey(id, declarations);
            const isClass = (this.resolveAliases(symbol).flags & ts.SymbolFlags.Class) !== 0;
            const kind = kindOfUse(id, isClass);
            for (const node of this.targetNodes(symbol)) {
                const target = edgeTo(source, node, kind, at);
                if (typeof target === 'object' && kind === 'CALLS' && isAbstractOrInterfaceMember(node)) {
                    addGap({ file, line: at, code: 'interface-dispatch', detail: target.key, source });
                }
            }
            if (!shared)
                return;
            for (const key of this.sharedTargets(symbol)) {
                if (key !== source)
                    addEdge(source, key, kind, at);
            }
        };
        // One contextual type per literal, not per property (it was 28% of resolve time on oh-my-pi).
        const contextual = new Map();
        const contextualTypeOf = (literal) => {
            if (!contextual.has(literal))
                contextual.set(literal, checker.getContextualType(literal));
            return contextual.get(literal);
        };
        /**
         * The property `name` of a type; of each member when the type is a union (`A | B`, or
         * `A | undefined` for an optional parameter), where a union-wide property may not exist.
         */
        const propertiesOfType = (type, name) => {
            if (type === undefined)
                return [];
            const found = new Set();
            for (const part of type.isUnion() ? type.types : [type]) {
                const property = checker.getPropertyOfType(checker.getApparentType(part), name);
                if (property !== undefined)
                    found.add(property);
            }
            return [...found];
        };
        const identifier = (id) => {
            const parent = id.parent;
            // `const { a } = obj`: the binding names a property of obj's type as well as a local.
            if (ts.isBindingElement(parent) &&
                parent.name === id &&
                parent.propertyName === undefined &&
                ts.isObjectBindingPattern(parent.parent)) {
                for (const property of propertiesOfType(checker.getTypeAtLocation(parent.parent), id.text)) {
                    use(id, property);
                }
                return;
            }
            // `{ a: 1 }`, `{ a() {} }`, `{ get a() {} }`, `{ a }` typed by context: the literal's property
            // implements the contextual one. A shorthand also uses the value it names, below.
            if ((ts.isPropertyAssignment(parent) ||
                ts.isMethodDeclaration(parent) ||
                ts.isGetAccessorDeclaration(parent) ||
                ts.isSetAccessorDeclaration(parent) ||
                ts.isShorthandPropertyAssignment(parent)) &&
                parent.name === id &&
                ts.isObjectLiteralExpression(parent.parent)) {
                for (const property of propertiesOfType(contextualTypeOf(parent.parent), id.text)) {
                    if (!(property.declarations ?? []).includes(parent))
                        use(id, property, false);
                }
                if (!ts.isShorthandPropertyAssignment(parent))
                    return;
            }
            // `<View caption="x" />` and `<View loud />` set the props member the attribute names.
            if (ts.isJsxAttribute(parent) && parent.name === id && ts.isJsxAttributes(parent.parent)) {
                for (const property of propertiesOfType(contextualTypeOf(parent.parent), id.text)) {
                    use(id, property);
                }
                return;
            }
            if (isNotUse(id))
                return;
            const symbol = ts.isShorthandPropertyAssignment(parent) && parent.name === id
                ? checker.getShorthandAssignmentValueSymbol(parent)
                : checker.getSymbolAtLocation(id);
            if (symbol !== undefined) {
                use(id, symbol);
                return;
            }
            const name = id.text;
            if (name === 'exports' || name === 'module' || name === 'require' || name === 'undefined') {
                return;
            }
            if (this.scope.declarationNames.has(name)) {
                addUnresolved({
                    file,
                    line: line(id),
                    name,
                    reason: 'unresolved-name-match',
                    source: enclosingKey(id, declarations),
                });
            }
            else {
                counts.unresolvedOther++;
            }
        };
        // A literal that names a property is a use of it: `T["k"]`, and the key of `{ "k": v }` or
        // `{ 11: v }` typed by context, like the identifier forms above.
        const propertyNameLiteral = (node) => {
            const parent = node.parent;
            if (ts.isLiteralTypeNode(parent) &&
                ts.isIndexedAccessTypeNode(parent.parent) &&
                parent.parent.indexType === parent) {
                for (const property of propertiesOfType(checker.getTypeFromTypeNode(parent.parent.objectType), node.text)) {
                    use(node, property);
                }
                return;
            }
            if ((ts.isPropertyAssignment(parent) ||
                ts.isMethodDeclaration(parent) ||
                ts.isGetAccessorDeclaration(parent) ||
                ts.isSetAccessorDeclaration(parent)) &&
                parent.name === node &&
                ts.isObjectLiteralExpression(parent.parent)) {
                for (const property of propertiesOfType(contextualTypeOf(parent.parent), node.text)) {
                    if (!(property.declarations ?? []).includes(parent))
                        use(node, property, false);
                }
                return;
            }
            if (ts.isStringLiteralLike(node) && isKeyPosition(node))
                keyLiteral(node);
        };
        // Declared names, `T["k"]` and `obj["k"]` are handled above and in elementAccess.
        // Do not filter by indexed names: an unindexed anonymous member still needs an owner gap.
        const isKeyPosition = (node) => {
            const parent = node.parent;
            if (ts.isLiteralTypeNode(parent) || ts.isExternalModuleReference(parent))
                return false;
            if (ts.isElementAccessExpression(parent) && parent.argumentExpression === node)
                return false;
            return !('name' in parent && parent.name === node);
        };
        /** `get(u, "cost")` with `K extends keyof Usage`: an edge to `Usage.cost`, or gaps. */
        const keyLiteral = (node) => {
            const found = this.keys.literal(node);
            if (found === null)
                return;
            if (found.kind === 'property') {
                use(node, found.property);
                return;
            }
            keyGaps(node, found.owners);
        };
        /** A key that may name any member of each owner: every member's picture is partial. */
        const keyGaps = (node, owners) => {
            const source = enclosingKey(node, declarations);
            for (const owner of owners) {
                addGap({ file, line: line(node), code: 'computed-member-access', detail: owner, source });
            }
        };
        /** `get(u, k)` with `k: keyof Usage` passed where a key is declared: a gap on Usage. */
        const keyArguments = (node) => {
            if (node.expression.kind === ts.SyntaxKind.ImportKeyword)
                return;
            for (const argument of node.arguments ?? []) {
                // Literals are handled separately; containers and callbacks are not scalar keys.
                if (ts.isStringLiteralLike(argument) ||
                    ts.isNumericLiteral(argument) ||
                    ts.isArrayLiteralExpression(argument) ||
                    ts.isObjectLiteralExpression(argument) ||
                    ts.isArrowFunction(argument) ||
                    ts.isFunctionExpression(argument)) {
                    continue;
                }
                const owners = this.keys.expression(argument);
                if (owners.length > 0 && this.keys.takesKey(node, argument))
                    keyGaps(argument, owners);
            }
        };
        const heritage = (node) => {
            const ownerKey = declarations.keyOf.get(node);
            if (ownerKey === undefined)
                return;
            for (const clause of node.heritageClauses ?? []) {
                const isImplements = clause.token === ts.SyntaxKind.ImplementsKeyword;
                // Type-level `IMPLEMENTS` applies to `implements` and interface extension, not class `extends`.
                const addTypeLevel = !ts.isClassLike(node) || isImplements;
                for (const typeNode of clause.types) {
                    if (addTypeLevel) {
                        const expression = typeNode.expression;
                        const name = ts.isPropertyAccessExpression(expression) ? expression.name : expression;
                        const symbol = checker.getSymbolAtLocation(name);
                        if (symbol !== undefined) {
                            for (const declaration of this.targetNodes(symbol)) {
                                const target = this.targetOfDeclaration(declaration);
                                if (typeof target === 'object') {
                                    addEdge(ownerKey, target.key, 'IMPLEMENTS', line(typeNode));
                                }
                            }
                        }
                    }
                    const inherited = checker.getTypeAtLocation(typeNode);
                    for (const member of node.members) {
                        if (ts.isClassLike(node) &&
                            (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0) {
                            continue;
                        }
                        const memberKey = declarations.keyOf.get(member);
                        const memberName = member.name;
                        if (memberKey === undefined || memberName === undefined)
                            continue;
                        if (!ts.isIdentifier(memberName) && !ts.isStringLiteral(memberName))
                            continue;
                        const property = checker.getPropertyOfType(inherited, memberName.text);
                        for (const declaration of property?.declarations ?? []) {
                            const target = this.targetOfDeclaration(declaration);
                            if (typeof target === 'object') {
                                addEdge(memberKey, target.key, 'IMPLEMENTS', line(memberName));
                            }
                        }
                    }
                }
            }
        };
        const unwrapExpression = (expr) => {
            let current = expr;
            while (true) {
                if (ts.isParenthesizedExpression(current) ||
                    ts.isAsExpression(current) ||
                    ts.isSatisfiesExpression(current) ||
                    ts.isTypeAssertionExpression(current) ||
                    ts.isNonNullExpression(current)) {
                    current = current.expression;
                    continue;
                }
                return current;
            }
        };
        const extractHead = (expr) => {
            const current = unwrapExpression(expr);
            if (ts.isTemplateExpression(current))
                return current.head.text;
            if (ts.isStringLiteralLike(current))
                return current.text;
            if (ts.isBinaryExpression(current) &&
                current.operatorToken.kind === ts.SyntaxKind.PlusToken) {
                const leftUnwrapped = unwrapExpression(current.left);
                const rightUnwrapped = unwrapExpression(current.right);
                const leftHead = extractHead(leftUnwrapped);
                if (ts.isStringLiteralLike(leftUnwrapped) && ts.isStringLiteralLike(rightUnwrapped)) {
                    return leftHead + rightUnwrapped.text;
                }
                return leftHead;
            }
            return '';
        };
        const staticPrefix = (arg) => {
            const head = extractHead(arg);
            if (!head.startsWith('.'))
                return head === '' ? '*' : head;
            // normalize keeps a trailing slash, so `./handlers/` stays a directory prefix
            return posix.normalize(posix.join(posix.dirname(file), head));
        };
        const call = (node) => {
            const [arg] = node.arguments;
            if (arg === undefined)
                return;
            if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
                if (ts.isStringLiteralLike(arg)) {
                    fileImport(arg, node);
                    return;
                }
                addGap({
                    file,
                    line: line(node),
                    code: 'dynamic-import',
                    detail: staticPrefix(arg),
                    source: enclosingKey(node, declarations),
                });
                return;
            }
            const isRequire = ts.isIdentifier(node.expression) &&
                node.expression.text === 'require' &&
                node.arguments.length === 1;
            if (!isRequire)
                return;
            const source = enclosingKey(node, declarations);
            if (!ts.isStringLiteralLike(arg)) {
                addGap({
                    file,
                    line: line(node),
                    code: 'cjs-require',
                    detail: staticPrefix(arg),
                    source,
                });
                return;
            }
            // TypeScript binds `require` only in JavaScript files; in TypeScript its result is untyped.
            const bound = checker.getSymbolAtLocation(arg) !== undefined;
            const path = fileImport(arg, node);
            if (!bound) {
                addGap({ file, line: line(node), code: 'cjs-require', detail: path ?? arg.text, source });
            }
        };
        const propertyNameText = (name) => {
            if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
                return name.text;
            }
            return null;
        };
        const emitComputedOwner = (declaration, atNode, source) => {
            if (ts.isSourceFile(declaration)) {
                const info = this.infoOf(declaration);
                if (info.inScope && info.path !== null) {
                    addGap({
                        file,
                        line: line(atNode),
                        code: 'computed-member-access',
                        detail: `${info.path}#${MODULE_NAME}`,
                        source,
                    });
                }
                return;
            }
            const initializer = (ts.isVariableDeclaration(declaration) ||
                ts.isPropertyDeclaration(declaration) ||
                ts.isPropertyAssignment(declaration)) &&
                declaration.initializer !== undefined
                ? unwrapExpression(declaration.initializer)
                : undefined;
            const holdsMembers = ts.isClassLike(declaration) ||
                ts.isEnumDeclaration(declaration) ||
                ts.isModuleDeclaration(declaration) ||
                (initializer !== undefined && ts.isObjectLiteralExpression(initializer));
            if (!holdsMembers)
                return;
            const target = this.targetOfDeclaration(declaration);
            if (typeof target === 'object') {
                addGap({
                    file,
                    line: line(atNode),
                    code: 'computed-member-access',
                    detail: target.key,
                    source,
                });
                return;
            }
            if (target === 'local') {
                const ownerSf = declaration.getSourceFile();
                const info = this.infoOf(ownerSf);
                if (info.inScope && info.path !== null) {
                    addGap({
                        file,
                        line: line(atNode),
                        code: 'computed-member-access',
                        detail: enclosingKey(declaration, this.declarationsOf(ownerSf)),
                        source,
                    });
                }
            }
        };
        const elementAccess = (node) => {
            const argument = node.argumentExpression;
            if (ts.isStringLiteralLike(argument) || ts.isNumericLiteral(argument)) {
                // `obj['literal']` is a use of that member.
                const symbol = checker.getSymbolAtLocation(argument);
                if (symbol !== undefined)
                    use(argument, symbol);
                return;
            }
            // `u[k]` with `k: keyof Usage`: any member of Usage may be read.
            keyGaps(node, this.keys.expression(argument));
            const source = enclosingKey(node, declarations);
            const unwrapped = unwrapExpression(node.expression);
            if (ts.isObjectLiteralExpression(unwrapped)) {
                const ownerSf = unwrapped.getSourceFile();
                const info = this.infoOf(ownerSf);
                if (info.inScope && info.path !== null) {
                    addGap({
                        file,
                        line: line(node),
                        code: 'computed-member-access',
                        detail: enclosingKey(unwrapped, this.declarationsOf(ownerSf)),
                        source,
                    });
                }
                return;
            }
            const chainNames = [];
            const chainNodes = [];
            let root = unwrapped;
            while (true) {
                const current = unwrapExpression(root);
                if (ts.isPropertyAccessExpression(current)) {
                    chainNames.push(current.name.text);
                    chainNodes.push(current.name);
                    root = current.expression;
                }
                else if (ts.isElementAccessExpression(current) &&
                    (ts.isStringLiteralLike(current.argumentExpression) ||
                        ts.isNumericLiteral(current.argumentExpression))) {
                    chainNames.push(current.argumentExpression.text);
                    chainNodes.push(current.argumentExpression);
                    root = current.expression;
                }
                else {
                    root = current;
                    break;
                }
            }
            chainNames.reverse();
            chainNodes.reverse();
            const leaf = chainNodes.length > 0 ? chainNodes[chainNodes.length - 1] : root;
            const leafSymbol = checker.getSymbolAtLocation(leaf);
            if (leafSymbol !== undefined) {
                for (const declaration of this.targetNodes(leafSymbol)) {
                    emitComputedOwner(declaration, node, source);
                }
            }
            if (chainNames.length > 0) {
                const startNode = ts.isThisTypeNode(root) || root.kind === ts.SyntaxKind.ThisKeyword ? chainNodes[0] : root;
                const stepOffset = startNode === root ? 0 : 1;
                const startSymbol = startNode !== undefined ? checker.getSymbolAtLocation(startNode) : undefined;
                if (startSymbol !== undefined) {
                    const walkChain = (decl, names) => {
                        if (!('initializer' in decl) || decl.initializer === undefined)
                            return;
                        let currentExpr = unwrapExpression(decl.initializer);
                        let ownerDecl;
                        for (const propName of names) {
                            if (!ts.isObjectLiteralExpression(currentExpr))
                                return;
                            const match = currentExpr.properties.find((prop) => prop.name !== undefined && propertyNameText(prop.name) === propName);
                            if (match === undefined)
                                return;
                            if (ts.isPropertyAssignment(match)) {
                                ownerDecl = match;
                                currentExpr = unwrapExpression(match.initializer);
                            }
                            else if (ts.isShorthandPropertyAssignment(match)) {
                                const sym = checker.getSymbolAtLocation(match.name);
                                const valDecl = sym !== undefined ? this.targetNodes(sym)[0] : undefined;
                                if (valDecl === undefined ||
                                    !('initializer' in valDecl) ||
                                    valDecl.initializer === undefined) {
                                    return;
                                }
                                ownerDecl = valDecl;
                                currentExpr = unwrapExpression(valDecl.initializer);
                            }
                            else {
                                return;
                            }
                        }
                        if (ownerDecl !== undefined && ts.isObjectLiteralExpression(currentExpr)) {
                            emitComputedOwner(ownerDecl, node, source);
                        }
                    };
                    for (const decl of this.targetNodes(startSymbol)) {
                        walkChain(decl, chainNames.slice(stepOffset));
                    }
                }
            }
        };
        // docs/RISK.md §3.2: `NativeModules` or `TurboModuleRegistry` imported from react-native.
        const nativeImport = (node) => {
            const bindings = node.importClause?.namedBindings;
            if (bindings === undefined || !ts.isNamedImports(bindings))
                return;
            const names = bindings.elements.map((element) => (element.propertyName ?? element.name).text);
            if (names.includes('NativeModules') || names.includes('TurboModuleRegistry')) {
                addMarker('boundary:native', node);
            }
        };
        const visit = (node) => {
            // JSDoc types (JavaScript) and {@link} references are uses too; each comment once, from its host.
            if ('jsDoc' in node) {
                for (const doc of ts.getJSDocCommentsAndTags(node)) {
                    const host = doc.parent;
                    if (ts.isJSDoc(doc) && host === node)
                        ts.forEachChild(doc, visit);
                }
            }
            if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
                identifier(node);
                return;
            }
            if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
                const { trackBindings } = staticImport(node.moduleSpecifier, node);
                const clause = node.importClause;
                if (trackBindings && clause !== undefined) {
                    if (clause.name !== undefined)
                        binding(clause.name, [clause.name.text], node);
                    const bindings = clause.namedBindings;
                    if (bindings !== undefined && ts.isNamedImports(bindings)) {
                        for (const element of bindings.elements) {
                            const local = element.name.text;
                            const imported = (element.propertyName ?? element.name).text;
                            binding(element.name, [imported, local], element);
                        }
                    }
                    else if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
                        binding(bindings.name, [bindings.name.text], node);
                    }
                }
                if (node.moduleSpecifier.text === 'react-native')
                    nativeImport(node);
                return; // import bindings are not uses; the file-level IMPORTS edge records them
            }
            if (ts.isExportDeclaration(node)) {
                const spec = node.moduleSpecifier;
                const clause = node.exportClause;
                // `export { a }` names local declarations: their export status, not a use
                if (spec === undefined || !ts.isStringLiteralLike(spec))
                    return;
                const { trackBindings } = staticImport(spec, node);
                if (!trackBindings || clause === undefined)
                    return;
                if (ts.isNamedExports(clause)) {
                    for (const element of clause.elements) {
                        const exported = element.name.text;
                        const imported = (element.propertyName ?? element.name).text;
                        binding(element.name, [imported, exported], element);
                    }
                }
                else if (ts.isNamespaceExport(clause)) {
                    binding(clause.name, [clause.name.text], node);
                }
                return; // re-exports are recorded in the exports table
            }
            if (ts.isImportEqualsDeclaration(node) &&
                ts.isExternalModuleReference(node.moduleReference) &&
                ts.isStringLiteralLike(node.moduleReference.expression)) {
                const { trackBindings } = staticImport(node.moduleReference.expression, node);
                if (trackBindings)
                    binding(node.name, [node.name.text], node);
                return;
            }
            if (ts.isImportTypeNode(node) &&
                ts.isLiteralTypeNode(node.argument) &&
                ts.isStringLiteralLike(node.argument.literal)) {
                staticImport(node.argument.literal, node);
            }
            if (ts.isCallExpression(node))
                call(node);
            if (ts.isCallExpression(node) || ts.isNewExpression(node))
                keyArguments(node);
            if (ts.isElementAccessExpression(node))
                elementAccess(node);
            // docs/RISK.md §3.2: a `sql` tagged template (`sql\`…\``, `db.sql\`…\``) talks to a database.
            if (ts.isTaggedTemplateExpression(node) &&
                ((ts.isIdentifier(node.tag) && node.tag.text === 'sql') ||
                    (ts.isPropertyAccessExpression(node.tag) && node.tag.name.text === 'sql'))) {
                addMarker('boundary:sql', node);
            }
            if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node))
                propertyNameLiteral(node);
            if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node))
                heritage(node);
            ts.forEachChild(node, visit);
        };
        const syntaxError = this.program.getSyntacticDiagnostics(sf)[0];
        if (syntaxError !== undefined) {
            const at = sf.getLineAndCharacterOfPosition(syntaxError.start ?? 0).line + 1;
            addGap({ file, line: at, code: 'parse-error', detail: file, source: declarations.moduleKey });
        }
        ts.forEachChild(sf, visit);
        const exports = this.exportsOf(sf, file);
        const surface = surfaceOf(ts, sf, declarations);
        return {
            file,
            edges: [...edges.values()].map((edge) => ({
                ...edge,
                lines: [...edge.lines].sort((a, b) => a - b),
            })),
            unresolved: [...unresolved.values()],
            gaps: [...gaps.values()],
            tokens: this.tokensOf(sf, file),
            externalImports: [...externalImports.values()],
            exports,
            markers: [...markers.values()],
            surface: surface.hash,
            observableKeys: surface.observableKeys,
            global: isGlobalFile(this.ts, this.checker, sf),
            counts,
        };
    }
    exportsOf(sf, file) {
        const moduleSymbol = this.checker.getSymbolAtLocation(sf);
        if (moduleSymbol === undefined)
            return [];
        const records = [];
        for (const exported of this.checker.getExportsOfModule(moduleSymbol)) {
            for (const node of this.targetNodes(exported)) {
                const target = this.targetOfDeclaration(node);
                if (typeof target === 'object')
                    records.push({ file, name: exported.name, target: target.key });
            }
        }
        return records;
    }
    /**
     * String literals whose text is an indexed declaration's simple name, from a position that
     * could name a symbol: no contextual type (an untyped const, golden C23) or one of
     * `string`/`any`/`unknown`. A discriminant, enum-like or keyof-typed literal is resolved by
     * the checker and is not a match (D55, G14).
     */
    tokensOf(sf, file) {
        const ts = this.ts;
        const checker = this.checker;
        const names = this.scope.declarationNames;
        const canNameSymbol = (type) => {
            if ((type.flags & (ts.TypeFlags.String | ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0) {
                return true;
            }
            return type.isUnion() && type.types.some(canNameSymbol);
        };
        const couldName = (node) => {
            if (ts.isLiteralTypeNode(node.parent))
                return false; // a type position declares a shape
            const contextual = checker.getContextualType(node);
            if (contextual === undefined)
                return true;
            return canNameSymbol(contextual);
        };
        const found = new Map();
        const walk = (node) => {
            if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
                names.has(node.text) &&
                couldName(node)) {
                const at = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
                const token = found.get(node.text);
                if (token === undefined)
                    found.set(node.text, { file, name: node.text, kind: 'str', lines: [at] });
                else if (token.lines[token.lines.length - 1] !== at)
                    token.lines.push(at);
            }
            ts.forEachChild(node, walk);
        };
        ts.forEachChild(sf, walk);
        return [...found.values()];
    }
}
