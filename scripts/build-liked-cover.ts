// Rasterize the Liked Songs mark (src/ui/likedCover.ts) into the Android Auto Liked tab icon.
// Run: bun scripts/build-liked-cover.ts   (needs google-chrome or chromium and ImageMagick `convert`)
//
// "Liked songs" is a root child of the car browse tree, which Android Auto shows as a navigation
// tab; tab icons must be monochrome (preferably white). The icon is the in-app cover's silver
// heart with its engraved groove cut through as transparency, so it survives host tinting.
// The car loads it through an android.resource:// URI and decodes a bitmap, hence a PNG.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { likedGlyphSvg } from '../src/ui/likedCover';

/** 48 dp at xxxhdpi; Android scales it down for lower densities. */
const SIZE = 192;
const root = resolve(import.meta.dir, '..');
const out = join(root, 'plugins/android-auto/res/drawable-xxxhdpi/synthy_liked_tab.png');

const browser = ['google-chrome', 'chromium', 'chromium-browser'].find((b) => Bun.which(b));
if (!browser) throw new Error('google-chrome or chromium is required');

const run = (cmd: string[]) => {
  const proc = Bun.spawnSync(cmd);
  if (proc.exitCode !== 0) throw new Error(`${cmd[0]} failed: ${proc.stderr.toString()}`);
};

const dir = mkdtempSync(join(tmpdir(), 'liked-tab-'));
try {
  const html = join(dir, 'glyph.html');
  const shot = join(dir, 'glyph.png');
  writeFileSync(html, `<html><body style="margin:0;background:#000">${likedGlyphSvg(SIZE).replace(/\n/g, '')}</body></html>`);
  // Headless Chrome's viewport is shorter than its window; render tall and crop the top square.
  run([browser, '--headless=new', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
    `--window-size=${SIZE},${SIZE + 200}`, `--screenshot=${shot}`, `file://${html}`]);
  // Luminance becomes alpha on pure white: white heart, transparent groove and background.
  run(['convert', shot, '-crop', `${SIZE}x${SIZE}+0+0`, '+repage', '-colorspace', 'Gray', '-alpha', 'copy',
    '-channel', 'RGB', '-evaluate', 'set', '100%', '+channel', '-strip', '-define', 'png:compression-level=9', `PNG32:${out}`]);
  console.log(`wrote ${out}`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
