/**
 * Checagem fail-closed da configuração dos verificadores Sandbox (Pix/JMAP/NFS-e).
 * Não chama provedores nem abre banco. Sem secrets completos, retorna ready=false.
 */

export type EvidenceChannel = 'refund' | 'inbox' | 'nfse';

export type EvidenceConfigReport = {
  channel: EvidenceChannel;
  ready: boolean;
  missing: string[];
};

function missing(keys: string[], env: NodeJS.ProcessEnv): string[] {
  return keys.filter((key) => !env[key]?.trim());
}

export function inspectSandboxEvidenceConfig(
  channel: EvidenceChannel,
  env: NodeJS.ProcessEnv = process.env,
): EvidenceConfigReport {
  if (channel === 'refund') {
    const required = [
      'ASAAS_REFUND_SANDBOX_ORGANIZATION_ID',
      'ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID',
      'ASAAS_REFUND_SANDBOX_TOKEN',
    ];
    const absent = missing(required, env);
    if (
      env.ASAAS_REFUND_SANDBOX_ORGANIZATION_ID?.trim()
      && env.ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID?.trim()
      && env.ASAAS_REFUND_SANDBOX_ORGANIZATION_ID.trim()
        !== env.ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID.trim()
    ) {
      absent.push('ASAAS_REFUND_SANDBOX_EXECUTION_ORGANIZATION_ID');
    }
    return { channel, ready: absent.length === 0, missing: [...new Set(absent)].sort() };
  }

  if (channel === 'inbox') {
    const required = [
      'EVOLVIA_TEST_MAIL_ORGANIZATION_ID',
      'EVOLVIA_TEST_MAIL_RECIPIENT',
      'EVOLVIA_TEST_MAIL_ACCOUNT_ID',
      'EVOLVIA_TEST_MAIL_INBOX_ID',
      'EVOLVIA_TEST_MAIL_JMAP_URL',
      'EVOLVIA_TEST_MAIL_TOKEN',
      'EVOLVIA_EMAIL_FROM',
      'EVOLVIA_PUBLIC_BASE_URL',
    ];
    const absent = missing(required, env);
    const url = env.EVOLVIA_TEST_MAIL_JMAP_URL?.trim();
    if (url) {
      try {
        const endpoint = new URL(url);
        if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
          absent.push('EVOLVIA_TEST_MAIL_JMAP_URL');
        }
      } catch {
        absent.push('EVOLVIA_TEST_MAIL_JMAP_URL');
      }
    }
    return { channel, ready: absent.length === 0, missing: [...new Set(absent)].sort() };
  }

  const required = [
    'EVOLVIA_NFSE_SANDBOX_PROVIDER',
    'EVOLVIA_NFSE_SANDBOX_ORGANIZATION_ID',
    'EVOLVIA_NFSE_SANDBOX_MUNICIPALITY',
    'EVOLVIA_NFSE_SANDBOX_API_KEY',
    'EVOLVIA_NFSE_SANDBOX_EMPRESA_ID',
  ];
  const absent = missing(required, env);
  if (env.EVOLVIA_NFSE_SANDBOX_PROVIDER?.trim() && env.EVOLVIA_NFSE_SANDBOX_PROVIDER.trim() !== 'enotas') {
    absent.push('EVOLVIA_NFSE_SANDBOX_PROVIDER');
  }
  const apiUrl = (env.EVOLVIA_NFSE_SANDBOX_API_URL?.trim() || 'https://api.notagateway.com.br').replace(/\/+$/u, '');
  if (apiUrl !== 'https://api.notagateway.com.br' && apiUrl !== 'https://api.enotasgw.com.br') {
    absent.push('EVOLVIA_NFSE_SANDBOX_API_URL');
  }
  return { channel, ready: absent.length === 0, missing: [...new Set(absent)].sort() };
}

export function inspectAllSandboxEvidenceConfigs(env: NodeJS.ProcessEnv = process.env) {
  return (['refund', 'inbox', 'nfse'] as const).map((channel) => inspectSandboxEvidenceConfig(channel, env));
}
