import js from "@eslint/js";
import eslintPluginPrettier from "eslint-plugin-prettier/recommended";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // Build output (.vercel/output is the Vercel build; linting it takes minutes).
  { ignores: ["dist", ".output", ".vercel", ".vinxi"] },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ["**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      "react-hooks": reactHooks,
      "react-refresh": reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "react-refresh/only-export-components": ["warn", { allowConstantExport: true }],
      "@typescript-eslint/no-unused-vars": "off",
      "@typescript-eslint/no-explicit-any": "warn",
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    // The rule stays on for new files. These files carry `any` in test mocks and
    // untyped JSON; rewriting them to `unknown` changes nothing at runtime.
    files: [
      "src/components/tracking/settings/GeneralPanel.tsx",
      "src/lib/tracking/api/team.server.test.ts",
      "src/lib/workspace.tsx",
      "src/routes/auth.tsx",
    ],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    // The rule stays on for new files. Dev-only Fast Refresh hint; these files
    // export a component next to a helper or constant.
    files: [
      "src/components/tracking/AppSidebar.tsx",
      "src/components/tracking/ColumnPicker.tsx",
      "src/components/tracking/DateRangeFilter.tsx",
      "src/components/tracking/EmptyState.tsx",
      "src/components/tracking/FilterBuilder.tsx",
      "src/components/tracking/MultiSelectFilter.tsx",
      "src/components/tracking/PostingActivity.tsx",
      "src/components/tracking/StaleNote.tsx",
      "src/components/tracking/accounts/AccountDetailPane.tsx",
      "src/components/tracking/accounts/account-columns.tsx",
      "src/components/tracking/collections/AddContentDialog.tsx",
      "src/components/tracking/collections/CollectionDialogs.tsx",
      "src/components/tracking/creators/ProgramPanel.tsx",
      "src/components/tracking/data-table/columns.tsx",
      "src/components/tracking/data-table/panel.tsx",
      "src/components/tracking/settings/GeneralPanel.tsx",
      "src/components/tracking/videos/AllVideos.tsx",
      "src/components/tracking/videos/video-columns.tsx",
      "src/components/ui/badge.tsx",
      "src/components/ui/button.tsx",
      "src/components/ui/sidebar.tsx",
      "src/components/ui/toggle.tsx",
      "src/lib/auth.tsx",
      "src/lib/theme.tsx",
      "src/lib/workspace.tsx",
      "src/router.tsx",
      "src/routes/_app/tracking/accounts.tsx",
      "src/routes/_app/tracking/collections/$name.tsx",
    ],
    rules: { "react-refresh/only-export-components": "off" },
  },
  eslintPluginPrettier,
);
