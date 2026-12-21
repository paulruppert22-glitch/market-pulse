import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'public', 'icons');
fs.mkdirSync(outDir, { recursive: true });

function iconSvg() {
  return `
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#12253d"/>
      <stop offset="0.55" stop-color="#0a1421"/>
      <stop offset="1" stop-color="#060b13"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="46%" r="55%">
      <stop offset="0" stop-color="#5bd8ff" stop-opacity="0.22"/>
      <stop offset="0.65" stop-color="#5bd8ff" stop-opacity="0.04"/>
      <stop offset="1" stop-color="#5bd8ff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="pulse" x1="92" y1="250" x2="420" y2="250" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#5bd8ff"/>
      <stop offset="0.55" stop-color="#48e8d0"/>
      <stop offset="1" stop-color="#22e39b"/>
    </linearGradient>
    <filter id="blur" x="-20%" y="-40%" width="140%" height="180%">
      <feGaussianBlur stdDeviation="14"/>
    </filter>
    <pattern id="grid" width="64" height="64" patternUnits="userSpaceOnUse">
      <path d="M64 0H0V64" fill="none" stroke="#b9d8ff" stroke-opacity="0.045" stroke-width="2"/>
    </pattern>
  </defs>
  <rect width="512" height="512" fill="url(#bg)"/>
  <rect width="512" height="512" fill="url(#grid)"/>
  <rect width="512" height="512" fill="url(#glow)"/>
  <rect x="18" y="18" width="476" height="476" rx="108" fill="none" stroke="#9ddfff" stroke-opacity="0.12" stroke-width="3"/>
  <path d="M92 292H158L194 230L236 336L282 194L324 276L356 250H420" fill="none" stroke="#3ee8c0" stroke-opacity="0.38" stroke-width="36" stroke-linecap="round" stroke-linejoin="round" filter="url(#blur)"/>
  <path d="M92 292H158L194 230L236 336L282 194L324 276L356 250H420" fill="none" stroke="url(#pulse)" stroke-width="26" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="420" cy="250" r="17" fill="#eafff8"/>
  <circle cx="420" cy="250" r="17" fill="none" stroke="#22e39b" stroke-opacity="0.5" stroke-width="8"/>
</svg>`;
}

const svgBuffer = Buffer.from(iconSvg());
const targets = [
  { file: 'icon-192.png', size: 192 },
  { file: 'icon-512.png', size: 512 },
  { file: 'icon-maskable-512.png', size: 512 },
  { file: 'apple-touch-icon.png', size: 180 },
];

for (const target of targets) {
  await sharp(svgBuffer).resize(target.size, target.size).png().toFile(path.join(outDir, target.file));
  console.log(`Generated public/icons/${target.file} (${target.size}x${target.size})`);
}
