import type { Metadata } from 'next';

import CommunicationPlanner from './communication-planner';

export const metadata: Metadata = {
  title: 'Planejar comunicação — orientação local',
  description: 'Planejador público e local para a pessoa organizadora definir momentos, canais e cuidados mínimos da comunicação antes de abrir o Wizard, sem enviar mensagens nem coletar contatos.',
  robots: { index: false, follow: false },
};

export default function PublicCommunicationPlannerPage() {
  return <CommunicationPlanner />;
}
