export interface PublicPort {
  readonly number: number;
  readonly head: string;
}

export interface PortToMerge extends PublicPort {
  readonly candidates: ReadonlyArray<string>;
}

export const portsToMerge = (
  recorded: ReadonlyArray<PublicPort>,
  open: ReadonlyArray<PublicPort>,
): ReadonlyArray<PortToMerge> =>
  open
    .flatMap((pull) => {
      const heads = recorded.filter(({ number }) => number === pull.number).map(({ head }) => head);
      if (heads.length === 0) return [];
      const candidates = heads.includes(pull.head) ? [pull.head] : [...new Set(heads)];
      return [{ ...pull, candidates }];
    })
    .toSorted((left, right) => left.number - right.number);

export const readPorts = (text: string): ReadonlyArray<PublicPort> =>
  text.split("\n").flatMap((line) => {
    const [number, head] = line.split(" ");
    return number && head ? [{ number: Number(number), head }] : [];
  });
