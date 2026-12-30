export const timeScaleVariable = "JOURNEY_TIME_SCALE";
export const maximumTimeScale = 64;

export const timeScale = (): number => {
  const given = process.env[timeScaleVariable];
  if (given === undefined || given === "") return 1;
  const value = Number(given);
  if (!Number.isInteger(value) || value < 1 || value > maximumTimeScale)
    throw new Error(
      `${timeScaleVariable} must be a whole number from 1 to ${maximumTimeScale}, got ${JSON.stringify(given)}.`,
    );
  return value;
};

export const scaled = (seconds: number) => seconds * timeScale();

export const scaledText = (seconds: number) =>
  timeScale() === 1
    ? `${seconds} seconds`
    : `${scaled(seconds)} seconds (${seconds} s × time scale ${timeScale()})`;
