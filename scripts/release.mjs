// Pakai: npm run release -- "catatan rilis"   (versi diambil dari package.json)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const config = JSON.parse(readFileSync('capacitor.config.json', 'utf8'));
if (!readFileSync('public/app.js', 'utf8').includes(`CURRENT_VERSION = '${version}'`)) {
  throw new Error('CURRENT_VERSION di app.js tidak sama dengan package.json');
}
if (!config.plugins.CapacitorUpdater.publicKey || !existsSync('.capgo_key_v2')) {
  throw new Error('Kunci signing belum ada. Jalankan: npx @capgo/cli@8.125.0 key create');
}

const capgo = (...args) => {
  const out = execFileSync('npx', ['-y', '@capgo/cli@8.125.0', ...args, '--json'], { encoding: 'utf8' });
  return JSON.parse(out.slice(out.indexOf('{')));
};

execFileSync('npm', ['run', 'vendor'], { stdio: 'inherit' });
const zipName = `dist-${version}.zip`;
const zip = capgo('bundle', 'zip', config.appId, '--path', 'public', '--bundle', version, '--name', zipName);
const enc = capgo('bundle', 'encrypt', zipName, zip.checksum);

writeFileSync('version.json', JSON.stringify({
  version,
  url: `https://raw.githubusercontent.com/fazstudio/jadwal-harian/main/${enc.filename}`,
  checksum: enc.checksum,
  sessionKey: enc.ivSessionKey,
  notes: process.argv[2] || `Versi ${version}`,
}, null, 2) + '\n');
console.log(`Commit: version.json dan ${enc.filename}`);
