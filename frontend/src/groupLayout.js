import { GROUP_DEFAULT_COLUMNS, memberIdsOf } from './constants.js';

export function deriveGroupRows(members) {
  const rows = [];
  for (const node of members.slice().sort((a, b) => a.y - b.y)) {
    const row = rows.at(-1);
    const first = row?.[0];
    if (first && node.y < first.y + Math.min(node.h, first.h) / 2) row.push(node);
    else rows.push([node]);
  }
  return rows.map((row) => row.sort((a, b) => a.x - b.x).map((member) => member.id));
}

export function groupRows(data) {
  const ids = memberIdsOf(data);
  const sizes = data.rowSizes;
  if (Array.isArray(sizes) && sizes.every((size) => Number.isInteger(size) && size > 0)
    && sizes.reduce((sum, size) => sum + size, 0) === ids.length) {
    let start = 0;
    return sizes.map((size) => ids.slice(start, start += size));
  }
  const columns = Math.min(8, Math.max(1, Math.trunc(Number(data.columns)) || GROUP_DEFAULT_COLUMNS));
  return Array.from({ length: Math.ceil(ids.length / columns) }, (_, index) => ids.slice(index * columns, (index + 1) * columns));
}

export function groupRowGeometry(rows, nodes, left, top) {
  const geometry = [];
  for (const row of rows) {
    let x = left;
    let bottom = top;
    const slots = [];
    for (const id of row) {
      const member = nodes.get(id);
      if (!member) continue;
      slots.push({ member, x, y: top });
      x += member.w + 8;
      bottom = Math.max(bottom, top + member.h);
    }
    if (!slots.length) continue;
    geometry.push({ slots, top, bottom, right: x - 8 });
    top = bottom + 8;
  }
  return geometry;
}

export function groupDrop(rows, id, x, y, scale) {
  let index = 0;
  let column = 0;
  let newRow = true;
  for (const [i, row] of rows.entries()) {
    const edge = Math.min(8 / scale, (row.bottom - row.top) / 4);
    if (y < row.top + edge) break;
    if (y <= row.bottom - edge) {
      index = i;
      column = row.slots.findIndex(({ member, x: slotX }) => x < slotX + member.w / 2);
      if (column === -1) column = row.slots.length;
      newRow = false;
      break;
    }
    index = i + 1;
  }
  const before = rows.map((row) => row.slots.map(({ member }) => member.id));
  const next = before.map((row) => row.slice());
  if (newRow) next.splice(index, 0, [id]);
  else next[index].splice(column, 0, id);
  // Remove the old slot after insertion so the preview and commit use the same geometry.
  const sourceRow = before.findIndex((row) => row.includes(id));
  if (sourceRow !== -1) {
    const sourceColumn = before[sourceRow].indexOf(id);
    const rowOffset = Number(newRow && index <= sourceRow);
    const colOffset = Number(!newRow && index === sourceRow && column <= sourceColumn);
    next[sourceRow + rowOffset].splice(sourceColumn + colOffset, 1);
  }
  const result = next.filter((row) => row.length);
  if (result.length === before.length && result.every((row, i) => row.length === before[i].length
    && row.every((memberId, j) => memberId === before[i][j]))) return null;
  return { rows: result, newRow };
}
