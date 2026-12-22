import { readFile, writeFile, rename, rm, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';

// The site root contains <version>/SHA256SUMS and the original release archives.
// Generate a self-contained installer so a piped shell needs no referring URL.
const [directory, version, origin] = process.argv.slice(2);
if (process.argv.length !== 5 || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('Usage: node scripts/installation/prepare-online.mjs <release-site-directory> <version> <public-base-url>');
}
const base = new URL(origin);
const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
if ((base.protocol !== 'https:' && !(local && base.protocol === 'http:')) ||
    base.username || base.password || base.search || base.hash || !/^[A-Za-z0-9._~:/[\]-]+$/.test(base.href)) {
    throw new Error('Use a plain HTTPS release URL (HTTP loopback is allowed for local testing).');
}
const root = resolve(directory);
const url = base.href.replace(/\/$/, '');
const manifest = await readFile(join(root, version, 'SHA256SUMS'), 'utf8');
const values = { VERSION: version, SOURCE: `${url}/${version}` };
for (const target of ['linux-x64', 'linux-arm64', 'macos-arm64', 'windows-x64', 'docker-x64']) {
    const file = `pinory-${version}-${target}.${target === 'windows-x64' ? 'zip' : 'tar.gz'}`;
    const hashes = manifest.split(/\r?\n/).map(line => /^([a-f0-9]{64}) {2}(\S+)$/.exec(line))
        .filter(entry => entry?.[2] === file);
    if (hashes.length !== 1 || !(await stat(join(root, version, file))).isFile()) throw new Error(`Missing or ambiguous release artifact: ${file}`);
    values[target.toUpperCase().replace('-', '_')] = hashes[0][1];
}
for (const name of ['install.sh', 'install.ps1']) {
    const template = await readFile(new URL(`./online/${name}.in`, import.meta.url), 'utf8');
    const script = template.replace(/\r\n/g, '\n').replace(/@([A-Z0-9_]+)@/g, (_, key) => {
        if (!Object.hasOwn(values, key)) throw new Error(`Unknown template token: ${key}`);
        return values[key];
    });
    for (const destination of [join(root, version, name), join(root, name)]) {
        const temporary = `${destination}.${randomUUID()}.tmp`;
        try {
            await writeFile(temporary, script, { flag: 'wx' });
            await rename(temporary, destination);
        } finally { await rm(temporary, { force: true }); }
    }
}
console.log(`Linux / macOS: curl -fsSL ${url}/install.sh | sh`);
console.log(`Windows PowerShell: irm ${url}/install.ps1 | iex`);
