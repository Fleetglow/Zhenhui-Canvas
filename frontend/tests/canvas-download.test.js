import test from 'node:test';
import assert from 'node:assert/strict';
import { NodeManager } from '../src/NodeManager.js';

test('canvas desktop batches use sequential names for legacy node IDs', async (t) => {
  const savedNames = [];
  globalThis.window = {
    zhenhuiDesktop: {
      beginImageDownload: async () => 1,
      saveDownloadedImage: async (_batchId, name) => savedNames.push(name),
      endImageDownload: async () => {},
    },
  };
  t.after(() => { delete globalThis.window; });

  const saved = await NodeManager.prototype.downloadImages([
    { url: 'data:image/png,negative', nodeId: -1, index: 0 },
    { url: 'data:image/png,decimal', nodeId: 1.5, index: 0 },
    { url: 'data:image/png,scientific', nodeId: 1e21, index: 0 },
    { url: 'data:image/png,ordinary', nodeId: 42, index: 7 },
  ]);

  assert.equal(saved, true);
  assert.deepEqual(savedNames, ['image-1.png', 'image-2.png', 'image-3.png', 'node-42-7.png']);
});
