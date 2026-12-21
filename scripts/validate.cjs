const { FullValidationProcessor, SchemaValidator } = require('@forge/manifest');
const { existsSync } = require('node:fs');

// @forge/manifest 13.11.0 knows the Rovo modules but lacks app.rovo.
// https://developer.atlassian.com/platform/forge/manifest-reference/#rovo-metadata
// Replace only the schema step on this processor. Leave the original YAML,
// Forge's shared schema, and the full chain of semantic checks intact.
class LocalProcessor extends FullValidationProcessor {
  constructor() {
    super({});
    const schema = structuredClone(require('@forge/manifest/schema.json'));
    const properties = schema.definitions.AppSchema.properties;
    if (Object.hasOwn(properties, 'rovo')) return;
    const nonblank = { type: 'string', pattern: '\\S' };
    properties.rovo = {
      type: 'object',
      additionalProperties: false,
      required: ['tag', 'description', 'keywords'],
      properties: {
        tag: { ...nonblank, maxLength: 8 },
        description: { ...nonblank, maxLength: 100 },
        keywords: { type: 'array', minItems: 1, items: nonblank },
      },
    };
    const index = this.validators.findIndex(step => step instanceof SchemaValidator);
    if (index < 0) throw new Error('Expected the Forge schema validator.');
    this.validators[index] = new SchemaValidator(schema);
  }
}

const processor = new LocalProcessor();

async function validateManifest(file) {
  const result = await processor.process(file);
  if (!result.success) {
    const details = (result.errors ?? []).map(error => error.message);
    throw new Error([...details, 'Forge manifest validation failed.'].join('\n'));
  }
  for (const warning of result.errors ?? []) console.error(warning.message);
  const { app, modules } = result.manifestObject.yamlContent;
  if ((modules?.['rovo:skill'] || modules?.['rovo:mcp']) && !app.rovo) {
    throw new Error('app.rovo is required for rovo:skill and rovo:mcp modules.');
  }
  if (app.rovo && [...app.rovo.keywords.join('')].length > 50) {
    throw new Error('app.rovo.keywords must total at most 50 characters.');
  }
}

async function main() {
  await validateManifest();
  if (!existsSync('ui/dist/index.html')) throw new Error('Run npm run build first.');
  console.log('Forge manifest and Custom UI entry point verified locally.');
}
module.exports = { validateManifest };
if (require.main === module) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
