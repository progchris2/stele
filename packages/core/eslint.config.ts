import type { Linter } from "eslint";
import js from "@eslint/js";
import globals from "globals";
import ts from "@typescript-eslint/eslint-plugin";
import parser from "@typescript-eslint/parser";
import prettier from "eslint-config-prettier";

export default [
  js.configs.recommended,
  {
    files: ["**/*.ts", "**/*.cts"],
    languageOptions: { parser, globals: globals.node },
    plugins: { "@typescript-eslint": ts },
    rules: {
      ...ts.configs.recommended?.rules,
      "no-undef": "off", // tsc checks TypeScript globals
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-empty-object-type": "off",
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-explicit-any": "off", // generic class constructors
      "no-console": "warn",
    },
  },
  // Standard Schema merges a type namespace with its interface, checked by tsc.
  {
    files: ["http/validation.ts"],
    rules: { "no-redeclare": "off", "@typescript-eslint/no-namespace": "off" },
  },
  prettier,
] as Linter.Config[];
