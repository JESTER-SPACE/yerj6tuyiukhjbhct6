import { Resvg } from '@resvg/resvg-js';
import { execFile } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import { mkdirSync, unlinkSync } from 'fs';
import path from 'path';
import { promisify } from 'util';
import sharp from 'sharp';
import fontkit from 'fontkit';

const execFileAsync = promisify(execFile);

type HighlightStyle = 'none' | 'yellow' | 'red' | 'yellow_pill' | 'red_pill';

interface HookSegment {
  text: string;
  style: HighlightStyle;
}

interface StructuredHookLine {
  segments: HookSegment[];
  emoji: string | null;
}

interface StructuredHookPayload {
  lines: StructuredHookLine[];
}

interface TextEmoji {
  text: string;
  emoji: string | null;
}

const WIDTH = 1080;
const HEIGHT = 520;
const CANVAS_WIDTH = 1080;
const CANVAS_HEIGHT = 1920;
const FONT_SIZE = 60;
const LETTER_SPACING = 2;
const LINE_HEIGHT = 1.12;
const TEXT_X = 32;
const TEXT_Y = 140;
const EMOJI_SIZE = 64;
const EMOJI_GAP = 12;
const GAP_ABOVE_VIDEO = 24;
const SCAN_START_Y = 320;
const MAX_LINE_WIDTH = WIDTH - TEXT_X * 2; // 1016px safe printable width

const STYLE_COLORS: Record<
  HighlightStyle,
  { fill: string; pillFill: string | null }
> = {
  none: { fill: '#ffffff', pillFill: null },
  yellow: { fill: '#facc15', pillFill: null },
  red: { fill: '#ef4444', pillFill: null },
  yellow_pill: { fill: '#000000', pillFill: '#facc15' },
  red_pill: { fill: '#ffffff', pillFill: '#ef4444' },
};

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

function measureTextWidth(text: string, font: fontkit.Font): number {
  if (!text) return 0;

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

// Parse AI JSON or legacy { lines: string[] } and auto-wrap words by measured pixel width.
function buildWrappedLines(
  hookJson: string,
  font: fontkit.Font,
): { segments: HookSegment[]; emoji: string | null }[] {
  const cleaned = hookJson
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  const parsed = JSON.parse(cleaned) as
    | StructuredHookPayload
    | { lines: string[] };

  if (!Array.isArray(parsed.lines) || parsed.lines.length === 0) {
    throw new Error('Invalid hook JSON: missing non-empty "lines" array.');
  }

  // Flatten all segments and collect trailing emoji so we wrap strictly by pixel width.
  const flatTokens: { word: string; style: HighlightStyle }[] = [];
  let trailingEmoji: string | null = null;

  for (const entry of parsed.lines) {
    if (typeof entry === 'string') {
      const { text, emoji } = splitTextAndEmoji(entry);
      if (emoji) trailingEmoji = emoji;
      for (const word of text.trim().split(/\s+/).filter(Boolean)) {
        flatTokens.push({ word: word.toUpperCase(), style: 'none' });
      }
      continue;
    }

    if (entry.emoji) {
      trailingEmoji = entry.emoji;
    }

    for (const seg of entry.segments ?? []) {
      if (typeof seg?.text !== 'string') continue;
      const { text, emoji } = splitTextAndEmoji(seg.text);
      if (emoji) trailingEmoji = emoji;
      const style: HighlightStyle =
        seg.style && seg.style in STYLE_COLORS ? seg.style : 'none';

      for (const word of text.trim().split(/\s+/).filter(Boolean)) {
        flatTokens.push({ word: word.toUpperCase(), style });
      }
    }
  }

  const wrappedLines: { segments: HookSegment[]; emoji: string | null }[] = [];
  let currentLineTokens: { word: string; style: HighlightStyle }[] = [];
  let currentWidth = 0;
  const spaceWidth = measureTextWidth(' ', font);

  for (let i = 0; i < flatTokens.length; i++) {
    const token = flatTokens[i];
    const isLastToken = i === flatTokens.length - 1;
    const wordWidth = measureTextWidth(token.word, font);
    const addedWidth =
      currentLineTokens.length === 0 ? wordWidth : spaceWidth + wordWidth;

    // Reserve space for the emoji if this is the final word.
    const emojiReserve =
      isLastToken && trailingEmoji ? EMOJI_GAP + EMOJI_SIZE : 0;

    if (
      currentLineTokens.length > 0 &&
      currentWidth + addedWidth + emojiReserve > MAX_LINE_WIDTH
    ) {
      wrappedLines.push({
        segments: mergeAdjacentTokens(currentLineTokens),
        emoji: null,
      });
      currentLineTokens = [token];
      currentWidth = wordWidth;
    } else {
      currentLineTokens.push(token);
      currentWidth += addedWidth;
    }
  }

  if (currentLineTokens.length > 0 || trailingEmoji) {
    wrappedLines.push({
      segments:
        currentLineTokens.length > 0
          ? mergeAdjacentTokens(currentLineTokens)
          : [{ text: '', style: 'none' }],
      emoji: trailingEmoji,
    });
  }

  return wrappedLines;
}

// Merge consecutive words that share the same highlight style into clean segments.
function mergeAdjacentTokens(
  tokens: { word: string; style: HighlightStyle }[],
): HookSegment[] {
  const segments: HookSegment[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const { word, style } = tokens[i];
    const hasNext = i < tokens.length - 1;

    if (segments.length > 0 && segments[segments.length - 1].style === style) {
      segments[segments.length - 1].text +=
        (segments[segments.length - 1].text.endsWith(' ') ? '' : ' ') +
        word +
        (hasNext ? ' ' : '');
    } else {
      segments.push({
        text: word + (hasNext ? ' ' : ''),
        style,
      });
    }
  }

  return segments;
}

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

async function detectVideoTopY(
  videoPath: string,
  tempFramePath: string,
): Promise<number> {
  await execFileAsync(ffmpegPath!, [
    '-ss',
    '00:00:01',
    '-i',
    videoPath,
    '-frames:v',
    '1',
    '-vf',
    `scale=${CANVAS_WIDTH}:-2,pad=${CANVAS_WIDTH}:${CANVAS_HEIGHT}:(ow-iw)/2:(oh-ih)/2:white`,
    '-y',
    tempFramePath,
  ]);

  const { data, info } = await sharp(tempFramePath)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height, channels } = info;

  for (let y = Math.min(SCAN_START_Y, height - 1); y < height; y++) {
    const rowStart = y * width * channels;
    let nonUniformPixels = 0;

    const startX = Math.floor(width * 0.15);
    const endX = Math.floor(width * 0.85);
    const stepX = 4;

    for (let x = startX; x < endX; x += stepX) {
      const idx = rowStart + x * channels;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      const isNearWhite = r > 242 && g > 242 && b > 242;
      const isNearBlack = r < 15 && g < 15 && b < 15;
      const channelSpread = Math.max(r, g, b) - Math.min(r, g, b);

      if ((!isNearWhite && !isNearBlack) || channelSpread > 20) {
        nonUniformPixels++;
      }
    }

    if (nonUniformPixels >= 12) {
      return y;
    }
  }

  return Math.round(CANVAS_HEIGHT * 0.35);
}

async function generateTitlePng(
  hookJson: string,
  outputPath: string,
): Promise<number> {
  const fontPath = path.resolve('fonts', 'InterDisplay-ExtraBold.ttf');
  const loadedFont = fontkit.openSync(fontPath);
  const font = 'unitsPerEm' in loadedFont ? loadedFont : loadedFont.fonts[0];

  if (!font) {
    throw new Error(`No usable font found at ${fontPath}`);
  }

  const lines = buildWrappedLines(hookJson, font);

  const pillRects: string[] = [];
  const tspanLines: string[] = [];
  const lineEndMetrics: {
    lineIndex: number;
    endX: number;
    hasText: boolean;
    emoji: string | null;
  }[] = [];

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const { segments, emoji } = lines[lineIndex];
    const baseline = TEXT_Y + lineIndex * FONT_SIZE * LINE_HEIGHT;
    let cursorX = TEXT_X;
    let combinedLineText = '';

    const segTspans = segments
      .map((seg, segIndex) => {
        const upperText = seg.text.toUpperCase();
        const styleSpec = STYLE_COLORS[seg.style] ?? STYLE_COLORS.none;
        const segWidth = measureTextWidth(upperText, font);

        if (styleSpec.pillFill && upperText.trim().length > 0) {
          const trimmedWidth = measureTextWidth(upperText.trimEnd(), font);
          const pillX = Math.max(0, Math.round(cursorX - 6));
          const pillY = Math.round(baseline - FONT_SIZE * 0.82);
          const pillW = Math.round(trimmedWidth + 12);
          const pillH = Math.round(FONT_SIZE * 1.05);
          pillRects.push(
            `<rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="8" fill="${styleSpec.pillFill}"/>`,
          );
        }

        cursorX += segWidth;
        combinedLineText += upperText;

        const safeText = escapeXml(upperText);
        if (segIndex === 0) {
          const dy = lineIndex === 0 ? '0' : `${LINE_HEIGHT}em`;
          return `<tspan x="${TEXT_X}" dy="${dy}" fill="${styleSpec.fill}">${safeText}</tspan>`;
        }
        return `<tspan fill="${styleSpec.fill}">${safeText}</tspan>`;
      })
      .join('');

    tspanLines.push(segTspans);
    lineEndMetrics.push({
      lineIndex,
      endX: cursorX,
      hasText: combinedLineText.trim().length > 0,
      emoji,
    });
  }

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
      letter-spacing: ${LETTER_SPACING}px;
      text-anchor: start;
    }
  </style>
  ${pillRects.join('\n  ')}
  <text x="${TEXT_X}" y="${TEXT_Y}">${tspanLines.join('')}</text>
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

  for (const { lineIndex, endX, hasText, emoji } of lineEndMetrics) {
    if (!emoji) continue;

    const emojiBuffer = await fetchTwemoji(emoji);
    const emojiPng = await sharp(emojiBuffer)
      .resize(EMOJI_SIZE, EMOJI_SIZE, { fit: 'contain' })
      .png()
      .toBuffer();

    const left = Math.round(endX + (hasText ? EMOJI_GAP : 0));
    const baseline = TEXT_Y + lineIndex * FONT_SIZE * LINE_HEIGHT;
    const top = Math.round(baseline - EMOJI_SIZE + 8);

    if (
      left < 0 ||
      left + EMOJI_SIZE > WIDTH ||
      top < 0 ||
      top + EMOJI_SIZE > HEIGHT
    ) {
      console.warn(
        `Emoji "${emoji}" falls outside the title canvas on line ${lineIndex + 1}.`,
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

export async function processTextPipeline({
  videoPath,
  hook,
}: {
  videoPath: string;
  hook: string;
}) {
  console.log('RUNNING TEXT PIPELINE');

  const tempDir = path.resolve('scripts', 'temp');
  const now = Date.now();
  const outputPath = path.resolve(tempDir, `temp_output_${now}.mp4`);
  const tempPngPath = path.resolve(tempDir, `temp_png_${now}.png`);
  const tempFramePath = path.resolve(tempDir, `temp_frame_${now}.png`);

  mkdirSync(tempDir, { recursive: true });

  const videoTopY = await detectVideoTopY(videoPath, tempFramePath);
  const contentBottomY = await generateTitlePng(hook, tempPngPath);

  const overlayY = Math.max(
    10,
    videoTopY - GAP_ABOVE_VIDEO - contentBottomY,
  );

  console.log({ videoTopY, contentBottomY, overlayY });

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

  try {
    unlinkSync(tempFramePath);
  } catch {}
  unlinkSync(tempPngPath);
  unlinkSync(videoPath);

  return outputPath;
}