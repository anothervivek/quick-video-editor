// MCP tools for reviewing an edit: timestamped review comments an assistant
// can read and resolve, the edit check, the brief / script and a rough cut
// built from it, sending the timeline to another editing app, and moving text
// out of the areas short-video apps cover.

import { editor } from '../editor';
import { addComment, commentsOf, setCommentStatus } from '../review/comments';
import { EditIssue, checkEdit, fixIssue } from '../review/check';
import { buildRoughCut, getBrief, matchScript, setBrief } from '../review/script';
import { NLE_FORMATS, NleFormat, sendToEditingApp } from '../nle';
import { SAFE_ZONES, SafePlatform, fitTextToSafeArea } from '../review/safezones';
import { bool, defineTools, fail, num, obj, reply, str, text } from './registry';
import { r3 } from './describe';

let lastIssues: EditIssue[] = [];

defineTools([
  {
    name: 'list_comments', title: 'Review comments', readOnly: true,
    input: obj({ status: str('Which comments (default open)', ['open', 'addressed', 'all']) }),
    description: 'Timestamped review notes left on the timeline (by the person or a reviewer), e.g. "music too loud here" at 0:12. Work through the open ones, then mark each with resolve_comment and a short reply saying what you changed.',
    run: (a) => {
      const want = a.status ?? 'open';
      const list = commentsOf().filter((c) => want === 'all' || c.status === want);
      return reply(list.length ? `${list.length} ${want === 'all' ? '' : want + ' '}comment${list.length > 1 ? 's' : ''}` : `No ${want === 'all' ? '' : want + ' '}comments`,
        list.map((c) => ({ id: c.id, time: r3(c.t), text: c.text, author: c.author, status: c.status, ...(c.reply ? { reply: c.reply, reply_by: c.replyBy } : {}) })));
    },
  },
  {
    name: 'add_comment', title: 'Add a review comment', label: () => 'Adding a comment',
    input: obj({ time: num('Timeline seconds (default: the playhead)', { min: 0 }), text: str('The note') }, ['text']),
    description: 'Pin a note to a moment on the timeline, e.g. a question for the person or something to fix later. Shows as a pin on the ruler and in the Review panel.',
    run: (a, ctx) => {
      const c = addComment(String(a.text).trim() || fail('Empty comment'), a.time ?? editor.get().time, ctx.client || 'Assistant');
      return reply('Comment added', { id: c.id, time: r3(c.t) });
    },
  },
  {
    name: 'resolve_comment', title: 'Resolve a review comment', label: () => 'Resolving a comment',
    input: obj({
      comment_id: str('Comment id from list_comments'),
      reply: str('One line on what you changed (shown under the comment)'),
      reopen: bool('Set the comment back to open instead'),
    }, ['comment_id']),
    description: 'Mark a review comment as addressed, with a short reply the person sees, after making the change it asks for. reopen: true undoes that.',
    run: (a, ctx) => {
      const c = commentsOf().find((x) => x.id === a.comment_id) ?? fail(`No comment "${a.comment_id}" (list_comments)`);
      setCommentStatus(c.id, a.reopen ? 'open' : 'addressed', a.reopen ? undefined : a.reply, ctx.client || 'Assistant');
      return text(a.reopen ? 'Reopened' : 'Marked addressed');
    },
  },
  {
    name: 'check_edit', title: 'Check the edit', readOnly: true,
    input: obj({
      listen: bool('Also find cuts in the middle of a word and words repeated across a cut (transcribes speaking clips that have no transcript yet; slower the first time)'),
      black_frames: bool('Look for black frames inside clips (default true)'),
    }),
    description: 'A rough-cut check before export: offline media, gaps showing black, flash frames (clips of 1–2 frames), the same footage used twice, black frames, and (with listen) cuts mid-word or repeating a word. Gap issues can be fixed with fix_edit_issue.',
    run: async (a, ctx) => {
      lastIssues = await checkEdit({ transcribe: !!a.listen, blackFrames: a.black_frames !== false, onProgress: (p, m) => ctx.progress(p, m) });
      return reply(lastIssues.length ? `${lastIssues.length} thing${lastIssues.length > 1 ? 's' : ''} to look at` : 'No problems found',
        lastIssues.map((i) => ({ id: i.id, kind: i.kind, severity: i.severity, time: r3(i.t), ...(i.t1 != null ? { end: r3(i.t1) } : {}), title: i.title, detail: i.detail, clips: i.clips, fixable: !!i.fixable })));
    },
  },
  {
    name: 'fix_edit_issue', title: 'Fix an edit-check issue', label: () => 'Fixing an issue',
    input: obj({ issue_id: str('Issue id from check_edit (one marked fixable)') }, ['issue_id']),
    description: 'Apply the one-step fix for an issue from the last check_edit, e.g. close a gap. Run check_edit again afterwards: times move.',
    run: (a) => {
      const i = lastIssues.find((x) => x.id === a.issue_id) ?? fail(`No issue "${a.issue_id}" in the last check (run check_edit)`);
      if (!i.fixable || !fixIssue(i)) fail('That issue has no automatic fix: change the edit by hand');
      lastIssues = lastIssues.filter((x) => x !== i);
      return text(`Fixed: ${i.title}`);
    },
  },
  {
    name: 'get_brief', title: 'Read the brief / script', readOnly: true,
    input: obj({}),
    description: 'The brief or script saved with the project (Script panel): what the video is for, who it is for, and the lines to say. Read it before making editing decisions.',
    run: () => { const b = getBrief(); return b ? text(b) : text('No brief saved for this project'); },
  },
  {
    name: 'set_brief', title: 'Save the brief / script', label: () => 'Saving the brief',
    input: obj({ text: str('The whole brief or script (replaces what is there)') }, ['text']),
    description: 'Save a brief or script with the project, shown in the Script panel. rough_cut_from_script uses it.',
    run: (a) => { setBrief(String(a.text)); return text('Brief saved'); },
  },
  {
    name: 'rough_cut_from_script', title: 'Rough cut from a script', destructive: true, label: () => 'Building a rough cut',
    input: obj({
      script: str('Script text (default: the saved brief). Headings, [directions], (notes) and speaker names are ignored.'),
      media: { type: 'array', items: { type: 'string' }, description: 'Media file names to search (default: all video and audio)' },
      prefer: str('Several good takes of a line: the best match or the last one recorded (default best)', ['best', 'last']),
      replace: bool('Replace what is on the main track (default: add after it)'),
    }),
    description: 'Find each line of the script in the footage (transcribing it if needed) and lay the matching takes on the timeline in script order, as one undo step. Lines that were never said are reported as missing.',
    run: async (a, ctx) => {
      const script = String(a.script ?? getBrief()).trim() || fail('No script: pass script or save one with set_brief');
      const matches = await matchScript(script, { media: a.media, prefer: a.prefer, onProgress: (p, m) => ctx.progress(p * 0.95, m), signal: { get canceled() { return ctx.signal.aborted; } } });
      const found = matches.filter((m) => m.media);
      if (!found.length) fail(matches.length ? 'None of the script lines were found in the footage' : 'The script has no lines to find');
      const ids = buildRoughCut(matches, { replace: !!a.replace });
      return reply(`Placed ${found.length} of ${matches.length} lines (${ids.length} clips)`, matches.map((m) => ({
        line: m.line.text, found: !!m.media, ...(m.media ? { media: m.media, from: r3(m.s0), to: r3(m.s1), score: r3(m.score), said: m.said, takes: m.takes } : {}),
      })));
    },
  },
  {
    name: 'send_to_editing_app', title: 'Send to an editing app', readOnly: true,
    input: obj({
      format: str('fcpxml: Final Cut Pro / DaVinci Resolve. xmeml: Premiere Pro / DaVinci Resolve.', NLE_FORMATS.map((f) => f.value)),
      name: str('File name (default: the project name)'),
    }, ['format']),
    description: 'Save the timeline as a file another editing app can open (cuts, tracks, clip volume; linked to the original media files) in the exports folder. Titles, stickers and effects are listed in the report as not carried over.',
    run: async (a) => {
      const r = await sendToEditingApp(a.format as NleFormat, a.name);
      return reply(`Saved ${r.file}`, { path: r.path, clips: r.report.clips, tracks: r.report.tracks, not_included: r.report.skipped, notes: r.report.notes });
    },
  },
  {
    name: 'fit_text_to_safe_area', title: 'Move text into the safe area', label: () => 'Moving text into the safe area',
    input: obj({
      platform: str('Which app\'s buttons and captions to avoid (default generic)', Object.keys(SAFE_ZONES)),
      clip_ids: { type: 'array', items: { type: 'string' }, description: 'Only these text clips (default: all)' },
    }),
    description: 'For vertical (9:16) edits: move titles and captions up or down so TikTok / Reels / Shorts buttons, names and captions don\'t cover them. Text with position keyframes is left alone. One undo step.',
    run: (a) => {
      const n = fitTextToSafeArea((a.platform ?? 'generic') as SafePlatform, a.clip_ids);
      return text(n ? `Moved ${n} text clip${n > 1 ? 's' : ''} into the ${SAFE_ZONES[(a.platform ?? 'generic') as SafePlatform].label} safe area` : 'All text is already in the safe area');
    },
  },
]);
