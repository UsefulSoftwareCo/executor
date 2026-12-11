export const diceAppName = "Dice";

export const diceAppSource = `import { defineApp, number, object, query, router } from "apps";

const Roll = object({
  sides: number({ description: "Faces on each die, 2 to 1000" }).default(6),
  count: number({ description: "How many dice to roll, 1 to 100" }).default(1),
});

const roll = query(
  { description: "Roll dice and return each face and the total", input: Roll },
  async (_ctx, { sides, count }) => {
    const faces = Math.min(Math.max(Math.trunc(sides), 2), 1000);
    const dice = Math.min(Math.max(Math.trunc(count), 1), 100);
    const rolls = Array.from(crypto.getRandomValues(new Uint32Array(dice)), (value) => (value % faces) + 1);
    return { rolls, total: rolls.reduce((sum, value) => sum + value, 0) };
  },
);

const flip = query({ description: "Flip a coin", input: object({}) }, async () => ({
  side: crypto.getRandomValues(new Uint8Array(1))[0]! % 2 === 0 ? "heads" : "tails",
}));

export default defineApp({}, { tools: router({ roll, flip }) });
`;
