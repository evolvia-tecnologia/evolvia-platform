import type { Metadata } from 'next';

import SchedulePlanner from './schedule-planner';

export const metadata: Metadata = {
  title: 'Planejar programação — orientação local',
  description: 'Estruture a programação inicial do evento antes de entrar no Wizard. O resultado é local, sem criar agenda, atividade, sala, palestrante, inscrição, reserva ou publicação.',
  robots: { index: false, follow: false },
};

export default function PublicSchedulePlannerPage() {
  return <SchedulePlanner />;
}
