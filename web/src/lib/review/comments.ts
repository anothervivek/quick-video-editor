// Review comments: notes pinned to a timeline time ("hold the opening shot a
// beat longer"). You or an AI assistant address them; an addressed note can
// carry a reply saying what was changed. Stored in the project (undoable).

import { editor, labelNext, rootProject, setProject } from '../editor';
import { Project, ReviewComment } from '../project';

const uid = () => 'cm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/** Comments of the whole edit, in time order. */
export function commentsOf(p: Project = editor.get().project): ReviewComment[] {
  return [...(rootProject(p).comments ?? [])].sort((a, b) => a.t - b.t || a.at - b.at);
}

function update(label: string, fn: (list: ReviewComment[]) => ReviewComment[]) {
  labelNext(label);
  setProject((p) => {
    const list = fn(p.comments ?? []);
    const { comments: _old, ...rest } = p;
    return list.length ? { ...rest, comments: list } : rest;
  });
}

export function addComment(text: string, t = editor.get().time, author = 'You'): ReviewComment {
  const c: ReviewComment = { id: uid(), t: Math.max(0, t), text: text.trim(), author, at: Date.now(), status: 'open' };
  if (!c.text) throw new Error('Write the comment first');
  update('Add comment', (l) => [...l, c]);
  return c;
}

export function editComment(id: string, text: string) {
  update('Edit comment', (l) => l.map((c) => (c.id === id ? { ...c, text: text.trim() } : c)));
}

/** Mark addressed (optionally with a reply saying what changed) or open again. */
export function setCommentStatus(id: string, status: ReviewComment['status'], reply?: string, by = 'You') {
  update(status === 'addressed' ? 'Resolve comment' : 'Reopen comment', (l) => l.map((c) => {
    if (c.id !== id) return c;
    if (status === 'open') { const { reply: _r, replyBy: _b, ...rest } = c; return { ...rest, status }; }
    return { ...c, status, ...(reply?.trim() ? { reply: reply.trim(), replyBy: by } : {}) };
  }));
}

export function deleteComment(id: string) {
  update('Delete comment', (l) => l.filter((c) => c.id !== id));
}

export function clearAddressed() {
  update('Clear addressed comments', (l) => l.filter((c) => c.status !== 'addressed'));
}
