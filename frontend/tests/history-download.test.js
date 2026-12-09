import test from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { createZipBlob } from '../src/zip-archive.js';

test('history ZIP consumes each image in chunks and preserves the original bytes', async () => {
  const first = Uint8Array.from({ length: 200000 }, (_, index) => index % 251);
  async function* images() {
    const blob = new Blob([first]);
    blob.arrayBuffer = () => { throw new Error('The entire image was read into an array'); };
    yield ['image-1.png', blob];
    yield ['image-2.webp', new Blob(['second image'])];
  }
  const zip = await createZipBlob(images());
  const entries = unzipSync(new Uint8Array(await zip.arrayBuffer()));
  assert.deepEqual(entries['image-1.png'], first);
  assert.equal(new TextDecoder().decode(entries['image-2.webp']), 'second image');
});

test('history ZIP stops reading when the page is closed', async () => {
  const controller = new AbortController();
  async function* images() {
    yield ['image-1.png', new Blob(['first image'])];
    controller.abort();
    yield ['image-2.png', new Blob(['second image'])];
    assert.fail('Unexpected third image request');
  }
  await assert.rejects(createZipBlob(images(), controller.signal), { name: 'AbortError' });
});

test('history ZIP rejects files beyond ZIP32 capacity before reading', async () => {
  const files = [['too-large.png', { size: 0xffffffff, stream: () => assert.fail('Unexpected read') }]];
  await assert.rejects(createZipBlob(files), /请分批下载/);
});
