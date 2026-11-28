export type DiceRoll = [number, number, number];

export type BetCategory =
  | 'big_small'
  | 'odd_even'
  | 'any_triple'
  | 'triple'
  | 'double'
  | 'sum'
  | 'pair'
  | 'single';

export interface BetDefinition {
  id: string;
  category: BetCategory;
  label: string;
  sublabel: string;
  oddsLabel: string;
  baseOdds: number;
  evaluate: (dice: DiceRoll) => { won: boolean; odds: number };
}

export interface BetSettlement {
  betId: string;
  stake: number;
  won: boolean;
  odds: number;
  payout: number; // total returned to player (stake + profit)
  profit: number; // net profit (negative stake if lost)
}

export interface RoundSettlement {
  dice: DiceRoll;
  total: number;
  isTriple: boolean;
  classification: 'SMALL' | 'BIG' | 'TRIPLE';
  totalStake: number;
  totalReturn: number;
  netProfit: number;
  winningBetIds: string[];
  details: BetSettlement[];
}

export const CHIP_DENOMINATIONS = [5, 25, 100, 500, 1000] as const;
export type ChipValue = (typeof CHIP_DENOMINATIONS)[number];

export const SUM_ODDS: Record<number, number> = {
  4: 60,
  5: 30,
  6: 18,
  7: 12,
  8: 8,
  9: 6,
  10: 6,
  11: 6,
  12: 6,
  13: 8,
  14: 12,
  15: 18,
  16: 30,
  17: 60,
};

export const DOMINO_PAIRS: ReadonlyArray<[number, number]> = [
  [1, 2],
  [1, 3],
  [1, 4],
  [1, 5],
  [1, 6],
  [2, 3],
  [2, 4],
  [2, 5],
  [2, 6],
  [3, 4],
  [3, 5],
  [3, 6],
  [4, 5],
  [4, 6],
  [5, 6],
];

function isTripleRoll(dice: DiceRoll): boolean {
  return dice[0] === dice[1] && dice[1] === dice[2];
}

function buildBetCatalog(): BetDefinition[] {
  const defs: BetDefinition[] = [
    {
      id: 'small',
      category: 'big_small',
      label: 'SMALL · 小',
      sublabel: '4–10 (Triple loses)',
      oddsLabel: '1:1',
      baseOdds: 1,
      evaluate: (dice) => {
        const sum = dice[0] + dice[1] + dice[2];
        const won = !isTripleRoll(dice) && sum >= 4 && sum <= 10;
        return { won, odds: 1 };
      },
    },
    {
      id: 'big',
      category: 'big_small',
      label: 'BIG · 大',
      sublabel: '11–17 (Triple loses)',
      oddsLabel: '1:1',
      baseOdds: 1,
      evaluate: (dice) => {
        const sum = dice[0] + dice[1] + dice[2];
        const won = !isTripleRoll(dice) && sum >= 11 && sum <= 17;
        return { won, odds: 1 };
      },
    },
    {
      id: 'odd',
      category: 'odd_even',
      label: 'ODD · 單',
      sublabel: 'Odd sum (Triple loses)',
      oddsLabel: '1:1',
      baseOdds: 1,
      evaluate: (dice) => {
        const sum = dice[0] + dice[1] + dice[2];
        const won = !isTripleRoll(dice) && sum % 2 === 1;
        return { won, odds: 1 };
      },
    },
    {
      id: 'even',
      category: 'odd_even',
      label: 'EVEN · 雙',
      sublabel: 'Even sum (Triple loses)',
      oddsLabel: '1:1',
      baseOdds: 1,
      evaluate: (dice) => {
        const sum = dice[0] + dice[1] + dice[2];
        const won = !isTripleRoll(dice) && sum % 2 === 0;
        return { won, odds: 1 };
      },
    },
    {
      id: 'any_triple',
      category: 'any_triple',
      label: 'ANY TRIPLE · 全圍',
      sublabel: 'Any 3 identical dice',
      oddsLabel: '30:1',
      baseOdds: 30,
      evaluate: (dice) => ({ won: isTripleRoll(dice), odds: 30 }),
    },
  ];

  // Specific Triples 1..6
  for (let n = 1; n <= 6; n++) {
    defs.push({
      id: `triple_${n}`,
      category: 'triple',
      label: `${n}-${n}-${n}`,
      sublabel: `Triple ${n}s`,
      oddsLabel: '180:1',
      baseOdds: 180,
      evaluate: (dice) => ({
        won: dice[0] === n && dice[1] === n && dice[2] === n,
        odds: 180,
      }),
    });
  }

  // Specific Doubles 1..6
  for (let n = 1; n <= 6; n++) {
    defs.push({
      id: `double_${n}`,
      category: 'double',
      label: `${n}-${n}`,
      sublabel: `Double ${n}s`,
      oddsLabel: '10:1',
      baseOdds: 10,
      evaluate: (dice) => {
        const count = dice.filter((d) => d === n).length;
        return { won: count >= 2, odds: 10 };
      },
    });
  }

  // Total Sums 4..17
  for (let total = 4; total <= 17; total++) {
    const odds = SUM_ODDS[total];
    defs.push({
      id: `sum_${total}`,
      category: 'sum',
      label: `${total}`,
      sublabel: `Total ${total}`,
      oddsLabel: `${odds}:1`,
      baseOdds: odds,
      evaluate: (dice) => {
        const sum = dice[0] + dice[1] + dice[2];
        return { won: sum === total, odds };
      },
    });
  }

  // Domino Two-Dice Combinations
  for (const [a, b] of DOMINO_PAIRS) {
    defs.push({
      id: `pair_${a}_${b}`,
      category: 'pair',
      label: `${a} & ${b}`,
      sublabel: `Combo ${a}-${b}`,
      oddsLabel: '6:1',
      baseOdds: 6,
      evaluate: (dice) => {
        const won = dice.includes(a) && dice.includes(b);
        return { won, odds: 6 };
      },
    });
  }

  // Single Die Numbers 1..6
  for (let n = 1; n <= 6; n++) {
    defs.push({
      id: `single_${n}`,
      category: 'single',
      label: `${n}`,
      sublabel: `Single ${n}`,
      oddsLabel: '1:1 – 3:1',
      baseOdds: 1,
      evaluate: (dice) => {
        const count = dice.filter((d) => d === n).length;
        return { won: count >= 1, odds: count };
      },
    });
  }

  return defs;
}

export const BET_CATALOG: ReadonlyArray<BetDefinition> = buildBetCatalog();

export const BET_MAP: Readonly<Record<string, BetDefinition>> = Object.fromEntries(
  BET_CATALOG.map((b) => [b.id, b]),
);

export function evaluateRound(
  dice: DiceRoll,
  bets: Record<string, number>,
): RoundSettlement {
  const total = dice[0] + dice[1] + dice[2];
  const triple = isTripleRoll(dice);
  const classification: 'SMALL' | 'BIG' | 'TRIPLE' = triple
    ? 'TRIPLE'
    : total <= 10
      ? 'SMALL'
      : 'BIG';

  const winningBetIds: string[] = [];
  for (const def of BET_CATALOG) {
    if (def.evaluate(dice).won) {
      winningBetIds.push(def.id);
    }
  }

  let totalStake = 0;
  let totalReturn = 0;
  const details: BetSettlement[] = [];

  for (const [betId, stake] of Object.entries(bets)) {
    if (!stake || stake <= 0) continue;
    const def = BET_MAP[betId];
    if (!def) continue;

    totalStake += stake;
    const result = def.evaluate(dice);
    const payout = result.won ? stake * (1 + result.odds) : 0;
    const profit = result.won ? stake * result.odds : -stake;
    totalReturn += payout;

    details.push({
      betId,
      stake,
      won: result.won,
      odds: result.won ? result.odds : 0,
      payout,
      profit,
    });
  }

  return {
    dice,
    total,
    isTriple: triple,
    classification,
    totalStake,
    totalReturn,
    netProfit: totalReturn - totalStake,
    winningBetIds,
    details,
  };
}
