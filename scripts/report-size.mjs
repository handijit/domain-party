import { existsSync, readFileSync } from "node:fs";
import { brotliCompressSync, gzipSync } from "node:zlib";

// The ES module of each entry is what a bundler reads; each has a gzip budget about 10 % over its
// size. The files ship unminified with their comments and the Turkish texts (the consumer's
// bundler minifies), so the budgets catch an accidentally bundled peer or a copy of another
// entry. The stylesheet ships as written.
const BUDGETS = {
  // 1.25.2 measured 35_300: the name an account takes from its card.
  "build/index.mjs": 35_900,
  // 1.25.2 measured 73_900: accounts that follow their card's name.
  "build/sqlite.mjs": 75_000,
  "build/react.mjs": 8_500,
  "build/testing.mjs": 5_600,
  "build/styles.css": 1_300,
};
const OUTPUTS = [
  ...Object.keys(BUDGETS),
  "build/index.cjs",
  "build/sqlite.cjs",
  "build/react.cjs",
  "build/testing.cjs",
  "build/index.d.ts",
  "build/sqlite.d.ts",
  "build/react.d.ts",
  "build/testing.d.ts",
];

const missing = OUTPUTS.filter((file) => !existsSync(file));
if (missing.length > 0) {
  console.error(
    `report-size: missing ${missing.join(", ")}; run "npm run build" first`
  );
  process.exit(1);
}

const formatBytes = (bytes) => `${(bytes / 1000).toFixed(2)} kB`;

const rows = OUTPUTS.map((file) => {
  const content = readFileSync(file);
  return {
    file,
    raw: content.length,
    gzip: gzipSync(content, { level: 9 }).length,
    brotli: brotliCompressSync(content).length,
  };
});

console.log("| File | Raw | Gzip | Brotli | Gzip budget |");
console.log("| --- | --- | --- | --- | --- |");
for (const { file, raw, gzip, brotli } of rows) {
  const budget = BUDGETS[file];
  console.log(
    `| \`${file}\` | ${formatBytes(raw)} | ${formatBytes(gzip)} | ${formatBytes(brotli)} | ${budget === undefined ? "" : formatBytes(budget)} |`
  );
}

const over = rows.filter(
  ({ file, gzip }) => BUDGETS[file] !== undefined && gzip > BUDGETS[file]
);
for (const { file, gzip } of over) {
  console.error(
    `report-size: ${file} is ${gzip} B gzip, over its ${BUDGETS[file]} B budget`
  );
}
if (over.length > 0) process.exit(1);
console.log("\nEvery entry is within its gzip budget.");
