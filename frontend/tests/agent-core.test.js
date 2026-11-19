import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentCore } from '../src/AgentCore.js';
import { AgentPanel } from '../src/AgentPanel.js';
import { ConversationAgent } from '../src/ConversationAgent.js';

test('both hosts inherit exactly one execution and image pipeline', () => {
  for (const name of ['execute', 'executeImageBatch', 'runAgentLoop', 'generateImages', 'runImageSlot', 'pollBackgroundGeneration', 'pollAgentJob']) {
    assert.equal(AgentPanel.prototype[name], AgentCore.prototype[name], name);
    assert.equal(ConversationAgent.prototype[name], AgentCore.prototype[name], name);
    assert.equal(Object.hasOwn(ConversationAgent.prototype, name), false, name);
  }
});
