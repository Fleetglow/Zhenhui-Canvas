import { Editor, Extension, Mark, generateHTML, getSchema, mergeAttributes } from '@tiptap/core';
import { DOMParser as ProseMirrorDOMParser, DOMSerializer } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import Paragraph from '@tiptap/extension-paragraph';
import Link from '@tiptap/extension-link';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import { closeHistory, isHistoryTransaction } from '@tiptap/pm/history';
import { TextSelection } from '@tiptap/pm/state';
import DOMPurify from 'dompurify';

// Name lives in editable text, never in an attribute that can become stale after rename.
let variableKey = 0;
const Variable = Mark.create({
  name: 'variable',
  inclusive: true,
  excludes: '_',
  addAttributes: () => ({ key: {
    default: null,
    parseHTML: () => ++variableKey,
    renderHTML: () => ({}),
  } }),
  parseHTML: () => [{ tag: 'mark[data-variable]' }],
  renderHTML: ({ HTMLAttributes }) => ['mark', mergeAttributes(HTMLAttributes, {
    class: 'canvas-variable-token', 'data-variable': '',
  }), 0],
  markdownTokenName: 'variable',
  markdownTokenizer: {
    name: 'variable',
    level: 'inline',
    start: src => src.indexOf('{{'),
    tokenize(src) {
      const match = /^\{\{(?=[^{}\n]*\S)([^{}\n]+)\}\}/.exec(src);
      if (!match) return undefined;
      return { type: 'variable', raw: match[0], text: match[1] };
    },
  },
  parseMarkdown: token => ({
    mark: 'variable',
    attrs: { key: ++variableKey },
    content: [{ type: 'text', text: decodeEntities(token.text).replace(/\\([\\`*{}\[\]()#+\-.!_>~|])/g, '$1') }],
  }),
  renderMarkdown: (node, helpers) => `{{${helpers.renderChildren(node.content)}}}`,
});

// A terminal hard break needs HTML: Markdown trims the final newline of a paragraph.
const isHardBreakHTML = token => token.type === 'html' && /^(?:<br\s*\/?>\s*)+$/i.test(token.raw);

// 3.32.2 escapes inline delimiters but misses literal block prefixes in paragraphs.
// Ask its own lexer which output would become a block, then encode that prefix.
const SafeParagraph = Paragraph.extend({
  renderMarkdown(node, helpers, context) {
    if (!node.content?.length) return Paragraph.config.renderMarkdown.call(this, node, helpers, context);
    const rendered = helpers.renderChildren(node.content || []);
    const tokens = manager.instance.lexer(rendered);
    return tokens.map(token => {
      if (token.type === 'paragraph' || token.type === 'space' || isHardBreakHTML(token)) return token.raw;
      const index = token.raw.search(/\S/);
      if (index < 0) return token.raw;
      return token.raw.slice(0, index) + `&#${token.raw.codePointAt(index)};` + token.raw.slice(index + 1);
    }).join('');
  },
});

function decodeEntities(value) {
  const textarea = document.createElement('textarea');
  textarea.innerHTML = value;
  return textarea.value;
}

const SafeLink = Link.extend({
  renderMarkdown(node, helpers) {
    const href = String(node.attrs?.href || '').replace(/&/g, '&amp;').replace(/[\\<>\s]/g, char => {
      if (/\s/.test(char)) return `&#${char.codePointAt(0)};`;
      return `\\${char}`;
    });
    const title = String(node.attrs?.title || '').replace(/&/g, '&amp;').replace(/[\\"]/g, '\\$&')
      .replace(/[\r\n]/g, char => `&#${char.codePointAt(0)};`);
    return `[${helpers.renderChildren(node)}](<${href}>${title ? ` "${title}"` : ''})`;
  },
  parseMarkdown(token, helpers) {
    const content = helpers.parseInline(token.tokens || []).map(node => {
      if (!node.marks?.some(mark => mark.type === 'variable')) return node;
      return { ...node, text: `{{${node.text}}}`,
        marks: node.marks.filter(mark => mark.type !== 'variable') };
    });
    return helpers.applyMark('link', content, {
      href: decodeEntities(token.href), title: token.title ? decodeEntities(token.title) : null,
    });
  },
});

function codeBlockHTML(node, HTMLAttributes, options) {
  return ['div', { class: 'markdown-code-block' },
    ['div', { class: 'markdown-code-header', contenteditable: 'false' },
      ['span', { class: 'markdown-code-language' }, node.attrs.language || 'text'],
      ['button', { type: 'button', class: 'markdown-code-copy', 'aria-live': 'polite' }, '复制']],
    ['pre', mergeAttributes(options.HTMLAttributes, HTMLAttributes),
      ['code', { class: node.attrs.language ? options.languageClassPrefix + node.attrs.language : null }, 0]]];
}

// Extend the installed StarterKit node so its Markdown rules, commands and shortcuts stay native.
const CanvasStarterKit = StarterKit.extend({
  addExtensions() {
    return this.parent().map(extension => {
      if (extension.name === 'blockquote') return extension.extend({
        renderMarkdown(node, helpers) {
          return (node.content || []).map((child, index) => {
            const content = helpers.renderChild?.(child, index) ?? helpers.renderChildren([child]);
            // Spaces on a code line are content, even when that line has no other text.
            return content.split('\n').map(line => line === '' ? '>' : `> ${line}`).join('\n');
          }).join('\n>\n');
        },
      });
      if (extension.name !== 'codeBlock') return extension;
      return extension.extend({
      addAttributes() {
        return { ...this.parent(), language: {
          default: this.options.defaultLanguage,
          rendered: false,
          parseHTML: element => {
            const prefix = this.options.languageClassPrefix;
            const code = element.querySelector('code');
            return prefix && [...(code?.classList || [])].find(name => name.startsWith(prefix))?.slice(prefix.length) || null;
          },
        } };
      },
      parseHTML() {
        return [
          { tag: 'div.markdown-code-block', contentElement: 'pre > code', preserveWhitespace: 'full' },
          { tag: 'pre', contentElement: element => element.querySelector('code') || element, preserveWhitespace: 'full' },
        ];
      },
      parseMarkdown(token, helpers) {
        // The lexer already recognizes fenced/indented code, including nested fences.
        return helpers.createNode('codeBlock', { language: token.lang || null },
          token.text ? [helpers.createTextNode(token.text)] : []);
      },
      renderMarkdown(node) {
        const text = (node.content || []).map(child => child.text || '').join('');
        const longest = Math.max(0, ...(text.match(/`+/g) || []).map(run => run.length));
        const fence = '`'.repeat(Math.max(3, longest + 1));
        return `${fence}${node.attrs?.language || ''}\n${text}\n${fence}`;
      },
      renderHTML({ node, HTMLAttributes }) {
        return codeBlockHTML(node, HTMLAttributes, this.options);
      },
      addNodeView() {
        return ({ node }) => {
          const { dom, contentDOM } = DOMSerializer.renderSpec(document, codeBlockHTML(node, {}, this.options));
          const header = dom.querySelector('.markdown-code-header');
          return {
            dom,
            contentDOM,
            update: next => {
              if (next.type !== node.type) return false;
              node = next;
              header.querySelector('.markdown-code-language').textContent = next.attrs.language || 'text';
              if (next.attrs.language) contentDOM.className = this.options.languageClassPrefix + next.attrs.language;
              else contentDOM.removeAttribute('class');
              return true;
            },
            stopEvent: event => header.contains(event.target),
            ignoreMutation: mutation => mutation.type !== 'selection' && header.contains(mutation.target),
          };
        };
      },
      });
    });
  },
});

const extensions = () => [
  CanvasStarterKit.configure({
    heading: { levels: [1, 2, 3, 4, 5, 6] },
    paragraph: false,
    link: false,
    trailingNode: false,
  }),
  SafeParagraph,
  SafeLink.configure({ openOnClick: false, autolink: false }),
  Variable,
];
class CanvasMarkdownManager extends MarkdownManager {
  // 3.32.2 calls this encoder directly for both single text nodes and marked text arrays.
  encodeTextForMarkdown(text, node, parent) {
    const rendered = super.encodeTextForMarkdown(text, node, parent);
    if (parent?.type === 'codeBlock' || node.marks?.some(mark => mark.type === 'code' || mark.type === 'variable')) {
      return rendered;
    }
    return rendered.replace(/[{}]/g, '\\$&');
  }

  renderNodeToMarkdown(node, parent, index = 0, level = 0, meta = {}) {
    if (node.type === 'hardBreak') {
      return index === (parent?.content?.length || 0) - 1 ? '<br>' : '\\\n';
    }
    return super.renderNodeToMarkdown(node, parent, index, level, meta);
  }
}
const manager = new CanvasMarkdownManager({ extensions: extensions() });

// Keep unsupported source editable without passing it through a lossy schema.
export function supportsMarkdownWysiwyg(source) {
  const supported = new Set(['space', 'heading', 'paragraph', 'text', 'escape', 'strong',
    'em', 'del', 'codespan', 'code', 'br', 'hr', 'blockquote', 'list', 'list_item',
    'link', 'variable']);
  const check = tokens => tokens.every(token => (supported.has(token.type) || isHardBreakHTML(token))
    && !token.task
    && (!token.tokens || check(token.tokens))
    && (!token.items || check(token.items)));
  return check(manager.instance.lexer(String(source || '')));
}

// Keep exact source at both ends of a template replacement, even if two
// spellings parse to the same document. The history step restores the key.
const SourceHistory = Extension.create({
  name: 'markdownSourceHistory',
  addGlobalAttributes: () => [{
    types: ['doc'],
    attributes: { sourceRevision: { default: null, rendered: false } },
  }],
});

/** Source remains byte-for-byte unchanged until a document transaction changes it. */
export function createMarkdownEditor(element, content, onUpdate, { onUnsupportedPaste } = {}) {
  let source = String(content || '');
  const snapshots = new Map();
  let revision = 0;
  const syncPlaceholder = ({ state: { doc } }) => {
    // An empty list item still displays a marker. Show the hint only in a blank paragraph.
    element.classList.toggle('is-empty', doc.childCount === 1 && doc.firstChild.type.name === 'paragraph' && doc.firstChild.content.size === 0);
  };
  const editor = new Editor({
    element,
    extensions: [...extensions(), Markdown, SourceHistory],
    content: source,
    contentType: 'markdown',
    editorProps: {
      attributes: { class: 'markdown-editor-content' },
      clipboardSerializer: new DOMSerializer({
        ...DOMSerializer.nodesFromSchema(getSchema(extensions())),
        codeBlock: node => ['pre', ['code', {
          class: node.attrs.language ? `language-${node.attrs.language}` : null,
        }, 0]],
      }, DOMSerializer.marksFromSchema(getSchema(extensions()))),
      clipboardTextSerializer(slice) {
        if (slice.content.childCount === 1 && slice.content.firstChild.type.spec.code) {
          return slice.content.firstChild.textContent;
        }
        return manager.serialize({ type: 'doc', content: slice.content.toJSON() || [] });
      },
      handlePaste(view, event) {
        const text = event.clipboardData?.getData('text/plain');
        if (text == null) return false;
        event.preventDefault();
        if (view.state.selection.$from.parent.type.spec.code
          || editor.isActive('code')) {
          view.dispatch(view.state.tr.insertText(text.replace(/\r\n?/g, '\n')).scrollIntoView());
        } else if (supportsMarkdownWysiwyg(text)) {
          editor.commands.insertContent(text, { contentType: 'markdown' });
        } else if (onUnsupportedPaste) {
          // The source editor shares this host and must not handle this paste again.
          event.stopPropagation();
          const { doc, selection: { from, to } } = view.state;
          const before = from <= 1 ? '' : from >= doc.content.size - 1 ? source : manager.serialize(doc.cut(0, from).toJSON());
          const after = to >= doc.content.size - 1 ? '' : to <= 1 ? source : manager.serialize(doc.cut(to).toJSON());
          onUnsupportedPaste([before.trimEnd(), text, after.trimStart()].filter(Boolean).join('\n\n'));
        } else {
          editor.commands.insertContent({ type: 'text', text });
        }
        return true;
      },
      handleKeyDown(view, event) {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && /^[1-6]$/.test(event.key)) {
          event.preventDefault();
          toggleMarkdownHeading(editor, Number(event.key));
          return true;
        }
        return false;
      },
    },
    onUpdate({ editor, transaction }) {
      const doc = editor.state.doc;
      const snapshot = isHistoryTransaction(transaction) ? snapshots.get(doc.attrs.sourceRevision) : undefined;
      source = snapshot?.content.eq(doc.content) ? snapshot.source : editor.getMarkdown();
      syncPlaceholder(editor);
      onUpdate?.(source);
    },
  });
  editor.getMarkdown = () => manager.serialize(editor.getJSON());
  syncPlaceholder(editor);
  editor.getSourceMarkdown = () => source;
  editor.setSourceMarkdown = (value, { undoable = false } = {}) => {
    const next = String(value ?? '');
    if (next === source) return true;
    if (!supportsMarkdownWysiwyg(next)) return false;
    // One ProseMirror transaction retains the existing undo stack for template replacement.
    const doc = editor.schema.nodeFromJSON(editor.markdown.parse(next));
    if (undoable) {
      snapshots.set(++revision, { content: editor.state.doc.content, source });
      editor.view.dispatch(editor.state.tr.setDocAttribute('sourceRevision', revision)
        .setMeta('preventUpdate', true).setMeta('addToHistory', false));
      snapshots.set(++revision, { content: doc.content, source: next });
      while (snapshots.size > 202) snapshots.delete(snapshots.keys().next().value);
    }
    const transaction = closeHistory(editor.state.tr).replaceWith(0, editor.state.doc.content.size, doc.content)
      .setDocAttribute('sourceRevision', undoable ? revision : null).setMeta('preventUpdate', true);
    if (!undoable) transaction.setMeta('addToHistory', false);
    editor.view.dispatch(transaction);
    editor.view.dispatch(closeHistory(editor.state.tr));
    source = next;
    syncPlaceholder(editor);
    onUpdate?.(source);
    return true;
  };
  return editor;
}

// Native commands clear selected marks and normalize the selected blocks.
export function clearMarkdownFormatting(editor) {
  if (editor.state.selection.empty) return;
  editor.chain().focus().command(({ tr }) => {
    closeHistory(tr);
    return true;
  }).unsetAllMarks({ ignoreClearable: true }).clearNodes().run();
  editor.view.dispatch(closeHistory(editor.state.tr));
}

// Split selected explicit lines before applying block formatting.
function selectedLineChain(editor, skipLists = false) {
  return editor.chain().focus().command(({ tr }) => {
    closeHistory(tr);
    const { from, to, empty } = tr.selection;
    const last = empty ? to : to - 1;
    let start = from;
    let end = !empty && tr.selection.$to.parent.isTextblock && tr.selection.$to.parentOffset === 0
      ? TextSelection.near(tr.doc.resolve(last), -1).to : to;
    const breaks = [];
    tr.doc.nodesBetween(from, to, (node, pos) => {
      if (skipLists && (node.type.name === 'bulletList' || node.type.name === 'orderedList')) return false;
      if (!node.isTextblock || node.type.spec.code) return;
      const contentStart = pos + 1;
      const contentEnd = contentStart + node.content.size;
      if (contentStart > last || contentEnd < from) return false;
      const lines = [];
      node.forEach((child, offset) => {
        if (child.type.name === 'hardBreak') lines.push(contentStart + offset);
        if (child.isText) {
          for (let i = 0; i < child.text.length; i++) {
            if (child.text[i] === '\n') lines.push(contentStart + offset + i);
          }
        }
      });
      const lineStart = lines.filter(p => p < from).at(-1) ?? contentStart - 1;
      const lineEnd = lines.find(p => p >= last) ?? contentEnd;
      if (from >= contentStart && from <= contentEnd) start = lineStart + 1;
      if (last >= contentStart && last <= contentEnd) end = lineEnd;
      breaks.push(...lines.filter(p => p >= lineStart && p <= lineEnd));
      return false;
    });
    // Keep a blank line's cursor between its two splits instead of spanning both neighbors.
    let cursor = start === end ? start : null;
    // Descending positions stay valid; split preserves inline nodes and their marks.
    for (const pos of breaks.reverse()) {
      const mapFrom = tr.mapping.maps.length;
      tr.delete(pos, pos + 1).split(pos);
      if (cursor !== null) {
        cursor = tr.mapping.slice(mapFrom).map(cursor, cursor === pos ? -1 : 1);
      }
    }
    if (breaks.length || start !== from || end !== to) {
      tr.setSelection(cursor !== null ? TextSelection.create(tr.doc, cursor)
        : TextSelection.between(tr.doc.resolve(tr.mapping.map(start, 1)),
          tr.doc.resolve(tr.mapping.map(end, -1))));
    }
    return true;
  });
}

export function toggleMarkdownHeading(editor, level) {
  return selectedLineChain(editor).toggleHeading({ level }).run();
}

// Keep existing list structure native.
export function toggleMarkdownList(editor, listType) {
  return selectedLineChain(editor, true).toggleList(listType, 'listItem').run();
}

export function markdownToHTML(markdown) {
  if (!markdown) return '';
  if (!supportsMarkdownWysiwyg(markdown)) {
    const preview = document.createElement('pre');
    preview.className = 'markdown-source-preview';
    preview.title = '包含不支持的富文本语法，显示 Markdown 源码';
    preview.textContent = String(markdown);
    return DOMPurify.sanitize(preview.outerHTML);
  }
  const html = generateHTML(manager.parse(String(markdown)), extensions());
  // Sanitize final HTML, including variable marks; never substitute strings into attributes.
  return DOMPurify.sanitize(html, { ADD_ATTR: ['data-variable', 'contenteditable'] });
}

export function htmlToMarkdown(html) {
  const safe = DOMPurify.sanitize(html, { ADD_ATTR: ['data-variable'] });
  const element = document.createElement('div');
  element.innerHTML = safe;
  // Also discard header fragments cloned by a cross-block clipboard selection.
  element.querySelectorAll('.markdown-code-header').forEach(header => header.remove());
  const doc = ProseMirrorDOMParser.fromSchema(getSchema(extensions()))
    .parse(element, { preserveWhitespace: 'full' });
  return manager.serialize(doc.toJSON());
}

// Only reads source-mode contenteditable DOM. Chromium innerText double-counts
// empty DIV lines produced by insertText; BR at a block's end is its caret filler.
export function readMarkdownSource(element) {
  const read = node => {
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    if (node.tagName === 'BR') return node.nextSibling ? '\n' : '';
    const children = [...node.childNodes];
    const block = child => child?.nodeType === 1 && /^(DIV|P)$/.test(child.tagName);
    return children.map((child, index) => {
      const separator = index > 0 && (block(child) || block(children[index - 1])) ? '\n' : '';
      return separator + read(child);
    }).join('');
  };
  return read(element).replace(/\r\n/g, '\n');
}

export function renderMarkdownReadonly(markdown) {
  return markdownToHTML(markdown);
}
