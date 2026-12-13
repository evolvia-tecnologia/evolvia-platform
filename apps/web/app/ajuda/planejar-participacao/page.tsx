import type { Metadata } from 'next';

import ParticipationPlanner from './participation-planner';

export const metadata: Metadata = {
  title: 'Planejar participação — orientação local',
  description: 'Compare modelos iniciais de acesso, composição, categorias e comprovante antes de configurar o evento. O resultado é local, sem criar inscrição, convite, aprovação ou publicação.',
  robots: { index: false, follow: false },
};

export default function PublicParticipationPlannerPage() {
  return <ParticipationPlanner />;
}
