import assert from 'node:assert/strict';
import { ConnectionManager } from '../src/ConnectionManager.js';

let fitCalls = 0;
let historyCaptures = 0;
let saves = 0;
const state = {
  scale: 1,
  connectionLayer: { addChild() {} },
  nodeManager: {
    nodes: new Map([
      [1, { id: 1, type: 'image-generation', data: { results: [{ status: 'success', url: '/reference.png' }] } }],
      [2, { id: 2, type: 'image-generation', data: { ratio: '1:1', fitImage: false } }],
    ]),
    getOutputPoint: () => ({ x: 0, y: 0 }),
    getInputPoint: () => ({ x: 100, y: 100 }),
    updateParamPanels() {},
    fitGenerationRatioToFirstImage() { fitCalls += 1; },
  },
  scheduleHistoryCapture() { historyCaptures += 1; },
  saveProject() { saves += 1; },
};

const manager = new ConnectionManager(state);
manager.restoreConnections([{ fromNodeId: 1, toNodeId: 2 }]);

assert.deepEqual(manager.serializeConnections(), [{ fromNodeId: 1, toNodeId: 2 }]);
assert.equal(fitCalls, 0, 'restoring a reference connection must not overwrite its saved ratio asynchronously');
assert.equal(historyCaptures, 0, 'restoring connections must not create new history');
assert.equal(saves, 0, 'restoring connections must not save the project again');

console.log('connection restore is free of creation side effects');
