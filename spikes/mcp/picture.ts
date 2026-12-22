/**
 * A random picture whose content can only be known by looking at it: a number
 * the size of a caption, and three coloured shapes under each other.
 */
import { randomInt } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';

type Rgb = readonly [number, number, number];

const COLOURS = {
  red: [220, 30, 30],
  green: [20, 150, 50],
  blue: [30, 70, 220],
  yellow: [250, 215, 0],
  purple: [130, 40, 170],
  black: [0, 0, 0],
  white: [255, 255, 255],
} satisfies Record<string, Rgb>;

/** Is the point inside the shape? Coordinates go from -1 to 1, y points down. */
const SHAPES = {
  circle: (x: number, y: number) => x * x + y * y <= 1,
  square: (x: number, y: number) => Math.max(Math.abs(x), Math.abs(y)) <= 0.9,
  triangle: (x: number, y: number) => y <= 0.9 && Math.abs(x) <= (y + 0.9) / 1.8,
  cross: (x: number, y: number) => Math.min(Math.abs(x), Math.abs(y)) <= 0.3 && Math.max(Math.abs(x), Math.abs(y)) <= 1,
};

export type Colour = keyof typeof COLOURS;
export type Shape = keyof typeof SHAPES;
export const colourNames = Object.keys(COLOURS) as Colour[];
export const shapeNames = Object.keys(SHAPES) as Shape[];

export interface Content {
  number: string;
  /** Top to bottom, e.g. "red circle". */
  shapes: `${Colour} ${Shape}`[];
}

/** 9:16, like the clips. Heights are 360 and 1080. */
export const SIZES = { small: { width: 202, height: 360 }, large: { width: 608, height: 1080 } };
export type Size = keyof typeof SIZES;

const BACKGROUND: Rgb = [190, 190, 190];

/** 5 x 7 pixel digits, one string per row. */
const DIGITS = [
  '01110 10001 10011 10101 11001 10001 01110',
  '00100 01100 00100 00100 00100 00100 01110',
  '01110 10001 00001 00010 00100 01000 11111',
  '11111 00010 00100 00010 00001 10001 01110',
  '00010 00110 01010 10010 11111 00010 00010',
  '11111 10000 11110 00001 00001 10001 01110',
  '00110 01000 10000 11110 10001 10001 01110',
  '11111 00001 00010 00100 01000 01000 01000',
  '01110 10001 10001 01110 10001 10001 01110',
  '01110 10001 10001 01111 00001 00010 01100',
].map((rows) => rows.split(' '));

const pick = <T>(items: readonly T[]): T => items[randomInt(items.length)]!;

export function randomContent(): Content {
  return {
    number: String(randomInt(10_000, 100_000)),
    shapes: Array.from({ length: 3 }, () => `${pick(colourNames)} ${pick(shapeNames)}` as const),
  };
}

export function draw(content: Content, size: Size): Buffer {
  const { width, height } = SIZES[size];
  // Everything is placed in fractions of the width, so both sizes show the same picture.
  const cell = 0.45 / (content.number.length * 6 - 1);
  const numberLeft = (1 - 0.45) / 2;
  const numberTop = 0.14;
  const radius = 0.17;
  const centres = [0.55, 1.0, 1.45];

  const colourAt = (x: number, y: number): Rgb => {
    const column = Math.floor((x - numberLeft) / cell);
    const row = Math.floor((y - numberTop) / cell);
    if (column >= 0 && row >= 0 && row < 7) {
      const digit = content.number[Math.floor(column / 6)];
      if (digit && DIGITS[Number(digit)]![row]![column % 6] === '1') return COLOURS.black;
    }
    for (const [i, name] of content.shapes.entries()) {
      const [colour, shape] = name.split(' ') as [Colour, Shape];
      if (SHAPES[shape]((x - 0.5) / radius, (y - centres[i]!) / radius)) return COLOURS[colour];
    }
    return BACKGROUND;
  };

  const stride = 1 + width * 3; // each PNG row starts with a filter byte, 0 here
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      pixels.set(colourAt((x + 0.5) / width, (y + 0.5) / width), y * stride + 1 + x * 3);
    }
  }
  return encodePng(width, height, pixels);
}

function encodePng(width: number, height: number, pixels: Buffer): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits per channel, RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, checksum]);
}
