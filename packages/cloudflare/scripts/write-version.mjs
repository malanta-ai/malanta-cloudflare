// Writes package.json's version into src/version.js. Runs from the "version" script, so `npm version <x>`
// keeps the two equal; a test checks they match.
import { readFileSync, writeFileSync } from "node:fs";
const dir = new URL("../", import.meta.url);
const { version } = JSON.parse(readFileSync(new URL("package.json", dir), "utf8"));
writeFileSync(new URL("src/version.js", dir),
  `// The package version, kept equal to package.json by \`npm version\` (scripts/write-version.mjs).\nexport const VERSION = "${version}";\n`);
console.log(`src/version.js: ${version}`);
