import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import typescriptEslint from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
import js from "@eslint/js";

import { FlatCompat } from "@eslint/eslintrc";

const compat = new FlatCompat({
  baseDirectory: __dirname,
  recommendedConfig: js.configs.recommended,
  allConfig: js.configs.all,
});

module.exports = defineConfig([
  {
    languageOptions: {
      globals: globals.node,
    },
    plugins: {
      "@typescript-eslint": typescriptEslint as unknown as Record<
        string,
        unknown
      >,
    },

    extends: compat.extends("prettier"),
  },
  {
    files: ["**/*.ts", "**/*.tsx"],

    languageOptions: {
      parser: tsParser,
      ecmaVersion: 2021,
      sourceType: "module",

      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },

        project: "./tsconfig.eslint.json",
        tsconfigRootDir: __dirname,
      },
    },

    extends: compat.extends(
      "eslint:recommended",
      "plugin:@typescript-eslint/recommended",
      "prettier",
    ),

    rules: {
      "no-debugger": "error",
      "no-console": "warn",
      "@typescript-eslint/no-empty-object-type": "off",
      "@typescript-eslint/no-require-imports": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: ["**/*.js", "**/*.jsx"],

    languageOptions: {
      ecmaVersion: 2021,
      sourceType: "module",

      parserOptions: {
        ecmaFeatures: {
          jsx: true,
        },
      },
    },

    extends: compat.extends("eslint:recommended", "prettier"),

    rules: {
      "no-debugger": "error",
      "no-console": "warn",
    },
  },
  globalIgnores([
    "dist/**",
    "**/node_modules",
    "**/.idea",
    "**/.vscode",
    "**/tsconfig.json",
    "**/.eslintrc.js",
    "**/.prettierrc",
    "**/jest.config.ts",
    "**/package.json",
    ".agents/**",
    "prisma/schema.d.ts",
    "prisma/contract.d.ts",
    "prisma/*.d.ts",
    "prisma/migrations/**",
  ]),
  {
    files: ["tests/**/*.ts"],
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
    },
  },
  {
    files: ["prisma/**/*.ts"],
    rules: {
      "no-console": "off",
    },
  },
]);
