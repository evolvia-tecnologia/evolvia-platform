import type { Metadata } from 'next';

import CredentialingPlanner from './credentialing-planner';

export const metadata: Metadata = {
  title: 'Planejar credenciamento — orientação local',
  description: 'Prepare o modelo inicial de credenciamento antes de configurar o evento. O resultado é local, sem check-in, validação de QR, impressão, credencial ou registro de presença.',
  robots: { index: false, follow: false },
};

export default function PublicCredentialingPlannerPage() {
  return <CredentialingPlanner />;
}
