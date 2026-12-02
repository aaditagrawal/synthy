// Package the transparent Synthy render into the full-color and tinted launcher layers.
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const master = join(root, 'design/icon/synthy-master.png');
const output = join(root, 'assets/images');
const dark = '#171717';

function render(name: string, args: string[]) {
  const proc = Bun.spawnSync(['convert', ...args, '-strip', 'PNG32:' + join(output, name + '.png')]);
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
}

// Crop the empty margins on the master and drop low-opacity fringe before resampling.
const art = [master, '-crop', '797x960+228+187', '+repage', '-channel', 'A', '-level', '8%,100%', '+channel'];
function centered(span: number, canvas: number, background: string) {
  return [...art, '-resize', span + 'x' + span, '-gravity', 'center', '-background', background, '-extent', canvas + 'x' + canvas];
}
const foreground = centered(556, 1024, 'none');
render('android-icon-foreground', foreground);
render('android-icon-monochrome', [...foreground, '-channel', 'RGB', '-evaluate', 'set', '100%', '+channel']);
render('android-icon-background', ['-size', '1024x1024', 'xc:' + dark]);
render('icon', [...centered(748, 1024, dark), '-alpha', 'remove']);
render('splash-icon', centered(438, 512, 'none'));
render('favicon', [...centered(54, 64, dark), '-alpha', 'remove']);
