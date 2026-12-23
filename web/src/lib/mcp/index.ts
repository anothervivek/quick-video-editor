// MCP: AI assistants drive the editor. The server side is server/mcp; this is
// the page side: the tool registry, the tools and the command bridge.
// See docs/MCP.md.

import './tools-inspect';
import './tools-view';
import './tools-edit';
import './tools-audio';
import './tools-ai';
import './tools-project';
import { startBridge } from './bridge';

export { manifest, runTool, allTools } from './registry';
export { activity } from './activity';
export { listJobs } from './jobs';

startBridge();
