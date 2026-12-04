import { createServer, request } from 'node:http';
import { writeFileSync } from 'node:fs';

const [socketPath, pidfile] = process.argv.slice(2);
const tracked = new Set([
  '/platform/master/enrollment/challenge',
  '/platform/master/enrollment/credential',
  '/platform/master/sessions',
  '/platform/master/overview',
]);

createServer((incoming, outgoing) => {
  const path = incoming.url ?? '/';
  const viaSocket = path.startsWith('/api/');
  const targetPath = viaSocket ? path.slice(4) : path;
  const headers = { ...incoming.headers, host: 'localhost:3000' };
  for (const name of Object.keys(headers)) {
    if (name === 'connection' || name === 'forwarded' || name.startsWith('x-forwarded-')) {
      delete headers[name];
    }
  }
  const target = viaSocket ? { socketPath } : { hostname: '127.0.0.1', port: 3001 };
  const upstream = request({ ...target, path: targetPath, method: incoming.method, headers }, (response) => {
    if (viaSocket && incoming.method === 'POST' && tracked.has(targetPath)) {
      console.log(`POST ${targetPath} ${response.statusCode}`);
    }
    outgoing.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(outgoing);
  });
  upstream.setTimeout(120_000, () => upstream.destroy());
  upstream.on('error', () => {
    if (outgoing.headersSent) outgoing.destroy();
    else outgoing.writeHead(502).end();
  });
  incoming.pipe(upstream);
}).listen(3000, '127.0.0.1', () => writeFileSync(pidfile, String(process.pid)));
