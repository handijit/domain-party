// Checks the built entries against section 21: each imports only what its consumers provide (the
// pure entry the data contract's packages and app-kit's pure entry, sqlite the pure entry by its
// published name and data's sqlite entry, the react entry React, ui, app-kit's react entry and the
// pure entry, testing the data contract's packages), ES modules and CommonJS export the same
// names, the stylesheet uses only @handijitcom/ui's design tokens and no colour of its own, and
// every path package.json promises exists.
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const DATA_CONTRACT = [
  /^@handijitcom\/data$/,
  /^@handijitcom\/date$/,
  /^@handijitcom\/decimal$/,
  /^@handijitcom\/tr$/,
  /^@handijitcom\/tr-codes$/,
];
const ALLOWED_IMPORTS = {
  index: [...DATA_CONTRACT, /^@handijitcom\/app-kit$/],
  sqlite: [
    ...DATA_CONTRACT,
    /^@handijitcom\/data\/sqlite$/,
    /^@handijitcom\/app-kit$/,
    /^@handijitcom\/domain-party$/,
  ],
  react: [
    ...DATA_CONTRACT,
    /^react$/,
    /^react\/jsx-runtime$/,
    /^@handijitcom\/ui$/,
    /^@handijitcom\/app-kit$/,
    /^@handijitcom\/app-kit\/react$/,
    /^@handijitcom\/domain-party$/,
  ],
  testing: [...DATA_CONTRACT, /^@handijitcom\/domain-party$/],
};

const failures = [];
const fail = (message) => failures.push(message);

const IMPORT_PATTERN = /^import\s[\s\S]*?from\s+["']([^"']+)["'];?$/gm;
const REQUIRE_PATTERN = /require\(["']([^"']+)["']\)/g;

for (const [entry, allowed] of Object.entries(ALLOWED_IMPORTS)) {
  const esm = readFileSync(`build/${entry}.mjs`, "utf8");
  const cjs = readFileSync(`build/${entry}.cjs`, "utf8");
  const specifiers = [
    ...[...esm.matchAll(IMPORT_PATTERN)].map((match) => match[1]),
    ...[...cjs.matchAll(REQUIRE_PATTERN)].map((match) => match[1]),
  ];
  for (const specifier of new Set(specifiers)) {
    if (!allowed.some((pattern) => pattern.test(specifier))) {
      fail(
        `build/${entry}: imports "${specifier}", which its consumers may not have`
      );
    }
  }
}

// Same names from both formats. The entries import each other by the package's own name, which
// resolves to this package's build (self-reference through "exports").
const require = createRequire(import.meta.url);
for (const entry of Object.keys(ALLOWED_IMPORTS)) {
  const esmNames = Object.keys(
    await import(pathToFileURL(`build/${entry}.mjs`).href)
  ).sort();
  const cjsNames = Object.keys(require(`../build/${entry}.cjs`)).sort();
  if (JSON.stringify(esmNames) !== JSON.stringify(cjsNames)) {
    fail(
      `build/${entry}: ES module exports [${esmNames}] but CommonJS exports [${cjsNames}]`
    );
  }
}

// The corporate identity (ORTAK §15): every colour, space and type size is a token of
// @handijitcom/ui. A --hd-* token the design does not have is a typo or a token ui 3 removed; a
// raw colour is a palette of the package's own.
const tokens = new Set(
  readFileSync(require.resolve("@handijitcom/ui/tokens.css"), "utf8").match(
    /--hd-[a-z0-9-]+(?=\s*:)/g
  )
);
const css = readFileSync("build/styles.css", "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  ""
);
for (const token of new Set(css.match(/--hd-[a-z0-9-]+/g) ?? []))
  if (!tokens.has(token))
    fail(`build/styles.css: ${token} is not a token of @handijitcom/ui`);
const colours = css.match(/#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|lab)\(/gi);
if (colours !== null)
  fail(
    `build/styles.css: a colour of its own (${[...new Set(colours)].join(", ")})`
  );

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const promised = new Set([manifest.main, manifest.module, manifest.types]);
const collect = (target) => {
  if (typeof target === "string") promised.add(target);
  else if (target !== null && typeof target === "object") {
    Object.values(target).forEach(collect);
  }
};
collect(manifest.exports);
collect(manifest.typesVersions);
for (const path of promised) {
  if (!existsSync(path))
    fail(`package.json promises ${path}, which the build lacks`);
}

if (failures.length > 0) {
  for (const message of failures) console.error(`verify-build: ${message}`);
  process.exit(1);
}
console.log(
  `verify-build: ${Object.keys(ALLOWED_IMPORTS).length} entries, 1 stylesheet on ${tokens.size} design tokens, ${promised.size} promised paths OK`
);
