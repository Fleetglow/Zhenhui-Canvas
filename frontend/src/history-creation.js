import { mountCreationComposer } from './creation-composer.js';
import { createConversationStore } from './conversation-store.js';
import { icons } from './icons.js';
import { scopedImageAsset } from './utils.js';

export function createHistoryCreation({ signal, openConversation, onConfig }) {
  const element = document.createElement('div');
  element.className = 'history-preview-creation';
  element.hidden = true;
  let composer;
  let store;
  let reference;
  let destination;
  let conversationId;
  let returnFocus;
  let submitting = false;
  const files = new Map();
  const uploaded = new Map();
  let notice;

  function mount() {
    element.innerHTML = `<button type="button" class="history-preview-collapse" aria-label="收起创作框" title="收起创作框">${icons['template-chevron-down']}</button>
      <div></div><p class="history-preview-notice" role="alert" hidden></p>`;
    const [collapse, host, status] = element.children;
    notice = status;
    collapse.addEventListener('click', () => {
      element.hidden = true;
      returnFocus?.focus();
    }, { signal });
    composer = mountCreationComposer(host, {
      onFiles(newFiles) {
        if (submitting) return;
        const attachments = [...composer.getValue().attachments];
        for (const file of newFiles) {
          const url = URL.createObjectURL(file);
          files.set(url, file);
          attachments.push({ id: crypto.randomUUID(), name: file.name, url });
        }
        composer.setValue({ attachments });
      },
      onChange({ attachments }) {
        const retained = new Set(attachments.map(({ url }) => url));
        for (const url of files.keys()) {
          if (retained.has(url)) continue;
          URL.revokeObjectURL(url);
          files.delete(url);
          uploaded.delete(url);
        }
      },
      onSubmit: submit,
      onConfig,
    });
    host.querySelector('.creation-composer__templates').hidden = true;
  }

  async function submit(value) {
    if (submitting || !value.prompt.trim()) return;
    submitting = true;
    composer.setBusy(false, { submitting: true });
    notice.hidden = true;
    const attachments = value.attachments.map((attachment) => ({ attachment, file: files.get(attachment.url) }));
    try {
      store ||= createConversationStore();
      if (!conversationId) {
        const conversation = destination ? await store.open(destination) : await store.create(value.prompt);
        conversationId = conversation.id;
      }
      if (value.mode === 'agent' && store.agentBusy) throw new Error('原对话中还有正在进行的 Agent 任务，请稍后重试');
      const resolved = [];
      for (const { attachment, file } of attachments) {
        const { url, name } = attachment;
        const owned = scopedImageAsset(url, 'conversations', conversationId);
        if (owned) {
          resolved.push({ ...attachment, url: owned });
          continue;
        }
        let asset = uploaded.get(url);
        if (!asset) {
          let sourceFile = file;
          if (!sourceFile) {
            const response = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
            if (!response.ok) throw new Error('参考图加载失败，请重试');
            const blob = await response.blob();
            sourceFile = new File([blob], name, { type: blob.type });
          }
          [asset] = await store.upload([sourceFile]);
          uploaded.set(url, asset);
        }
        resolved.push(asset);
      }
      await store.submit({ ...value, attachments: resolved });
      if (!signal.aborted) openConversation({ conversationId });
    } catch (error) {
      if (signal.aborted) return;
      if (error.unconfirmedJobId) {
        openConversation({ conversationId });
        return;
      }
      notice.textContent = error.name === 'TimeoutError' ? '操作超时，请重试'
        : error instanceof TypeError ? '连接失败，请重试' : error.message;
      notice.hidden = false;
    } finally {
      submitting = false;
      composer.setBusy(false);
    }
  }

  signal.addEventListener('abort', () => {
    composer?.destroy();
    void store?.dispose();
    for (const url of files.keys()) URL.revokeObjectURL(url);
    files.clear();
    uploaded.clear();
  }, { once: true });

  return {
    element,
    getPlatforms: () => composer?.getPlatforms() || [],
    open(item, trigger) {
      if (submitting) throw new Error('正在发送，请稍候');
      if (!item?.url) throw new Error('参考图已不可用');
      if (!/^[a-f0-9]{32}$/.test(item.sourceId) || !['conversation', 'project'].includes(item.sourceType)) {
        throw new Error('图片来源无效');
      }
      if (!composer) mount();
      const attachments = composer.getValue().attachments.filter(({ id }) => id !== reference?.id);
      if (attachments.length >= 32) throw new Error('最多添加 32 张参考图片');
      const nextDestination = item.sourceType === 'conversation' ? item.sourceId : undefined;
      if (destination !== nextDestination) {
        destination = nextDestination;
        conversationId = undefined;
        uploaded.clear();
      } else if (reference && reference.url !== item.url) uploaded.delete(reference.url);
      const name = item.url.startsWith('data:') ? '参考图' : item.url.split('?')[0].split('/').pop();
      reference = { id: item.id, name, url: item.url };
      returnFocus = trigger;
      composer.setValue({ attachments: [reference, ...attachments] });
      notice.hidden = true;
      element.hidden = false;
      composer.focus();
    },
  };
}
