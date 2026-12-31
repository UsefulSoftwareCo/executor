export type Recorder = {
  readonly read: (paths: Iterable<string>) => void;
  readonly made: (name: string, content: string | Uint8Array) => void;
};

const key = Symbol.for("executor.build.recorder");

export const startRecording = (recorder: Recorder) => Reflect.set(globalThis, key, recorder);

export const recorder = (): Recorder | undefined => Reflect.get(globalThis, key);
