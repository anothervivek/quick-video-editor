// Who may talk to the server. It listens on this computer only, but every web
// page open in a browser on this computer can send requests to it too, so each
// request has to come from the editor's own page (or from a program that isn't
// a browser, like an MCP client or curl).
//
//   Host            must be this server's own address. A site that points its
//                   name at 127.0.0.1 (DNS rebinding) still sends its own name.
//   Origin          when present, must be the editor's page. Browsers always
//                   send it with cross-site POST, PUT and DELETE.
//   Sec-Fetch-Site  browsers send it with everything else: it stops <img>,
//                   <video> and <script> tags on other sites. Following a link
//                   to the editor is fine.

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

export function hostOk(req) {
  const p = req.socket.localPort;
  return LOCAL.some((h) => `${h}:${p}` === String(req.headers.host || '').toLowerCase());
}

export function originOk(req) {
  const o = req.headers.origin;
  if (o === undefined) return true;
  const p = req.socket.localPort;
  return LOCAL.some((h) => `http://${h}:${p}` === String(o).toLowerCase());
}

function siteOk(req) {
  const site = req.headers['sec-fetch-site'];
  if (site === undefined || site === 'same-origin' || site === 'none') return true;
  // A link or bookmark opening the editor in its own tab; never inside a frame, never an API address.
  return req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document' && !/^\/(api|media|cache|luts)\b/i.test(req.path);
}

/** Express middleware for every route. */
export function guard(req, res, next) {
  // Other sites can't show the editor in a frame or load its files.
  res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (hostOk(req) && originOk(req) && siteOk(req)) return next();
  res.status(403).json({ error: 'Forbidden' });
}
