const PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

export const CODE128_QUIET_ZONE_MODULES = 10;

type CodeSet = 'A' | 'B' | 'C';

type EncodingState = {
  position: number;
  set: CodeSet;
  codewords: number[];
};

function dataCodeword(charCode: number, set: Exclude<CodeSet, 'C'>): number | null {
  if (charCode < 32 || charCode > (set === 'A' ? 95 : 126)) return null;
  return charCode - 32;
}

function nextCodeSet(set: CodeSet): Array<{ set: CodeSet; codeword: number }> {
  if (set === 'A') return [{ set: 'B', codeword: 100 }, { set: 'C', codeword: 99 }];
  if (set === 'B') return [{ set: 'A', codeword: 101 }, { set: 'C', codeword: 99 }];
  return [{ set: 'B', codeword: 100 }, { set: 'A', codeword: 101 }];
}

export function code128Codewords(value: string): number[] {
  if (!/^[\x20-\x7e]+$/u.test(value)) throw new Error('Código de barras inválido.');
  const chars = [...value].map((char) => char.charCodeAt(0));
  const queue: EncodingState[] = [
    { position: 0, set: 'B', codewords: [104] },
    { position: 0, set: 'A', codewords: [103] },
    { position: 0, set: 'C', codewords: [105] },
  ];
  const best = new Map<string, number>();
  for (const state of queue) best.set(`${state.position}:${state.set}`, state.codewords.length);
  let shortest: number[] | null = null;

  const relax = (state: EncodingState) => {
    const key = `${state.position}:${state.set}`;
    const knownLength = best.get(key);
    if (knownLength !== undefined && knownLength <= state.codewords.length) return;
    best.set(key, state.codewords.length);
    queue.push(state);
  };

  while (queue.length) {
    queue.sort((left, right) => left.codewords.length - right.codewords.length);
    const state = queue.shift()!;
    if (best.get(`${state.position}:${state.set}`) !== state.codewords.length) continue;
    if (state.position === chars.length) {
      if (!shortest || state.codewords.length < shortest.length) shortest = state.codewords;
      continue;
    }

    if (state.set === 'C') {
      const pair = chars.slice(state.position, state.position + 2);
      if (pair.length === 2 && pair.every((charCode) => charCode >= 48 && charCode <= 57)) {
        relax({
          position: state.position + 2,
          set: 'C',
          codewords: [...state.codewords, Number(String.fromCharCode(...pair))],
        });
      }
    } else {
      const codeword = dataCodeword(chars[state.position], state.set);
      if (codeword !== null) {
        relax({
          position: state.position + 1,
          set: state.set,
          codewords: [...state.codewords, codeword],
        });
      }
    }

    for (const transition of nextCodeSet(state.set)) {
      relax({
        position: state.position,
        set: transition.set,
        codewords: [...state.codewords, transition.codeword],
      });
    }
  }

  if (!shortest) throw new Error('Código de barras inválido.');
  const start = shortest[0];
  const data = shortest.slice(1);
  const weightedChecksum = data.reduce((sum, codeword, index) => sum + codeword * (index + 1), start) % 103;
  return [...shortest, weightedChecksum, 106];
}

export function code128Modules(value: string): string {
  return code128Codewords(value).map((codeword) => PATTERNS[codeword]).join('');
}
