import './update-modal.css';

const ORB_SVG = `<svg class="zh-update-orb" viewBox="0 0 128 128" fill="none" aria-hidden="true">
  <defs>
    <radialGradient id="zh-upd-g0" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(64.7782 96.5187) scale(58.5946 29.1459)">
      <stop stop-color="#5A6EFB" stop-opacity="0.4"/>
      <stop offset="0.45" stop-color="#5A6EFB" stop-opacity="0.14"/>
      <stop offset="1" stop-color="#5A6EFB" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="zh-upd-g2" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(60.2551 94.2703) scale(45.8811 18.4043)">
      <stop stop-color="#7BF6F3" stop-opacity="0.34"/>
      <stop offset="0.5" stop-color="#7BF6F3" stop-opacity="0.11"/>
      <stop offset="1" stop-color="#7BF6F3" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="zh-upd-g3" x1="-31.1347" y1="3.89202" x2="-31.1347" y2="100.757" gradientUnits="userSpaceOnUse">
      <stop stop-color="#DDD1FF"/>
      <stop offset="0.16" stop-color="#714BFD"/>
      <stop offset="0.38" stop-color="#4423FE"/>
      <stop offset="0.65" stop-color="#564CF8"/>
      <stop offset="0.88" stop-color="#7D93FF"/>
      <stop offset="1" stop-color="#ADDFFF"/>
    </linearGradient>
    <radialGradient id="zh-upd-g4" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(69.507 87.5539) rotate(-28.562) scale(56.2162 47.6143)">
      <stop stop-color="#8EC4FF" stop-opacity="0.48"/>
      <stop offset="0.48" stop-color="#A5EEF0" stop-opacity="0.24"/>
      <stop offset="1" stop-color="#83CBF9" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="zh-upd-g5" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(69.4802 79.367) rotate(-21.765) scale(53.7687 87.3514)">
      <stop offset="0.5" stop-color="#CAC3FF" stop-opacity="0.12"/>
      <stop offset="0.8" stop-color="#E3DFFE" stop-opacity="0.65"/>
      <stop offset="1" stop-color="white" stop-opacity="0.86"/>
    </radialGradient>
    <radialGradient id="zh-upd-g6" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(29.0417 28.2241) rotate(40.89) scale(14.7408 45.7479)">
      <stop stop-color="#FCF6FE" stop-opacity="0.78"/>
      <stop offset="0.45" stop-color="#F5F0FC" stop-opacity="0.22"/>
      <stop offset="1" stop-color="#FEF3FE" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="zh-upd-g8" x1="-31.1347" y1="56.2163" x2="-31.1347" y2="100.757" gradientUnits="userSpaceOnUse">
      <stop stop-color="#86B8F6" stop-opacity="0"/>
      <stop offset="0.65" stop-color="#7CDEFF" stop-opacity="0.24"/>
      <stop offset="1" stop-color="#AEDFFF" stop-opacity="0.9"/>
    </linearGradient>
    <linearGradient id="zh-upd-eye" x1="0" y1="35" x2="0" y2="52.3" gradientUnits="userSpaceOnUse">
      <stop stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#D4D6FF"/>
    </linearGradient>
    <mask id="zh-upd-mask" style="mask-type:luminance" maskUnits="userSpaceOnUse" x="15" y="3" width="98" height="98">
      <circle cx="64" cy="52.3243" r="48.4324" fill="white"/>
    </mask>
  </defs>
  <g class="orb-glow">
    <ellipse cx="64.8" cy="96.5" rx="58.6" ry="29.1" fill="url(#zh-upd-g0)"/>
    <ellipse cx="60.3" cy="94.3" rx="45.9" ry="18.4" fill="url(#zh-upd-g2)"/>
  </g>
  <g transform="translate(0 3)">
    <g class="orb-lift">
      <g class="orb-body">
        <g mask="url(#zh-upd-mask)">
          <rect x="14.7" y="2.6" width="98.6" height="99.5" fill="url(#zh-upd-g3)"/>
          <rect x="14.7" y="2.6" width="98.6" height="99.5" fill="url(#zh-upd-g4)"/>
          <rect x="14.7" y="2.6" width="98.6" height="99.5" fill="url(#zh-upd-g5)"/>
          <rect x="14.7" y="2.6" width="98.6" height="99.5" fill="url(#zh-upd-g6)"/>
          <rect x="14.7" y="2.6" width="98.6" height="99.5" fill="url(#zh-upd-g8)"/>
        </g>
        <g class="orb-gaze">
          <g class="orb-eyelids">
            <rect x="38.05" y="35.03" width="6.92" height="17.3" rx="3.46" fill="url(#zh-upd-eye)"/>
            <rect x="64" y="35.03" width="6.92" height="17.3" rx="3.46" fill="url(#zh-upd-eye)"/>
          </g>
        </g>
      </g>
    </g>
  </g>
</svg>`;

const CLOSE_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.2 4.2L11.8 11.8M11.8 4.2L4.2 11.8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>`;
const GITHUB_SVG = `<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M8 1.2a6.8 6.8 0 0 0-2.15 13.25c.34.06.46-.15.46-.33v-1.26c-1.88.41-2.28-.8-2.28-.8-.31-.78-.75-.99-.75-.99-.62-.42.05-.41.05-.41.68.05 1.04.7 1.04.7.6 1.04 1.59.74 1.98.56.06-.44.24-.74.43-.91-1.5-.17-3.08-.75-3.08-3.35 0-.74.26-1.35.7-1.82-.07-.17-.3-.86.07-1.79 0 0 .57-.18 1.87.7a6.5 6.5 0 0 1 3.4 0c1.3-.88 1.87-.7 1.87-.7.37.93.14 1.62.07 1.79.44.47.7 1.08.7 1.82 0 2.6-1.58 3.18-3.09 3.34.25.21.46.63.46 1.26v1.87c0 .18.12.39.47.33A6.8 6.8 0 0 0 8 1.2Z"/></svg>`;
const GITEE_SVG = `<svg viewBox="0 0 89.70886993408203 89.70886993408203" aria-hidden="true"><circle fill="#C71D23" cx="44.8544363" cy="44.8544363" r="44.8544363"/><path fill="#FFFFFF" d="M67.558546,39.8714292 L42.0857966,39.8714292 C40.8627004,39.8720094 39.8710953,40.8633548 39.8701949,42.0864508 L39.8687448,47.623783 C39.867826,48.8471055 40.8592652,49.8390642 42.0825879,49.8393845 C42.0827874,49.8393846 42.0829869,49.8393846 42.0831864,49.8387862 L57.5909484,49.838657 C58.8142711,49.8386283 59.8059783,50.830319 59.8059885,52.0536417 C59.8059885,52.0536479 59.8059885,52.053654 59.8059701,52.0536602 L59.8059701,52.6073539 L59.8059701,53.161115 C59.8059701,56.8310831 56.8308731,59.80618 53.160905,59.80618 L32.1165505,59.80618 C30.8934034,59.806119 29.9018373,58.8145802 29.9017425,57.5914331 L29.9011625,36.5491188 C29.9008781,32.8791508 32.8758931,29.9039718 36.5458611,29.9038706 C36.5459222,29.9038706 36.5459833,29.9038706 36.5460443,29.9040538 L67.5523638,29.9040538 C68.77515,29.9026795 69.7666266,28.9118177 69.7687593,27.6890325 L69.7721938,22.1516997 C69.774326,20.928378 68.7832423,19.9360642 67.5599198,19.9353054 C67.5594619,19.9353051 67.5590039,19.935305 67.558546,19.9366784 L36.5479677,19.9366784 C27.3730474,19.9366784 19.935305,27.3744208 19.935305,36.549341 L19.935305,67.558546 C19.935305,68.7818687 20.927004,69.7735676 22.1503267,69.7735676 L54.8224984,69.7735676 C63.079746,69.7735676 69.7735676,63.079746 69.7735676,54.8224984 L69.7735676,42.0864509 C69.7735676,40.8631282 68.7818687,39.8714292 67.558546,39.8714292 Z"/></svg>`;
const LAYERS_SVG = `<svg width="19" height="19" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4.6 2.6L5.8 2.1C6.9 1.6 7.4 1.3 8 1.3C8.6 1.3 9.1 1.6 10.2 2.1L11.4 2.6C13.1 3.4 14 3.8 14 4.5C14 5.2 13.1 5.6 11.4 6.4L10.2 6.9C9.1 7.4 8.6 7.7 8 7.7C7.4 7.7 6.9 7.4 5.8 6.9L4.6 6.4C2.9 5.6 2 5.2 2 4.5C2 3.8 2.9 3.4 4.6 2.6Z" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.8 7.5C13.9 7.6 14 7.7 14 7.9C14 8.5 13.1 8.9 11.4 9.7L10.2 10.2C9.1 10.7 8.6 11 8 11C7.4 11 6.9 10.7 5.8 10.2L4.6 9.7C2.9 8.9 2 8.5 2 7.9C2 7.7 2.1 7.6 2.2 7.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.6 10.9C13.9 11.1 14 11.3 14 11.6C14 12.2 13.1 12.6 11.4 13.4L10.2 13.9C9.1 14.4 8.6 14.7 8 14.7C7.4 14.7 6.9 14.4 5.8 13.9L4.6 13.4C2.9 12.6 2 12.2 2 11.6C2 11.3 2.1 11.1 2.4 10.9" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const SPARK_SVG = `<svg width="18" height="18" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.5L9.4 6.1L14 7.5L9.4 8.9L8 13.5L6.6 8.9L2 7.5L6.6 6.1L8 1.5Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>`;

function formatNotes(raw) {
  const lines = String(raw || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^#{1,6}\s*$/.test(line) && !/^[-*_]{3,}$/.test(line))
    .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/^[-*•]\s+/, '').replace(/\*\*(.+?)\*\*/g, '$1'));
  return lines.length ? lines : ['优化了部分体验细节与稳定性。'];
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function createUpdateModal(desktop) {
  const dialog = document.createElement('dialog');
  dialog.className = 'zh-update-dialog';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', 'zh-update-dialog-title');

  dialog.innerHTML = `<div class="zh-update-modal">
    <button type="button" class="zh-update-close" aria-label="关闭弹窗">${CLOSE_SVG}</button>
    <div class="zh-update-body">
      <div class="zh-update-title-row">
        <h1 class="zh-update-title" id="zh-update-dialog-title">发现新版本</h1>
        <span class="zh-update-version-pill" data-field="latest"></span>
        <span class="zh-update-release-icons">
          <button type="button" class="zh-update-release-icon" data-release="github" title="前往 GitHub 发行页手动下载" aria-label="前往 GitHub 发行页手动下载">${GITHUB_SVG}</button>
          <button type="button" class="zh-update-release-icon" data-release="gitee" title="前往 Gitee 发行页手动下载" aria-label="前往 Gitee 发行页手动下载">${GITEE_SVG}</button>
        </span>
      </div>
      <p class="zh-update-meta" data-field="current"></p>

      <div class="zh-update-notes">
        <h2 class="zh-update-notes-heading">版本更新说明</h2>
        <div class="zh-update-notes-scroll" data-field="scroll">
          <ol class="zh-update-notes-list" data-field="notes"></ol>
        </div>
      </div>

      <p class="zh-update-feedback" data-field="feedback" hidden></p>

      <div class="zh-update-actions">
        <button type="button" class="zh-update-btn-primary" data-action="primary" autofocus>立即更新</button>
        <div class="zh-update-progress" data-field="progress" hidden>
          <div class="zh-update-progress-row">
            <span data-field="progress-label">正在选择最快线路…</span>
            <span data-field="progress-value">0%</span>
          </div>
          <div class="zh-update-progress-track"><div class="zh-update-progress-bar" data-field="progress-bar"></div></div>
        </div>
        <button type="button" class="zh-update-btn-ghost" data-action="secondary">暂不更新</button>
      </div>
    </div>

    <div class="zh-update-visual" aria-hidden="true">
      <div class="zh-update-orb-stage">
        <div class="zh-update-chip zh-update-chip-top">${LAYERS_SVG}</div>
        <div class="zh-update-chip zh-update-chip-bottom">${SPARK_SVG}</div>
        ${ORB_SVG}
      </div>
    </div>
  </div>`;

  document.body.appendChild(dialog);

  const el = {
    latest: dialog.querySelector('[data-field="latest"]'),
    current: dialog.querySelector('[data-field="current"]'),
    scroll: dialog.querySelector('[data-field="scroll"]'),
    notes: dialog.querySelector('[data-field="notes"]'),
    feedback: dialog.querySelector('[data-field="feedback"]'),
    primary: dialog.querySelector('[data-action="primary"]'),
    secondary: dialog.querySelector('[data-action="secondary"]'),
    progress: dialog.querySelector('[data-field="progress"]'),
    progressLabel: dialog.querySelector('[data-field="progress-label"]'),
    progressValue: dialog.querySelector('[data-field="progress-value"]'),
    progressBar: dialog.querySelector('[data-field="progress-bar"]'),
    close: dialog.querySelector('.zh-update-close'),
  };

  let state = null;
  let localNotice = '';
  let lastRenderedNotes = null;

  function updateScrollFade() {
    const overflow = el.scroll.scrollHeight - el.scroll.clientHeight > 2;
    const atTop = el.scroll.scrollTop <= 2;
    const atBottom = el.scroll.scrollTop + el.scroll.clientHeight >= el.scroll.scrollHeight - 2;
    el.scroll.style.setProperty('--fade-top', overflow && !atTop ? '18px' : '0px');
    el.scroll.style.setProperty('--fade-bottom', overflow && !atBottom ? '28px' : '0px');
  }

  function render() {
    if (!state) return;
    const latest = state.latestVersion ? `V${state.latestVersion}` : '';
    el.latest.textContent = latest;
    el.latest.hidden = !latest;
    el.current.textContent = `当前版本 V${state.currentVersion || '0.0.0'}`;

    if (lastRenderedNotes !== state.releaseNotes) {
      lastRenderedNotes = state.releaseNotes;
      const lines = formatNotes(state.releaseNotes);
      el.notes.replaceChildren(...lines.map((text) => {
        const li = document.createElement('li');
        li.textContent = text;
        return li;
      }));
      el.scroll.scrollTop = 0;
    }

    const dl = state.download || { phase: 'idle' };
    const isBusy = dl.phase === 'probing' || dl.phase === 'downloading';

    const errorMessage = localNotice || (dl.phase === 'error' ? dl.error : '');
    el.feedback.textContent = errorMessage;
    el.feedback.hidden = !errorMessage;

    if (isBusy) {
      el.primary.hidden = true;
      el.progress.hidden = false;
      if (dl.phase === 'probing') {
        el.progressLabel.textContent = dl.statusText || '正在选择最快线路…';
        el.progressValue.textContent = '准备中';
        el.progressBar.style.width = '16%';
      } else {
        const receivedText = formatBytes(dl.received);
        const totalText = formatBytes(dl.total);
        const sizeHint = receivedText ? `（${receivedText}${totalText ? ` / ${totalText}` : ''}）` : '';
        el.progressLabel.textContent = `${dl.statusText || '正在下载安装包…'}${sizeHint}`;
        el.progressValue.textContent = dl.total > 0 ? `${dl.percent}%` : '下载中…';
        el.progressBar.style.width = `${dl.total > 0 ? Math.max(4, dl.percent) : 32}%`;
      }
      el.secondary.textContent = '取消';
    } else {
      el.progress.hidden = true;
      el.primary.hidden = false;
      el.secondary.textContent = '暂不更新';
      el.primary.disabled = false;
      if (dl.phase === 'downloaded') {
        el.primary.textContent = '重启安装';
      } else if (dl.phase === 'error') {
        el.primary.textContent = '重试更新';
      } else {
        el.primary.textContent = '立即更新';
      }
    }

    if (dialog.open) requestAnimationFrame(updateScrollFade);
  }

  el.scroll.addEventListener('scroll', updateScrollFade, { passive: true });
  window.addEventListener('resize', () => {
    if (dialog.open) updateScrollFade();
  });
  el.close.addEventListener('click', () => dialog.close());

  dialog.querySelectorAll('[data-release]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void desktop.openUpdateRelease?.(btn.dataset.release);
    });
  });

  el.primary.addEventListener('click', async () => {
    if (!state) return;
    localNotice = '';
    if (state.download?.phase === 'downloaded') {
      try {
        await desktop.installUpdate?.();
      } catch (error) {
        localNotice = error?.message || '无法启动安装程序，请点击上方 GitHub 或 Gitee 图标手动下载';
        render();
      }
      return;
    }
    try {
      const result = await desktop.downloadUpdate?.();
      if (result?.state) state = result.state;
      if (result?.openedReleasePage) {
        localNotice = '当前版本尚未附带安装包，已为你打开发行页，请手动下载。';
      }
      render();
    } catch (error) {
      localNotice = error?.message || '下载失败，请稍后重试或点击上方发行页图标手动下载';
      render();
    }
  });

  el.secondary.addEventListener('click', async () => {
    const phase = state?.download?.phase;
    if (phase === 'probing' || phase === 'downloading') {
      const next = await desktop.cancelUpdateDownload?.();
      if (next) state = next;
      render();
      return;
    }
    dialog.close();
  });

  // closedby="any" 兼容兜底
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const outside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e); });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e)) dialog.close();
    });
  }

  return {
    setState(nextState) {
      state = nextState;
      render();
    },
    open(nextState) {
      if (nextState) state = nextState;
      localNotice = '';
      render();
      if (!dialog.open) dialog.showModal();
      requestAnimationFrame(updateScrollFade);
    },
  };
}
