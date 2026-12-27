import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["node_modules/**", "work/**", "coverage/**", "dist/**", "remotion/out/**", "remotion/public/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ["**/*.{js,mjs,cjs}"], languageOptions: { globals: { ...globals.node } } },
  { files: ["**/*.ts", "**/*.tsx"], languageOptions: { globals: { ...globals.node, ...globals.browser } }, rules: { "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }] } }
);
