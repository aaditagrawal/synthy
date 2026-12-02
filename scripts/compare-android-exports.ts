// Compare production Expo Android exports. Hermes bytes are stored in the APK;
// exported asset bytes are raw, so use apk-size.py for the final APK measurement.+// bun scripts/compare-android-exports.ts BEFORE_DIR AFTER_DIR
import { resolve } from 'node:path';

interface ExportMetadata {
  fileMetadata: { android: { bundle: string; assets: { path: string; ext: string }[] } };
}
interface SourceMap { sources: string[] }

async function inspect(directory: string) {
  const root = resolve(directory);
  const metadata: ExportMetadata = await Bun.file(resolve(root, 'metadata.json')).json();
  const android = metadata.fileMetadata.android;
  const bundle = Bun.file(resolve(root, android.bundle));
  if (!await bundle.exists()) throw new Error(`Missing Android bytecode: ${bundle.name}`);
  const sourceMap: SourceMap = await Bun.file(`${bundle.name}.map`).json();
  const assets = [...new Set(android.assets.map(asset => asset.path))];
  let assetBytes = 0;
  for (const asset of assets) {
    const file = Bun.file(resolve(root, asset));
    if (!await file.exists()) throw new Error(`Missing exported asset: ${asset}`);
    assetBytes += file.size;
  }
  return { root, bytecodeBytes: bundle.size, assetBytes, assetCount: assets.length,
    moduleCount: sourceMap.sources.length, modules: new Set(sourceMap.sources), assets: new Set(assets) };
}

const [beforePath, afterPath] = process.argv.slice(2);
if (!beforePath || !afterPath) throw new Error('Usage: bun scripts/compare-android-exports.ts BEFORE_DIR AFTER_DIR');
const before = await inspect(beforePath);
const after = await inspect(afterPath);
const summary = ({ root, bytecodeBytes, assetBytes, assetCount, moduleCount }: Awaited<ReturnType<typeof inspect>>) =>
  ({ root, bytecodeBytes, assetBytes, assetCount, moduleCount });
console.log(JSON.stringify({
  before: summary(before), after: summary(after),
  bytecodeReductionBytes: before.bytecodeBytes - after.bytecodeBytes,
  bytecodeReductionPercent: (1 - after.bytecodeBytes / before.bytecodeBytes) * 100,
  rawAssetReductionBytes: before.assetBytes - after.assetBytes,
  removedModules: [...before.modules].filter(module => !after.modules.has(module)),
  addedModules: [...after.modules].filter(module => !before.modules.has(module)),
  removedAssets: [...before.assets].filter(asset => !after.assets.has(asset)),
}, null, 2));
