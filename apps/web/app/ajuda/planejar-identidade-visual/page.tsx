import type { Metadata } from 'next';

import VisualIdentityPlanner from './visual-identity-planner';

export const metadata: Metadata = {
  title: 'Planejar identidade visual — orientação local',
  description: 'Planejador público e local para a pessoa organizadora avaliar a preparação da identidade visual antes de abrir o Wizard, sem enviar arquivo, escolher cor real ou alterar o evento.',
  robots: { index: false, follow: false },
};

export default function PublicVisualIdentityPlannerPage() {
  return <VisualIdentityPlanner />;
}
