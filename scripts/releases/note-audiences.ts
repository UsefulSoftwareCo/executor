import { createHash } from "node:crypto";
import type { NoteProduct } from "@executor-js/utils/release-notes";

export const noteHash = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16);

export const noteAudiences: ReadonlyArray<{
  readonly hash: string;
  readonly audience: readonly [NoteProduct, ...ReadonlyArray<NoteProduct>];
}> = [
  { hash: "5b06cb1791f8db06", audience: ["cloud", "self-host"] },
  { hash: "13a2567753a0e62e", audience: ["local"] },
  { hash: "3fbfbec806533436", audience: ["local"] },
  { hash: "09d6617daeefdfd0", audience: ["local"] },
  { hash: "d941509eb29e499a", audience: ["local"] },
  { hash: "fed58cef4860ed4c", audience: ["local"] },
  { hash: "b79d2a54b8b6620f", audience: ["local"] },
  { hash: "027e364c2c1158ac", audience: ["cloud", "self-host"] },
  { hash: "25edfd1a22bc689d", audience: ["local", "self-host"] },
  { hash: "4836520cebb83b41", audience: ["local", "self-host"] },
  { hash: "17ff61167c1351c1", audience: ["cloud"] },
  { hash: "81d95cfad2331080", audience: ["cloud"] },
  { hash: "027ff852b3ad2473", audience: ["cloud"] },
  { hash: "a13e66d398eba0bb", audience: ["cloud"] },
  { hash: "d0bed9f33b9ab745", audience: ["cloud", "local", "self-host"] },
  { hash: "515bd50755e1224c", audience: ["cloud", "self-host"] },
  { hash: "8cd64056d38f192d", audience: ["cloud", "local", "self-host"] },
  { hash: "c3f687aa706af026", audience: ["cloud", "local", "self-host"] },
  { hash: "b1351d33fd9236de", audience: ["local"] },
  { hash: "e393b4780407fa27", audience: ["local"] },
  { hash: "075671771080f073", audience: ["local"] },
  { hash: "478e3aa2454aff5b", audience: ["local"] },
  { hash: "42d1d579cab1bc54", audience: ["local"] },
  { hash: "eb4a5f03db0aaee7", audience: ["self-host"] },
  { hash: "52c46d6a68e1b6f0", audience: ["self-host"] },
  { hash: "61b05eb27750dc2b", audience: ["self-host"] },
  { hash: "fff9469ea898b5fc", audience: ["local"] },
  { hash: "b90e879d5cea4179", audience: ["local"] },
  { hash: "966908651694cc43", audience: ["local"] },
  { hash: "1c270e1f24b795c5", audience: ["local"] },
  { hash: "db729314eefb75fc", audience: ["local"] },
  { hash: "b6ff742ea584fd0d", audience: ["local"] },
  { hash: "89a35f2a70527dac", audience: ["cloud"] },
  { hash: "6a9e7c2904aaa556", audience: ["cloud"] },
  { hash: "cd61f062319960fa", audience: ["self-host"] },
  { hash: "f7dad349d850ace2", audience: ["local", "self-host"] },
  { hash: "4c96fbbb397827dc", audience: ["cloud", "local"] },
  { hash: "3eb2d4dd79bdd25f", audience: ["cloud"] },
  { hash: "7cf9d79158421d01", audience: ["cloud"] },
  { hash: "d3c4389187ae9ec2", audience: ["cloud"] },
  { hash: "f5a65b246dbc0c68", audience: ["self-host"] },
  { hash: "cba7fdf5c784b48e", audience: ["local", "self-host"] },
  { hash: "2e6274ba13f8fd2f", audience: ["cloud"] },
  { hash: "4f1ccef9b4131b33", audience: ["cloud", "self-host"] },
  { hash: "763c3cf66c8a7159", audience: ["cloud", "self-host"] },
  { hash: "b4f64a4f210233e3", audience: ["local", "self-host"] },
  { hash: "89be8b004ae77398", audience: ["local", "self-host"] },
  { hash: "024ffacdb3629e44", audience: ["local"] },
  { hash: "db228d7fe4674848", audience: ["cloud", "self-host"] },
  { hash: "bcb81efcdbd74a02", audience: ["cloud"] },
  { hash: "fa374d0322ba0a01", audience: ["local"] },
  { hash: "dec31a7343c66910", audience: ["self-host"] },
  { hash: "1de30a72afb70fe6", audience: ["cloud", "self-host"] },
  { hash: "c5f5c150ca032e38", audience: ["cloud"] },
  { hash: "c811cda8db28fcc2", audience: ["cloud"] },
  { hash: "7a78799ce5e7004c", audience: ["self-host"] },
  { hash: "1a11ba91f327dd31", audience: ["self-host"] },
  { hash: "5c76fd96bbbbab02", audience: ["cloud", "local", "self-host"] },
  { hash: "76ef9f804af4e45d", audience: ["self-host"] },
  { hash: "abaf4fd449234626", audience: ["cloud"] },
  { hash: "cabfc2bab75324c3", audience: ["cloud"] },
  { hash: "ebc2359d7f165d9f", audience: ["local"] },
  { hash: "3210da532ac018f8", audience: ["local"] },
  { hash: "5acd45f11a84eab6", audience: ["cloud", "self-host"] },
  { hash: "9fb8eec9b61db66d", audience: ["cloud"] },
  { hash: "2a15ebbd8b91535c", audience: ["self-host"] },
  { hash: "8faaba8e814ee46d", audience: ["local"] },
  { hash: "c4aa3529de366c86", audience: ["self-host"] },
];

export const noteAudience = (text: string): ReadonlyArray<NoteProduct> | undefined => {
  const hash = noteHash(text);
  return noteAudiences.find((entry) => entry.hash === hash)?.audience;
};
