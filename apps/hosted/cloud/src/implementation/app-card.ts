import satori, { type VNode } from "@cf-wasm/satori/workerd";
import { Resvg, initWasm } from "@resvg/resvg-wasm";
import resvgModule from "@resvg/resvg-wasm/index_bg.wasm";
import { drawableIcon } from "./app-card-icon.ts";
import executorMark from "./app-card-assets/executor-mark.png.bin";
import geistBold from "./app-card-assets/geist-bold.bin";
import geistMedium from "./app-card-assets/geist-medium.bin";
import geistRegular from "./app-card-assets/geist-regular.bin";

export interface AppCard {
  readonly title: string;
  readonly description: string;
  readonly publisher: string;
  readonly community: boolean;
  readonly icon: string | undefined;
}
export const appCardSize = { width: 1200, height: 630, scale: 2 } as const;

// external: resvg's WebAssembly can be instantiated only once per isolate, and this module is evaluated once per isolate.
const rasterizerReady = initWasm(resvgModule);

const h = (
  type: string,
  style: Record<string, unknown>,
  children?: string | VNode | ReadonlyArray<VNode | null>,
  props: Record<string, unknown> = {},
): VNode => ({
  type,
  props: {
    ...props,
    style,
    ...(children === undefined
      ? {}
      : {
          children:
            typeof children === "string" || !Array.isArray(children)
              ? (children as string | VNode)
              : children.filter((child): child is VNode => child !== null),
        }),
  },
});

const svgImage = (svg: string, size: number, color: string) =>
  h("img", { width: size, height: size }, undefined, {
    src: `data:image/svg+xml,${encodeURIComponent(svg.replaceAll("currentColor", color))}`,
    width: size,
    height: size,
  });

const communityIcon =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
const unofficialIcon =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/></svg>';

const base64 = (bytes: ArrayBuffer) => {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
};
const executorMarkSrc = `data:image/png;base64,${base64(executorMark)}`;
const titleSizeFittingOneLine = (title: string) =>
  title.length <= 12 ? 104 : title.length <= 18 ? 84 : 64;

const iconBox = { width: 168, height: 168, borderRadius: 38, flexShrink: 0 } as const;

const appIcon = (card: AppCard) => {
  const src = drawableIcon(card.icon);
  const shadow = "0 12px 32px -8px rgba(0,0,0,0.35)";
  if (src !== undefined)
    return h("img", { ...iconBox, boxShadow: shadow }, undefined, {
      src,
      width: iconBox.width,
      height: iconBox.height,
    });
  return h(
    "div",
    {
      ...iconBox,
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      background: "#18181b",
      color: "#fafafa",
      fontSize: 84,
      fontWeight: 700,
      boxShadow: shadow,
    },
    (Array.from(card.title)[0] ?? "?").toUpperCase(),
  );
};

const facts = (card: AppCard) =>
  card.community
    ? h("div", { display: "flex", alignItems: "center", fontSize: 20, fontWeight: 500 }, [
        h("div", { display: "flex", alignItems: "center", color: "#888888" }, [
          svgImage(communityIcon, 20, "#aaaaaa"),
          h("div", { marginLeft: 8 }, "Community app"),
        ]),
        h("div", { display: "flex", alignItems: "center", marginLeft: 22, color: "#a5741a" }, [
          svgImage(unofficialIcon, 20, "#a5741a"),
          h("div", { marginLeft: 8 }, "Unofficial"),
        ]),
      ])
    : null;

const layout = (card: AppCard) =>
  h(
    "div",
    {
      display: "flex",
      width: "100%",
      height: "100%",
      position: "relative",
      fontFamily: "Geist",
      color: "#111111",
      backgroundColor: "#fafafa",
      backgroundImage:
        "linear-gradient(#ececec 1px, transparent 1px), linear-gradient(90deg, #ececec 1px, transparent 1px)",
      backgroundSize: "12px 12px",
    },
    [
      h("div", {
        position: "absolute",
        top: 0,
        left: 0,
        width: "100%",
        height: "100%",
        backgroundImage:
          "radial-gradient(ellipse 75% 70% at 45% 55%, #fafafa 55%, rgba(250,250,250,0) 100%)",
      }),
      h(
        "div",
        {
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          padding: "56px 72px 72px",
        },
        [
          h("div", { display: "flex", alignItems: "center", fontSize: 26, fontWeight: 500 }, [
            h("img", { width: 40, height: 40 }, undefined, {
              src: executorMarkSrc,
              width: 40,
              height: 40,
            }),
            h("div", { marginLeft: 14, fontWeight: 700, letterSpacing: "-0.01em" }, "Executor"),
            h("div", { marginLeft: 14, color: "#c4c4c4", fontWeight: 400 }, "/"),
            h("div", { marginLeft: 14, color: "#777777" }, "Apps"),
          ]),
          h("div", { display: "flex", flexGrow: 1, alignItems: "center" }, [
            appIcon(card),
            h("div", { display: "flex", flexDirection: "column", marginLeft: 44, maxWidth: 880 }, [
              facts(card),
              h(
                "div",
                {
                  marginTop: card.community ? 14 : 0,
                  fontSize: titleSizeFittingOneLine(card.title),
                  fontWeight: 700,
                  letterSpacing: "-0.045em",
                  lineHeight: 1.1,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                },
                card.title,
              ),
              h("div", { display: "flex", marginTop: 12, fontSize: 26, color: "#8a8a8a" }, [
                h("div", {}, "by"),
                h("div", { marginLeft: 8, color: "#3a3a3a", fontWeight: 500 }, card.publisher),
              ]),
            ]),
          ]),
          h(
            "div",
            {
              fontSize: 30,
              lineHeight: 1.35,
              color: "#555555",
              maxWidth: 1000,
              lineClamp: 2,
            },
            card.description,
          ),
        ],
      ),
    ],
  );
export const renderAppCard = async (card: AppCard): Promise<Uint8Array> => {
  await rasterizerReady;
  const svg = await satori(layout(card), {
    width: appCardSize.width,
    height: appCardSize.height,
    fonts: [
      { name: "Geist", data: geistRegular, weight: 400, style: "normal" },
      { name: "Geist", data: geistMedium, weight: 500, style: "normal" },
      { name: "Geist", data: geistBold, weight: 700, style: "normal" },
    ],
  });
  const rasterizer = new Resvg(svg, {
    fitTo: { mode: "zoom", value: appCardSize.scale },
    font: { loadSystemFonts: false },
  });
  try {
    const image = rasterizer.render();
    try {
      return image.asPng();
    } finally {
      image.free();
    }
  } finally {
    rasterizer.free();
  }
};
