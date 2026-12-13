import type { Metadata } from 'next';

import MaterialsPlanner from './materials-planner';

export const metadata: Metadata = {
  title: 'Planejar materiais e kits — orientação local',
  description: 'Prepare decisões preliminares sobre materiais e kits antes de configurar capacidades operacionais. O resultado é local, sem cadastrar item, movimentar estoque ou registrar entrega.',
  robots: { index: false, follow: false },
};

export default function PublicMaterialsPlannerPage() {
  return <MaterialsPlanner />;
}
