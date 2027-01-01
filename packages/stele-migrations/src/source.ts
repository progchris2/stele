import { createRequire } from "node:module";
import type * as TS from "typescript";
import type { Project } from "./project";
import { validateFields, type Field } from "./fields";

type Imports = Record<string, string>;

// Parse the real declarations, but splice only the affected list and imports.
// This keeps comments, formatting and unrelated code in developer-owned files.
export class Source {
  private readonly ts: typeof TS;
  private readonly text: string;
  private readonly tree: TS.SourceFile;
  private readonly eol: string;

  constructor(
    private project: Project,
    private file: string,
  ) {
    const source = project.read(file);
    if (source === undefined) throw new Error("Missing project source " + file);
    this.text = source;
    this.eol = source.includes("\r\n") ? "\r\n" : "\n";
    try {
      this.ts = createRequire(project.path("package.json"))("typescript");
    } catch {
      throw new Error(
        "Install TypeScript in the project for registration and entity inspection",
      );
    }
    this.tree = this.parse(source);
  }

  private parse(text: string) {
    const ts = this.ts;
    const tree = ts.createSourceFile(
      this.file,
      text,
      ts.ScriptTarget.Latest,
      true,
    );
    const diagnostics = (
      tree as TS.SourceFile & { parseDiagnostics: readonly TS.Diagnostic[] }
    ).parseDiagnostics;
    if (diagnostics.length)
      throw new Error("Cannot edit invalid TypeScript in " + this.file);
    return tree;
  }

  // Follow the same provider spreads that resource --register inserts. A
  // resource generated without registration must stay outside the schema.
  resources() {
    const ts = this.ts;
    const names = new Set<string>();
    function visit(node: TS.Node) {
      if (
        ts.isSpreadElement(node) &&
        ts.isCallExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression)
      ) {
        const match = /^([A-Za-z][A-Za-z0-9]*)Providers$/.exec(
          node.expression.expression.text,
        );
        if (match) names.add(match[1]!);
      }
      ts.forEachChild(node, visit);
    }
    visit(this.tree);
    return names;
  }

  fields(
    entity: string,
    columns: Readonly<Record<string, string>> = {},
  ): Field[] {
    const ts = this.ts;
    const declaration = this.tree.statements.find(
      (node) =>
        (ts.isClassDeclaration(node) ||
          ts.isTypeAliasDeclaration(node) ||
          ts.isInterfaceDeclaration(node)) &&
        node.name?.text === entity &&
        node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword),
    );
    const invalid = (field = "") =>
      new Error(
        "Unsupported persistent declaration " +
          entity +
          field +
          " in " +
          this.file +
          ". Map a flat exported class, interface or object type with string, number or boolean properties.",
      );
    if (!declaration) throw invalid();
    const properties: (
      TS.PropertyDeclaration | TS.PropertySignature | TS.ParameterDeclaration
    )[] = [];
    if (
      ts.isClassDeclaration(declaration) ||
      ts.isInterfaceDeclaration(declaration)
    ) {
      if (
        declaration.heritageClauses?.some(
          (c) => c.token === ts.SyntaxKind.ExtendsKeyword,
        )
      )
        throw invalid();
      for (const member of declaration.members) {
        if (ts.isConstructorDeclaration(member)) {
          for (const p of member.parameters)
            if (ts.isParameterPropertyDeclaration(p, member))
              properties.push(p);
        } else if (
          ts.isPropertyDeclaration(member) ||
          ts.isPropertySignature(member)
        )
          properties.push(member);
        else if (ts.isIndexSignatureDeclaration(member)) throw invalid();
      }
    } else if (
      ts.isTypeAliasDeclaration(declaration) &&
      ts.isTypeLiteralNode(declaration.type)
    ) {
      for (const field of declaration.type.members) {
        if (!ts.isPropertySignature(field)) throw invalid();
        properties.push(field);
      }
    } else throw invalid();
    const fields: Field[] = [];
    const unused = new Set(Object.keys(columns));
    for (const p of properties) {
      if (
        p.modifiers?.some((m) =>
          [
            ts.SyntaxKind.StaticKeyword,
            ts.SyntaxKind.PrivateKeyword,
            ts.SyntaxKind.ProtectedKeyword,
          ].includes(m.kind),
        ) ||
        ts.isPrivateIdentifier(p.name)
      )
        continue;
      if (!p.type || !(ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)))
        throw invalid();
      const property = p.name.text;
      const parts = ts.isUnionTypeNode(p.type) ? p.type.types : [p.type];
      const types = parts.map((node) => node.getText());
      const scalars = types.filter(
        (type) => type !== "null" && type !== "undefined",
      );
      if (
        scalars.length !== 1 ||
        !["string", "boolean", "number"].includes(scalars[0]!)
      )
        throw invalid("." + property);
      const optional = !!p.questionToken || types.includes("undefined");
      const nullable = types.includes("null");
      if (property === "id") {
        if (scalars[0] !== "string" || optional || nullable)
          throw invalid(".id");
        continue;
      }
      unused.delete(property);
      fields.push({
        key: Object.hasOwn(columns, property) ? columns[property]! : property,
        type: scalars[0] as Field["type"],
        ...(optional ? { optional: true } : {}),
        ...(nullable ? { nullable: true } : {}),
      });
    }
    if (unused.size)
      throw new Error(
        "Unknown mapped properties in " +
          entity +
          ": " +
          [...unused].join(", "),
      );
    validateFields(fields.map((f) => [f.key, f.type]));
    return fields.sort((a, b) => a.key.localeCompare(b.key));
  }

  validateExport(name: string, kind: string) {
    const ts = this.ts;
    const declaration = this.tree.statements.find(
      (node) =>
        (ts.isClassDeclaration(node) ||
          (kind === "port" && ts.isInterfaceDeclaration(node))) &&
        node.name?.text === name &&
        node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
        !node.modifiers.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword),
    );
    if (!declaration)
      throw new Error("Expected named export " + name + " in " + this.file);
    if (
      kind === "controller" &&
      (!ts.isClassDeclaration(declaration) ||
        !declaration.members.some(
          (m) =>
            ts.isMethodDeclaration(m) &&
            m.name.getText() === "index" &&
            m.body &&
            !m.modifiers?.some((mod) =>
              [
                ts.SyntaxKind.PrivateKeyword,
                ts.SyntaxKind.ProtectedKeyword,
                ts.SyntaxKind.StaticKeyword,
              ].includes(mod.kind),
            ),
        ))
    )
      throw new Error("Expected a public index method on " + name);
  }

  private save(text: string, imports: Imports, typeOnly?: string) {
    const ts = this.ts;
    const lines: string[] = [];
    for (const [name, path] of Object.entries(imports)) {
      let found = false;
      for (const node of this.tree.statements) {
        if (ts.isImportDeclaration(node)) {
          const clause = node.importClause;
          const items = clause?.namedBindings;
          if (
            clause?.name?.text === name ||
            (items && ts.isNamespaceImport(items) && items.name.text === name)
          )
            throw new Error("Conflicting import " + name + " in " + this.file);
          if (!items || !ts.isNamedImports(items)) continue;
          for (const spec of items.elements) {
            if (spec.name.text !== name) continue;
            if (
              ((clause.isTypeOnly || spec.isTypeOnly) && name !== typeOnly) ||
              spec.propertyName ||
              !ts.isStringLiteral(node.moduleSpecifier) ||
              node.moduleSpecifier.text !== path
            )
              throw new Error(
                "Conflicting import " + name + " in " + this.file,
              );
            found = true;
          }
        } else if (
          (ts.isVariableStatement(node) &&
            node.declarationList.declarations.some(
              (d) => d.name.getText() === name,
            )) ||
          ("name" in node &&
            (node.name as TS.Node | undefined)?.getText() === name)
        ) {
          throw new Error(
            "Conflicting declaration " + name + " in " + this.file,
          );
        }
      }
      if (!found)
        lines.push(
          `import ${name === typeOnly ? "type " : ""}{ ${name} } from "${path}";`,
        );
    }
    if (lines.length) {
      const imports = this.tree.statements.filter(ts.isImportDeclaration);
      const last = imports.at(-1);
      const pos = last ? this.text.indexOf("\n", last.end) : -1;
      const start =
        pos >= 0 ? pos + 1 : (this.tree.statements[0]?.getStart() ?? 0);
      text =
        text.slice(0, start) +
        lines.join(this.eol) +
        this.eol +
        text.slice(start);
    }
    this.parse(text);
    this.project.edit(this.file, this.text, text);
  }

  token(name: string, port: string, path: string) {
    const ts = this.ts;
    if (port === "Token" || name === port)
      throw new Error("Conflicting token name " + port);
    const imports = { Token: "stele-core", [port]: path };
    const line =
      "export const " + name + " = new Token<" + port + '>("' + port + '");';
    for (const node of this.tree.statements) {
      if (!ts.isVariableStatement(node)) continue;
      if (
        node.declarationList.declarations.some((d) => d.name.getText() === name)
      ) {
        if (node.getText() === line) return this.save(this.text, imports, port);
        throw new Error("Token already declared: " + name);
      }
    }
    this.save(this.text.trimEnd() + this.eol + line + this.eol, imports, port);
  }

  classList(
    owner: string,
    key: string,
    entry: string,
    imports: Imports,
    providerKey?: string,
  ) {
    const ts = this.ts;
    const cls = this.tree.statements
      .filter(ts.isClassDeclaration)
      .find((c) => c.name?.text === owner);
    if (!cls) throw new Error("Missing " + owner + " in " + this.file);
    const members = cls.members.filter((m) => m.name?.getText() === key);
    if (!members.length) {
      const pos = cls.members.pos;
      const line = "  override readonly " + key + " = [" + entry + "];";
      this.save(
        this.text.slice(0, pos) +
          this.eol +
          line +
          this.eol +
          this.text.slice(pos),
        imports,
      );
      return;
    }
    const field = members[0]!;
    if (
      members.length !== 1 ||
      !ts.isPropertyDeclaration(field) ||
      !field.initializer ||
      !ts.isArrayLiteralExpression(field.initializer) ||
      field.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword)
    )
      throw new Error("Expected a literal " + key + " array in " + this.file);
    this.append(field.initializer, entry, imports, providerKey);
  }

  providers(entry: string, imports: Imports, key: string) {
    const ts = this.ts;
    const fn = this.tree.statements
      .filter(ts.isFunctionDeclaration)
      .find((f) => f.name?.text === "providers");
    const statements = fn?.body?.statements;
    const result = statements?.length === 1 ? statements[0] : undefined;
    if (
      !result ||
      !ts.isReturnStatement(result) ||
      !result.expression ||
      !ts.isArrayLiteralExpression(result.expression)
    )
      throw new Error(
        "Expected providers() to return an array in " + this.file,
      );
    this.append(result.expression, entry, imports, key);
  }

  entity(name: string, path: string) {
    const ts = this.ts;
    const exported = this.tree.statements.find(ts.isExportAssignment);
    function property(value: TS.Expression | undefined, key: string) {
      while (
        value &&
        (ts.isAsExpression(value) ||
          ts.isSatisfiesExpression(value) ||
          ts.isParenthesizedExpression(value))
      )
        value = value.expression;
      if (!value || !ts.isObjectLiteralExpression(value)) return;
      const fields = value.properties.filter(
        (field) =>
          field.name &&
          (ts.isIdentifier(field.name) || ts.isStringLiteral(field.name)) &&
          field.name.text === key,
      );
      const field = fields[0];
      if (fields.length === 1 && field && ts.isPropertyAssignment(field))
        return field.initializer;
    }
    let value = exported?.expression;
    if (
      value &&
      ts.isCallExpression(value) &&
      value.expression.getText() === "defineConfig"
    )
      value = value.arguments[0];
    if (this.file === "stele.config.ts") value = property(value, "orm");
    const entities = property(value, "entities");
    if (!entities || !ts.isArrayLiteralExpression(entities))
      throw new Error("Expected an exported entities array in " + this.file);
    this.append(entities, name, { [name]: path });
  }

  // Only the in-memory ORM config needs an absolute import for the staged entity.
  resolveImport(specifier: string, absolute: string) {
    const ts = this.ts;
    for (const node of this.tree.statements) {
      if (!ts.isImportDeclaration(node)) continue;
      const path = node.moduleSpecifier;
      if (
        ts.isStringLiteral(path) &&
        (path.text === specifier || path.text === specifier + ".ts")
      )
        return (
          this.text.slice(0, path.getStart()) +
          JSON.stringify(absolute) +
          this.text.slice(path.end)
        );
    }
    throw new Error("Missing entity import " + specifier + " in " + this.file);
  }

  private append(
    array: TS.ArrayLiteralExpression,
    entry: string,
    imports: Imports,
    providerKey?: string,
  ) {
    const ts = this.ts;
    for (const item of array.elements) {
      if (item.getText() === entry) return this.save(this.text, imports);
      if (!providerKey || !ts.isCallExpression(item)) continue;
      const call =
        ts.isPropertyAccessExpression(item.expression) &&
        ts.isCallExpression(item.expression.expression)
          ? item.expression.expression
          : item;
      if (call.arguments[0]?.getText() === providerKey)
        throw new Error("Provider already registered: " + providerKey);
    }
    const last = array.elements.at(-1);
    const pos = array.end - 1;
    let before = this.text.slice(0, pos);
    if (last && !array.elements.hasTrailingComma)
      before = before.slice(0, last.end) + "," + before.slice(last.end);
    const indent = before.match(/\n([ \t]*)$/)?.[1];
    const addition =
      indent !== undefined
        ? "  " + entry + "," + this.eol + indent
        : (last ? " " : "") +
          entry +
          (array.elements.hasTrailingComma ? "," : "");
    this.save(before + addition + this.text.slice(pos), imports);
  }
}
