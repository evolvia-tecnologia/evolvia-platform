import type { Metadata } from 'next';

import AccessibilityPlanner from './accessibility-planner';

export const metadata: Metadata = {
  title: 'Planejar acessibilidade — orientação local',
  description: 'Planejador público e efêmero para a pessoa organizadora antecipar necessidades genéricas de acessibilidade antes de abrir o Wizard, sem guardar dados nem alterar o evento.',
  robots: { index: false, follow: false },
};

export default function PublicAccessibilityPlannerPage() {
  return <AccessibilityPlanner />;
}
