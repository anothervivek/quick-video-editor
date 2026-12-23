// Ready-made requests MCP clients can offer as prompts / slash commands.

const arg = (name, description, required = false) => ({ name, description, required });

export const PROMPTS = [
  {
    name: 'address_review_comments',
    title: 'Address the review comments',
    description: 'Work through the open review notes on the timeline, make each change, and mark it addressed with a reply.',
    arguments: [],
    text: () => `In Quick Video Editor, work through the review comments:
1. list_comments (open ones) and get_brief for context; describe_timeline to see the edit.
2. For each comment, look at that moment (render_frame at its time, get_transcript around it if it is about speech) and make the change it asks for.
3. After each change, resolve_comment with a one-line reply saying exactly what you did. If a note needs the person to decide, leave it open and say why in your summary.
4. check_edit to make sure nothing broke (gaps, flash frames), fix what it finds, then summarize.`,
  },
  {
    name: 'rough_cut_from_script',
    title: 'Rough cut from a script',
    description: 'Find each line of a script in the footage and lay the takes on the timeline, then tidy the cut.',
    arguments: [arg('script', 'Script text (default: the brief saved with the project)')],
    text: (a) => `In Quick Video Editor, build a rough cut from ${a.script ? 'this script:\n\n' + a.script + '\n\n' : 'the saved brief (get_brief).'}
1. ${a.script ? 'set_brief with the script, then ' : ''}rough_cut_from_script (prefer "best").
2. Report lines that were not found in the footage.
3. check_edit with listen: true and fix cuts that land mid-word or repeat a word (trim the clip edges a little).
4. render_contact_sheet and summarize the cut.`,
  },
  {
    name: 'make_short',
    title: 'Make a short from this video',
    description: 'Turn the edit (or one video) into a vertical short for TikTok, Reels or Shorts: tight cuts, captions, a hook title, and an export.',
    arguments: [
      arg('platform', 'tiktok, reels or shorts (default tiktok)'),
      arg('length_seconds', 'Target length in seconds (default 30)'),
      arg('media', 'Media file name or local path to start from (default: what is on the timeline)'),
    ],
    text: (a) => `Make a vertical short in Quick Video Editor${a.media ? ` from "${a.media}"` : ''}.
Target: ${a.platform || 'tiktok'}, about ${a.length_seconds || 30} seconds.
Steps:
1. Call describe_timeline (and list_media). ${a.media ? 'Import or add the media if it is not on the timeline yet (import_media / add_to_timeline).' : ''}
2. remove_silences on the talking clips, then remove_filler_words (mode "cut").
3. If it is still too long, use get_transcript to pick the strongest part and trim/delete the rest.
4. auto_reframe to 9:16 so the speaker stays in frame.
5. generate_captions with a bold style (e.g. "hype" or "marker"), position "lower".
6. Add a short hook title in the first 2 seconds with add_text (a look such as "pop-shadow").
7. render_contact_sheet to check the result and fix anything that looks wrong.
8. export with preset "${a.platform || 'tiktok'}" and report the file path when get_export_status says done.`,
  },
  {
    name: 'clean_up_interview',
    title: 'Clean up an interview',
    description: 'Remove silences and filler words, even out and clean the voice, add captions and lower thirds.',
    arguments: [arg('speaker_name', 'Name for the lower third'), arg('speaker_role', 'Role or title under the name')],
    text: (a) => `Clean up the interview in Quick Video Editor.
1. describe_timeline to find the interview clips.
2. remove_silences (keep natural pauses: min_silence 0.7), then remove_filler_words with mode "cut".
3. apply_audio_preset "clear-voice" (or "noisy-location" if there is background noise) and normalize_audio to -16 LUFS.
4. generate_captions with style "clean".
${a.speaker_name ? `5. apply_template with a lower-third template (see list_templates) at 1 s, texts ["${a.speaker_name}"${a.speaker_role ? `, "${a.speaker_role}"` : ''}].` : '5. If you know the speaker, add a lower third with apply_template.'}
6. render_frame at a few times to check captions and the lower third are readable, then summarize what changed.`,
  },
  {
    name: 'captions_and_title',
    title: 'Add captions and a title',
    description: 'Transcribe the speech into styled captions and put a title at the start.',
    arguments: [arg('title', 'Title text', true), arg('caption_style', 'Caption look id (see list_text_styles), default "clean"')],
    text: (a) => `In Quick Video Editor: generate_captions (style "${a.caption_style || 'clean'}"), then add the title "${a.title}" at 0 s for 3 s with add_text (a title look with an in and out animation). render_frame at 1 s and at a moment with captions to check they don't overlap; move the title up (y about 0.3) if they do.`,
  },
  {
    name: 'beat_edit',
    title: 'Cut the clips to the music',
    description: 'Put the clips on the beat of a music track and add a transition at every cut.',
    arguments: [arg('music', 'Music media name or local path (default: the music on the timeline)'), arg('every', 'Cut every 1, 2 or 4 beats (default 2)')],
    text: (a) => `In Quick Video Editor: ${a.music ? `import_media/add_music "${a.music}" at 0 s, ` : ''}then cut_to_beats every ${a.every || 2} beats, apply_transition with all=true and a quick transition (see list_transitions), and render_contact_sheet to check. Trim the music to the end of the video (trim_clip) and add a 1 s fade out (set_clip_properties fadeOut).`,
  },
  {
    name: 'youtube_ready',
    title: 'Prepare a YouTube upload',
    description: 'Chapters from markers, a title card, an end card, loudness for YouTube and a 1080p export.',
    arguments: [arg('title', 'Video title', true)],
    text: (a) => `Prepare "${a.title}" for YouTube in Quick Video Editor: set_canvas 16:9; add the title card at the start (apply_template or add_text); add markers with notes at each new topic (add_marker; use get_transcript to find them) so the export writes chapters; apply_template "thanks"-style end card in the last 4 s; normalize_audio dialogue to -14 LUFS; then export with preset "yt1080".`,
  },
];

export function promptList() {
  return PROMPTS.map(({ name, title, description, arguments: args }) => ({ name, title, description, arguments: args }));
}

export function getPrompt(name, args = {}) {
  const p = PROMPTS.find((x) => x.name === name);
  if (!p) throw new Error(`Unknown prompt ${name}`);
  return { description: p.description, messages: [{ role: 'user', content: { type: 'text', text: p.text(args) } }] };
}
