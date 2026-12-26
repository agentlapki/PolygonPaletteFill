// @ts-check

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');
const { PNG } = require('pngjs');
const { findEnclosedRegions, render } = require('../src/index.js');

/**
 * @param {number} width
 * @param {number} height
 * @param {[number, number, number, number]} color
 */
function makeRaster(width, height, color) {
  const data = Buffer.alloc(width * height * 4);

  for (let i = 0; i < width * height; i += 1) {
    data.set(color, i * 4);
  }

  return { width, height, data };
}

/**
 * Builds a 5×5 rectangular contour with a 3×3 interior.
 * @returns {ReturnType<typeof makeRaster>}
 */
function makeContourRaster() {
  const raster = makeRaster(5, 5, [0, 0, 0, 0]);

  for (let x = 1; x <= 3; x += 1) {
    raster.data.set([0, 0, 0, 255], (1 * 5 + x) * 4);
    raster.data.set([0, 0, 0, 255], (3 * 5 + x) * 4);
  }
  for (let y = 1; y <= 3; y += 1) {
    raster.data.set([0, 0, 0, 255], (y * 5 + 1) * 4);
    raster.data.set([0, 0, 0, 255], (y * 5 + 3) * 4);
  }

  return raster;
}

test('finds a closed contour region', () => {
  const contours = makeContourRaster();
  const mask = new Uint8Array(25);

  for (let i = 0; i < 25; i += 1) {
    if (contours.data[i * 4 + 3] !== 0) mask[i] = 1;
  }

  const regions = findEnclosedRegions(mask, 5, 5);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].length, 1);
  assert.equal(regions[0][0], 12);
});

test('rejects an open contour', () => {
  const mask = new Uint8Array(25);
  mask[6] = 1;
  mask[7] = 1;
  mask[8] = 1;

  assert.throws(() => findEnclosedRegions(mask, 5, 5), /незамкнутый контур/);
});

test('fills the interior and contour using its most frequent color', () => {
  const contours = makeContourRaster();
  const source = makeRaster(5, 5, [30, 40, 50, 255]);

  for (const pixel of [6, 7, 8, 11, 12, 13, 16, 17, 18]) {
    source.data.set([200, 10, 20, 255], pixel * 4);
  }

  const output = render(contours, source);
  assert.deepEqual([...output.subarray(0, 4)], [30, 40, 50, 255]);
  assert.deepEqual([...output.subarray(6 * 4, 7 * 4)], [200, 10, 20, 255]);
  assert.deepEqual([...output.subarray(1 * 4, 2 * 4)], [200, 10, 20, 255]);
});

test('counts partial transparency and excludes fully transparent pixels', () => {
  const contours = makeContourRaster();
  const source = makeRaster(5, 5, [0, 0, 0, 0]);

  for (const pixel of [6, 7, 8, 11, 12]) {
    source.data.set([40, 80, 120, 100], pixel * 4);
  }
  for (const pixel of [13, 16, 17, 18]) {
    source.data.set([220, 30, 10, 255], pixel * 4);
  }

  const output = render(contours, source);
  assert.deepEqual([...output.subarray(12 * 4, 13 * 4)], [40, 80, 120, 100]);
  assert.deepEqual([...output.subarray(1 * 4, 2 * 4)], [40, 80, 120, 100]);
});

test('runs through Node.js and writes a PNG file', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'polygon-fill-'));

  try {
    const contours = makeContourRaster();
    const source = makeRaster(5, 5, [60, 70, 80, 255]);
    const contoursPath = path.join(directory, 'contours.png');
    const sourcePath = path.join(directory, 'source.png');
    const outputPath = path.join(directory, 'output.png');

    const toPngBuffer = (/** @type {{ width: number; height: number; data: Buffer<ArrayBufferLike>; }} */ raster) => {
      const png = new PNG({ width: raster.width, height: raster.height });
      png.data = raster.data;
      return PNG.sync.write(png);
    };

    fs.writeFileSync(contoursPath, toPngBuffer(contours));
    fs.writeFileSync(sourcePath, toPngBuffer(source));

    const result = spawnSync(
      process.execPath,
      [path.join(__dirname, '..', 'src', 'index.js'), contoursPath, sourcePath, outputPath],
      { encoding: 'utf8' }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.equal(PNG.sync.read(fs.readFileSync(outputPath)).width, 5);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
