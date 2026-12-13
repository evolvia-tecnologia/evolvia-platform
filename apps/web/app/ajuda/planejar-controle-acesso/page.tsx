import type { Metadata } from 'next';

import AccessControlPlanner from './access-control-planner';

export const metadata: Metadata = {
  title: 'Planejar controle de acesso — orientação local',
  description: 'Prepare decisões mínimas de controle de acesso antes de configurar o evento. O resultado é local, sem validar QR, conceder permissão, abrir catraca ou registrar presença.',
  robots: { index: false, follow: false },
};

export default function PublicAccessControlPlannerPage() {
  return <AccessControlPlanner />;
}
