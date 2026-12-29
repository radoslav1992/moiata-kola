/**
 * Еднократно генериране на PWA иконите от public/favicon.svg.
 * Пуска се ръчно при промяна на логото: node scripts/icons.mjs
 *
 * favicon.svg е квадрат в зеленото на пътния знак с табела в средата. Тук се
 * слага върху плътен фон в същия цвят. При maskable вариантите е по-малък:
 * безопасната зона на Android са централните ~80%.
 */
import { readFileSync, writeFileSync } from "node:fs";

const { default: sharp } = await import("sharp");
const svg = readFileSync("public/favicon.svg");
const BG = "#00603a"; // зеленото на пътния знак (--color-sign)

async function icon(size, signWidth, out) {
  const sign = await sharp(svg, { density: 72 * (signWidth / 64) }).resize({ width: signWidth }).png().toBuffer();
  const png = await sharp({
    create: { width: size, height: size, channels: 4, background: BG },
  })
    .composite([{ input: sign, gravity: "centre" }])
    .png()
    .toBuffer();
  writeFileSync(`public/${out}`, png);
  console.log(`✓ public/${out} (${size}×${size})`);
}

await icon(180, 180, "apple-touch-icon.png");
await icon(192, 192, "icon-192.png");
await icon(512, 512, "icon-512.png");
// maskable: табелата заема ~72% от ширината
await icon(192, 164, "icon-192-maskable.png");
await icon(512, 438, "icon-512-maskable.png");
