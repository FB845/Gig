// Where Chromium lives. CHROMIUM overrides; otherwise the first one found.
import fs from 'node:fs';
import path from 'node:path';

function find() {
  if (process.env.CHROMIUM) return process.env.CHROMIUM;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
  const dirs = fs.existsSync(root) ? fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse() : [];
  const tries = [
    path.join(root, 'chromium'),
    ...dirs.flatMap((d) => [path.join(root, d, 'chrome-linux64/chrome'), path.join(root, d, 'chrome-linux/chrome')]),
    '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  return tries.find((p) => fs.existsSync(p) && fs.statSync(p).isFile());
}
export const CHROME = find();
