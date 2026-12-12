import { copyFileSync, mkdirSync } from "node:fs";

import typescript from "@rollup/plugin-typescript";
import { dts } from "rollup-plugin-dts";

// One build per entry and no chunks shared between them (section 21). The sqlite, react and
// testing entries import the pure one by the package's own name, so a program that loads several
// entries holds one `PartyError` class and one `PARTY_TEXTS`.
const ENTRIES = [
  { name: "index", isClient: false },
  { name: "sqlite", isClient: false },
  // Components: client modules for React Server Components bundlers.
  { name: "react", isClient: true },
  { name: "testing", isClient: false },
];

// The peers, Node's own modules and the package's own entry names are never bundled.
const external = [/^node:/, /^react($|\/)/, /^@handijitcom\//];

// TypeScript alone downlevels to the tsconfig target; no Babel anywhere.
const ts = () =>
  typescript({ tsconfig: "./tsconfig.json", noEmitOnError: true });

// The stylesheet ships as written; the consumer imports it after ui's and app-kit's.
const copyStylesheet = () => ({
  name: "copy-stylesheet",
  writeBundle() {
    mkdirSync("./build", { recursive: true });
    copyFileSync("./lib/react/styles.css", "./build/styles.css");
  },
});

export default ENTRIES.flatMap(({ name, isClient }, index) => {
  const input = `./lib/${name}.ts`;
  // Rollup drops module-level directives, so the boundary is written on the output files.
  const banner = isClient ? '"use client";' : undefined;
  return [
    {
      input,
      external,
      output: [
        { file: `./build/${name}.mjs`, format: "es", sourcemap: true, banner },
        {
          file: `./build/${name}.cjs`,
          format: "cjs",
          exports: "named",
          sourcemap: true,
          banner,
        },
      ],
      plugins: index === 0 ? [ts(), copyStylesheet()] : [ts()],
    },
    {
      // One bundled declaration per entry, written twice: TypeScript reads the format of a
      // declaration file from its extension, so the ESM entry needs a .d.mts next to the .d.ts.
      input,
      external,
      output: [
        { file: `./build/${name}.d.ts`, format: "es" },
        { file: `./build/${name}.d.mts`, format: "es" },
      ],
      plugins: [dts({ tsconfig: "./tsconfig.json" })],
    },
  ];
});
