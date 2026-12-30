import { traceViewerPath } from "../contracts/proof-store.ts";

const style = `
:root { color-scheme: light dark; --fg:#1f2328; --muted:#59636e; --bg:#ffffff; --card:#f6f8fa; --line:#d1d9e0;
  --pass:#1a7f37; --fail:#cf222e; --inc:#9a6700; --add:#dafbe1; --del:#ffebe9; }
@media (prefers-color-scheme: dark) { :root { --fg:#e6edf3; --muted:#9198a1; --bg:#0d1117; --card:#151b23;
  --line:#3d444d; --pass:#3fb950; --fail:#f85149; --inc:#d29922; --add:#12261e; --del:#25171c; } }
* { box-sizing: border-box; }
body { margin:0; font:15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
  color:var(--fg); background:var(--bg); }
main { max-width:760px; margin:0 auto; padding:0 12px 48px; }
header { position:sticky; top:0; z-index:2; background:var(--bg); border-bottom:1px solid var(--line);
  padding:10px 12px; }
header .verdict { font-size:20px; font-weight:700; }
header .meta { color:var(--muted); font-size:13px; overflow-wrap:anywhere; }
.pass { color:var(--pass); } .fail { color:var(--fail); } .inconclusive { color:var(--inc); }
.banner { margin:10px 0; padding:8px 10px; border-radius:6px; border:1px solid var(--inc); font-size:14px; }
section { margin-top:22px; }
h2 { font-size:16px; margin:0 0 8px; }
.card { background:var(--card); border:1px solid var(--line); border-radius:8px; padding:10px; margin:8px 0; }
.row { display:flex; gap:8px; align-items:baseline; justify-content:space-between; flex-wrap:wrap; }
.status { font-size:13px; font-weight:600; white-space:nowrap; }
.muted { color:var(--muted); font-size:13px; }
.mismatch { color:#b45309; font-weight:600; }
.diff { font:12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; white-space:pre-wrap; overflow-wrap:anywhere;
  margin:6px 0 0; border-radius:6px; overflow:hidden; }
.diff div { padding:1px 6px; }
.diff .a { background:var(--add); } .diff .d { background:var(--del); }
.toggle { position:relative; display:block; width:100%; padding:0; border:1px solid var(--line); border-radius:6px;
  background:none; cursor:pointer; }
.toggle img { display:block; width:100%; height:auto; min-height:120px; border-radius:6px; }
.toggle .label { position:absolute; left:6px; top:6px; background:rgba(0,0,0,.7); color:#fff; font-size:12px;
  padding:2px 6px; border-radius:4px; }
video { width:100%; border-radius:6px; background:#000; }
pre.transcript { font:12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; white-space:pre-wrap;
  overflow-wrap:anywhere; max-height:420px; overflow:auto; background:var(--bg); border:1px solid var(--line);
  border-radius:6px; padding:8px; }
table { width:100%; border-collapse:collapse; font-size:13px; }
td, th { text-align:left; padding:4px 6px; border-bottom:1px solid var(--line); vertical-align:top; }
td.n { text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
a { color:inherit; }
.links a { margin-right:12px; }
details > summary { cursor:pointer; }
`;

const script = `
(function () {
  var traceViewer = ${JSON.stringify(traceViewerPath)};
  var root = document.getElementById("app");
  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (key) {
      if (key === "text") node.textContent = attrs[key];
      else if (key === "className") node.className = attrs[key];
      else node.setAttribute(key, attrs[key]);
    });
    (children || []).forEach(function (child) { if (child) node.appendChild(child); });
    return node;
  }
  function short(sha) { return sha.slice(0, 7); }
  function fileUrl(path) { return new URL(path, location.href).href; }
  function fileOf(item, role) {
    for (var i = 0; i < item.files.length; i++) if (item.files[i].role === role) return item.files[i];
    return null;
  }
  function bytes(n) {
    if (n === undefined) return "";
    if (n < 1024) return n + " B";
    if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
    return (n / 1048576).toFixed(2) + " MB";
  }
  function ms(n) { return n === undefined ? "" : n >= 1000 ? (n / 1000).toFixed(2) + " s" : Math.round(n) + " ms"; }
  function delta(base, head) {
    if (base === undefined || base === 0) return "new";
    var d = ((head - base) / base) * 100;
    return (d > 0 ? "+" : "") + d.toFixed(1) + "%";
  }
  var statusLabel = { passed: "passed", failed: "failed", skipped: "skipped (inconclusive)",
    "not-run": "not run (inconclusive)", "evidence-missing": "evidence missing (inconclusive)" };
  var statusClass = { passed: "pass", failed: "fail", skipped: "inconclusive", "not-run": "inconclusive",
    "evidence-missing": "inconclusive" };
  var verdictLabel = { pass: "Pass", fail: "Fail", inconclusive: "Inconclusive" };

  function header(m) {
    var c = m.counts;
    var subject = m.subject._tag === "PullRequest" ? "PR #" + m.subject.number
      : m.subject._tag === "Mainline" ? "Default branch " + m.subject.branch
      : "Rehearsal on " + m.subject.branch + " (posted on #" + m.subject.postedOn + ")";
    return el("header", {}, [
      el("div", { className: "verdict " + m.verdict, text: verdictLabel[m.verdict] + " \\u00b7 " +
        c.passed + "/" + c.planned + " passed" }),
      el("div", { className: "meta", text: subject + " \\u00b7 head " + short(m.commits.head) + " vs base " +
        short(m.commits.base) + " \\u00b7 failed " + c.failed + " \\u00b7 skipped " + c.skipped +
        " \\u00b7 not run " + c.notRun + " \\u00b7 missing evidence " + c.evidenceMissing }),
    ]);
  }

  function contract(m) {
    var s = el("section", {}, [el("h2", { text: "Contract diff" })]);
    if (m.contractDiff.surfaces.length === 0) {
      s.appendChild(el("p", { className: "muted", text: "No change under " + m.contractDiff.root + "/ between base and head." }));
      return s;
    }
    var full = null;
    var loadFull = function () {
      if (full === null) full = fetch(m.contractDiff.file.path).then(function (r) { return r.json(); });
      return full;
    };
    m.contractDiff.surfaces.forEach(function (surface) {
      var lines = el("div", { className: "diff" });
      var fill = function (shown) {
        lines.textContent = "";
        shown.removed.forEach(function (line) { lines.appendChild(el("div", { className: "d", text: "- " + line })); });
        shown.added.forEach(function (line) { lines.appendChild(el("div", { className: "a", text: "+ " + line })); });
      };
      fill(surface);
      var added = surface.addedCount === undefined ? surface.added.length : surface.addedCount;
      var removed = surface.removedCount === undefined ? surface.removed.length : surface.removedCount;
      var count = added + removed;
      var cut = count > surface.added.length + surface.removed.length && m.contractDiff.file;
      var folded = el("details", {}, [el("summary", { text: "Show " + count + " lines" }), lines]);
      if (cut) folded.addEventListener("toggle", function () {
        if (!folded.open) return;
        loadFull().then(function (diff) {
          var found = diff.surfaces.filter(function (entry) { return entry.surface === surface.surface; })[0];
          if (found) fill(found);
        });
      });
      s.appendChild(el("div", { className: "card" }, [
        el("div", { className: "row" }, [
          el("strong", { text: surface.surface }),
          el("span", { className: "muted", text: "+" + added + " \\u2212" + removed }),
        ]),
        count > 30 ? folded : lines,
      ]));
    });
    return s;
  }

  function pair(item) {
    var before = fileOf(item, "before"), after = fileOf(item, "after");
    if (after && !before && item.pair && item.pair.expected === "new")
      return el("div", { className: "toggle" }, [
        el("img", { src: fileUrl(after.path), alt: item.caption + " (after)" }),
        el("span", { className: "label", text: "New in this change \\u00b7 no before" }),
      ]);
    if (!before || !after) return null;
    var showingAfter = true;
    var img = el("img", { src: fileUrl(after.path), alt: item.caption + " (after)" });
    var label = el("span", { className: "label", text: "After \\u00b7 tap for before" });
    var button = el("button", { className: "toggle", type: "button", "aria-label": "Toggle before and after" }, [img, label]);
    var preload = new Image(); preload.src = fileUrl(before.path);
    button.addEventListener("click", function () {
      showingAfter = !showingAfter;
      img.src = fileUrl((showingAfter ? after : before).path);
      img.alt = item.caption + (showingAfter ? " (after)" : " (before)");
      label.textContent = showingAfter ? "After \\u00b7 tap for before" : "Before \\u00b7 tap for after";
    });
    return button;
  }

  function video(item) {
    var file = fileOf(item, "video"), poster = fileOf(item, "poster");
    if (!file) return null;
    var attrs = { src: fileUrl(file.path), controls: "", playsinline: "", muted: "", preload: "none" };
    if (poster) attrs.poster = fileUrl(poster.path);
    return el("video", attrs);
  }

  function transcript(item) {
    var file = fileOf(item, "transcript");
    if (!file) return null;
    var pre = el("pre", { className: "transcript", text: "Loading\\u2026" });
    var details = el("details", {}, [el("summary", { text: "Transcript (" + bytes(file.bytes) + ")" }), pre]);
    details.addEventListener("toggle", function () {
      if (!details.open || pre.dataset.loaded) return;
      pre.dataset.loaded = "1";
      fetch(fileUrl(file.path)).then(function (r) { return r.text(); }).then(function (text) {
        if (file.path.slice(-5) === ".json") {
          try { text = JSON.stringify(JSON.parse(text), null, 2); } catch (e) {}
        }
        pre.textContent = text;
      }, function () { pre.textContent = "Could not load the transcript."; });
    });
    return details;
  }

  function links(item) {
    var box = el("div", { className: "links muted" });
    var trace = fileOf(item, "trace");
    if (trace) box.appendChild(el("a", { href: traceViewer + "?trace=" + encodeURIComponent(fileUrl(trace.path)),
      text: "Open trace (" + bytes(trace.bytes) + ")" }));
    item.files.forEach(function (file) {
      box.appendChild(el("a", { href: fileUrl(file.path), text: file.role }));
    });
    return box;
  }

  function evidence(m) {
    var s = el("section", {}, [el("h2", { text: "Evidence (" + m.evidence.length + ")" })]);
    var order = { failed: 0, "evidence-missing": 1, "not-run": 2, skipped: 3, passed: 4 };
    m.evidence.slice().sort(function (a, b) { return order[a.status] - order[b.status]; }).forEach(function (item) {
      var media = item.type === "screenshot-pair" ? pair(item) : item.type === "video" ? video(item)
        : item.type.endsWith("-transcript") ? transcript(item) : null;
      s.appendChild(el("div", { className: "card", id: "item-" + item.id }, [
        el("div", { className: "row" }, [
          el("strong", { text: item.caption }),
          el("span", { className: "status " + statusClass[item.status], text: statusLabel[item.status] }),
        ]),
        el("div", { className: "muted", text: item.feature + " \\u00b7 " + item.surface +
          (item.viewport ? " " + item.viewport : "") + " \\u00b7 " + item.type +
          (item.pair ? " \\u00b7 expects " + item.pair.expected : "") +
          (item.treeChange ? " \\u00b7 accessibility tree " + item.treeChange : "") + (item.durationMs !== undefined ? " \\u00b7 " + ms(item.durationMs) : "") }),
        item.detail ? el("p", { text: item.detail }) : null,
        item.omitted ? el("p", { className: "muted", text: "Left out of this bundle: " + item.omitted.reason + ". The file is kept in " + item.omitted.keptIn + "." }) : null,
        item.pair && item.treeChange && (item.pair.expected === "changed" || item.pair.expected === "unchanged") && item.pair.expected !== item.treeChange
          ? el("p", { className: "mismatch", text: "Planned as " + item.pair.expected + ", but the accessibility tree " + (item.treeChange === "changed" ? "changed." : "did not change.") })
          : null,
        media,
        links(item),
      ]));
    });
    return s;
  }

  function table(title, rows, columns) {
    if (rows.length === 0) return null;
    var head = el("tr", {}, columns.map(function (c) { return el("th", { text: c }); }));
    var body = rows.map(function (cells) {
      return el("tr", {}, cells.map(function (cell, i) { return el("td", { className: i === 0 ? "" : "n", text: cell }); }));
    });
    return el("section", {}, [el("h2", { text: title }), el("table", {}, [head].concat(body))]);
  }

  function features(m) {
    if (m.features.length === 0) return null;
    return el("section", {}, [el("h2", { text: "Planned features" })].concat(m.features.map(function (f) {
      return el("div", { className: "card" }, [el("strong", { text: f.title + " (" + f.id + ")" }),
        el("div", { className: "muted", text: "Planned because: " + (f.plannedBecause.join(", ") || "not stated") })]);
    })));
  }

  function render(m) {
    root.textContent = "";
    root.appendChild(header(m));
    var main = el("main");
    if (m.verdict === "inconclusive") main.appendChild(el("div", { className: "banner",
      text: "Inconclusive is not a pass: at least one planned item did not run, was skipped, or is missing evidence." }));
    main.appendChild(contract(m));
    main.appendChild(evidence(m));
    [table("Checks", m.checks.map(function (c) { return [c.name, c.status, ms(c.durationMs)]; }), ["Check", "Status", "Time"]),
     table("Timings", m.timings.map(function (t) { return [t.name, ms(t.baseMs), ms(t.headMs), delta(t.baseMs, t.headMs)]; }), ["Timing", "Base", "Head", "Change"]),
     table("Sizes", m.sizes.map(function (z) { return [z.name, bytes(z.baseBytes), bytes(z.headBytes), delta(z.baseBytes, z.headBytes)]; }), ["Size", "Base", "Head", "Change"]),
     features(m)].forEach(function (node) { if (node) main.appendChild(node); });
    var total = m.evidence.reduce(function (sum, item) {
      return sum + item.files.reduce(function (s, f) { return s + f.bytes; }, 0); }, m.viewer.bytes);
    main.appendChild(el("section", {}, [
      el("h2", { text: "Provenance" }),
      el("div", { className: "muted", text: "Repository " + m.repository + " \\u00b7 run " + m.run.id + " attempt " +
        m.run.attempt + " (" + m.run.event + " on " + m.run.ref + ") \\u00b7 tested " + m.commits.tested +
        " \\u00b7 built " + m.builtAt + " \\u00b7 bundle " + bytes(total) }),
      el("div", { className: "links" }, [el("a", { href: m.run.url, text: "Workflow run" }),
        el("a", { href: "manifest.json", text: "manifest.json" })]),
      el("details", {}, [el("summary", { text: "Raw manifest" }),
        el("pre", { className: "transcript", text: JSON.stringify(m, null, 2) })]),
    ]));
    root.appendChild(main);
    document.title = verdictLabel[m.verdict] + " \\u00b7 proof for " + short(m.commits.head);
  }

  fetch("manifest.json").then(function (r) {
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  }).then(render, function () {
    root.textContent = "This proof bundle could not be loaded.";
  });
})();
`;

export const proofViewerHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Proof</title>
<style>${style}</style>
</head>
<body>
<div id="app">Loading proof…</div>
<script>${script}</script>
</body>
</html>
`;
