import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/out/**", "**/*.tsbuildinfo"]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }
      ]
    }
  },
  {
    // plain-JS entry scripts run under Node; globals come from the runtime
    files: ["**/*.mjs", "eslint.config.js", "vitest.config.ts"],
    languageOptions: {
      globals: { console: "readonly", process: "readonly" }
    },
    rules: { "no-undef": "error" }
  },
  {
    files: ["packages/vscode/**/*.ts"],
    rules: {
      // extension entry points export activate/deactivate consumed by VS Code
      "@typescript-eslint/no-unused-vars": "off",
      // the vscode API is injected as an untyped shim so providers stay
      // headlessly testable; `any` is the deliberate boundary type here
      "@typescript-eslint/no-explicit-any": "off"
    }
  }
);