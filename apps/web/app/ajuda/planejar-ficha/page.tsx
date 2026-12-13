import type { Metadata } from 'next';

import RegistrationPlanner from './registration-planner';

export const metadata: Metadata = {
  title: 'Planejar ficha mínima — orientação local',
  description: 'Planejador público e local para a pessoa organizadora definir uma ficha de inscrição mínima antes de configurar o evento, sem coletar dados nem guardar o plano.',
  robots: { index: false, follow: false },
};

export default function PublicRegistrationPlannerPage() {
  return <RegistrationPlanner />;
}
