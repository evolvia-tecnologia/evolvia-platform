'use client';

import { useMemo } from 'react';
import { CODE128_QUIET_ZONE_MODULES, code128Modules } from '../lib/code128';

export default function CredentialBarcode({ value }: { value: string }) {
  const modules = useMemo(() => code128Modules(value), [value]);
  const bars = useMemo(() => {
    const pieces: string[] = [];
    let x = 0;
    let bar = true;
    for (const width of modules) {
      const size = Number(width);
      if (bar) pieces.push(`M${x} 0h${size}v40h-${size}z`);
      x += size;
      bar = !bar;
    }
    return { path: pieces.join(''), width: x };
  }, [modules]);

  // xMidYMid meet preserva proporção das barras (zona de silêncio + módulo).
  // Esticar o Code128 (aspect ratio forçado) prejudicava a leitura física.
  const quietZone = CODE128_QUIET_ZONE_MODULES;
  return <svg role="img" aria-label="Código de barras da etiqueta" data-a11y-speak="off" data-a11y-preserve="" viewBox={`${-quietZone} 0 ${bars.width + quietZone * 2} 40`} preserveAspectRatio="xMidYMid meet" style={{ width: '100%', height: '100%', background: '#fff' }}>
    <path fill="#111" d={bars.path} />
  </svg>;
}
