const { channel } = require('node:diagnostics_channel');

channel('http.server.request.start').subscribe(({ request }) => {
  if (request.method !== 'GET' || request.url !== '/health/ready?peerProof=1') return;

  const actual = request.socket.remoteAddress?.replace(/^::ffff:/, '');
  const expected = process.env.MASTER_PROOF_EXPECTED_PEER;
  const socketMatch = Boolean(expected && actual === expected);
  const trustExact = Boolean(expected && process.env.EVOLVIA_TRUSTED_PROXY_IPS === expected);
  console.log(`MASTER_PEER_PROOF socket_match=${socketMatch} trust_exact=${trustExact}`);
});
