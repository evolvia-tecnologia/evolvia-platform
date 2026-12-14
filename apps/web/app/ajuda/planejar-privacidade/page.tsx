import type { Metadata } from 'next';

import PrivacyPlanner from './privacy-planner';

export const metadata: Metadata = {
  title: 'Planejar privacidade — orientação local',
  description: 'Planejador público e local para a pessoa organizadora preparar decisões mínimas de privacidade antes de configurar a ficha do evento, sem coletar dados nem emitir parecer jurídico.',
  robots: { index: false, follow: false },
};

export default function PublicPrivacyPlannerPage() {
  return <PrivacyPlanner />;
}
