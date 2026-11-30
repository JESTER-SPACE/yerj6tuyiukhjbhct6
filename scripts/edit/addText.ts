import { Resvg } from '@resvg/resvg-js';
import { execFile } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import { mkdirSync, unlinkSync } from 'fs';
import path from 'path';
import { promisify } from 'util';
import sharp from 'sharp';
import fontkit from 'fontkit';

const execFileAsync = promisify(execFile);

interface TextEmoji {
  text: string;
  emoji: string | null;
}

const WIDTH = 1080;
const HEIGHT = 420;
const CANVAS_WIDTH = 1080;
const CANVAS_HEIGHT = 1920;
const FONT_SIZE = 60;
const LETTER_SPACING = 2;
const LINE_HEIGHT = 1.05;
const TEXT_X = 20;
const TEXT_Y = 140;
const EMOJI_SIZE = 64;
const EMOJI_GAP = 12;
const GAP_ABOVE_VIDEO = 24;

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function splitTextAndEmoji(line: string): TextEmoji {
  const emojiRegex =
    /((?:\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\p{Emoji_Modifier})?)*)+)$/u;

  const match = line.match(emojiRegex);

  if (!match || match.index === undefined) {
    return { text: line, emoji: null };
  }

  return {
    text: line.slice(0, match.index).trimEnd(),
    emoji: match[1],
  };
}

function getTwemojiCodepoints(emoji: string): string {
  return Array.from(emoji)
    .map((char) => char.codePointAt(0)!.toString(16))
    .filter((code) => code !== 'fe0e')
    .join('-');
}

async function fetchTwemoji(emoji: string): Promise<Buffer> {
  const codepoints = getTwemojiCodepoints(emoji);
  const url = `https://cdnjs.cloudflare.com/ajax/libs/twemoji/14.0.2/72x72/${codepoints}.png`;

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `Failed to download emoji "${emoji}": HTTP ${response.status}. URL: ${url}`,
    );
  }

  return Buffer.from(await response.arrayBuffer());
}

function measureTextWidth(text: string, fontPath: string): number {
  if (!text) return 0;

  const loadedFont = fontkit.openSync(fontPath);
  const font =
    'unitsPerEm' in loadedFont ? loadedFont : loadedFont.fonts[0];

  if (!font) {
    throw new Error(`No usable font found at ${fontPath}`);
  }

  const scale = FONT_SIZE / font.unitsPerEm;
  let advanceWidth = 0;

  for (const char of text) {
    const glyph = font.glyphForCodePoint(char.codePointAt(0)!);
    advanceWidth += glyph.advanceWidth * scale;
  }

  const characterCount = Array.from(text).length;
  const spacing = Math.max(0, characterCount - 1) * LETTER_SPACING;

  return advanceWidth + spacing;
}

// Find the exact lowest non-transparent pixel row inside the generated hook PNG.
async function getContentBottomY(pngBuffer: Buffer): Promise<number> {
  const { data, info } = await sharp(pngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;
  for (let y = height - 1; y >= 0; y--) {
    const rowStart = y * width * channels;
    for (let x = 0; x < width; x++) {
      const alpha = data[rowStart + x * channels + 3];
      if (alpha > 10) {
        return y + 1;
      }
    }
  }

  return HEIGHT;
}

async function generateTitlePng(
  hookJson: string,
  outputPath: string,
): Promise<number> {
  const hook: { lines: string[] } = JSON.parse(hookJson);
  const fontPath = path.resolve('fonts', 'InterDisplay-ExtraBold.ttf');
  const lines = hook.lines.map((line) => splitTextAndEmoji(line));

  const tspanLines = lines
    .map(({ text }, index) => {
      const safeText = escapeXml(text.toUpperCase());
      const dy = index === 0 ? '0' : `${LINE_HEIGHT}em`;
      return `<tspan x="${TEXT_X}" dy="${dy}">${safeText}</tspan>`;
    })
    .join('');

  const svgContent = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${WIDTH}" height="${HEIGHT}"
     viewBox="0 0 ${WIDTH} ${HEIGHT}"
     xmlns="http://www.w3.org/2000/svg">
  <rect width="${WIDTH}" height="${HEIGHT}" fill="none"/>
  <style>
    text {
      font-family: "Inter Display", sans-serif;
      font-size: ${FONT_SIZE}px;
      font-weight: 800;
      fill: #000000;
      letter-spacing: ${LETTER_SPACING}px;
      text-anchor: start;
    }
  </style>
  <text x="${TEXT_X}" y="${TEXT_Y}">${tspanLines}</text>
</svg>`;

  const resvg = new Resvg(svgContent, {
    fitTo: { mode: 'width', value: WIDTH },
    font: {
      fontFiles: [fontPath],
      loadSystemFonts: true,
      defaultFontFamily: 'Inter Display',
    },
  });

  const textBuffer = Buffer.from(resvg.render().asPng());
  const overlays: import('sharp').OverlayOptions[] = [];

  for (let index = 0; index < lines.length; index++) {
    const { text, emoji } = lines[index];
    if (!emoji) continue;

    const emojiBuffer = await fetchTwemoji(emoji);
    const emojiPng = await sharp(emojiBuffer)
      .resize(EMOJI_SIZE, EMOJI_SIZE, { fit: 'contain' })
      .png()
      .toBuffer();

    const textWidth = measureTextWidth(text.toUpperCase(), fontPath);
    const left = Math.round(
      TEXT_X + textWidth + (text.length > 0 ? EMOJI_GAP : 0),
    );
    const baseline = TEXT_Y + index * FONT_SIZE * LINE_HEIGHT;
    const top = Math.round(baseline - EMOJI_SIZE + 8);

    if (
      left < 0 ||
      left + EMOJI_SIZE > WIDTH ||
      top < 0 ||
      top + EMOJI_SIZE > HEIGHT
    ) {
      console.warn(
        `Emoji "${emoji}" falls outside the title canvas on line ${index + 1}.`,
      );
      continue;
    }

    overlays.push({ input: emojiPng, left, top });
  }

  const finalPngBuffer = await sharp(textBuffer)
    .composite(overlays)
    .png()
    .toBuffer();

  await sharp(finalPngBuffer).toFile(outputPath);
  return getContentBottomY(finalPngBuffer);
}

async function getVideoDimensions(
  videoPath: string,
): Promise<{ width: number; height: number }> {
  const { stderr } = await execFileAsync(ffmpegPath!, [
    '-i',
    videoPath,
    '-f',
    'null',
    '-',
  ]).catch((err) => ({ stderr: err.stderr ?? '' }));

  const match = stderr.match(/Video:[^\n]*?(\d{2,5})x(\d{2,5})/);
  if (!match) {
    throw new Error(`Could not detect video dimensions for ${videoPath}`);
  }

  return {
    width: Number(match[1]),
    height: Number(match[2]),
  };
}

export async function processTextPipeline({
  videoPath,
  hook,
}: {
  videoPath: string;
  hook: string;
}) {
  console.log('RUNNING TEXT PIPELINE');

  const tempDir = path.resolve('scripts', 'temp');
  const outputPath = path.resolve(tempDir, `temp_output_${Date.now()}.mp4`);
  const tempPngPath = path.resolve(tempDir, `temp_png_${Date.now()}.png`);

  mkdirSync(tempDir, { recursive: true });

  const { width: srcWidth, height: srcHeight } =
    await getVideoDimensions(videoPath);

  const rawScaledHeight = (CANVAS_WIDTH / srcWidth) * srcHeight;
  const scaledHeight = Math.round(rawScaledHeight / 2) * 2;
  const videoTopY = Math.round((CANVAS_HEIGHT - scaledHeight) / 2);

  const contentBottomY = await generateTitlePng(hook, tempPngPath);
  const overlayY = Math.max(
    10,
    videoTopY - GAP_ABOVE_VIDEO - contentBottomY,
  );

  const filterGraph =
    `[0:v]scale=${CANVAS_WIDTH}:-2[scaled];` +
    `[scaled]pad=${CANVAS_WIDTH}:${CANVAS_HEIGHT}:(ow-iw)/2:(oh-ih)/2:white[canvas];` +
    `[canvas][1:v]overlay=x=0:y=${overlayY}[outv]`;

  const args = [
    '-i',
    videoPath,
    '-i',
    tempPngPath,
    '-filter_complex',
    filterGraph,
    '-map',
    '[outv]',
    '-map',
    '0:a?',
    '-c:a',
    'copy',
    '-y',
    outputPath,
  ];

  await execFileAsync(ffmpegPath!, args);

  unlinkSync(tempPngPath);
  unlinkSync(videoPath);

  return outputPath;
}