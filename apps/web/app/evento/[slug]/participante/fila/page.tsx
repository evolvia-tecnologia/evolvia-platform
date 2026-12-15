import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

export const metadata: Metadata = {
  title: 'Área do participante',
  robots: { index: false, follow: false },
};

// Links históricos continuam válidos, mas o acesso começa sempre na conta.
export default function ParticipantActivityWaitlistPage() {
  redirect('/participante');
}
