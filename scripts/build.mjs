// Copies the shared code where it's needed, after you change src/:
//   plugin/src/sign.js and zip.js   the plugin ships its own copies
//   site/shared/engine.js           the demo runs the server's code in the browser
// Don't edit the copies; run "npm run build".
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const MODULES = ['sign', 'zip', 'store', 'api', 'sim'];
const PLUGIN_MODULES = ['sign', 'zip'];
const NOTE = '// Copied from src/ by scripts/build.mjs. Don\'t edit this copy; run "npm run build".\n';

export function pluginCopy(name) { return NOTE + fs.readFileSync(path.join(root, 'src', `${name}.js`), 'utf8'); }

export function browserEngine() {
  const all = [...MODULES, 'core'];
  const parts = all.map((name) => {
    let src = fs.readFileSync(name === 'core' ? path.join(root, 'plugin/src/core.js') : path.join(root, 'src', `${name}.js`), 'utf8');
    const names = [...src.matchAll(/^export (?:const|async function|function|class) (\w+)/gm)].map((m) => m[1]);
    src = src
      .replace(/^import \{([^}]+)\} from '\.\/(\w+)\.js';$/gm, (_, list, mod) => `const {${list}} = mods.${mod};`)
      .replace(/^export \{[^}]*\};$/gm, '')
      .replace(/^export /gm, '');
    if (/^\s*(import|export)\b/m.test(src)) throw new Error(`${name}.js has an import or export that this build can't join.`);
    return `mods.${name} = (function () {\n${src}\nreturn { ${names.join(', ')} };\n})();`;
  });
  return `// Made from src/ and plugin/src/core.js by scripts/build.mjs. Don't edit this copy; run "npm run build".\n(function () {\n'use strict';\nvar mods = {};\n${parts.join('\n')}\nwindow.SlipstreamEngine = mods;\n})();\n`;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const n of PLUGIN_MODULES) fs.writeFileSync(path.join(root, 'plugin/src', `${n}.js`), pluginCopy(n));
  fs.mkdirSync(path.join(root, 'site/shared'), { recursive: true });
  fs.writeFileSync(path.join(root, 'site/shared/engine.js'), browserEngine());
  console.log('plugin/src/sign.js, plugin/src/zip.js, site/shared/engine.js');
}
