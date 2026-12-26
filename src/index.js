// @ts-check

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');

/**
 * @typedef {{ width: number, height: number, data: Buffer }} Raster
 * @typedef {{ pixels: number[], color: [number, number, number, number] }} FilledRegion
 */

/**
 * @param {number} index
 * @param {number} width
 * @param {number} height
 * @returns {number[]}
 */
function neighbors4(index, width, height) {
  const x = index % width;
  const y = Math.floor(index / width);
  const result = [];

  if (x > 0) result.push(index - 1);
  if (x + 1 < width) result.push(index + 1);
  if (y > 0) result.push(index - width);
  if (y + 1 < height) result.push(index + width);

  return result;
}

/**
 * @param {number} index
 * @param {number} width
 * @param {number} height
 * @returns {number[]}
 */
function neighbors8(index, width, height) {
  const x = index % width;
  const y = Math.floor(index / width);
  const result = [];

  for (let dy = -1; dy <= 1; dy += 1) {
    for (let dx = -1; dx <= 1; dx += 1) {
      if (dx === 0 && dy === 0) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
        result.push(ny * width + nx);
      }
    }
  }

  return result;
}

/**
 * Finds visible black contour pixels and rejects visible non-black pixels.
 * @param {Raster} contours
 * @returns {Uint8Array}
 */
function makeContourMask(contours) {
  const size = contours.width * contours.height;
  const mask = new Uint8Array(size);

  for (let i = 0; i < size; i += 1) {
    const offset = i * 4;
    const alpha = contours.data[offset + 3];

    if (alpha === 0) continue;

    const isBlack =
      contours.data[offset] === 0 &&
      contours.data[offset + 1] === 0 &&
      contours.data[offset + 2] === 0;

    if (!isBlack) {
      throw new Error('Файл контуров должен содержать только черные линии на прозрачном фоне.');
    }

    mask[i] = 1;
  }

  return mask;
}

/**
 * Rejects contour components with endpoints, which indicate open lines.
 * @param {Uint8Array} mask
 * @param {number} width
 * @param {number} height
 */
function validateContours(mask, width, height) {
  const size = width * height;
  const visited = new Uint8Array(size);
  const queue = new Int32Array(size);

  for (let start = 0; start < size; start += 1) {
    if (mask[start] === 0 || visited[start] !== 0) continue;

    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;

    while (head < tail) {
      const current = queue[head++];
      const adjacent = neighbors8(current, width, height);
      let degree = 0;

      for (const next of adjacent) {
        if (mask[next] === 0) continue;
        degree += 1;

        if (visited[next] === 0) {
          visited[next] = 1;
          queue[tail++] = next;
        }
      }

      if (degree <= 1) {
        throw new Error('Обнаружен незамкнутый контур.');
      }
    }
  }
}

/**
 * Returns the pixels of each non-contour component enclosed by the contours.
 * @param {Uint8Array} mask
 * @param {number} width
 * @param {number} height
 * @returns {number[][]}
 */
function findEnclosedRegions(mask, width, height) {
  if (width < 1 || height < 1 || mask.length !== width * height) {
    throw new Error('Некорректные размеры изображения.');
  }

  validateContours(mask, width, height);

  const size = width * height;
  const outside = new Uint8Array(size);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;

  const addOutside = (/** @type {number} */ index) => {
    if (mask[index] === 0 && outside[index] === 0) {
      outside[index] = 1;
      queue[tail++] = index;
    }
  };

  for (let x = 0; x < width; x += 1) {
    addOutside(x);
    addOutside((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    addOutside(y * width);
    addOutside(y * width + width - 1);
  }

  while (head < tail) {
    const current = queue[head++];
    for (const next of neighbors4(current, width, height)) {
      addOutside(next);
    }
  }

  const visited = new Uint8Array(size);
  /** @type {number[][]} */
  const regions = [];

  for (let start = 0; start < size; start += 1) {
    if (mask[start] !== 0 || outside[start] !== 0 || visited[start] !== 0) continue;

    head = 0;
    tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    /** @type {number[]} */
    const pixels = [];

    while (head < tail) {
      const current = queue[head++];
      pixels.push(current);

      for (const next of neighbors4(current, width, height)) {
        if (
          mask[next] === 0 &&
          outside[next] === 0 &&
          visited[next] === 0
        ) {
          visited[next] = 1;
          queue[tail++] = next;
        }
      }
    }

    pixels.sort((a, b) => a - b);
    regions.push(pixels);
  }

  if (regions.length === 0) {
    throw new Error('Не найдено областей, ограниченных замкнутыми контурами.');
  }

  return regions;
}

/**
 * Finds the most frequent non-fully-transparent RGBA color in a region.
 * Ties are resolved by the first pixel in top-to-bottom, left-to-right order.
 * @param {number[]} pixels
 * @param {Raster} source
 * @returns {[number, number, number, number]}
 */
function dominantColor(pixels, source) {
  /** @type {Map<string, { color: [number, number, number, number], count: number }>} */
  const counts = new Map();

  for (const pixel of pixels) {
    const offset = pixel * 4;
    const alpha = source.data[offset + 3];
    if (alpha === 0) continue;

    /** @type {[number, number, number, number]} */
    const color = [
      source.data[offset],
      source.data[offset + 1],
      source.data[offset + 2],
      alpha
    ];
    const key = color.join(',');
    const entry = counts.get(key);

    if (entry) {
      entry.count += 1;
    } else {
      counts.set(key, { color, count: 1 });
    }
  }

  let best = null;
  for (const entry of counts.values()) {
    if (best === null || entry.count > best.count) best = entry;
  }

  if (best === null) {
    throw new Error('В одной из областей нет непрозрачных или частично прозрачных пикселей.');
  }

  return best.color;
}

/**
 * Fills enclosed regions and their connected black contour pixels.
 * @param {Raster} contours
 * @param {Raster} source
 * @returns {Buffer}
 */
function render(contours, source) {
  if (contours.width !== source.width || contours.height !== source.height) {
    throw new Error('Размеры изображений контуров и исходного изображения должны совпадать.');
  }

  const width = source.width;
  const height = source.height;
  const size = width * height;
  const mask = makeContourMask(contours);
  const regions = findEnclosedRegions(mask, width, height);

  /** @type {FilledRegion[]} */
  const filledRegions = regions.map((pixels) => ({
    pixels,
    color: dominantColor(pixels, source)
  }));

  const owners = new Int32Array(size);
  owners.fill(-1);
  const queue = new Int32Array(size);
  let head = 0;
  let tail = 0;

  // Seed contour pixels adjacent to regions; earlier row-major regions win ties.
  for (let regionIndex = 0; regionIndex < filledRegions.length; regionIndex += 1) {
    for (const pixel of filledRegions[regionIndex].pixels) {
      for (const next of neighbors8(pixel, width, height)) {
        if (mask[next] !== 0 && owners[next] === -1) {
          owners[next] = regionIndex;
          queue[tail++] = next;
        }
      }
    }
  }

  // Spread each region's fill across its connected contour pixels.
  while (head < tail) {
    const current = queue[head++];
    const owner = owners[current];

    for (const next of neighbors8(current, width, height)) {
      if (mask[next] !== 0 && owners[next] === -1) {
        owners[next] = owner;
        queue[tail++] = next;
      }
    }
  }

  const output = Buffer.from(source.data);

  for (let regionIndex = 0; regionIndex < filledRegions.length; regionIndex += 1) {
    const { pixels, color } = filledRegions[regionIndex];

    for (const pixel of pixels) {
      const offset = pixel * 4;
      output[offset] = color[0];
      output[offset + 1] = color[1];
      output[offset + 2] = color[2];
      output[offset + 3] = color[3];
    }
  }

  for (let pixel = 0; pixel < size; pixel += 1) {
    const owner = owners[pixel];
    if (owner < 0) continue;

    const offset = pixel * 4;
    const color = filledRegions[owner].color;
    output[offset] = color[0];
    output[offset + 1] = color[1];
    output[offset + 2] = color[2];
    output[offset + 3] = color[3];
  }

  return output;
}

/**
 * @param {string} filePath
 * @returns {Raster}
 */
function readPng(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Файл не найден: ${filePath}`);
  }

  try {
    const png = PNG.sync.read(fs.readFileSync(filePath));
    return { width: png.width, height: png.height, data: png.data };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Не удалось прочитать PNG «${filePath}»: ${message}`);
  }
}

/**
 * @param {string[]} args
 */
function main(args) {
  if (args.length !== 3) {
    throw new Error(
      'Использование: node src/index.js <контуры.png> <исходное.png> <результат.png>'
    );
  }

  const [contoursPath, sourcePath, outputPath] = args;
  const contours = readPng(contoursPath);
  const source = readPng(sourcePath);
  const outputData = render(contours, source);

  const output = new PNG({ width: source.width, height: source.height });
  output.data = outputData;
  fs.writeFileSync(path.resolve(outputPath), PNG.sync.write(output));
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Ошибка: ${message}`);
    process.exitCode = 1;
  }
}

module.exports = {
  findEnclosedRegions,
  makeContourMask,
  render,
  validateContours
};
