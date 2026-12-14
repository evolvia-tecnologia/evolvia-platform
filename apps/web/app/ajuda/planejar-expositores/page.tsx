import type { Metadata } from 'next';

import ExhibitorsPlanner from './exhibitors-planner';

export const metadata: Metadata = {
  title: 'Planejar expositores — orientação local',
  description: 'Antecipe decisões sobre expositores e estandes antes de configurar uma feira. O resultado é local: esta ferramenta não vende estande, não cadastra expositor, não reserva espaço e não coleta lead.',
  robots: { index: false, follow: false },
};

export default function PublicExhibitorsPlannerPage() {
  return <ExhibitorsPlanner />;
}
