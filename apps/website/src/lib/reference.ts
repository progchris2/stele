import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";

// Read the very same published package used by the demos, only at build time.
const root = resolve("../playground/node_modules/stele-core");
const { version } = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
const entry = resolve(root, "index.ts");
const program = ts.createProgram([entry], {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  strict: true,
  types: [],
});
const checker = program.getTypeChecker();
const source = program.getSourceFile(entry);
const moduleSymbol = source && checker.getSymbolAtLocation(source);
if (!moduleSymbol) throw new Error("Install apps/playground before building the API reference");

// Format without an enclosing source file so inferred types have no absolute import paths.
function signature(member: ts.ClassElement) {
  const flags = ts.getCombinedModifierFlags(member);
  if (flags & ts.ModifierFlags.Private || member.name && ts.isPrivateIdentifier(member.name)) return [];
  const prefix = flags & ts.ModifierFlags.Static ? "static " :
    flags & ts.ModifierFlags.Protected ? "protected " : "";
  if (ts.isMethodDeclaration(member) || ts.isConstructorDeclaration(member)) {
    const sig = checker.getSignatureFromDeclaration(member);
    if (!sig) throw new Error("Cannot describe " + member.getText());
    const name = ts.isConstructorDeclaration(member) ? "constructor" : member.name.getText();
    return [prefix + name + checker.signatureToString(sig, undefined, ts.TypeFormatFlags.NoTruncation)];
  }
  if (!member.name) return [];
  const type = checker.getTypeAtLocation(member);
  return [prefix + member.name.getText() + ": " + checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation)];
}

export const symbols = checker.getExportsOfModule(moduleSymbol).map((exported) => {
  const target = checker.getAliasedSymbol(exported);
  const decl = target.declarations?.[0];
  if (!decl) throw new Error("Missing declaration for " + exported.name);
  const file = decl.getSourceFile();
  const line = file.getLineAndCharacterOfPosition(decl.getStart()).line + 1;
  const path = relative(root, file.fileName);
  const typeOnly = exported.declarations?.some((d) =>
    ts.isExportSpecifier(d) && (d.isTypeOnly || d.parent.parent.isTypeOnly)
  );
  const code = ts.isClassDeclaration(decl)
    ? decl.members.flatMap(signature).join("\n")
    : ts.createPrinter({ removeComments: true }).printNode(ts.EmitHint.Unspecified, decl, file);
  return { name: exported.name, code, typeOnly,
    url: "https://github.com/progchris2/stele/blob/core-v" + version + "/packages/core/" + path + "#L" + line };
}).sort((a, b) => a.name.localeCompare(b.name));
