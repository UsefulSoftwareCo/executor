import { Effect } from "effect";
import { droppedIconFields, keptIcons } from "../src/node/icons.ts";
import { checkIcon, dataBytes } from "../src/worker/icon-check.ts";

const secret = "marker-of-the-icon-text-7f3a9c41";
const svg = (body: string) => new TextEncoder().encode(body);
const ns = 'xmlns="http://www.w3.org/2000/svg"';

const refused = [
  svg(`<svg ${ns}><use href="https://cdn.example/sprite.svg?token=${secret}#a"/></svg>`),
  svg(
    `<svg ${ns}><a xlink:href="javascript:${secret}" xmlns:xlink="http://www.w3.org/1999/xlink"/></svg>`,
  ),
  svg(`<svg ${ns}><g on${secret}="x"/></svg>`),
  svg(`<svg ${ns}><script>${secret}</script></svg>`),
  svg(`<svg ${ns}><?${secret} data?></svg>`),
  svg(`<svg ${ns}><g ${secret}=></svg>`),
  svg(`<svg ${ns}><${secret}></svg>`),
].map((bytes) => {
  const answer = checkIcon(bytes);
  return answer.ok ? "kept" : answer.reason;
});
const data = dataBytes(`data:image/svg+xml;base64,@@${secret}@@`);
const listed = await Effect.runPromise(
  keptIcons(
    [
      { src: `https://cdn.example/icon.png?X-Amz-Signature=${secret}` },
      { src: `https://user:${secret}@cdn.example/icon.png` },
      { src: `https://cdn.example/${secret}/icon.png` },
      { src: `data:image/svg+xml;base64,${btoa(`<svg>${secret}</svg>`)}` },
    ],
    () => Effect.succeed({ ok: false as const, reason: "it answered 403" }),
    () => "the app host could not check it",
  ),
);
const logged = listed.dropped.map(droppedIconFields);

console.log(
  JSON.stringify({
    secret,
    refused,
    data: data.ok ? "kept" : data.reason,
    logged,
  }),
);
