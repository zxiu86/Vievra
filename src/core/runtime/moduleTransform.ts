export function resolveRelativeModulePath(fromFile: string, spec: string): string {
  const cleanSpec = spec.replace(/\\/g, '/').replace(/^\.\//, '');
  const dirParts = fromFile.split('/').slice(0, -1);
  for (const part of cleanSpec.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') dirParts.pop();
    else dirParts.push(part);
  }
  return dirParts.join('/');
}

/**
 * Lightweight ES-module/CommonJS transformer so multi-file JavaScript modules
 * (including standard relative `import` / `export` across workspace or extension files)
 * run natively in the browser without modifying user Three.js logic or inventing APIs.
 */
export function transformJsModuleSource(source: string): string {
  let code = source;

  // Allow standard `import * as THREE from 'three'` and `import { ... } from 'three'`
  code = code.replace(
    /^\s*import\s+\*\s+as\s+THREE\s+from\s+['"]three['"]\s*;?/gm,
    '/* THREE provided by runtime */',
  );
  code = code.replace(
    /^\s*import\s+THREE\s+from\s+['"]three['"]\s*;?/gm,
    '/* THREE provided by runtime */',
  );
  code = code.replace(
    /^\s*import\s+\{([^}]+)\}\s+from\s+['"]three['"]\s*;?/gm,
    (_m, specifiers) => {
      const mapped = specifiers
        .split(',')
        .map((s: string) => s.trim().replace(/\s+as\s+/g, ': '))
        .filter(Boolean)
        .join(', ');
      return mapped ? `const { ${mapped} } = THREE;` : '';
    },
  );

  // Allow official Three.js addons imports when available
  code = code.replace(
    /^\s*import\s+\{([^}]+)\}\s+from\s+['"](three\/(?:addons|examples\/jsm)\/[^'"]+)['"]\s*;?/gm,
    (_m, specifiers, spec) => {
      const mapped = specifiers
        .split(',')
        .map((s: string) => s.trim().replace(/\s+as\s+/g, ': '))
        .filter(Boolean)
        .join(', ');
      return `const { ${mapped} } = __require(${JSON.stringify(spec)});`;
    },
  );
  code = code.replace(
    /^\s*import\s+\*\s+as\s+(\w+)\s+from\s+['"](three\/(?:addons|examples\/jsm)\/[^'"]+)['"]\s*;?/gm,
    (_m, nsName, spec) => `const ${nsName} = __require(${JSON.stringify(spec)});`,
  );

  // Transform relative ES imports: default, namespace, named, side-effect
  code = code.replace(
    /^\s*import\s+(\w+)\s+from\s+['"](\.[^'"]+)['"]\s*;?/gm,
    (_m, defName, spec) =>
      `const ${defName} = (__require(${JSON.stringify(spec)}).default !== undefined ? __require(${JSON.stringify(spec)}).default : __require(${JSON.stringify(spec)}));`,
  );
  code = code.replace(
    /^\s*import\s+\*\s+as\s+(\w+)\s+from\s+['"](\.[^'"]+)['"]\s*;?/gm,
    (_m, nsName, spec) => `const ${nsName} = __require(${JSON.stringify(spec)});`,
  );
  code = code.replace(
    /^\s*import\s+\{([^}]+)\}\s+from\s+['"](\.[^'"]+)['"]\s*;?/gm,
    (_m, specifiers, spec) => {
      const mapped = specifiers
        .split(',')
        .map((s: string) => s.trim().replace(/\s+as\s+/g, ': '))
        .filter(Boolean)
        .join(', ');
      return `const { ${mapped} } = __require(${JSON.stringify(spec)});`;
    },
  );
  code = code.replace(
    /^\s*import\s+['"](\.[^'"]+)['"]\s*;?/gm,
    (_m, spec) => `__require(${JSON.stringify(spec)});`,
  );

  // Collect exported names before stripping `export` keywords
  const exportedNames: string[] = [];
  const fnExportRe = /\bexport\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g;
  let match: RegExpExecArray | null;
  while ((match = fnExportRe.exec(source)) !== null) {
    exportedNames.push(match[1]);
  }
  const varExportRe = /\bexport\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g;
  while ((match = varExportRe.exec(source)) !== null) {
    exportedNames.push(match[1]);
  }
  const classExportRe = /\bexport\s+class\s+([A-Za-z_$][\w$]*)/g;
  while ((match = classExportRe.exec(source)) !== null) {
    exportedNames.push(match[1]);
  }

  const namedExportLines: string[] = [];
  code = code.replace(/^\s*export\s+\{([^}]+)\}\s*;?/gm, (_m, specifiers) => {
    for (const rawSpec of specifiers.split(',')) {
      const trimmed = rawSpec.trim();
      if (!trimmed) continue;
      const parts = trimmed.split(/\s+as\s+/);
      const localName = parts[0].trim();
      const exportName = (parts[1] ?? parts[0]).trim();
      if (localName && exportName) {
        namedExportLines.push(
          `if (typeof ${localName} !== 'undefined') exports.${exportName} = ${localName};`,
        );
      }
    }
    return '';
  });

  code = code.replace(
    /\bexport\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
    (_m, asyncKw = '', fnName) => `${asyncKw}function ${fnName}`,
  );
  code = code.replace(/\bexport\s+(const|let|var)\s+([A-Za-z_$][\w$]*)/g, '$1 $2');
  code = code.replace(/\bexport\s+class\s+([A-Za-z_$][\w$]*)/g, 'class $1');

  // Transform `export default ...`
  code = code.replace(/\bexport\s+default\s+/g, 'const __defaultExport = ');

  const exportLines = exportedNames
    .map((n) => `if (typeof ${n} !== 'undefined') exports.${n} = ${n};`)
    .concat(namedExportLines)
    .join('\n');

  return `
    "use strict";
    const { THREE, scene, camera, renderer, controls, files, onUpdate, onDispose } = __runtime;
    ${code}
    ${exportLines}
    if (typeof __defaultExport !== 'undefined') {
      exports.default = __defaultExport;
    }
    if (typeof activate === 'function' && !exports.activate) exports.activate = activate;
    if (typeof deactivate === 'function' && !exports.deactivate) exports.deactivate = deactivate;
  `;
}
