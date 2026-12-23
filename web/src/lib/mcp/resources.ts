// MCP resources served from the page (the list is static on the server).

import { editor } from '../editor';
import { describeTimeline, mediaSummary } from './describe';

export function readResource(uri: string): { mimeType: string; text: string } {
  switch (uri) {
    case 'qve://project': return { mimeType: 'application/json', text: JSON.stringify(editor.get().project) };
    case 'qve://timeline': return { mimeType: 'text/plain', text: describeTimeline() };
    case 'qve://media': return { mimeType: 'application/json', text: JSON.stringify(mediaSummary()) };
    default: throw new Error(`Unknown resource ${uri}`);
  }
}
