import { pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { SandboxNfseVerificationError, verifySandboxNfse } from '../dist/verify-sandbox-nfse.js';

export { verifySandboxNfse };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = new PrismaClient();
  try {
    console.log(JSON.stringify(await verifySandboxNfse(db, process.argv[2], process.argv[3])));
  } catch (error) {
    console.error(error instanceof SandboxNfseVerificationError ? error.message : 'Emissão fiscal de homologação não comprovada.');
    process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}
