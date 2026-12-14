import type { Metadata } from 'next';

import SupportPlanner from './support-planner';

export const metadata: Metadata = {
  title: 'Planejar atendimento — orientação local',
  description: 'Prepare o atendimento ao participante antes de configurar o evento. O resultado é local, sem mensagem, chamado, prazo, contato ou atendimento real.',
  robots: { index: false, follow: false },
};

export default function PublicSupportPlannerPage() {
  return <SupportPlanner />;
}
