import { readFileSync, writeFileSync } from 'node:fs';

// Inline the classic scripts in the same order as the source page.
const page = readFileSync(new URL('template.html', import.meta.url), 'utf8');
const bundle = page.replace(/<script src="([\w.-]+\.js)"><\/script>/g, (_, file) => {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  return `<script>\n// ---- ${file} ----\n${source}\n</script>`;
});
const bytes = Buffer.byteLength(bundle, 'utf8');
if (bytes >= 1_000_000) {
  throw new Error('The standalone forest must fit below 1 MB uncompressed.');
}
writeFileSync(new URL('../forest.html', import.meta.url), bundle);
writeFileSync(new URL('../docs/index.html', import.meta.url), bundle);
console.log(`Built forest.html and docs/index.html (${bytes} bytes each)`);
