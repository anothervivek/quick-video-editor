// MCP: AI assistants drive the editor. The server side is server/mcp; this is
// the page side: the tool registry, the tools and the command bridge.
// See docs/MCP.md.

import './tools-inspect';
import './tools-view';
import './tools-edit';
import './tools-editing';
import './tools-audio';
import './tools-ai';
import './tools-project';
import './tools-transcript';
import './tools-versions';
import './tools-color';
import './tools-review';
import './tools-fx';

export { manifest, runTool, allTools } from './registry';
export { activity } from './activity';
export { listJobs } from './jobs';
// The app calls startBridge() once its media and session are loaded, so early
// calls (an assistant that just launched the app) don't race the restore.
export { startBridge } from './bridge';
