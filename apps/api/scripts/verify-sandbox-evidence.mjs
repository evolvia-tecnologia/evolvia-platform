/**
 * Despacha os verificadores operacionais Sandbox (Pix / caixa JMAP / NFS-e).
 * Uso:
 *   node scripts/verify-sandbox-evidence.mjs --check-config
 *   node scripts/verify-sandbox-evidence.mjs --check-config nfse
 *   node scripts/verify-sandbox-evidence.mjs refund <eventId> <requestId>
 *   node scripts/verify-sandbox-evidence.mjs inbox <reservationId> <jmapMessageId>
 *   node scripts/verify-sandbox-evidence.mjs nfse <eventId> <receiptId>
 */
import { pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import {
  inspectAllSandboxEvidenceConfigs,
  inspectSandboxEvidenceConfig,
} from '../dist/verify-sandbox-evidence-config.js';

const CHANNELS = new Set(['refund', 'inbox', 'nfse']);

function usage() {
  console.error('Uso: verify-sandbox-evidence.mjs --check-config [refund|inbox|nfse]');
  console.error('     verify-sandbox-evidence.mjs refund <eventId> <requestId>');
  console.error('     verify-sandbox-evidence.mjs inbox <reservationId> <jmapMessageId>');
  console.error('     verify-sandbox-evidence.mjs nfse <eventId> <receiptId>');
}

export { inspectSandboxEvidenceConfig, inspectAllSandboxEvidenceConfigs };

async function runChannel(channel, a, b) {
  if (channel === 'refund') {
    const { verifySandboxRefund } = await import('./verify-sandbox-refund.mjs');
    const db = new PrismaClient();
    try {
      console.log(JSON.stringify(await verifySandboxRefund(db, a, b)));
    } finally {
      await db.$disconnect();
    }
    return;
  }
  if (channel === 'inbox') {
    const { verifyConfirmationInbox } = await import('./verify-confirmation-inbox.mjs');
    const db = new PrismaClient();
    try {
      console.log(JSON.stringify(await verifyConfirmationInbox(db, a, b)));
    } finally {
      await db.$disconnect();
    }
    return;
  }
  const { verifySandboxNfse } = await import('./verify-sandbox-nfse.mjs');
  const db = new PrismaClient();
  try {
    console.log(JSON.stringify(await verifySandboxNfse(db, a, b)));
  } finally {
    await db.$disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  try {
    if (args[0] === '--check-config') {
      const channel = args[1];
      if (channel && !CHANNELS.has(channel)) {
        usage();
        process.exitCode = 1;
      } else {
        const report = channel
          ? inspectSandboxEvidenceConfig(channel)
          : inspectAllSandboxEvidenceConfigs();
        console.log(JSON.stringify(report));
        const rows = Array.isArray(report) ? report : [report];
        if (rows.some((row) => !row.ready)) process.exitCode = 1;
      }
    } else if (CHANNELS.has(args[0]) && args[1] && args[2]) {
      const config = inspectSandboxEvidenceConfig(args[0]);
      if (!config.ready) {
        console.error('Configuração de homologação incompleta.');
        process.exitCode = 1;
      } else {
        await runChannel(args[0], args[1], args[2]);
      }
    } else {
      usage();
      process.exitCode = 1;
    }
  } catch {
    console.error('Prova de homologação não comprovada.');
    process.exitCode = 1;
  }
}
