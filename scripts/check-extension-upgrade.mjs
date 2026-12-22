import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { assessHostVersions, distributionManifest } from '../resources/extension-runtime/package-contract.ts';
import { assertManifestToolInputs } from '../resources/extension-runtime/tool-input-contract.ts';
import { assessViews, profileSchema, viewRequirements } from '../app/shared/extension-compatibility.ts';

function json(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error(`Invalid manifest: ${file}`);
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

const [profilePath, ...roots] = process.argv.slice(2);
if (!profilePath || !roots.length) throw new Error('Usage: node scripts/check-extension-upgrade.mjs <target-profile.json> <.pi-or-resources> [...]');
const profile = profileSchema.parse(json(profilePath));
const issues = [], deviceChecks = [];
let checked = 0;
for (const root of new Set(roots.map(path => resolve(path)))) {
  if (!lstatSync(root).isDirectory()) throw new Error(`Invalid installation root: ${root}`);
  for (const [folder, kind, entry] of [['apps', 'app', 'app.json'], ['extensions', 'plugin', 'plugin.json'], ['skills', 'skill', 'SKILL.md']]) {
    const base = join(root, folder);
    if (!existsSync(base)) continue;
    if (!lstatSync(base).isDirectory()) throw new Error(`Invalid installation directory: ${base}`);
    for (const item of readdirSync(base, { withFileTypes: true })) {
      if (!item.isDirectory() || item.name.startsWith('.')) continue;
      const path = join(base, item.name), distribution = join(path, 'pinory-package.json'), manifest = join(path, entry);
      if (!existsSync(distribution) && !existsSync(manifest)) continue;
      checked++;
      try {
        const reasons = [];
        if (existsSync(distribution)) {
          const pkg = distributionManifest.parse(json(distribution));
          if (pkg.kind !== kind) throw new Error('Unexpected package kind');
          reasons.push(...assessHostVersions(pkg.requirements, profile).reasons);
        }
        if (!lstatSync(manifest).isFile()) throw new Error('Invalid entry');
        const declaration = kind === 'skill' ? undefined : json(manifest);
        if (kind === 'app') {
          const result = assessViews(viewRequirements.parse(declaration.apps), profile);
          reasons.push(...result.reasons);
          if (result.deviceChecks) deviceChecks.push({ path, views: result.deviceChecks });
        }
        if (kind !== 'skill') {
          try { assertManifestToolInputs(declaration); }
          catch (error) { reasons.push(error.message); }
        }
        if (reasons.length) issues.push({ path, reasons });
      } catch (error) {
        issues.push({ path, reasons: [error.message] });
      }
    }
  }
}
console.log(JSON.stringify({ target: profile.pinoryVersion, checked, issues, deviceChecks }, null, 2));
if (issues.length) process.exitCode = 1;
