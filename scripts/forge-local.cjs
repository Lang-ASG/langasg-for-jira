// Use the exact local toolchain installed with the pinned Forge CLI. Scope this
// to client-side checks. Remote app registration and validation need forge lint.
const { createRequire } = require('node:module');
const { rmSync } = require('node:fs');
const { join } = require('node:path');
const fromCLI = createRequire(require.resolve('@forge/cli/package.json'));
const { lint, problemCount, reportLintResults } = fromCLI('@forge/lint');
const { ConfigFile, FileSystemReader, FileSystemWriter } = fromCLI('@forge/cli-shared');
const { getEntryPoints, getNodeBundler, getWrapperProvider } = fromCLI('@forge/bundler');

async function main() {
  const fileSystemReader = new FileSystemReader();
  const config = new ConfigFile(fileSystemReader, new FileSystemWriter());
  const files = await fileSystemReader.recursiveReadDir('./src', ['node_modules']);
  // Skip the remote runtime deprecation feed during the local check.
  const flags = { getDeprecatedRuntimes: async () => [] };
  const results = await lint(files, await config.readConfig(), 'development', console, flags,
    { linter: { mode: 'client-side' } });
  const { errors, warnings, approvals } = problemCount(results);
  if (errors || warnings || approvals) reportLintResults(console, results);
  if (errors || approvals) throw new Error('Local Forge lint failed.');
  console.log('Local Forge lint passed (' + warnings + ' warnings).');
  const handlers = await config.getAppHandlers();
  const bundler = getNodeBundler(console, getWrapperProvider({ fileSystemReader }), config);
  const { outputDir } = await bundler.bundle({
    appDirectory: process.cwd(), entryPoints: getEntryPoints(handlers),
  });
  try {
    for (const handler of handlers) {
      const entry = require(join(outputDir, handler.module + '.cjs'));
      if (typeof entry[handler.func] !== 'function') throw new Error('Missing export ' + handler.func);
      console.log('Bundled ' + handler.module + '.' + handler.func);
    }
  } finally {
    // This directory is allocated for this build by Forge's default bundler.
    if (outputDir.split(/[\\/]/).pop().startsWith('forge-dist-')) rmSync(outputDir, { recursive: true, force: true });
  }
}
main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
