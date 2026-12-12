import { library, patterns } from "@handijitcom/config/eslint";

// One layer per entry (section 21): where its code runs decides what it may import, and
// scripts/verify-build.mjs checks the same on the built files. An entry reaches another only by
// its published name, so a program that loads several holds one copy of each.
const otherEntries = (own) => ({
  group: [
    ...["shared", "sqlite", "react", "testing", "types"]
      .filter((entry) => entry !== own)
      .flatMap((entry) => [`../${entry}/*`, `../../${entry}/*`]),
    "../index",
    "../../index",
    `@handijitcom/domain-party/${own}`,
  ],
  message:
    "Import another entry by its published name: @handijitcom/domain-party or @handijitcom/domain-party/<entry>.",
});

const NO_ELECTRON = {
  ...patterns.electron,
  message:
    "The package never imports Electron: the program opens the file and passes the connection in.",
};

const NO_REACT = {
  regex: "^react(-dom)?(/.*)?$",
  message: "Only the react entry carries React.",
};

const NO_COMPONENTS = {
  group: ["@handijitcom/ui", "@handijitcom/ui/*", "@handijitcom/app-kit/*"],
  message: "Only the react entry carries components.",
};

export default [
  ...library({
    rootDir: import.meta.dirname,
    react: ["lib/react/**/*.{ts,tsx}"],
    layers: {
      // The pure entry loads in every process: main, the data process, a preload and a page.
      index: {
        environment: "shared",
        files: ["lib/index.ts", "lib/shared/**/*.ts", "lib/types/**/*.ts"],
        zod: "forbid",
        restrict: [
          {
            group: ["@handijitcom/domain-party", "@handijitcom/domain-party/*"],
            message:
              "The pure entry stands alone; it depends on no other entry.",
          },
          NO_REACT,
          NO_COMPONENTS,
          NO_ELECTRON,
        ],
      },
      // The data process (Electron's utility process, or Node in a test): node:sqlite.
      sqlite: {
        environment: "main",
        zod: "forbid",
        restrict: [
          otherEntries("sqlite"),
          NO_REACT,
          NO_COMPONENTS,
          NO_ELECTRON,
        ],
      },
      // The screens, in the renderer.
      react: {
        environment: "renderer",
        restrict: [otherEntries("react"), NO_ELECTRON],
      },
      // Tests of a program or a package that builds on the ledger.
      testing: {
        environment: "main",
        zod: "forbid",
        restrict: [
          otherEntries("testing"),
          NO_REACT,
          NO_COMPONENTS,
          NO_ELECTRON,
        ],
      },
    },
  }),
  {
    files: ["scripts/**/*.mjs"],
    rules: { "no-console": "off" },
  },
];
