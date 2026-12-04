const { channel } = require('node:diagnostics_channel');

const expectedOrigins = new Map([
  ['/health/ready?originProof=first', ['first', '127.0.0.2']],
  ['/health/ready?originProof=second', ['second', '127.0.0.3']],
]);

channel('http.server.request.start').subscribe(({ request, response }) => {
  const expected = expectedOrigins.get(request.url);
  if (request.method !== 'GET' || !expected) return;

  response.once('finish', () => {
    const [client, origin] = expected;
    const peer = request.socket.remoteAddress?.replace(/^::ffff:/, '');
    const peerMatch = Boolean(peer && peer === process.env.MASTER_PROOF_EXPECTED_PEER);
    const originMatch = request.ip?.replace(/^::ffff:/, '') === origin;
    console.log(`MASTER_ORIGIN_PROOF client=${client} peer_match=${peerMatch} origin_match=${originMatch}`);
  });
});
