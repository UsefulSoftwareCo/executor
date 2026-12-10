import type { Invariant } from "./contracts/test.ts";

export const invariants = {
  "apps-build-publishes-without-a-half-written-dist": {
    file: "ci/test/apps-build-publish.test.ts",
    rule: "The apps build writes a complete build into a scratch directory beside dist and brings it into dist file by file, each file moved over its place in one rename and a file whose bytes are already identical left alone, and only then removes what the new build no longer has; so after every step each file in dist holds the old build's bytes or the new one's, a file both builds have is never missing, and the end is exactly the new build.",
    whyNoSurface:
      "The build is tooling, not the product. A run that reads dist while another command in the same checkout rebuilds it fails at its product's start, for a reason that is not the code under test, and only when the two happen to overlap.",
    imports: ["../../packages/apps/scripts/publish-build.ts", "@effect/platform-node", "node:fs"],
  },
  "route-drawn-marker-installed-once": {
    file: "packages/dashboard-start/test/route-drawn.test.ts",
    rule: "Making any number of routers over one route tree leaves each route's component, error and not-found views, and a router's default views, wrapped with the drawn marker exactly once: the views after the hundredth router are the same functions as after the first.",
    whyNoSurface:
      "A dashboard server makes a router for every document over one route tree kept by the whole process; a view wrapped again on each document renders the same HTML, so no page shows how deep the views have grown, only the process's memory and render time do, and those are not structure a test can compare.",
    imports: [
      "../src/implementation/route-drawn.ts",
      "@tanstack/react-router",
      "react",
      "react-dom/server",
    ],
  },
  "route-drawn-marker-holds-no-request-state": {
    file: "packages/dashboard-start/test/route-drawn.test.ts",
    rule: "Documents rendered at the same time, each with its own router, over one route tree or over route trees whose routes have the same ids, each complete and each give the HTML they give rendered alone: the drawn marker keeps nothing from one document or route tree that another reads.",
    whyNoSurface:
      "Whether two renders in one server process share state is decided inside that process; a page request shows one document at a time, and two requests sent together are not guaranteed to be rendered at the same time.",
    imports: [
      "../src/implementation/route-drawn.ts",
      "@tanstack/react-router",
      "react",
      "react-dom/server",
    ],
  },
  "split-views-keep-the-server-view-through-page-updates": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "An urgent update to the page around a split view, made after the browser has started hydrating and before the view's code has loaded, leaves the view as the server drew it: once the code loads, React hydrates the server's elements, keeping what the person already did to them such as opening a details element, and then shows the update.",
    whyNoSurface:
      "A journey's browser loads the dashboard's code as fast as the machine serves it; no driver can hold one chunk request open while the page's live data changes, so whether an update reaches a split view before its code has loaded shows on no page a test reaches, only as timing. The webhooks journey lost an opened configuration this way on CPU-starved machines a few times in fifty runs.",
    imports: ["./split-views-page.ts", "./split-views-cases.ts"],
  },
  "split-views-survive-effect-replay": {
    file: "packages/dashboard-start/test/split-views-strict.test.ts",
    rule: "A split view's boundary that is still waiting for its view's code keeps waiting when React runs its effects' cleanup and setup again without unmounting it, as StrictMode does in development: only the view's content or loading state committing, or the boundary unmounting, ends the wait.",
    whyNoSurface:
      "React replays effects only in development builds under StrictMode, which no journey runs; whether a replay ends the wait shows only as the same lost state the page-update rule guards, under timing no driver controls.",
    imports: ["./split-views-development.ts", "./split-views-cases.ts", "./split-views-page.ts"],
  },
  "split-views-keep-the-server-view-through-context-changes": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "An urgent change to a context value provided above a split view, made after the browser has started hydrating and before the view's code has loaded, leaves the view as the server drew it: once the code loads, React hydrates the server's elements, keeping what the person already did to them such as opening a details element, and then shows the change.",
    whyNoSurface:
      "A journey's browser loads the dashboard's code as fast as the machine serves it; no driver can hold one chunk request open while the page's live data changes, so whether an update reaches a split view before its code has loaded shows on no page a test reaches, only as timing. The webhooks journey lost an opened configuration this way on CPU-starved machines a few times in fifty runs.",
    imports: ["./split-views-page.ts"],
  },
  "split-views-show-another-tab-at-once": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "A tab selected while the split view the server drew for the previous tab is still waiting for its code is drawn in the same commit as the selection: the new tab's content, or its loading state when its own code has not loaded, replaces the previous tab's server HTML at once, and nothing of the previous tab stays on the page.",
    whyNoSurface:
      "A journey's browser loads the dashboard's code as fast as the machine serves it; no driver can hold one chunk request open while the page's live data changes, so whether an update reaches a split view before its code has loaded shows on no page a test reaches, only as timing. The selection, not the content, is what a person sees change first, so a tab body that lags behind it shows only while a chunk is slow.",
    imports: ["./split-views-page.ts"],
  },
  "split-views-never-hold-another-organization": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "Switching organization while an app's split view is waiting, drawn by the server and waiting for its code or opened in the browser and loading, commits every page under the new organization with the new organization's details: only a refresh of the same organization's details may wait for a split view the server drew to hydrate.",
    whyNoSurface:
      "A journey's browser loads the dashboard's code as fast as the machine serves it; no driver can hold one chunk request open while the page's live data changes, so whether an update reaches a split view before its code has loaded shows on no page a test reaches, only as timing. A page that commits once with the previous organization's details and then catches up shows for one frame, which no driver observes reliably.",
    imports: ["./split-views-page.ts"],
  },
  "split-views-opened-in-the-browser-hold-nothing": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "While the only split views on the page were opened in the browser, an urgent change to a context value provided above them is committed in its own urgent render: no commit shows a value older than the latest.",
    whyNoSurface:
      "A split view opened in the browser has no server HTML to keep, so holding a value back there changes only which frame shows it; one stale frame is not something a driver observes reliably.",
    imports: ["./split-views-page.ts"],
  },
  "split-views-add-no-renders-when-nothing-waits": {
    file: "packages/dashboard-start/test/split-views.test.ts",
    rule: "When no split view the server drew is waiting for its code, because its content has hydrated or the only split views were opened in the browser, each urgent change to a context value provided above split views renders and commits its provider exactly once, as without split views.",
    whyNoSurface:
      "A render that changes nothing on the page is invisible to a person or a driver; only counting the provider's commits shows it.",
    imports: ["./split-views-page.ts"],
  },
  "remote-sweep-takes-only-stopped-machines": {
    file: "ci/test/remote-machines.test.ts",
    rule: "A sweep of boat.dev machines deletes exactly this repository's machines whose state is a stopped one, and leaves every other machine of this repository with the reason; a machine that is up is never deleted by a sweep, whatever state word the provider reports for it.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of the provider's list; running a sweep against the account would delete the machines other workstreams are using.",
    imports: ["../src/implementation/remote-machines.ts"],
  },
  "remote-delete-only-from-its-own-checkout": {
    file: "ci/test/remote-machines.test.ts",
    rule: "bun run remote delete deletes a machine only when the checkout that asks is the one its name says started it, and otherwise refuses, naming the checkout it belongs to; an id that is not a run machine of this repository is refused.",
    whyNoSurface:
      "bun run remote is tooling, not the product, and the decision is a pure function of the provider's list, the id and the asking checkout; trying it against the account would delete a machine.",
    imports: ["../src/implementation/remote-machines.ts"],
  },
  "release-store-writes-only-from-the-pipeline": {
    file: "ci/test/release-rules.test.ts",
    rule: "The product store lets any run of this repository read, and lets a run write only when it is the release pipeline's workflow, at an allowed branch, and not a pull request; another repository may do neither.",
    whyNoSurface:
      "The product store's Worker applies this rule to a verified OIDC token; the rule itself is a pure function of the token's claims, and a live probe can show only the claims one run carries.",
    imports: [
      "../src/contracts/proof-store.ts",
      "../src/contracts/product-store.ts",
      "../src/contracts/release-rules.ts",
    ],
  },
  "release-path-by-what-must-be-built": {
    file: "ci/test/release-rules.test.ts",
    rule: "A release is a promotion when every release product is stored for its inputs and version, restamped when only versioned products are missing, and inline when any version-free product is missing.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: [
      "../src/contracts/proof-store.ts",
      "../src/contracts/product-store.ts",
      "../src/contracts/release-rules.ts",
    ],
  },
  "release-channels-never-move-back": {
    file: "ci/test/release-rules.test.ts",
    rule: "A channel may move from what it names to a version only when that version is the same or newer; it never moves back, and never between versions that cannot be ordered.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: [
      "../src/contracts/proof-store.ts",
      "../src/contracts/product-store.ts",
      "../src/contracts/release-rules.ts",
    ],
  },
  "release-publish-order-leaves-nothing-dangling": {
    file: "ci/test/release-rules.test.ts",
    rule: "Publishing in the declared order and stopping after any step leaves no channel (npm, the formula, the image tag, the feed) pointing at release assets or an image that is not public yet.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: [
      "../src/contracts/proof-store.ts",
      "../src/contracts/product-store.ts",
      "../src/contracts/release-rules.ts",
    ],
  },
  "release-export-only-allowed-files": {
    file: "ci/test/release-rules.test.ts",
    rule: "The public export lets a file leave only when it lies in the allowed set of public paths, is a plain file, has no secret-shaped name (save the listed public exceptions) and sits in no directory that never leaves; anything else refuses the whole export.",
    whyNoSurface:
      "The export's filter is the boundary between this private repository and the public one; a rehearsal exports one tree, while the rule must hold for every path a commit could add.",
    imports: ["../src/contracts/public-export.ts"],
  },
  "release-export-names-its-version": {
    file: "ci/test/release-rules.test.ts",
    rule: "Stamping the export sets apps/cli/package.json's version and the apps/cli workspace's version in bun.lock to the release version and changes nothing else in either file.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: ["../src/contracts/public-export.ts"],
  },
  "release-export-no-private-details": {
    file: "ci/test/release-rules.test.ts",
    rule: "The public export refuses any exported line that holds an account's workers.dev subdomain, a pages.dev project address, a tailnet address or a home directory, and refuses no line that holds none; the only files excepted are the rule's own test and the check step's test, whose examples are invented.",
    whyNoSurface:
      "The export's filter is the boundary between this private repository and the public one; a rehearsal exports one tree, while the rule must hold for every line a commit could add.",
    imports: ["../src/contracts/public-export.ts"],
  },
  "release-decided-before-building": {
    file: "ci/test/release-rules.test.ts",
    rule: "A release or candidate is refused before any builder starts when its version is already public or a newer one of its channel is, when a release's commit is already released, when another run holds the publication lock (for a release), or when the workflows running are not the ones in the commit being built.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: ["../src/contracts/release-rules.ts", "../src/contracts/release.ts"],
  },
  "release-jobs-from-one-plan": {
    file: "ci/test/release-decision.test.ts",
    rule: "The release decision plans the closure of the release products once, against the store, and gives each builder job exactly the products a plan of that job's own closure would build; a job whose closure reaches past the release products' closure is refused before anything is decided.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; the decision is a function of the product graph and what the store holds, and the release jobs cannot be rehearsed from a branch.",
    imports: [
      "../src/contracts/products.ts",
      "../src/contracts/store.ts",
      "../src/implementation/engine.ts",
      "../src/implementation/inputs.ts",
      "../src/implementation/recipe.ts",
      "../src/implementation/release-decision.ts",
      "../src/implementation/store-local.ts",
      "@effect/platform-node",
    ],
  },
  "release-publication-held-by-one-run": {
    file: "ci/test/release-rules.test.ts",
    rule: "The publication lock is taken by a run only when no run holds it, kept when the same run (a re-run of its failed jobs) claims it again, and refused to every other run, so a second release can never write public surfaces over a publication that began and has not finished.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; who may publish is a pure function of the lock and the claiming run, and a rehearsal shows only one case of it.",
    imports: ["../src/contracts/release-rules.ts", "../src/contracts/release.ts"],
  },
  "gate-base-overlay-until-landed": {
    file: "ci/test/gate-overlays.test.ts",
    rule: "The base side of a journey comparison gets an overlay only while journeys are planned and the base lacks the main commit that landed the overlay's change, so a squash merge, which gives that change a new commit, never lays the overlay again on a base that already holds it.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; which overlays the base gets is a pure function of the overlays, whether journeys run and which commits the base holds.",
    imports: ["../src/contracts/gate-paths.ts"],
  },
  "release-due-on-push": {
    file: "ci/test/release-rules.test.ts",
    rule: "Under the cadence the pipeline uses, a push to main that finds a release due, with no release running or held and main's head unreleased, starts it; a due release never waits for GitHub to run the scheduled check, which it may run hours late.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; whether a push starts a release is a pure function of the cadence and the facts the pipeline gives it.",
    imports: ["../src/contracts/release-rules.ts", "../src/contracts/release.ts"],
  },
  "release-candidate-cadence": {
    file: "ci/test/release-rules.test.ts",
    rule: "Nothing starts on an event the cadence does not act on, or while a Release run is queued or running. A publication that holds the lock comes first: its run is resumed while it has had fewer attempts than the limit, and otherwise the check fails and nothing else builds or releases. Otherwise a candidate is built only when main changed since the last release, its interval has passed and main's head has none; a release follows only under a cadence that releases when ready. A failed candidate, or a release that failed before its first public write, does not stop the next check from trying main's head again.",
    whyNoSurface:
      "The release pipeline is not the product and has no surface a test can start; this decision is a pure function of the inputs the pipeline gives it, and a rehearsal shows only one case of it.",
    imports: ["../src/contracts/release-rules.ts", "../src/contracts/release.ts"],
  },
  "gate-only-a-recorded-promise-can-be-broken": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A checkpoint's before and after may differ without failing unless its recording existed before the change and the change neither modified it nor altered the journey harness; a checkpoint whose recording the change added needs no before at all.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; which pairs it holds to their recording is a pure function of the plan.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "handle-wait-counts-only-the-tests-handles": {
    file: "lab/test/handles.test.ts",
    rule: "The after-each wait ignores a handle exactly when the first frame that opened it, outside Node and the tracker, belongs to the test runner; a handle the test, the product or a dependency opened is counted.",
    whyNoSurface:
      "The wait belongs to the harness, not the product. A product test cannot tell a wait that skipped the runner's own timer from one that waited for it and happened to finish.",
    imports: ["../src/implementation/handles.ts"],
  },

  "gate-plans-what-a-change-reaches": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A journey is planned exactly when the change reaches the Local product's code, the journey harness, the journey's own files or its feature; a checkpoint is expected to change exactly when its recorded tree was modified, and a newly recorded tree is not an expected change.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-admission-units-cover-every-run": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A file's admission units add up to every run the perturbation matrix needs, numbered without gaps per cell, each with its own cache key, and each fits its own budget: its kind's, or the backlog's larger budget given only to a unit whose single wave is longer than its kind's; only a single wave longer than every budget may run past it.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-journey-key-follows-what-it-reaches": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A journey's admission key changes exactly when something it reaches changes: its own statements, the top-level code they name, its declaration, and the same slice of every module it imports; an edit no other journey reaches leaves their keys alone.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
      "../src/implementation/gate/journey-slices.ts",
      "../../journeys/src/journeys/index.ts",
    ],
  },
  "gate-journey-admission-covers-every-run": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Every journey of a hosted journey file is admitted on its own: each unfinished cell of each journey gets at least the runs it still lacks, in units that run journeys needing one product and fit the budget unless a journey alone is longer; a journey whose cell failed or cannot finish alone gets no runs, and one whose batch could not finish runs alone.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
      "../src/implementation/gate/journey-slices.ts",
      "../../journeys/src/journeys/index.ts",
    ],
  },
  "gate-admission-runs-each-own-seed": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Every run of an admission unit has its own seed, derived from the unit's key and the run's number, so a unit runs as many orders as runs, reproduces them exactly when run again, and never runs one inherited order repeatedly; only a seed given for replay overrides it.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; a run's seed is a pure function of the unit and the run's number.",
    imports: ["../src/contracts/admission.ts"],
  },
  "gate-pull-request-base-is-the-base-as-merged": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A pull request's merge commit is compared with its first parent, the base as GitHub merged it, so what the base gained after the branch was cut is never counted as this pull request's change, in its plan, its keys or its before side.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
      "../src/implementation/gate/journey-slices.ts",
      "../../journeys/src/journeys/index.ts",
      "../src/contracts/admission.ts",
    ],
  },
  "gate-journey-harness-is-machinery": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Only the machinery that runs journeys is the journeys harness: the generated list of behavior ids, the feature map and recordings plan no journey of their own and are outside the harness key; a journey whose declaration names a changed behavior is reached through its own slice.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
      "../src/implementation/gate/journey-slices.ts",
      "../../journeys/src/journeys/index.ts",
      "../src/contracts/admission.ts",
    ],
  },
  "gate-tests-are-not-product-code": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A test file or anything under a test directory, its breaks included, is not code a product runs: it plans neither every journey nor the hosted tests, while a changed hosted test file plans the hosted tests.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
      "../src/implementation/gate/journey-slices.ts",
      "../../journeys/src/journeys/index.ts",
      "../src/contracts/admission.ts",
    ],
  },
  "gate-late-verdict-names-its-cause": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A verdict posted past its limit says so in its own text, naming the last job it waited for, when that job ended, and the step of it most over what the same step takes on the other machines of its kind, so the cause is read without opening a job's log.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; the sentence is a pure function of the run's timeline.",
    imports: ["../src/implementation/gate/report.ts"],
  },
  "gate-removing-a-journey-leaves-its-neighbours": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Taking a journey and its declaration out of a file changes no other journey's key: at the base, a statement that registers only journeys the head no longer declares belongs to no journey, and the literal text of a string or template names nothing a journey reaches.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; a journey's key is a pure function of the sources it reaches.",
    imports: ["../src/implementation/gate/journey-slices.ts"],
  },
  "gate-admission-runs-only-unfinished-units": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Admission schedules every unit that has not finished and none that has, and for a unit stopped at its deadline only the runs it has not done, under a key of its own; a file with a failed unit is failed and schedules nothing more, because the same inputs give the same result.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-failed-admission-clears-on-new-commit": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A failed admission unit is latched only for the tested commit that failed it: re-running the same commit skips the failed unit, while a new commit ignores prior-commit and legacy unscoped failures and re-schedules it; passed and unfinishable records remain reused across commits.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; how recorded admission outcomes filter by commit is a pure function of the recorded keys and tested commit.",
    imports: [
      "@effect/platform-node",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/gate/plan.ts",
    ],
  },
  "gate-recordings-do-not-readmit-journeys": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Updating a journey's recorded aria snapshots does not change its admission slice key, so re-recording a journey or updating product output never triggers journey admission, while editing the journey's source still changes its key.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; a journey's slice key is computed directly from the git tree it reads.",
    imports: [
      "../src/implementation/gate/plan.ts",
      "node:child_process",
      "node:fs",
      "node:os",
      "node:path",
    ],
  },
  "gate-harness-lockfile-ignores-product-deps": {
    file: "ci/test/gate-plan.test.ts",
    rule: "The harness admission key tracks only test-harness packages, their transitive runtime dependencies, their patches, and their trusted-dependency status in bun.lock, ignoring workspace versions and product dependencies or patches; bun.lock and patches still trigger normal full test and journey runs.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; harness lockfile and root manifest digests are pure functions of the lockfile, manifest, and patch blob hashes.",
    imports: ["../src/contracts/gate-paths.ts", "../src/implementation/gate/plan.ts"],
  },
  "gate-harness-check-covers-every-file": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A change to what the suites read is checked before it merges by a pooled sample of exactly the pooled number of runs of the kind, or one run for each of its files or journeys when there are more of them: every file or journey gets at least one run, each gets as many runs as any other give or take one, and each one's runs are spread over the conditions give or take one. Each file or journey gives each condition its own runs divided by the conditions, rounded down or up, so a condition's runs lie between the sum of every file's or journey's rounded-down share and the sum of their rounded-up shares; that is the whole guarantee, and over a large roster the range is many runs wide, so a condition is not held within one run of the check's runs divided by the conditions. Where in that range a condition falls follows from hashes of the files' or journeys' names, so the conditions are even only on average, not exactly. Which conditions a file or journey runs in follows from its name, its kind and its number of runs alone, not from the order or the other names it is listed with, so planning the same check again asks for the same conditions; a file or journey is asked in a condition for exactly the runs it was given there and is done there once it has them, and a batch of files never outgrows its unit.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-a-roster-change-moves-only-its-member": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Adding a file or journey to a harness check, or taking one away, moves no other: every other file or journey keeps the conditions it had, its runs in each condition only growing when its number of runs grows and only shrinking when it shrinks, and exactly the runs it had in each condition when its number of runs is unchanged. So the passes it earned before the change still count after it, up to what it is now owed in each condition.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-the-backlog-fits-one-matrix": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Whatever the admission budget, and whether the run awaits its admission units, re-earns with a scheduled budget or samples one unit of each kind, the backlog a plan schedules holds at most admissionUnitsLater units, the most one GitHub matrix takes, and the units run before the verdict at most admissionUnitsNow; every pending unit is scheduled or counted as deferred to a later run.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-journey-batches-ask-what-they-owe": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Journeys are batched into one admission unit only when they lack the same number of passes in that cell, so each journey is asked in each cell for exactly the passes it lacks there, never for the larger number another journey in its batch lacks.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-harness-check-fills-the-backlog": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A harness check's units are not held to the admission budget a push is given: once the budget's units are chosen, to run now and in the backlog, the harness checks' units still waiting are added to the backlog until it holds its cap, so whatever the budget a push advances a harness check by the backlog's whole cap. Every other unit stays within the budget, no list holds more than its cap, nothing scheduled has finished, and every pending unit is either scheduled or counted as waiting for a later push.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "proof-verdict-follows-the-plan": {
    file: "ci/test/gate-plan.test.ts",
    rule: "With no evidence, a proof passes only when there is a plan, it plans nothing, at least one check ran and every check passed, and the change does not touch the code that produces proof; a failed check fails it, and anything else is inconclusive.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-flake-recorded-on-disagreement": {
    file: "ci/test/gate-plan.test.ts",
    rule: "The flake watch records a flaky-tests event exactly when a step's outcome, or any test's outcome, differs from the one recorded for the same inputs, and names each test that differs.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "proof-contract-diff-bounded-in-manifest": {
    file: "ci/test/gate-plan.test.ts",
    rule: "However large a change's contract diff, the manifest keeps at most 30 lines of each surface with that surface's true added and removed counts, says when it is cut short, and names contract-diff.json for the rest.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-the-schedule-can-change-mid-admission": {
    file: "ci/test/gate-plan.test.ts",
    rule: "The admission's schedule (the passes each journey must earn in each cell, and how many units a run may schedule) lives in a file outside every admission key, the admission inputs of tests, hosted tests and journeys, and outside the journeys' harness paths, so changing it re-keys nothing and runs no extra journey. Whatever the passes required, a journey is asked in each cell for exactly the passes it lacks there, a journey that has earned at least that many everywhere is reused, and a change of a run's cap changes how many units that run schedules and nothing that is recorded.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-a-memory-refusal-is-never-a-failed-run": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A journeys run that the memory check refuses before it starts ends as refused for memory, never as a failed run: the admission runner sets it apart from the unit's results, and the unit ends loudly as planned wrongly with the plan's share and the machine's memory, recording no failure against any journey.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-plan-and-command-agree-on-memory": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A journeys admission unit runs no more runs at once than its CPU allowance and its memory allow: each run's share is its measured need (a run's base, its workers at the dearest kind's cost, its hosted products, and headroom), the shares of all runs at once fit the admission machine's memory less a reserve, and the plan and the admission command reach the same number from the same function. A batch that would not fit even one run is planned smaller, with a note saying so.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-a-sample-admits-one-of-each": {
    file: "ci/test/gate-plan.test.ts",
    rule: 'When the admission is a sample (GATE_ADMISSION_SAMPLE is "one of each"), the plan schedules exactly one pending unit for each kind of unit (a test file, a hosted test file, a Local, a Cloud and a self-host journey, and each harness check) in each cell load, idle and starved, that has one pending, and also the pending journeys unit with the most memory planned at once, the one closest to the machine\'s limit; the ones the verdict can wait for run in the awaited job and the others in the backlog, every other pending unit is deferred, and nothing else changes.',
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-starts-are-priced-from-measurement": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A hosted journey's admission run is priced with its product start as measured: the slowest of the last five starts recorded for that product set in that cell, or, where none was recorded, a cautious start well above the old fixed price (120 s for Cloud, 60 s for self-host). In a starved cell Cloud starts one at a time, so a unit of several runs is priced at no less than its runs' starts back to back plus a run, and a unit is given no more runs than fit its budget that way.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-stale-costs-get-a-margin": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Each measured machine run is stored with the journeys harness key it was measured under. When none of a pool's last five runs was measured under the plan's own harness key, its costs are from another harness and the pool is planned with a 15 percent margin on its fixed cost and on its journeys' time, so it never gets fewer machines than without the margin and each machine still ends by the verdict's clock; once a run under the new key has been recorded, the margin goes.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-machines-start-after-the-plan": {
    file: "ci/test/gate-plan.test.ts",
    rule: "The gate keeps each pool's measured costs from the last five runs and plans with the slowest of each (setup, fixed cost, and the pickup between the plan step ending and a machine starting). A machine is planned to start at the moment the plan is made, counted from the push, plus that pickup, and every machine of a pool that is not already at its most machines is planned to end by the verdict's clock; the later the plan is made, the more machines it gets, never fewer.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-machines-finish-by-the-verdicts-clock": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Each pool's cost on a journey machine (when it starts after the push, its setup, and the fixed cost of building and starting its product, on each side) is measured from a run's timeline as it happened, and the planner uses as few machines per pool as let every machine on every planned side end by the verdict's clock (the planned verdict less what the gate job takes after it), using each journey's own time on each side; only a pool that already has a machine per journey, or the most machines a pool may have, can be planned to end later. Every planned journey is on exactly one machine.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/machine-costs.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-machine-report-records-the-image-wait": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A journey machine's report carries, as imageWaitMs, the wait for the self-host image that its journeys' setup wrote to the file the gate named, when that file holds whole milliseconds. With no such file the report carries no wait: on a machine that ran no self-host journeys that is all, and on one that did, the report says as imageWaitMissing that the wait was not recorded, never a zero. The wait is read from nowhere else.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-inputs-job-is-said-not-judged": {
    file: "ci/test/gate-plan.test.ts",
    rule: "When the run's machine inputs job, which no job waits for, had failed or been cancelled by the time the verdict is written, the verdict carries one note naming the job and its failing step and saying it does not change the verdict; when it passed, was skipped, had not finished or does not exist, the verdict says nothing about it. The note never changes the verdict.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-pooled-check-fits-a-run": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A pooled harness check of test files plans no batch of several files whose single run, costed as each file's measured run in that cell or else its tests plus a measured per-file setup, is longer than the unit's budget; a file whose own run is longer than the awaited budget is given the backlog's larger budget alone. When a batch was cut before any run finished, each of its files is recorded as taking at least an even share of the time the run had used, and the next plan splits them so each unit's run fits its budget. A batch cut for running long is never recorded as unfinishable.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-admission-ends-by-the-verdicts-clock": {
    file: "ci/test/gate-plan.test.ts",
    rule: "An awaited admission unit stops its runs at one moment counted from the push: the planned verdict time less what the gate job takes after the units, whatever second the unit itself started; it never runs past its own budget, a unit started after that moment runs nothing, and a unit given no push time ends by its own budget alone.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "gate-a-push-to-the-base-plans-no-admission": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A push to the base branch (a mainline run) plans no admission units, of any kind, and runs its journeys on the merged commit alone, so its verdict waits for no before side; every other kind of run plans admission and both sides, and the steps the verdict waits for are exactly each planned machine on each planned side.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/watch.ts",
      "../src/implementation/gate/journey-evidence.ts",
    ],
  },
  "egress-allows-only-loopback": {
    file: "lab/test/egress.test.ts",
    rule: "The egress guard lets a test reach loopback and nothing else: no public, private, link-local or unspecified address, and no name but localhost and names under .localhost.",
    whyNoSurface:
      "The guard belongs to the harness, not the product. A product test can only show that the guard caught the addresses that product happened to call, never that it refuses all the others.",
    imports: ["../src/implementation/egress.ts"],
  },
  "egress-admits-only-registered-sockets": {
    file: "lab/test/egress.test.ts",
    rule: "Beyond loopback, the egress guard lets a test's fetch and sockets reach only the exact host and port the harness registered for a container it started (a self-host instance or a stand-in beside it): another port on that host, or that port on another host, is refused.",
    whyNoSurface:
      "The guard belongs to the harness, not the product. A journey reaches only the sockets it registered, so it can never show that the guard refuses the ones it did not.",
    imports: ["../src/implementation/egress.ts"],
  },
  "tool-calls-recorded-waits-until-listed": {
    file: "lab/test/tool-calls-recorded.test.ts",
    rule: "The harness's wait for a journey's tool calls reads the tool call log until it lists exactly the expected statuses for the app, in any order, and returns at that read and not before; when the journey's step limit passes first it fails naming what the log listed against what was expected.",
    whyNoSurface:
      "The wait belongs to the harness, not the product. A journey only ever sees the wait return once its calls are listed, never that it would not return earlier or what it reports when they never are.",
    imports: ["../src/implementation/tool-calls-recorded.ts"],
  },
  "cli-git-uses-executor-credentials-only": {
    file: "lab/test/cli-git.test.ts",
    rule: "A journey's git runs only the clone, add, commit, push, pull, log, status and rev-parse commands with a fixed set of flags, over http or https, in the journey's own working directory, with git's system and global configuration off and Executor's credential helper configured as executor apps git documents (credential.helper reset, then !executor apps credential, with credential.useHttpPath); it asks that helper for the repository's own path, sends the credential it answers, and refuses anything else before running it.",
    whyNoSurface:
      "The git step belongs to the harness, not the product. A journey only ever sees git succeed against Executor, never that git asked the helper for the right path, that nothing else could answer, or that other commands are refused.",
    imports: ["@effect/platform-node", "node:http"],
  },
  "cli-git-prints-whole-commit-ids": {
    file: "lab/test/cli-git.test.ts",
    rule: "A journey's git runs with core.abbrev=40, so every commit id it prints (clone, pull's Updating line, the fetch and push summaries, log --oneline) is a whole 40-character id, which the normaliser masks whatever its characters; a short id made only of digits never reaches a transcript unmasked.",
    whyNoSurface:
      "The git step belongs to the harness, not the product. A journey sees whichever ids its run happens to make, and only about one short id in 26 is all digits, so no journey run can show that such an id is masked.",
    imports: ["@effect/platform-node", "node:http", "node:child_process"],
  },
  "npm-registry-stand-in-serves-only-its-package": {
    file: "lab/test/npm-registry.test.ts",
    rule: "The npm registry stand-in answers GET and HEAD for its one package's document and its one tarball and 404 for every other path and method; the document, full or abbreviated as the client asks, names only that version, a tarball address on the origin it was asked at, and the sha512 integrity and sha1 shasum of exactly the bytes that address serves; and it records every request it answered.",
    whyNoSurface:
      "The stand-in belongs to the harness, not the product. A self-host journey shows only the two requests the product's installer happened to make, never that the stand-in refuses everything else or that its integrity matches its bytes for any package.",
    imports: ["../src/implementation/npm-registry-server.ts"],
  },
  "normaliser-hides-generated-ids": {
    file: "lab/test/normalise.test.ts",
    rule: "Normalising replaces every run of exactly 32 letters and digits, alone or after a lower-case word and an underscore, with <id:N>, whatever mix of upper case, lower case and digits it has, so every id the product's auth generates (grants, users, sessions, organizations, invitations, OAuth clients and codes) is hidden every time; a run of 31 or 33, or one joined to a hyphen or a longer word, is left as it is.",
    whyNoSurface:
      "Every journey compares its recordings through the normaliser, and an id it misses only when the random characters fall a certain way shows as one failed run in hundreds, which no single journey run can show.",
    imports: ["../src/implementation/normalise.ts"],
  },
  "normaliser-hides-shown-relative-times": {
    file: "lab/test/normalise.test.ts",
    rule: "With no controlled clock, normalising replaces a time element whose whole text is a relative time the dashboard's RelativeTime can print in en-US (now, N minutes or hours ago, yesterday, N days ago, last month, N months ago, last year, N years ago) with <time>, in the recorded tree and in the screenshot, and leaves the word now or a phrase like Last year alone anywhere else.",
    whyNoSurface:
      "Journeys compare recorded pages through the normaliser, and a relative time reads now only while the checkpoint comes within a minute of the event, which no single journey run can show to be uncertain.",
    imports: ["../src/implementation/normalise.ts"],
  },
  "normaliser-hides-ids-and-times": {
    file: "lab/test/normalise.test.ts",
    rule: "Normalising replaces every id-shaped token with <id:N>, numbered by first appearance and the same for the same id, and every time with its offset from the test's start, and leaves text with neither unchanged.",
    whyNoSurface:
      "Every surface test asserts through the normaliser, so a surface test cannot tell a normaliser that hides too little from a product that returned nothing to hide.",
    imports: ["../src/implementation/normalise.ts"],
  },
  "published-directory-one-finished-for-concurrent-builders": {
    file: "lab/test/published-directory.test.ts",
    rule: "A directory the lab builds once for several runs, such as the Cloud template, is built aside under a name of its own and moved into place in one step with a mark that it finished; builders that start at once leave exactly one finished directory and the others reuse it, a directory without the mark is never read or replaced but refused by name, and nothing built aside is left behind.",
    whyNoSurface:
      "The template is the lab's own preparation, not the product. A suite cannot start its runs at an exact interleaving, and a race it loses shows as a different failure each time.",
    imports: ["../src/implementation/published-directory.ts"],
  },
  "postgres-log-beside-the-product-log": {
    file: "lab/test/postgres-log.test.ts",
    rule: "The lab's Postgres writes its log beside the log of the product it serves, named after it (cloud.log gives cloud-postgres.log), with the time of every connection it receives, so whatever keeps a run's product log, such as a failed gate run's evidence, keeps the database's log too; a line Postgres prints is in that file once the lab has read it, and a line it never prints is named when Postgres's output ends.",
    whyNoSurface:
      "The log is the lab's evidence, not the product. A journey passes or fails the same wherever the log is written; only the next failure's diagnosis shows the log was lost.",
    imports: ["../src/implementation/postgres.ts", "@effect/platform-node", "node:net"],
  },
  "runtime-storage-on-linux-in-memory-or-refused": {
    file: "lab/test/memory-storage.test.ts",
    rule: "On Linux the runtime storage of a lab Cloud or self-host instance goes on a memory filesystem; a root that is not one, or has less free space than one instance's measured storage needs, is refused before the instance starts, naming the path and the filesystem type or free space found. On every other platform the storage stays where it was.",
    whyNoSurface:
      "Where the lab keeps an instance's files is the lab's placement, not the product. A journey shows only the rare run where a sync on a busy disk held the runtime's one thread past a timeout, each time as a different failure.",
    imports: ["../src/implementation/memory-storage.ts", "@effect/platform-node"],
  },
  "runtime-storage-in-memory-holds-and-leaves-nothing": {
    file: "lab/test/memory-storage.test.ts",
    rule: "Storage moved into memory holds what its directory held, behind a link at its path; a memory directory mounted into a container is cleared through the clearing step before it is removed; closing the instance leaves nothing in memory and nothing at the storage path.",
    whyNoSurface:
      "The lab's preparation of an instance is not the product. A storage that lost files would show as a different journey failure each time, and one left behind only as a machine whose memory fills over many runs.",
    imports: ["../src/implementation/memory-storage.ts", "@effect/platform-node"],
  },
  "self-host-build-takes-only-the-pinned-workerd-archive": {
    file: "lab/test/workerd-archive.test.ts",
    rule: "A self-host image build given a workerd archive directory takes workerd from that directory, only when the file it names for the pinned release and architecture has the pinned SHA-256, and fetches nothing; when the file is missing or differs, it stops with an error naming that file. A build given no directory passes no archive arguments.",
    whyNoSurface:
      "Every self-host machine builds the image; a build that quietly fetched workerd on a missing archive would pass every journey until the release host stalls, and a journey cannot tell where its runtime came from.",
    imports: [
      "../../apps/hosted/self-host/scripts/workerd-pin.ts",
      "../src/implementation/self-host.ts",
      "@effect/platform-node",
    ],
  },
  "pinned-fetch-retries-only-transient-answers": {
    file: "ci/test/pinned-fetch.test.ts",
    rule: "A pinned download asks again only after a 403, a 429, a 5xx, a timeout or a dropped connection, with no wait between attempts and no more than its bound in all; any other answer stops it at once with an error naming the address, and bytes whose SHA-256 is not the pinned one are refused, naming the pin.",
    whyNoSurface:
      "CI machines fetch Bun and workerd through it only when their cache missed; a journey or test never sees which attempt delivered a toolchain, and a release host's rate limit cannot be called up on demand.",
    imports: [
      "../src/implementation/pinned-fetch.ts",
      "../src/implementation/bun-pin.ts",
      "node:fs",
      "node:zlib",
    ],
  },
  "bun-is-pinned-once": {
    file: "ci/test/pinned-fetch.test.ts",
    rule: "ci/src/contracts/bun.json pins Bun's version and the SHA-256 of a release archive for every platform a CI job runs on (an x64 Linux CPU without AVX2 takes the baseline build); no workflow or action names a Bun version or calls setup-bun, and the self-host Dockerfile's Bun image and the remote base name the pinned version.",
    whyNoSurface:
      "Which Bun a CI job installed is invisible to every test and journey, which pass on any recent Bun; only a release host's outage or a version drift between jobs would show it.",
    imports: [
      "../src/implementation/pinned-fetch.ts",
      "../src/implementation/bun-pin.ts",
      "node:fs",
      "node:zlib",
    ],
  },
  "bun-comes-out-of-its-archive-unchanged": {
    file: "ci/test/pinned-fetch.test.ts",
    rule: "The executable read out of a Bun release archive is exactly the bytes the archive holds for its bun or bun.exe entry, whether stored or deflated and wherever it sits among other entries; an archive with no such entry is refused.",
    whyNoSurface:
      "Every CI job runs the Bun this reads out; a wrong read would fail the version check at install, which says the archive is wrong rather than the reader.",
    imports: [
      "../src/implementation/pinned-fetch.ts",
      "../src/implementation/bun-pin.ts",
      "node:fs",
      "node:zlib",
    ],
  },
  "self-host-stage-is-named-by-its-inputs": {
    file: "lab/test/self-host-inputs.test.ts",
    rule: "A prebuilt stage of the self-host image is tagged by a hash of the whole Dockerfile, which pins its base images, the machine's architecture and every file the COPY lines of that stage and the stages it copies from name (build output directories aside); its tag changes when any of them changes and not otherwise, and it names a registry under .invalid, which no build can reach.",
    whyNoSurface:
      "Journeys run against the image whatever stage it was built from; a stage reused after its sources changed would put an old collector or host binary into every self-host journey with nothing to show it.",
    imports: [
      "../../apps/hosted/self-host/scripts/image-stages.ts",
      "../../apps/hosted/self-host/scripts/image-packages.ts",
      "../src/implementation/self-host.ts",
      "@effect/platform-node",
    ],
  },
  "self-host-build-asks-only-for-images-it-still-reads": {
    file: "lab/test/self-host-inputs.test.ts",
    rule: "A self-host image build handed some prebuilt stages requires on the machine only the base images that the stages it still builds start from or copy from, the final image's base always among them; a digest-pinned one is also named by a tag under that .invalid registry, which survives docker save and load where the digest does not; and it passes each given stage as a named build context and Bun's package cache with EXECUTOR_PACKAGES=cache.",
    whyNoSurface:
      "Which base images a machine needs decides what it pulls; journeys pass the same whether a machine fetched an image it never used or not.",
    imports: [
      "../../apps/hosted/self-host/scripts/image-stages.ts",
      "../../apps/hosted/self-host/scripts/image-packages.ts",
      "../src/implementation/self-host.ts",
      "@effect/platform-node",
    ],
  },
  "self-host-build-is-given-only-what-its-dockerfile-names": {
    file: "lab/test/self-host-inputs.test.ts",
    rule: "A self-host build hands in a prebuilt stage only when the checkout's own Dockerfile has that stage, and Bun's package cache only when it has the stage that installs from it, whatever is on the machine; a base commit's older Dockerfile builds as it stands.",
    whyNoSurface:
      "Only a pull request's base side builds from an older Dockerfile, and a build that failed there leaves the comparison without a before, which no journey reports as its own failure.",
    imports: [
      "../../apps/hosted/self-host/scripts/image-stages.ts",
      "../../apps/hosted/self-host/scripts/image-packages.ts",
      "../src/implementation/self-host.ts",
      "@effect/platform-node",
    ],
  },
  "self-host-install-is-given-what-bun-lock-resolves": {
    file: "lab/test/self-host-inputs.test.ts",
    rule: "The Bun cache entries linked for the self-host image's install are every cached version of every package bun.lock resolves from the workspaces the Dockerfile's install filters on, followed through workspace dependencies, aliases and nested entries, and no package only other workspaces reach.",
    whyNoSurface:
      "The install runs with no network, so a missing package fails the build where it shows; what this guards is the subset staying complete as the lockfile changes, which no journey reads.",
    imports: [
      "../../apps/hosted/self-host/scripts/image-stages.ts",
      "../../apps/hosted/self-host/scripts/image-packages.ts",
      "../src/implementation/self-host.ts",
      "@effect/platform-node",
    ],
  },
  "machine-input-keys-follow-pins-not-checkouts": {
    file: "ci/test/machine-inputs.test.ts",
    rule: "Each cache key a CI machine restores its inputs from (browser, Rust toolchain, collector build, ffmpeg packages, workerd archive, self-host base images and stages) is made from the pins and sources of that input alone: it changes when one of them changes and not when anything else in the checkout does, and two checkouts with the same pins and sources give the same keys wherever they sit, so a pull request's before side reads what a base run's after side saved.",
    whyNoSurface:
      "A key that missed would only make machines fetch what they could have read, and one that matched too widely would hand a stale input to every machine; no test or journey sees which.",
    imports: ["../src/implementation/machine-inputs.ts", "@effect/platform-node"],
  },
  "machine-inputs-base-side-is-given-the-images-only-it-needs": {
    file: "ci/test/machine-inputs.test.ts",
    rule: "The images prepared for a pull request's base side are the images the base commit's own Dockerfile builds from, without the stages it shares with the head (the same Dockerfile and the same files for that stage), less the images the head's caches already hold; none when every stage is shared. The cache key is made from that list alone and is empty when the list is.",
    whyNoSurface:
      "A base side that lacks an image builds nothing and its journeys are reported not run; a list that held too much would only cost cache space. No test or journey sees which images a machine was given.",
    imports: ["../src/implementation/machine-inputs.ts", "@effect/platform-node"],
  },
  "machine-input-record-says-what-was-saved": {
    file: "ci/test/machine-inputs.test.ts",
    rule: "The inputs job's record calls a cache saved only when its key was already there or this job made it and the save step succeeded; a failed make or a failed save is recorded as missing, and the job then fails.",
    whyNoSurface:
      "The record is how a base run says what pull requests will find; nothing else reads it, and a record that claimed a save that failed would make a later miss look like a bug in the reader.",
    imports: ["../src/implementation/machine-inputs.ts", "@effect/platform-node"],
  },
  "api-transcript-hides-secrets-and-run-to-run-values": {
    file: "lab/test/api-transcript.test.ts",
    rule: "An API journey's transcript and recorded exchanges show every credential the journey holds as its label, wherever it appears (path, header, request or response, any field), and show the same text for the same exchange whatever ids, times and listing order a run produced, when the journey declares that order, and whether or not an item the journey declares as left out is there yet: it is shown as one line naming it in either case.",
    whyNoSurface:
      "API journeys compare transcripts through this rendering, so a journey cannot tell a renderer that leaks a key the product echoed, or that shows run-to-run values, from a product that returned none.",
    imports: ["../src/implementation/api-transcript.ts", "../src/implementation/normalise.ts"],
  },
  "journey-failure-follows-network-change": {
    file: "lab/test/journey-failure.test.ts",
    rule: "A failed journey whose browser saw requests aborted for a network change is classified as environment at the place it surfaced, and its detail names the aborted requests and keeps the journey's own failure and where and how it surfaced; with no such request, or when the driver already called it environment, the failure is kept exactly as it surfaced.",
    whyNoSurface:
      "The classification belongs to the journey harness, not the product. A journey cannot make Chromium report a network change on demand, and its result shows only the one classification that run produced.",
    imports: ["../src/implementation/journey-failure.ts"],
  },
  "journey-unit-plans-memory-once": {
    file: "lab/test/memory-plan.test.ts",
    rule: "When several journey runs share one machine, their memory is planned once for all of them before the first starts: each run's share is its own measured need, the plan fits only if the runs side by side fit in the memory available, and a refusal gives the total, each share and the most runs that fit at once. A run given a share checks its own need against that share and never against the machine's free memory, which the other runs are entitled to use; it refuses, naming its share and its need, when it needs more.",
    whyNoSurface:
      "The plan is the harness's own preparation, not the product. A journey cannot set what else runs on its machine, and two runs that start a few seconds apart see each other's memory as used.",
    imports: ["../src/implementation/memory-plan.ts"],
  },
  "journey-browser-presents-as-a-person": {
    file: "lab/test/person-browser.test.ts",
    rule: "The user agent the lab's journeys present is the running browser's own with HeadlessChrome replaced by Chrome and nothing else changed, so the product's bot check sees a person's Chrome of the same version. The replacement is proven here; that every context and page a journey opens gets it is held by executor/lab-browser-as-person, which refuses opening one anywhere in the lab or the journeys except through person-browser.ts.",
    whyNoSurface:
      "The user agent is the harness's own choice, not the product's. A journey cannot see which version of a page it was served, and a page served to a crawler differs from a person's only in when it arrives.",
    imports: ["../src/implementation/person-browser.ts"],
  },
  "browser-step-acts-on-a-settled-page": {
    file: "lab/test/step-gate.test.ts",
    rule: "A browser act or read on one of the product's pages begins waiting for the page to settle before its action and runs the action only after the page has settled, recording the wait when it found the page unsettled; on any other page it does not wait; and the only way round it is actWhileLoading or readWhileLoading, which run the action on a page that is still loading and record the step with its reason.",
    whyNoSurface:
      "When a step may act is the harness's own sequencing, not the product. A journey cannot make a page stay unsettled on demand, and a step that acts early passes almost every time.",
    imports: ["../src/implementation/step-gate.ts"],
  },
  "mcp-transcript-shows-late-fields-unsettled": {
    file: "lab/test/mcp-unsettled.test.ts",
    rule: "When an MCP call marks a field as set some time after it returns, the transcript shows that field as <unsettled> wherever it occurs in the call's result, at any depth, and leaves every other value as it was.",
    whyNoSurface:
      "The transcript is the harness's record, not the product. A journey cannot make the product fill a late field before or after its call returns on demand, so only the run where the order flips shows a fault.",
    imports: ["../src/implementation/agent.ts"],
  },
  "journey-plan-counts-cloud-at-its-whole-suite-peak": {
    file: "lab/test/memory-plan.test.ts",
    rule: "Cloud's entry in the memory plan is its whole group's measured peak over a whole suite, 11,000 MB for its runtimes, dev server and Postgres, with its runtime storage counted on top. Cloud grows through a run for a cause not yet known, and its growth follows work done, not minutes: the run that does the most work on a machine that does not swap sets the figure, since pages swapped out are not resident and a swapping machine reads low; so a whole suite of Local, Cloud and self-host journeys at one or two workers on a machine with 12 to 15 GB available, as a 16 GB machine has, is refused before it starts, naming a machine size that fits.",
    whyNoSurface:
      "The plan is the harness's own preparation, not the product. A Cloud entry that held only for short runs lets a whole suite start on a machine it outgrows, which shows only as a machine that stops part-way, as a different journey's failure each time.",
    imports: ["../src/implementation/memory-plan.ts", "../src/contracts/memory-storage.ts"],
  },
  "journey-run-fits-in-memory": {
    file: "lab/test/memory-plan.test.ts",
    rule: "Before any journey starts, a run's memory need is the measured amount for the run, plus one worker's measured amount for the dearest kind of journey selected (Local, self-host or Cloud) for each worker it will use, never more workers than journeys, plus the measured amount for each hosted product the selected journeys start, with headroom; a run whose need is above the memory the machine has available is refused, and the refusal gives the need, what it is made of, where it was measured, what the machine has, and the largest worker count that fits or, when none does, the memory the run asked for needs and what one worker would need.",
    whyNoSurface:
      "The plan is the harness's own preparation, not the product. A journey cannot set how much memory its machine has, and a run that does not fit fails as a different journey each time.",
    imports: ["../src/implementation/memory-plan.ts"],
  },
  "journey-failure-follows-memory-kill": {
    file: "lab/test/journey-failure.test.ts",
    rule: "A journey during which the kernel killed any process for lack of memory has no verdict, whether its steps passed or failed, because the kernel's count does not say whose process it was: it is classified as environment, at the place a failure surfaced or at the end for one that passed, and never as passed; its detail says so, gives the kernel's kill lines or says the kernel log could not be read, and keeps a failed journey's own failure and where and how it surfaced. With no kill, a journey's result is exactly what it was without this rule.",
    whyNoSurface:
      "The classification belongs to the journey harness, not the product. A journey cannot make the kernel run out of memory on demand, and a run that does shows a different victim each time.",
    imports: ["../src/implementation/journey-failure.ts"],
  },
  "journey-run-owns-sign-in-store": {
    file: "lab/test/sign-in-store.test.ts",
    rule: "On Linux a journey run starts its suite under a new session keyring of its own, made with the keyctl call for the machine's architecture before the suite's own command starts, so the CLI's sign-ins never live in a keyring that a login session's end can revoke; a machine without the means to make one refuses the run and names what it lacks; on other systems the run uses the system's own store unchanged.",
    whyNoSurface:
      "The store is the harness's preparation, not the product. A journey cannot end the login session that started its run, and on a machine whose session never ends the CLI saves its sign-ins either way.",
    imports: ["../src/implementation/sign-in-store.ts"],
  },
  "journeys-check-refuses-each-rule": {
    file: "journeys/test/journeys-check.test.ts",
    rule: "features:check accepts journeys and blocked behaviors that keep its rules, in any order, and refuses, naming the rule and the journey: a journey id not <feature-slug>.<name> or used twice; a feature the map does not have; a proved behavior of another feature, not on the journey's surface, or listed twice; a checkpoint id not kebab case or used twice, or naming a behavior the journey does not prove; a proved behavior no checkpoint of a browser journey shows; a browser checkpoint of a behavior the map does not have on that browser; each declaration that does not fit the journey's surface and instance (a signed-in choice, a hosted browser journey on the other instance, the npm registry stand-in, an agent, native approvals, a person beside the journey, an OAuth client, execute limits, a catalog stand-in, left-out items, an API journey's instance or dashboard, a token rule without a provider, a browser named by a journey that is not CLI or API or not matching a CLI journey's instance, a browser journey with no instance or local-web on a hosted one, checkpoints on a journey that keeps a transcript); and a blocked behavior not in the feature map or proved by a journey, naming the journeys that prove it.",
    whyNoSurface:
      "These rules decide what a journey's proof claims; a rule that stopped refusing would let a journey claim a behavior it never shows, or a blocked behavior hide one that is proved, and no journey runs the check.",
    imports: [
      "../src/implementation/journey-check.ts",
      "../src/contracts/journey.ts",
      "../src/features/index.ts",
      "../src/journeys/index.ts",
    ],
  },
  "recorded-order-check-refuses-undeclared-order": {
    file: "journeys/test/recorded-order-check.test.ts",
    rule: "features:check refuses a checkpoint whose recording shows two or more sibling items of a listing the product orders at random (the Apps page's app links), naming the journey, the checkpoint and the unordered declaration to add, at any depth of the tree; it accepts the same recording once that checkpoint declares the items unordered, and still refuses another checkpoint of the journey that does not; and it accepts one such item, items at different depths or under different parents, and a checkpoint with no recording.",
    whyNoSurface:
      "A recording that lists randomly ordered items in the order of one run fails another run; the rule judges the recordings, and no journey can show the check would have refused one.",
    imports: [
      "../src/implementation/listings.ts",
      "../src/contracts/journey.ts",
      "../src/journeys/index.ts",
      "@effect/platform-node",
    ],
  },
  "breaks-check-refuses-each-rule": {
    file: "journeys/test/breaks-check.test.ts",
    rule: "features:check accepts a browser journey and a CLI journey whose breaks are each a patch to product code that applies to the checkout and a description { fails, why } naming one of the journey's checkpoints, or its transcript for a journey that keeps one; and refuses, naming the rule and the journey or file: a break file that belongs to no journey; a journey with no patch or no description, asking only for the file that is missing; a description that is not { fails, why }; one naming where the journey cannot fail, listing where it can; a patch that changes no file; one that changes a test, a journey or the lab rather than product code; and one that no longer applies.",
    whyNoSurface:
      "A journey's break is the proof that the journey can fail; a rule that stopped refusing would let a journey with no break, or one whose break no longer applies, count as proved, and no journey runs the check.",
    imports: [
      "../src/implementation/breaks.ts",
      "../src/contracts/journey.ts",
      "../src/journeys/index.ts",
      "@effect/platform-node",
    ],
  },
  "generated-check-refuses-stale-outputs": {
    file: "journeys/test/generated-check.test.ts",
    rule: "features:check accepts the generated feature listing, coverage listing and behavior ids when each file in the checkout is byte for byte what bun run features writes, and refuses, naming only that file and the command that fixes it, one that differs by any byte (an edit, a lost trailing newline) as stale and one that is absent as missing.",
    whyNoSurface:
      "The generated listings are what reviewers and the gate read for coverage; a stale one would show behaviors as proved or blocked that are not, and no journey reads them.",
    imports: ["../src/implementation/generated.ts", "@effect/platform-node"],
  },
  "feature-map-check-refuses-each-rule": {
    file: "journeys/test/feature-map-check.test.ts",
    rule: "features:check accepts a feature map whose every area has a feature and every feature keeps the map's rules, and refuses, naming the rule and the feature: an area with no features; a feature id used in two areas, not area.kebab-name, or of another area; a title, summary or unsure note that is empty, has surrounding whitespace, spans lines or names an implementation detail, a summary, unsure note, observed or proof text that is not a sentence, and a title or reach step that ends with a period; a reach that repeats an entrypoint or has one its surface cannot have; a web route, HTTP endpoint, CLI command, MCP tool or IPC channel not in its form; a behavior id that is not kebab-case or repeats; and a behavior naming a surface the feature has no reach on.",
    whyNoSurface:
      "The feature map is what journeys prove against; a map rule that stopped refusing would let a feature or behavior into the map that no journey or reader could act on, and no journey runs the check.",
    imports: ["../src/implementation/check.ts", "../src/contracts/feature.ts"],
  },
  "journey-recordings-leave-out-the-default-app": {
    file: "journeys/test/default-app.test.ts",
    rule: "features:check refuses every recording of a Cloud journey, or of a self-host journey that uses the npm registry stand-in, that shows the default app or its account (its card on the Apps page, its account, the Apps page's count, the organisation's count of apps and accounts, or its entry in a listing), with no exceptions, naming what it shows and saying to leave it out with leavesOut or checkpoint a page that does not list it; it accepts such a recording that shows none of these, and does not judge a self-host journey without the stand-in, where nothing installs the default app.",
    whyNoSurface:
      "The rule judges the recordings themselves. The default app arrives at no moment the product exposes, so a recording that shows it passes in one run and fails in another; no journey can show that features:check would have refused it.",
    imports: [
      "../src/implementation/default-app.ts",
      "../src/contracts/journey.ts",
      "../src/journeys/switch-organization.ts",
      "@effect/platform-node",
    ],
  },
  "normaliser-hides-shown-times-and-commits": {
    file: "lab/test/normalise.test.ts",
    rule: "With no controlled clock, normalising replaces every time as a page shows it with <time>, every short commit with <id:N>, the same for the same commit, and every measured duration, in data or shown as milliseconds or tenths of a second, with <duration>, every IPv4 address a session row shows before · Last active with <address:N>, the same for the same address and numbered by first appearance (an address anywhere else, a bare 127.0.0.1 or a four-part version among them, is left as it is), the random characters of a shown API key start (exp_Ab…) with <key-start>, and of a whole shown API key with <key>; a commit of only digits or only letters is replaced where a page shows it as code and left alone in running text. With a controlled clock all of these are left as they are.",
    whyNoSurface:
      "Journeys compare recorded pages and transcripts through the normaliser, so a journey cannot tell a normaliser that leaves a time or a commit in from a product that showed none.",
    imports: ["../src/implementation/normalise.ts"],
  },
  "normaliser-hides-bare-clock-times": {
    file: "lab/test/normalise.test.ts",
    rule: "With no controlled clock, normalising replaces a clock time a page shows without a date (4:05 PM, 12:51:36 AM) with <time>, and leaves times of day without AM or PM and every text under a controlled clock as they are.",
    whyNoSurface:
      "Journeys compare recorded pages through the normaliser, so a journey cannot tell a normaliser that leaves a bare clock time in from a page that showed none.",
    imports: ["../src/implementation/normalise.ts"],
  },
  "catalog-stand-in-speaks-the-product-feed": {
    file: "lab/test/catalog-feed.test.ts",
    rule: "The stand-in catalog feed serves exactly the apps a journey published, as a version 1 feed the product's own CatalogFeed contract decodes, serves each app's source where the feed points with the same package, answers 404 for an app it does not have and 405 to anything but a read, and records every request.",
    whyNoSurface:
      "The feed stands in for the public catalog; a catalog journey only shows the apps that one journey published, never that the feed refuses writes or keeps to the product's contract for any set of apps.",
    imports: ["../src/implementation/catalog-feed.ts", "@executor-js/catalog/contracts"],
  },
  "harness-requests-never-ride-a-reused-connection": {
    file: "lab/test/fresh-connections.test.ts",
    rule: "Every request the harness's own fetch and HTTP client send goes out on a connection of its own, so a server closing a connection the client would otherwise have reused can never fail it.",
    whyNoSurface:
      "The clients belong to the harness, not the product. A journey meets a closing connection only when a server's idle timeout and the harness's next request happen to coincide, which no journey can arrange.",
    imports: ["../src/implementation/one-request-server.ts"],
  },
  "instance-forwarder-admitted-while-it-accepts": {
    file: "lab/test/instance-forwarder.test.ts",
    rule: "The harness's forwarder to an instance outside loopback holds the guard's allowance for the instance's address from the moment it is pointed there until it has stopped accepting: any request that reaches it, however late in the journey's teardown, is forwarded with no egress denial, and once it is closed a request is refused on loopback and never reaches the instance.",
    whyNoSurface:
      "The forwarder and the guard belong to the harness. A journey meets a request after its own scope has ended only when the page's keepalive flush lands in the instant between the journey's teardown and the instance's, which no journey can arrange.",
    imports: [
      "../src/implementation/forwarder.ts",
      "../src/implementation/one-request-server.ts",
      "../src/implementation/session.ts",
    ],
  },
  "page-stylesheets-never-ride-a-reused-connection": {
    file: "lab/test/page-stylesheets.test.ts",
    rule: "Every loopback stylesheet the harness fetches for the page, to serve it with font-display block, goes out on a connection of its own and reaches the page rewritten, so a server closing a connection the harness's client would otherwise have reused can never fail it.",
    whyNoSurface:
      "The fetch belongs to the journey harness, not the product. A journey meets a closing connection only when the server's idle timeout and the harness's next stylesheet happen to coincide, which no journey can arrange.",
    imports: [
      "playwright",
      "../src/implementation/browser.ts",
      "../src/implementation/one-request-server.ts",
    ],
  },
  "page-request-failure-fails-the-step-at-once": {
    file: "lab/test/page-stylesheets.test.ts",
    rule: "When the harness cannot pass on a request of the page, the browser step running fails at once, naming the request and the error, and the request is aborted rather than left waiting.",
    whyNoSurface:
      "The handler belongs to the journey harness, not the product. A journey whose product answers every request never takes this path, and one that does would otherwise show only a page that never finished loading.",
    imports: [
      "playwright",
      "../src/implementation/browser.ts",
      "../src/implementation/one-request-server.ts",
    ],
  },
  "oauth-stand-in-refuses-what-a-provider-refuses": {
    file: "lab/test/oauth-provider.test.ts",
    rule: "With the client lab registers for a journey, the OAuth provider stand-in shows its sign-in only for that client's registered redirect URI, issues a code only to the person's approval, exchanges it only with the client's secret and only once, and lab's record of the stand-in keeps every request it answered, refusals included.",
    whyNoSurface:
      "The provider stands in for a third party; a sign-in journey shows the one path the product took, never that the stand-in would have refused a wrong redirect, a wrong secret or a replayed code.",
    imports: ["../src/implementation/stand-ins.ts"],
  },
  "patched-copy-installs-with-no-network": {
    file: "lab/test/patched-copy.test.ts",
    rule: "A patched copy installs its dependencies without running their install scripts, which would reach the network (dugite downloads git from GitHub), and carries over from the checkout what those scripts downloaded there, and then runs the install scripts that download nothing (embedded Postgres's, which links its libraries) so that the copy's Postgres starts, so a break can be proven where nothing reaches beyond loopback.",
    whyNoSurface:
      "The patched copy belongs to the break tooling, not the product; a break run shows only that one copy installed on a machine that had what it needed.",
    imports: ["../src/implementation/patched-copy.ts", "@effect/platform-node"],
  },
  "clock-fires-at-deadline": {
    file: "lab/test/controlled-clock.test.ts",
    rule: "A request that waits two seconds on the controlled clock answers exactly when the test's advances add up to two seconds, never a millisecond before, however the advance is split and however soon after the request it starts.",
    whyNoSurface:
      "The clock is the harness's, and product deadlines read it rather than wait on it. No product endpoint waits on a fixed budget that a test could split at will.",
    imports: ["../src/implementation/clock-probe-server.ts"],
  },
  "proof-comment-bounded-for-any-plan": {
    file: "ci/test/proof-trust.test.ts",
    rule: "The proof comment on a pull request has a fixed maximum size, below the forge's limit, whatever the size of the plan and however long its captions, details and paths: every list in it is capped and names how many more the viewer holds, and every line is clipped.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; the comment is a pure function of the manifest it is given.",
    imports: [
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
      "../src/implementation/proof-comment.ts",
      "../src/contracts/gate.ts",
      "../src/implementation/gate/report.ts",
    ],
  },
  "proof-outputs-within-limits": {
    file: "ci/test/output-limits.test.ts",
    rule: "Every output the gate writes stays inside its limit for the worst report the declared suite can produce, with every journey failed at its longest, every admission pending and every file changed: the comment, the job summary and the plan's outputs by a fixed budget, and the proof manifest by a fixed part plus a bounded size for each evidence item and feature, the full gate report and plan travelling as bundle files.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; every output is a pure function of the report and plan it is given.",
    imports: [
      "../../journeys/src/journeys/index.ts",
      "../src/contracts/output-limits.ts",
      "../src/implementation/proof-comment.ts",
      "../src/implementation/gate/report.ts",
      "../src/implementation/output-sizes.ts",
    ],
  },
  "proof-bundle-fits-its-budget": {
    file: "ci/test/evidence-budget.test.ts",
    rule: "A run's evidence never passes the bundle's budget while what may not be left out fits it: whole files are left out, first the traces and then the videos of journeys that passed with nothing changed, then the largest traces and videos of the rest, then the screenshots of journeys that passed unchanged; a failed or changed journey's screenshots and every transcript are never left out, a file larger than the store takes is always left out, and each left-out file names why and the artifact that keeps it.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; which files go into a bundle is a pure function of their kinds, sizes and the journeys' outcomes.",
    imports: ["../src/implementation/gate/evidence-budget.ts"],
  },
  "proof-one-verdict-everywhere": {
    file: "ci/test/proof-trust.test.ts",
    rule: "One job decides: when the gate has decided a run, the proof manifest, the proof status's state and first word, and the comment's first line carry the gate's verdict word for word, a manifest that says the gate decided but states another verdict is refused, a manifest built before the gate's verdict was carried is judged by its evidence as before, and a change to proof code adds that it needs its owner's review without changing the verdict.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; the verdict each output carries is a pure function of the gate's decision.",
    imports: [
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
      "../src/implementation/proof-comment.ts",
      "../src/contracts/gate.ts",
      "../src/implementation/gate/report.ts",
    ],
  },
  "proof-store-decides-by-decoding": {
    file: "ci/test/proof-trust.test.ts",
    rule: "A run always offers its manifest and the store decides by decoding it; only when the store refuses does the run read the store's contract, and it says the store is behind only when that contract is one this run's history replaced, and newer or from another branch otherwise, keeping the store's own words.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; how a refusal is read is a pure function of the refusal, the store's contract and this run's record.",
    imports: ["../src/contracts/proof-manifest.ts", "../src/implementation/proof-publish.ts"],
  },
  "proof-verdict-follows-evidence": {
    file: "ci/test/proof-trust.test.ts",
    rule: "A proof says pass only when something was planned and every item passed with every file present and non-empty; it says fail when any item failed; otherwise it is inconclusive, and a manifest that states another verdict is rejected.",
    whyNoSurface:
      "The proof pipeline is not the product and has no surface a test can start; the verdict is a pure function of the evidence it is given.",
    imports: ["../src/contracts/proof-manifest.ts"],
  },
  "proof-upload-only-from-its-run": {
    file: "ci/test/proof-trust.test.ts",
    rule: "The proof store accepts a bundle only from a GitHub-hosted run of the proof workflow in this repository, for the pull request, run, attempt and commit the manifest names; a change to any one of those claims refuses it, and only the creating run may add files.",
    whyNoSurface:
      "The proof store runs on Cloudflare behind GitHub's OIDC issuer; lab has no start for it, and a test cannot mint a GitHub token.",
    imports: [
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
      "../src/implementation/proof-upload-authorization.ts",
    ],
  },
  "proof-token-only-for-proof-audience": {
    file: "ci/test/proof-trust.test.ts",
    rule: "The proof store accepts a token only when it is signed by a key in the issuer's key set and minted for the proof audience.",
    whyNoSurface:
      "Only GitHub's issuer mints these tokens; the store's endpoint cannot be reached with one a test made.",
    imports: [
      "../src/contracts/proof-store.ts",
      "../src/implementation/proof-upload-authorization.ts",
    ],
  },
  "cloud-test-stage-preview-keeps-its-owner": {
    file: "apps/hosted/cloud/test/test-stage-deploy-decision.test.ts",
    rule: "Redeploying a registered slug under an owner other than the one it is registered to is refused, with a message naming both owners on one line each, exactly when the registered stage is retained and evictable, a PR preview eviction may remove; otherwise a registered slug's deploy goes ahead and evicts nothing.",
    whyNoSurface:
      "The deploy that decides runs only against the real stage registry and account; no test can deploy stages, and what it refuses, evicts and says is a pure function of the registry and the deploy it is given.",
    imports: ["../src/contracts/test-stage-lifetime.ts"],
  },
  "cloud-test-stage-no-evict-refuses-any-eviction": {
    file: "apps/hosted/cloud/test/test-stage-deploy-decision.test.ts",
    rule: "With --no-evict, a new slug's deploy that needs any eviction to stay within the limit is refused, naming how many and which stages it would evict and whether it would still go past the limit; one that needs none is not refused.",
    whyNoSurface:
      "The deploy that decides runs only against the real stage registry and account; no test can deploy stages, and what it refuses, evicts and says is a pure function of the registry and the deploy it is given.",
    imports: ["../src/contracts/test-stage-lifetime.ts"],
  },
  "cloud-test-stage-says-when-too-few-are-evictable": {
    file: "apps/hosted/cloud/test/test-stage-deploy-decision.test.ts",
    rule: "A new slug's deploy or plan announces, in order, each stage it evicts, as deploy (Evicting) or as plan (Deploying will evict), and when fewer stages are evictable than it needs, warns how many it needs and how many are evictable, and that a deploy is projected to go past the limit.",
    whyNoSurface:
      "The deploy that decides runs only against the real stage registry and account; no test can deploy stages, and what it refuses, evicts and says is a pure function of the registry and the deploy it is given.",
    imports: ["../src/contracts/test-stage-lifetime.ts"],
  },
  "cloud-test-stage-eviction-rechecks-after-the-lock": {
    file: "apps/hosted/cloud/test/test-stage-deploy-decision.test.ts",
    rule: "A stage eviction chose is torn down only if, read again after its lock, its creation time, owner, database and retention are those eviction chose it with and it is still evictable; a stage no longer in the registry is not refused by this check.",
    whyNoSurface:
      "The deploy that decides runs only against the real stage registry and account; no test can deploy stages, and what it refuses, evicts and says is a pure function of the registry and the deploy it is given.",
    imports: ["../src/contracts/test-stage-lifetime.ts"],
  },
  "cloud-test-stage-eviction-takes-only-evictable-stages": {
    file: "apps/hosted/cloud/test/test-stage-eviction.test.ts",
    rule: "A test stage is evictable when it is temporary, or when it is a retained Neon stage named pr-<n> (n a positive number written without a leading zero) whose owner is exactly this repository's PR preview owner for n. A deploy of a slug counts every other registered stage, needs as many evictions as keep the others within the limit less one, and evicts the oldest evictable others first, never more than it needs, never the slug being deployed, and never a stage that is not evictable, however closely its name or owner resembles a preview's.",
    whyNoSurface:
      "Eviction runs only inside the test-stage deploy, against the real stage registry and account; no test can deploy stages, and the choice of which to tear down is a pure function of the registry it reads.",
    imports: ["../src/contracts/test-stage-lifetime.ts"],
  },
  "cloud-sign-in-endpoints-on-the-issuer-origin": {
    file: "apps/hosted/cloud/test/issuer-endpoints.test.ts",
    rule: "Cloud's authorization-server metadata lists each sign-in endpoint the issuer host answers (authorize, token, register, introspect, revoke, device authorization) on the issuer's origin, with its path and query unchanged, when Better Auth wrote it on the browser origin; every other member, and every endpoint on another origin or path, is published exactly as Better Auth wrote it.",
    whyNoSurface:
      "Only a deployment with role hosts has an issuer on another origin than the browser origin, and lab starts Cloud on one loopback origin without them, so its metadata names the browser origin for both and no test reaches the split.",
    imports: ["../src/contracts/issuer-endpoints.ts"],
  },
  "cloud-background-jobs-run-once": {
    file: "apps/hosted/cloud/test/job-crons.test.ts",
    rule: "Api's crons schedule every Cloud background job, each on exactly one cron. When the Apps V2 twin (ApiApps) is deployed beside Api against the same database, the twin's crons schedule only the jobs whose work is its own (waking its own schedule coordinator, and repository recovery with its sweep of overdue account events); every job that works on the whole database (organization removal, provisioning, data steps, site assets, welcome emails, workflow reconciliation, app domain heartbeat, tool call log pruning, billing reconciliation, agent grant expiry) is scheduled by Api alone, so it runs once per tick.",
    whyNoSurface:
      "Crons fire only on a deployed Cloud with the twin, which lab never starts: lab runs one Api with no twin and triggers jobs by hand, so no journey can see a job run twice.",
    imports: ["../src/contracts/job-crons.ts"],
  },
  "desktop-sign-in-endpoints-on-the-auth-origin": {
    file: "apps/local/desktop/test/sign-in-endpoints.test.ts",
    rule: "The desktop app accepts a server's authorization-server metadata for sign-in exactly when every endpoint it sends to (authorize, token, register and, when listed, revoke) is a URL on the auth origin the server declares, whether the server's dashboard and API are on that origin or on others.",
    whyNoSurface:
      "Only a deployment with role hosts declares a dashboard on another origin than its sign-in, and lab starts Cloud on one loopback origin without them; no journey driver speaks to the desktop app, whose sign-in starts from its account menu.",
    imports: ["../src/contracts/servers.ts"],
  },
  "cloud-stand-ins-never-on-production": {
    file: "apps/hosted/cloud/test/emulators.test.ts",
    rule: "Cloud uses stand-ins for its outside services only when its own origin is loopback, or on a test-e2e- stage with emulators.dev stand-ins; never on any other origin or stage, and never loopback stand-ins on a deployed stage.",
    whyNoSurface:
      "lab starts Cloud only on a loopback origin with stand-ins; a public origin or a deployed stage cannot be started by a test, so the refusals cannot be reached through Cloud's endpoints.",
    imports: ["../src/infrastructure/emulators.ts"],
  },
  "cloud-auth-limit-never-off-in-production": {
    file: "apps/hosted/cloud/test/auth-rate-limit.test.ts",
    rule: "Cloud's sign-in rate limit is always on in production and on every deployed stage but a test-e2e- one, and Cloud dev turns it off only on a loopback origin or a test stage.",
    whyNoSurface:
      "lab starts Cloud only as local development on loopback; production and deployed stages cannot be started by a test, so their limit cannot be reached through an endpoint.",
    imports: ["../src/infrastructure/stage.ts", "alchemy/Stage"],
  },
  "hosted-tool-call-log-writes-calls-together": {
    file: "apps/hosted/server/test/tool-call-log-batch.test.ts",
    rule: "The tool calls a request logs while one of its log writes is under way wait and go together in the next write, at most the insert's row limit per write; every call is written exactly once and in order, gets the ID the write returned for it or none, and a call logged after the writes finish starts a new one.",
    whyNoSurface:
      "Which calls share a write depends on when each finishes relative to a write in flight; the Activity list shows the same rows whether they were written one by one or together, so only the writer can show how they were grouped.",
    imports: [
      "../src/implementation/tool-call-log.ts",
      "../src/contracts/organization.ts",
      "@executor-js/sdk/core",
      "@executor-js/sdk/tool-call-log",
    ],
  },
  "hosted-tool-call-log-reports-dropped-writes": {
    file: "apps/hosted/server/test/tool-call-log-batch.test.ts",
    rule: "A tool call log write that fails or outlasts its time limit ends its span as an error, logs an error naming why and how many rows it dropped, and counts those rows as dropped, without failing the tool call that logged them.",
    whyNoSurface:
      "A dropped write leaves only a missing Activity row, which looks the same as a call that never happened; the span status, log and count are telemetry no surface returns, and a write cannot be made to time out from outside.",
    imports: [
      "../src/implementation/tool-call-log.ts",
      "../src/contracts/organization.ts",
      "@executor-js/sdk/core",
      "@executor-js/sdk/tool-call-log",
    ],
  },
  "index-only-storage-versions-change-no-tables": {
    file: "packages/sdk/test/storage-versions.test.ts",
    rule: "A storage version built as index-only has exactly the tables of the version before it, or it is refused; only the index-only versions after the last table change are left for later.",
    whyNoSurface:
      "A product runs only the storage history it ships, which is valid; a history with a wrong index-only version can only be built in a test.",
    imports: ["../src/implementation/storage-migrations.ts", "fumadb-effect/schema"],
  },
  "destination-never-a-private-address": {
    file: "packages/utils/test/url-policy.test.ts",
    rule: "The destination check admits no spelling of a private, loopback, link-local, shared, benchmarking, multicast or reserved address (dotted, integer, hex, octal, short, IPv4-mapped, IPv4-compatible, NAT64, 6to4 or native IPv6) when loopback is disallowed, and nothing but loopback when only loopback is allowed.",
    whyNoSurface:
      "Endpoints that take a URL each check only the spellings their own flow produces, and under the test's egress guard an admitted private address fails the same way a refused one does; the rule over every spelling can only be stated over the check.",
    imports: ["../src/url-policy.ts"],
  },
  "resolved-name-never-reaches-a-private-address": {
    file: "packages/utils/test/url-policy.test.ts",
    rule: "The connection guard refuses a name when any address it resolves to is not public, unless that address is loopback and loopback is allowed, and admits it otherwise.",
    whyNoSurface:
      "What a name resolves to is decided by DNS, which a test may not reach; the guard can be given chosen answers only through its resolver.",
    imports: ["../src/safe-fetch.ts", "../src/url-policy.ts"],
  },
  "url-secrets-removed-from-text": {
    file: "packages/utils/test/url-policy.test.ts",
    rule: "Cleaned text keeps no URL password, user token, query or fragment, whatever the scheme, the characters around the URL or an @ in its path.",
    whyNoSurface:
      "The cleaning applies to error text from installing an app's dependencies, and a test can only make the errors the product happens to produce, never one holding each shape of URL secret.",
    imports: ["../src/url-policy.ts"],
  },
  "scoreboard-unjudged-and-unstored-runs-counted-apart": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "A gate report that says its run had no verdict is never a sample of the verdict's duration and never a first-attempt result, so it is neither a failed verdict nor a late one; the scoreboard counts it on its own, by its cause. A report whose verdict stands but whose proof was not stored is counted by why: the store refused or failed, or the forge could not return the run's evidence, whose status reads that GitHub could not return the run's evidence (artifact download failed) within 140 characters. A Cloud worker that died is counted by worker and side. The page shows each count with the runs behind it, from the report exactly as the gate writes it.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; these figures are pure functions of the records it is given.",
    imports: [
      "../src/contracts/scoreboard.ts",
      "../src/contracts/gate.ts",
      "../src/implementation/scoreboard/page.ts",
      "../src/implementation/scoreboard/adapters.ts",
      "../src/implementation/proof-publish.ts",
    ],
  },
  "scoreboard-evidence-that-did-not-arrive-is-named": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "The proof job downloads the journey machines' evidence one artifact at a time, each with its own retries, so one artifact that GitHub cannot return does not discard the others; a second pass fetches only the artifacts the first did not finish; when some still did not arrive, the proof is built and stored from the rest, the run's warning names every machine whose evidence is missing, the gate's report records them, and the scoreboard counts that run on its own, apart from runs whose proof was not stored at all.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; these figures are pure functions of the records it is given.",
    imports: [
      "../src/implementation/gate/run-artifacts.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/scoreboard/adapters.ts",
      "../src/contracts/scoreboard.ts",
    ],
  },
  "scoreboard-figures-from-counted-runs": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "A requirement's typical run is the median of its counted runs and its slowest is their maximum, both by linear interpolation over the sorted times; a slow day (the 90th percentile) is given only from ten counted runs on; a run that is not counted never moves a figure; and when one run is recorded twice, the record with the fuller clock is the one counted.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; these figures are pure functions of the records it is given.",
    imports: ["../src/contracts/scoreboard.ts"],
  },
  "scoreboard-flaky-means-same-inputs-disagree": {
    file: "ci/test/scoreboard-rules.test.ts",
    rule: "A flaky event is listed for each pair of consecutive results of the same check on the same inputs, from different runs, whose outcomes differ, and never for results on different inputs; it is counted when either run is a real one, a pull request or main, since a rehearsal on a work branch runs the same gate on the same inputs, and is listed but not counted only when both runs are rehearsals; its reason says which of these it was.",
    whyNoSurface:
      "The scoreboard is a page built from pipeline records, not a product surface; which results disagree is a pure function of the results it is given.",
    imports: ["../src/contracts/scoreboard.ts"],
  },
  "scoreboard-store-accepts-only-a-runs-own-record": {
    file: "ci/test/scoreboard-store.test.ts",
    rule: "The scoreboard's store accepts a record only from a run of this repository, from a workflow and a ref its kind allows, named after the run and attempt that files it, describing that same run and attempt, saying the ref it ran on, and not marked as imported; it refuses every other record.",
    whyNoSurface:
      "The store runs on Cloudflare behind GitHub's OIDC issuer; lab has no start for it, and a test cannot mint a GitHub token for another workflow, ref or run.",
    imports: ["../src/contracts/scoreboard-store.ts", "../src/contracts/proof-store.ts"],
  },
  "scoreboard-files-a-gate-report-wherever-proof-is-stored": {
    file: "ci/test/scoreboard-store.test.ts",
    rule: "A gate run pushed to a branch the proof store takes default-branch proof from may file its gate report in the scoreboard's store; a gate run pushed to any other branch is refused for its branch alone, so the proof and its gate report are taken or refused together.",
    whyNoSurface:
      "The store runs on Cloudflare behind GitHub's OIDC issuer; lab has no start for it, and a test cannot mint a GitHub token for another workflow, ref or run.",
    imports: ["../src/contracts/scoreboard-store.ts", "../src/contracts/proof-store.ts"],
  },
  "proof-file-upload-retries-only-a-transient-answer": {
    file: "ci/test/proof-store-failures.test.ts",
    rule: "A proof file's upload, which names its content and is safe to send again, is sent again after a 5xx, a 429, no answer or a store it could not reach, at most three times in all; it ends at once on a 204, and on any other answer as a refusal naming the file, never sent again.",
    whyNoSurface:
      "The store runs on Cloudflare behind GitHub's OIDC issuer; lab has no start for it, and a store that fails on cue cannot be made from a test.",
    imports: [
      "../src/implementation/proof-publish.ts",
      "../src/implementation/proof-store-failure.ts",
    ],
  },
  "proof-store-failure-names-its-request": {
    file: "ci/test/proof-store-failures.test.ts",
    rule: "When the proof store fails a request for a reason it did not decide, it answers 500 with a request id, and logs that id with the operation, the file the request named and the full cause, and never the bundle's token beyond its first eight characters.",
    whyNoSurface:
      "The store runs on Cloudflare behind GitHub's OIDC issuer; lab has no start for it, and a store that fails on cue cannot be made from a test.",
    imports: [
      "../src/implementation/proof-publish.ts",
      "../src/implementation/proof-store-failure.ts",
    ],
  },
  "lab-vendored-files-come-from-lab": {
    file: "lab/test/cloud-own-files.test.ts",
    rule: "When lab starts Cloud for any product checkout, the head's or a base's, it unpacks its own vendored runtime archive from lab's own directory, an absolute path that exists; it never looks for that archive in the checkout it is starting, which may be an older commit without it.",
    whyNoSurface:
      "Which archive the harness unpacks is invisible to a journey: a base checkout without lab's files made Cloud fail to start, and the base side read as having nothing to compare.",
    imports: ["../src/implementation/cloud.ts", "@effect/platform-node"],
  },
  "gate-a-machine-that-was-never-prepared-gives-no-verdict": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When the only planned machines (checks, tests, hosted or a journey machine) that gave no result each failed at a step before their own command started, and nothing that did run failed, the run has no verdict: it names each machine with the step that stopped it and its error, says nothing was judged and those machines have to run again, and gives no advice to reproduce or fix. A machine that started its command, whatever then failed in it (its product's build or start included), was cancelled, or has no job keeps a verdict, and so does any run where something that ran failed.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/gate/machine-results.ts",
    ],
  },
  "gate-backlog-units-are-found-next-run": {
    file: "ci/test/no-verdict.test.ts",
    rule: "Admission units that finish in a run's backlog, after its gate job has written the known store, are recorded into the known store by a job that waits for the backlog, so the next run's plan reads them as done (or failed) and schedules none of them again.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/gate/machine-results.ts",
      "../src/implementation/gate/plan.ts",
      "@effect/platform-node",
      "../src/implementation/gate/commands.ts",
    ],
  },
  "gate-machine-report-carries-the-test-run": {
    file: "ci/test/no-verdict.test.ts",
    rule: "A journey machine's report takes each journey's result from its test as well as from the journey's own result file: a journey whose test failed after its own steps passed is failed, with the test's first error. When none of the machine's journeys ran, or its product's build failed, the report names that the change's or the base's product did not build or did not start, with the build's error or the start error the run logged.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/gate/machine-results.ts",
    ],
  },
  "gate-harness-finding-excuses-only-its-member": {
    file: "ci/test/no-verdict.test.ts",
    rule: "Under a harness check, a file or journey that cannot finish one run alone inside the largest budget a unit gets is excused only for itself: it is recorded as a finding for its owner, and the check is admitted, its finding letting the verdict pass, only when every other file or journey has, in every cell, the passes it was owed there. While any other one still lacks them the check is pending and the verdict fails; a batch of several that cannot finish excuses none of them, since each can still be run alone.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/gate/report.ts",
    ],
  },
  "gate-a-slow-file-stops-no-other": {
    file: "ci/test/no-verdict.test.ts",
    rule: "A harness check's unit recorded as unable to finish one run alone never holds back the check's other units: the next plan schedules, or counts as waiting for a later push, every unit the check's other files or journeys still owe.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/gate/report.ts",
    ],
  },
  "gate-a-zero-budget-says-what-runs": {
    file: "ci/test/no-verdict.test.ts",
    rule: "With an admission budget of 0, no new or changed test file or journey runs on that push, while a harness check's units still fill the backlog; the plan and the verdict say exactly that, naming the harness checks' units in the backlog, and never say admission is switched off.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/gate/plan-render.ts",
    ],
  },
  "gate-a-slice-key-names-its-slice": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A harness check's unit key is made from everything that defines its slice: the check, the cell, the members, the passes each had already earned there, the runs each is owed, and the slice's index, start and size. So when measured costs change and the same obligation is cut into differently sized slices, two units share a key only when they are the same slice, and a result restored under a key always belongs to the slice that key names.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../../journeys/src/contracts/journey.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/gate-paths.ts",
      "../src/implementation/gate/plan.ts",
    ],
  },
  "gate-harness-finding-awaits-the-owner": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When a file cannot finish one run alone inside the largest budget a unit gets, a pull request whose own new or changed test it is fails on it; when the pull request only changed a harness and the file is someone else's test, the harness check records it as a finding about that test, naming the file, the cell and how long its run was still going, and waits for the owner: once every other file of the check has its owed passes, the finding neither fails the verdict nor reads as admitted. The finding excuses only that file, never the rest of the check.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/gate/machine-results.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/gate/report.ts",
    ],
  },
  "gate-head-product-failure-fails-the-change": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When a journey machine's product did not build or did not start on the head side, that is a failure of the change: a failing step that names the build's or the start's error (the start error the run logged, and the error line of the log it names) and how to reproduce it, which counts as something that ran and failed, so the run is never one with no verdict.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/gate/machine-results.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/gate/report.ts",
      "../src/implementation/gate/journeys.ts",
      "../src/contracts/proof-manifest.ts",
    ],
  },
  "gate-a-cloud-worker-death-names-the-cause": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When Cloud's dev server says one of its Workers runtimes exited unexpectedly and is being replaced, or stopped and was not, lab records the worker, the moment it saw the line and the lines that followed it, and the gate treats that as the product failing under load, never as a run with no verdict. On the head side the machine fails, and its cause is named before any journey's own failure as Cloud's worker died during this run, with its reason and time and the journeys that were running then. Every journey that failed and was still running at or after that moment is reported as failed while Cloud's worker was replaced, with no checkpoint to re-record, because each run starts its own Cloud and a replacement can leave later requests hanging for up to 120 s. On the base side the head's verdict stands and the proof needs its owner's review, with one reason naming the death, and its status fits 140 characters. In an admission unit the run is failed, with the death as its first failure.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/contracts/admission.ts",
      "../../lab/src/contracts/worker-death.ts",
      "../src/implementation/gate/machine-results.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/gate/report.ts",
      "../src/implementation/gate/journeys.ts",
      "../src/contracts/proof-manifest.ts",
    ],
  },
  "gate-hosted-failures-name-the-test": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When the hosted tests step fails, its report lists, before the log's last lines, every failed test and every file that failed to load, up to twenty, each with its file and name, the first non-empty line of its first error, and a replay through the step's own command, bun run test:hosted, with the run's seed, time zone and locale; more than twenty are counted with one replay for the whole run.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/tests.ts",
      "../src/implementation/gate/steps.ts",
    ],
  },
  "gate-a-re-run-keeps-its-clock": {
    file: "ci/test/gate-plan.test.ts",
    rule: "A run attempt's clock starts when that attempt was asked for: at the push for attempt 1, and at the attempt's own start for a later one, read once by the plan and handed down; a unit given a clock for another attempt ignores it. So for any attempt and any delay between the push and a re-run, the planner plans the same machines as for a first run at the same moment of its attempt, and an awaited unit that starts when it was planned to gets exactly the time it was planned for.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/implementation/gate/attempt-clock.ts",
      "../src/implementation/gate/plan.ts",
      "../src/contracts/admission.ts",
      "../src/contracts/gate-paths.ts",
    ],
  },
  "gate-harness-credit-survives-a-re-pack": {
    file: "ci/test/no-verdict.test.ts",
    rule: "A harness check's admission is credited per journey or file and cell, from records the gate writes for each member a unit ran, never per unit: a journeys harness member is keyed by the check and the journey, and a file harness unit records each of its files. So when measured timings change and the next plan packs its batches differently, it never asks again for a journey or file in a cell where it has the runs the check gave it there, it asks for each one that lacks them for exactly the runs it lacks, once, its progress counts what was recorded, and a file harness unit's key names its files and the passes each had, so a record never credits a file that unit did not run.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/commands.ts",
    ],
  },
  "gate-harness-pass-counts-once": {
    file: "ci/test/no-verdict.test.ts",
    rule: "A harness check's unit, for files or journeys, is keyed by its check, its cell, its members, the passes each member had already earned there and the runs it asks for, so a result recorded under one unit's key can only be the result of that unit: when the roster or the runs owed change after some passes were recorded, a new unit that asks for the same runs for the same members is still a new unit, and its result is neither taken from an earlier one nor recorded over it. So the next plan asks each file or journey in each cell for exactly the passes it lacks, and once they pass every pass counts once.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/commands.ts",
      "../src/contracts/gate-paths.ts",
      "../../journeys/src/journeys/index.ts",
    ],
  },
  "gate-harness-admits-on-runs-owed": {
    file: "ci/test/no-verdict.test.ts",
    rule: "A verdict admits a harness check only when every file or journey has, in every cell, the passes the plan said it was owed there, counted from the runs each returned unit made for that file or journey and never from the unit having made the runs it planned; its progress counts each one's passes up to what it was owed.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/commands.ts",
    ],
  },
  "gate-a-re-run-reads-its-own-reports": {
    file: "ci/test/no-verdict.test.ts",
    rule: "A run keeps every attempt's artifacts, and GitHub numbers them in no order a reader can rely on, so every artifact the gate makes inside a run is named for the attempt that made it, and each job reads them with its own attempt in the pattern: the gate and the proof read exactly this attempt's plan, step reports, journey reports and admission units, the backlog's record exactly this attempt's backlog units, and the proof this attempt's evidence. A later attempt that writes fewer units than an earlier one reads none of the earlier attempt's, a failed unit of one attempt never enters another attempt's verdict, the final gate report and the backlog units are never inputs to a verdict or a proof, and no download needs a call to GitHub's API per artifact.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: ["../src/implementation/gate/run-artifacts.ts"],
  },
  "gate-progress-counts-passes-earned": {
    file: "ci/test/no-verdict.test.ts",
    rule: "Admission progress is told in passes, not units: each file, journey and harness check gives the passes it has earned of the passes it requires, a journey's earned passes being, in each cell, what was recorded there up to what that cell needs, and the plan, the gate's report and a pending admission's detail all lead with that figure, summed per kind. So passes earned in a cell show before the cell is finished, and a re-priced unit count never reads as progress.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/plan-render.ts",
    ],
  },
  "gate-a-file-stays-admitted-when-re-sliced": {
    file: "ci/test/no-verdict.test.ts",
    rule: "A test file's and a hosted test file's own admission is credited by the passes recorded for that file in each condition, summed over every unit it was ever cut into, never by units: so when measured costs change and the next plan slices the file into more or fewer units, it asks in each condition for exactly the passes still owed, a condition that has its passes is done, the verdict calls a file admitted only when every condition has them, and the next plan then asks for nothing; a new unit's key names the passes already earned, so it can never reuse a recorded unit's key.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/plan.ts",
      "../src/implementation/gate/commands.ts",
    ],
  },
  "gate-a-hand-run-fits-its-machine": {
    file: "ci/test/gate-plan.test.ts",
    rule: "Any journeys admission unit, planned or run by hand, is refused before anything runs when its --out is inside a git checkout, since a journey run refuses to write evidence there. An admission unit is otherwise run as the gate planned it, for the gate's machine, unless a person asks for --sized-to-this-machine: then the unit is sized from the memory and CPUs of the machine it is on, with no more runs at once than fit after the reserve, refused before anything runs when one run cannot fit, and its first line says it is a hand-run on a machine of that size whose time is not the gate's and whose results are not recorded. Inside GitHub Actions the flag is refused, so a plan or a workflow cannot switch the gate's own guard off.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/implementation/gate/hand-run.ts",
      "../src/implementation/gate/plan.ts",
      "../src/contracts/gate-paths.ts",
    ],
  },
  "gate-a-failed-admission-says-what-failed": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When an admission run fails, its failure lines lead with each failed journey's own failure, the first line of its result's detail, before the test runner's lines, and carry no terminal colour codes. The admission's cause names the failing condition in words (its workers and load) beside its cell and part, its reproduce line is the exact command for that failing run, its cell, batch and seed, not a placeholder, and the proof status counts it among the admissions that failed, never among those still to earn.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/admission.ts",
      "../src/contracts/verdict.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/proof-comment.ts",
    ],
  },
  "gate-base-product-failure-awaits-the-owner": {
    file: "ci/test/no-verdict.test.ts",
    rule: "When a journey machine's product did not build or did not start on the base side, it does not fail the gate and is not a run with no verdict: the verdict is the head side's, its journeys are never read as new in the change, and the proof needs its owner's review, with one reason saying the base's product did not build or start on those machines and nothing was compared there, followed once by the cause (the start error and the error line of the log it names, or the build's error). The proof status counts only blocking steps as failed, names that review topic, and fits its 140 characters.",
    whyNoSurface:
      "The gate is not the product and has no surface a test can start; what it plans, schedules and records is a pure function of the change, the declarations and the recorded results it is given.",
    imports: [
      "../src/contracts/gate.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/gate/machine-results.ts",
      "../src/implementation/gate/commands.ts",
      "../src/implementation/gate/report.ts",
      "../src/implementation/gate/journeys.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/implementation/proof-comment.ts",
    ],
  },
  "verdict-a-re-run-is-timed-from-its-own-start": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "The verdict command and the gate's late check time a run attempt from its clock: the push for attempt 1, and the attempt's own start for a re-run, which the timeline names as a re-run; with no stored report, a re-run is timed from the run's own start for that attempt. So a re-run is late only when it took longer than the requirement itself, never because of the time between the push and the re-run, and only a commit's first attempt is a sample of the verdict's time on the scoreboard, so a re-run neither counts as late nor replaces that time.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which answers belong to the asked commit is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/implementation/gate/report.ts",
      "../src/implementation/scoreboard/adapters.ts",
    ],
  },
  "verdict-an-artifact-report-is-the-asked-attempts": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "When the verdict command reads a run's gate-report artifact, it uses it only if the report was made by the attempt the verdict is about; when the newest one left is another attempt's, it reads nothing and says that attempt's report is gone or was never made, naming GitHub's removal of earlier attempts' artifacts when every job is re-run, so a verdict never shows another attempt's causes as its own.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which answers belong to the asked commit is a pure function of those answers.",
    imports: ["../src/implementation/verdict.ts", "../src/contracts/gate.ts"],
  },
  "verdict-a-failure-that-does-not-follow-the-change-says-so": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "A failed verdict says what a reader needs to tell a broken change from an unreliable test. When a journey failed on head and the same commit's other gate run passed it with the same product commit and the same journey code, the cause says so, naming that run and its time, and calls the journey flaky until shown otherwise. When a test failed, the cause says at workspace level how the change relates to it: nothing when the test file itself changed; that the change touches the test's own workspace; that the workspace depends on the workspaces it names, which the change touches; that the change touches files outside every workspace, which any test can depend on; or that the change touches none of these, so the failure does not follow the change and is flaky until shown otherwise.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which answers belong to the asked commit is a pure function of those answers.",
    imports: ["../src/contracts/verdict.ts", "../src/implementation/gate/change-relation.ts"],
  },
  "verdict-no-verdict-says-what-resolves-it": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "The verdict command tells a run whose results could not be read from a run whose machines did not run, by the gate's annotation title: for the first it says the gate could not read its own results and that re-running the gate job judges them again; for the second it names, in the gate's words, that machines could not be prepared or could not build or start their product while nothing that ran failed, and that those machines have to run again, by a new push or the owner's re-run of the failed jobs, which is not a re-run of a failed test. Both are neither a pass nor a fail, and the proof status and comment for the second say the same.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which answers belong to the asked commit is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
      "../src/implementation/gate/no-verdict.ts",
      "../src/implementation/proof-comment.ts",
    ],
  },
  "scoreboard-page-only-for-the-owner": {
    file: "ci/test/scoreboard-store.test.ts",
    rule: "The scoreboard's page is served only for a sign-in issued by the account's own sign-in, for the scoreboard's application, to the owner's address in any letter case; with no application configured it is served to no one.",
    whyNoSurface:
      "Only Cloudflare Access issues these sign-ins, in front of the deployed store; a test cannot sign in as the owner or reach the store behind Access.",
    imports: ["../src/contracts/scoreboard-store.ts"],
  },
  "verdict-only-for-the-asked-commit": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "The verdict the tool prints is for the commit asked about and no other: a stored report or the run's gate report artifact is read only when its head commit is that commit and its run is the gate job's run, and a newer push to the pull request before the gate job finishes ends the wait as superseded, naming the new head, never as that head's verdict; a head GitHub showed before the asked push is not newer.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which answers belong to the asked commit is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-outcome-from-the-gate-job": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "The gate job, the required check, decides: a cancelled job or a cancelled run that did not pass is superseded; a job that ended neither passing nor failing gives no verdict; a pass is inconclusive when the proof says so and a pass otherwise; a failure is no verdict when the job could not read its results; otherwise it is decided from the stored report, else from the run's gate report artifact: admission-pending when their only open items are pending admissions, a fail when they name a cause; with neither, a fail when the job's annotations name a cause; each outcome exits with its own stable code.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and the outcome is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-one-entry-per-cause": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "A failure has one entry per cause: each failing blocking step not already named by its tests or head journeys, each failed test, each failed journey on the head with a command that replays it alone, one for each head machine whose journeys did not run, each failed or unfinishable admission; at most twenty are printed, with one line saying how many more; every pending admission together takes one line; non-blocking steps, base-side journeys and passing items print nothing, so a pass prints the same few lines however many journeys ran.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and what is printed is a pure function of the stored report.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-no-fail-without-a-cause": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "A failing gate is reported as a fail, which tells the agent to fix its change, only when the tool has read at least one cause: from the stored report, the run's gate report artifact, or the gate job's annotations. When none of them names a cause, and no pending admission explains the failure, the outcome is no verdict (exit 4) and the next step says nothing points at the code and to open the run and tell the owner. A report that gives the push time measures the timeline from the push.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and the outcome is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-stored-report-only-with-its-hash": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "A stored proof's manifest names the gate's full report as a bundle file with its SHA-256 and size; the tool reads that file only when its hash and size are exactly the manifest's, it decodes as the gate's report, and its commit and run are the proof's own. Otherwise no cause is read from the store, and a report that is read gives the timeline its push time.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not read the store, and whether a fetched file is the one the manifest names is a pure function of the file, its digest and the manifest.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-answer-from-the-asked-run": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "When one commit has a gate run for its pull request and a gate run for a push to its branch, the tool answers from the run of the asked event alone: pull_request when the commit is a pull request's head unless push is asked, push otherwise. Only that run's gate check counts; while it has none, or it has not finished, the tool waits or reports the run as not finished, never the other run's verdict, and the output names the event of the run it read.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which run's check and proof belong to the answer is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-proof-of-the-asked-run": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "When both runs posted proof statuses on one commit, the proof read is the asked run's: a status that points at a run is used only when it is the asked run, and a stored proof found to belong to the other run is skipped for the next status, so the other run's stored proof is read at most once and never answers.",
    whyNoSurface:
      "The tool's surface is GitHub's and the proof store's live answers; a test may not call GitHub, and which run's check and proof belong to the answer is a pure function of those answers.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-github-outage-ends-with-the-bound": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "While GitHub keeps failing transiently, the read is tried again, spaced by the wait's own interval, exactly as long as another attempt still fits the wait's bound; then the wait ends saying since when GitHub has not answered and how many attempts were made.",
    whyNoSurface:
      "The tool's surface is GitHub's live answers; a test may not call GitHub, and when a failing read stops being tried is a pure function of the outage, the interval and the bound.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-github-hiccups-do-not-end-a-wait": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "When GitHub answers a read with a 5xx, a 429, a 403 for the rate limit, or no answer at all (a dropped connection or a timeout), the read is tried again within the wait's bound; the outage is reported once, from its first failure, and counts every attempt. Any other answer (401, 404, a 403 with another reason) ends the wait at once as GitHub's answer.",
    whyNoSurface:
      "The tool's surface is GitHub's live answers; a test may not call GitHub, and whether a failed read is tried again is a pure function of the answer, the outage so far and the time.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "verdict-wait-is-bounded": {
    file: "ci/test/verdict-rules.test.ts",
    rule: "While the gate job has not finished, the tool waits until --max has passed since it started and then gives up, printing the command that resumes the wait for the same commit and pull request; it never gives up earlier and never reports an unfinished job as a verdict.",
    whyNoSurface:
      "The wait's decision at each look is a pure function of the answers and the time; the loop around it only sleeps the fixed interval.",
    imports: [
      "../src/contracts/verdict.ts",
      "../src/contracts/gate.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/proof-store.ts",
    ],
  },
  "proof-reading-claims-from-the-map": {
    file: "ci/test/proof-reading.test.ts",
    rule: "The behaviors a change claims are the behaviors whose line in the journeys coverage of the contract diff it adds, changes or removes: a behavior with an added line and no removed one is added, with both is changed, with only a removed one is removed; the proof the map names is the line's journeys, its blocked reason, or none; table rows and every other surface claim nothing.",
    whyNoSurface:
      "The proof page and the tool read the stored proof from the proof store; a test may not read the store, and what a proof shows is a pure function of its manifest, the gate's report and the contract diff.",
    imports: [
      "../src/contracts/proof-reading.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/gate.ts",
    ],
  },
  "proof-reading-unproven-claims-named": {
    file: "ci/test/proof-reading.test.ts",
    rule: "A claimed behavior is proven only when a journey the map names for it passed on the head with every checkpoint passing and no tree moving where the plan expected it to stay, or a listed test whose break was proven verifies it. It has failed when such a journey failed or moved unexpectedly. Every other claimed behavior is unproven and is named on the unproven line. The outcome is failure when anything failed or moved unexpectedly or a head journey did not pass, else unproven when any claim is unproven, else proven, each with its stable exit code.",
    whyNoSurface:
      "The proof page and the tool read the stored proof from the proof store; a test may not read the store, and what a proof shows is a pure function of its manifest, the gate's report and the contract diff.",
    imports: [
      "../src/contracts/proof-reading.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/gate.ts",
    ],
  },
  "proof-reading-tests-are-one-mapping": {
    file: "ci/test/proof-reading.test.ts",
    rule: "Tests prove a behavior through one mapping from the gate's report: when the report lists a change's tests with the behavior each verifies and whether its break was proven, a test with a proven break proves its behavior; a test whose break is not proven, or a behavior no test names, stays unproven with that reason; and while the report lists no tests the reason says so.",
    whyNoSurface:
      "The proof page and the tool read the stored proof from the proof store; a test may not read the store, and what a proof shows is a pure function of its manifest, the gate's report and the contract diff.",
    imports: [
      "../src/contracts/proof-reading.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/gate.ts",
    ],
  },
  "proof-reading-bounded-for-any-proof": {
    file: "ci/test/proof-reading.test.ts",
    rule: "What the tool prints stays within a fixed number of lines for any number of claimed behaviors, journeys and surfaces: at most twenty claims, twelve moved journeys and twelve surfaces, each with a count of the rest, and the unproven line names the first twenty and counts the others.",
    whyNoSurface:
      "The proof page and the tool read the stored proof from the proof store; a test may not read the store, and what a proof shows is a pure function of its manifest, the gate's report and the contract diff.",
    imports: [
      "../src/contracts/proof-reading.ts",
      "../src/contracts/proof-manifest.ts",
      "../src/contracts/gate.ts",
    ],
  },
  "docs-surface-lists-generated-pages-from-their-manifest": {
    file: "ci/test/surface-sites.test.ts",
    rule: "The docs surface lists every page apps/docs/reference/pages.json names exactly once, as generated, beside the content pages and public files, and gives the same listing whether or not a build has left copies of those pages in content/.",
    whyNoSurface:
      "The listing is an input of the surface snapshot itself. The docs build writes those pages into content/ without tracking them, so a listing read from the disk alone would differ between a clean checkout and one that has built the docs, and no journey reads the snapshot.",
    imports: ["../src/implementation/surface/sites.ts"],
  },
  "cache-prefetch-session-linearizable": {
    file: "packages/sdk/test/cache-prefetch.test.ts",
    rule: "A cache prefetch session serves matching multi-key reads and fresh non-refresh acquires from its prefetched snapshot, invalidates keys on misses, expiry or refresh, clears the snapshot on any mutating cache command, ignores snapshots from another namespace, and emits one bounded ordered hint only when observed keys differ from the prefetched set.",
    whyNoSurface:
      "Cache prefetching is an internal host optimization invisible on product surfaces when correct; stale-read invalidation and hint bounding across arbitrary command sequences can only be asserted directly on the prefetch session.",
    imports: ["../src/contracts/cache-prefetch.ts"],
  },
  "listing-icon-inputs-ignore-only-listing-words": {
    file: "packages/sdk/test/listing-icon-inputs.test.ts",
    rule: "A listing takes another build's icon only when that build's code is the published code apart from the listing's own words: two sources compare the same when they differ only in the root README.md, package.json's name, description or executor.title, package.json key order, or ui/public/ files, which builds never load; any other code file, any other package.json field and any other field of its executor block make them differ.",
    whyNoSurface:
      "Which edits keep a listing's icon is decided inside publishing, and a surface shows only the icon it settled on for one pair of commits; the comparison over arbitrary words can only be asserted directly.",
    imports: ["../src/contracts/source.ts", "../src/implementation/listing-icon.ts"],
  },
  "mcp-media-content-copy-on-write": {
    file: "packages/mcp/test/media-content.test.ts",
    rule: "executionResultContent returns the original object untouched without cloning when no media block is present, lifts and deduplicates valid media blocks without mutating the input, and preserves own `__proto__` properties safely.",
    whyNoSurface:
      "Referential identity when no media is present and own `__proto__` descriptor preservation are internal allocation and safety invariants of the MCP result formatter not observable through HTTP JSON responses.",
    imports: ["../src/contracts/media.ts"],
  },
  "mcp-tool-mode-outside-oauth-address": {
    file: "packages/mcp-auth/test/tool-mode.test.ts",
    rule: "For every approval mode, connection and parameter order, an MCP URL's single valid tool_mode is named by namedToolMode and leaves the URL's OAuth address, its RFC 8707 resource and its resource metadata URL exactly as without it; a resource that carries tool_mode is no grant target; and a repeated or unknown tool_mode makes the URL no MCP address at all.",
    whyNoSurface:
      "An MCP client reads its OAuth resource from the resource metadata and never sends the URL it was given to the authorization server, so a tool mode that leaked into the address shows only as seeded OAuth resources, audiences and refused sign-ins across the whole product of approval modes, connections and tool modes, which no handful of requests samples.",
    imports: ["../src/index.ts", "@executor-js/mcp/tool-mode"],
  },
  "mcp-grant-tool-mode-resolution": {
    file: "packages/mcp-auth/test/tool-mode.test.ts",
    rule: "A grant's tool mode is the one its record holds, else its connection's, else optimized; an API, desktop or retired app-server grant that records a tool mode is refused; and a sign-in through a connection that picks the connection's own tool mode, or none, records none and follows the connection's later changes, while any other pick is kept.",
    whyNoSurface:
      "Whether a grant follows its connection or keeps its own pick differs only after the connection's tool mode later changes, and across every pairing of recorded, connection and chosen modes; a surface run would sign in through the browser consent page once per pairing.",
    imports: ["../src/index.ts"],
  },
  "mcp-client-family-of-name": {
    file: "packages/mcp-auth/test/tool-mode.test.ts",
    rule: "clientFamilyOfName maps each known MCP client's name, in any letter case, to its family (Antigravity and agy to antigravity), and any other name to other.",
    whyNoSurface:
      "Client families feed analytics attributes and the consent page's defaults, neither of which a product response states for an arbitrary client name.",
    imports: ["@executor-js/mcp/tool-mode"],
  },
  "mcp-tool-surface-legacy-unchanged": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Legacy mode, an executor-cli client under optimized, and a grant with no apps of its own receive exactly the generic tools, their original descriptions, and the host's own instructions unchanged.",
    whyNoSurface:
      "The full product of mode, client family, app count, and naming collisions cannot be sampled by a few journey requests, and the shipped hosts have no apps to show it with.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-follows-mode-and-client": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Per-app and optimized modes list one router tool per authorized app (except executor-cli under optimized, which stays legacy); all-tools lists every <slug>_<tool> direct tool exactly once across tools/list cursor pages of at most 2,500 tools, with the generic tools only on the first page and an unknown cursor refused as invalid params, and every listed direct tool is callable. Tool names are unique, safe, and never collide with built-ins, and search/call descriptions name connected apps.",
    whyNoSurface:
      "The full product of mode, client family, app count, and naming collisions cannot be sampled by a few journey requests, and the shipped hosts have no apps to show it with.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-instructions-first-line": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Dynamic MCP instructions place connected app slugs on line 1 with no markdown heading, at most 245 characters including an accurate '+ N more' suffix when truncated, and keep total instruction text within 3,500 characters.",
    whyNoSurface:
      "The full product of mode, client family, app count, and naming collisions cannot be sampled by a few journey requests, and the shipped hosts have no apps to show it with.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-calls-through-call": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Calling a per-app router tool without an operation searches its own app; explicit router operations (including a real list operation) and all-tools direct tools execute through the shared call pipeline with approval pause and resume; tools hidden from the active surface are refused as not found.",
    whyNoSurface:
      "The full product of mode, client family, app count, and naming collisions cannot be sampled by a few journey requests, and the shipped hosts have no apps to show it with.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "mcp-tool-surface-follows-grant": {
    file: "packages/mcp/test/tool-surface.test.ts",
    rule: "Two grants sharing one MCP server each see only their own authorized apps in tools/list, InitializeResult.instructions, and tools/call.",
    whyNoSurface:
      "The full product of mode, client family, app count, and naming collisions cannot be sampled by a few journey requests, and the shipped hosts have no apps to show it with.",
    imports: ["../src/index.ts", "@executor-js/sdk/core"],
  },
  "apps-host-lists-through-host-fetch": {
    file: "packages/apps-host/test/host-fetch.test.ts",
    rule: "Every listing the control plane reads from an app (its MCP handshake and tools/list) goes through the app host's fetch for that app, never through a fetch or fetch client the surrounding runtime provides, whatever the app's MCP path.",
    whyNoSurface:
      "A different fetch reaches the listing only in a runtime that already provides one for something else (Cloud's telemetry, billing and analytics); the hosted surface's server provides none, so its listings pass either way.",
    imports: ["../src/node/control-plane.ts", "../src/node/host-client.ts", "effect/ai"],
  },
  "apps-host-calls-through-host-fetch": {
    file: "packages/apps-host/test/host-fetch.test.ts",
    rule: "Every tool call the control plane sends into an app goes through the app host's fetch for that app, never through a fetch or fetch client the surrounding runtime provides, whatever the app's MCP path and the call's arguments.",
    whyNoSurface:
      "A different fetch reaches the call only in a runtime that already provides one for something else (Cloud's telemetry, billing and analytics); the hosted surface's server provides none, so its tool calls pass either way.",
    imports: ["../src/node/control-plane.ts", "../src/node/host-client.ts", "effect/ai"],
  },
  "apps-host-app-code-no-subrequest-limit": {
    file: "packages/apps-host/test/app-code.test.ts",
    rule: "The code the app host hands Worker Loader for an app sets no subrequest limit, whatever CPU limit, usage measurement and vendor set the app has, because Cloudflare counts a loaded app copy's subrequests over its whole life rather than per call.",
    whyNoSurface:
      "Local workerd ignores a Worker Loader subrequest limit, so a surface sees every request succeed either way; only Executor Cloud enforces it, and only after an app copy has run long enough to spend it.",
    imports: ["../src/worker/app-code.ts"],
  },
  "apps-host-app-code-cpu-limit": {
    file: "packages/apps-host/test/app-code.test.ts",
    rule: "The code the app host hands Worker Loader for an app carries exactly the configured CPU limit as its only limit, and no limits when none is configured, alongside the host's outbound fetch and, when usage is measured, its tail.",
    whyNoSurface:
      "The local and self-hosted hosts configure no CPU limit and local workerd does not enforce Worker Loader limits, so only Executor Cloud would stop a call that spends too much CPU.",
    imports: ["../src/worker/app-code.ts"],
  },
  "apps-idle-copy-let-go-across-host-restarts": {
    file: "packages/apps-host/test/idle-let-go.test.ts",
    rule: "An app copy with nothing in flight and nothing due within the idle gap is let go once its idle hold after the last use ends, even when the platform restarts the app host object during the hold and the object that ends the hold never held the copy: the host records one Idle let-go row and starts no copy just to look at the app, at the hold's end or at any later alarm, until something uses the app again; the next copy then starts with the AfterIdle reason.",
    whyNoSurface:
      "Whether an idle copy stays loaded shows only in the app host's own records and its memory use; no product surface shows the copy itself. The test runs the real app host in workerd, which restarts a quiet app host object after about ten seconds as Cloudflare does, with an idle hold longer than that.",
    imports: ["../testing/idle-host.ts"],
  },
  "apps-idle-let-go-keeps-wakes": {
    file: "packages/apps-host/test/idle-let-go.test.ts",
    rule: "Letting an idle copy go keeps the wake it asked for: at that wake the app host starts a copy with the AfterIdle reason and wakes it through its alarm, even though the app host object that let the copy go was restarted by the platform in between.",
    whyNoSurface:
      "Whether an idle copy stays loaded shows only in the app host's own records and its memory use; no product surface shows the copy itself. The test runs the real app host in workerd, which restarts a quiet app host object after about ten seconds as Cloudflare does, with an idle hold longer than that.",
    imports: ["../testing/idle-host.ts"],
  },
  "apps-account-event-stale-result-changes-nothing": {
    file: "packages/apps-host/test/account-event-claims.test.ts",
    rule: "A hook result changes an account event only when it carries the claim the event still holds: the claim is checked in the update that records the result, so a delivery taken over since cannot record its outcome, a retry wait, a profile or an unlink's link removal.",
    whyNoSurface:
      "Which delivery's result counts is decided inside the event store between two deliveries of one event, as when an app host restarts mid-hook; a surface sees the event's final state either way, and only interleaving the store's own calls shows a late result overwriting a newer claim.",
    imports: ["../testing/account-event-claims.ts"],
  },
  "apps-account-event-unlink-finalized-with-its-link": {
    file: "packages/apps-host/test/account-event-claims.test.ts",
    rule: "An unlink event is finished and its link removed in one transaction: if the link cannot be removed, the event stays pending under the same claim with no attempt counted.",
    whyNoSurface:
      "A link removal that fails after its event is finished leaves no trace a person or agent sees until the reaper removes the link later; only a refused removal in the store shows the event finished without it.",
    imports: ["../testing/account-event-claims.ts"],
  },
  "apps-account-event-start-claims-only-what-it-may-run": {
    file: "packages/apps-host/test/account-event-claims.test.ts",
    rule: "Starting an account event claims it only when it is due, and an unlink only while what is left of its claim, counted from its first start, can run the shortest hook and record its result; every start's claim differs from every earlier one, and an unlink's start reports how much of its claim is left.",
    whyNoSurface:
      "Due-time gating, unique per-delivery claims, and remaining unlink time are decided inside the event store's start call; a surface sees only whether the event eventually finished, not whether a near-expired unlink was claimed or a takeover reused an earlier claim.",
    imports: ["../testing/account-event-claims.ts"],
  },
  "apps-account-event-release-only-own-claim": {
    file: "packages/apps-host/test/account-event-claims.test.ts",
    rule: "Releasing an account event's claim clears it only when the event still holds that claim, so a late release never clears the claim of a delivery that took the event over; a released event is due again at once with no attempt counted.",
    whyNoSurface:
      "Claim release is an internal handshake between the app host and the event store when a delivery stops before running a hook; a surface sees the event retry either way and cannot tell whether a stale release cleared a newer delivery's claim.",
    imports: ["../testing/account-event-claims.ts"],
  },
  "apps-host-hook-deadline-within-claim": {
    file: "packages/apps-host/test/hook-claims.test.ts",
    rule: "The app host gives an account hook at most what the event store said was left of the event's claim, less the time it keeps back to record the result, and records the result with that claim.",
    whyNoSurface:
      "How much of a claim is left and whether a hook was reached are between the app host and the event store; a surface sees an unlink finished or not, and only the store's own calls show the hook given more time than its claim, or a claim left held by a hook that never ran.",
    imports: ["../testing/hook-claims.ts"],
  },
  "apps-host-short-claim-released": {
    file: "packages/apps-host/test/hook-claims.test.ts",
    rule: "The app host runs no account hook when too little of the event's claim is left to run it and record the result; it releases the claim instead.",
    whyNoSurface:
      "How much of a claim is left and whether a hook was reached are between the app host and the event store; a surface sees an unlink finished or not, and only the store's own calls show the hook given more time than its claim, or a claim left held by a hook that never ran.",
    imports: ["../testing/hook-claims.ts"],
  },
  "apps-host-unreached-claim-released": {
    file: "packages/apps-host/test/hook-claims.test.ts",
    rule: "A delivery that stops after claiming its event and before running the hook, as when the app is restarted, deployed or removed, runs no hook and records no result; the app host releases the claim, trying again for a bounded time when the event store does not answer.",
    whyNoSurface:
      "How much of a claim is left and whether a hook was reached are between the app host and the event store; a surface sees an unlink finished or not, and only the store's own calls show the hook given more time than its claim, or a claim left held by a hook that never ran.",
    imports: ["../testing/hook-claims.ts"],
  },
  "apps-copy-let-go-before-subrequests-run-out": {
    file: "packages/apps-host/test/copy-subrequests.test.ts",
    rule: "An app copy whose stored long-running request is always in flight and keeps fetching is let go by the app host, with no call into the app, once the host has counted the copy's hard allowance of outbound requests: the host records a SubrequestBudget let-go row that says no call was open, that stored work was in flight and runs again, and that a new copy starts now; it starts the new copy with the AfterSubrequests reason through a wake counted against the app's wake budget, and the request runs again from its start on the new copy, so a write the request made before its reply was stored is made again (at-least-once, as after a deploy or a restart).",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-let-go-at-a-quiet-moment": {
    file: "packages/apps-host/test/copy-subrequests.test.ts",
    rule: "Calls an app copy makes to the app host, such as file checks, count toward the copy's allowance of outbound requests as its fetches do, and a copy that has made its quiet allowance is let go at a moment with no call open, no hook running and no stored work in flight, before its hard allowance: the let-go row says nothing was in flight, and the next call starts a new copy with the AfterSubrequests reason.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-let-go-with-calls-open-is-bounded": {
    file: "packages/apps-host/test/copy-subrequests.test.ts",
    rule: "A call open in a copy keeps the host from letting the copy go at its quiet allowance of outbound requests; once the copy reaches its hard allowance, the host lets the copy go within its drain time rather than when the call ends: the call is answered 503 and recorded as cut off with the reason that the copy had made most of the outbound requests the platform allows one copy, and the let-go row says one call was still open and cut off.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-hook-cut-off-runs-again": {
    file: "packages/apps-host/test/copy-hooks.test.ts",
    rule: "A hook running on a copy that reaches its hard allowance of outbound requests is waited for only within the host's drain time: the host lets the copy go with the hook still running, says in the let-go row that a hook was cut off, and reports the hook's result with the retryable SubrequestBudget reason, saying it was cut off; the hook then runs again on a new copy started with the AfterSubrequests reason and ends ok, and only that run's work is recorded by the app.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. A hook cut off and one run in full look the same to a person until an unlink's cleanup is missing; only the event store's calls and the app's own record of the hook's run tell them apart.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-hook-own-failure-not-run-again": {
    file: "packages/apps-host/test/copy-hooks.test.ts",
    rule: "A hook that fails for a reason of its own, after it has made its external calls, is reported with a reason other than SubrequestBudget, so the event store does not deliver it again: the host challenges the copy right after the failure, records that the challenge arrived, and neither lets the copy go nor runs the hook again; the app's next call runs on the same copy.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. Only the event store's calls show whether a failed unlink would be run again.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-replaced-after-platform-refusal": {
    file: "packages/apps-host/test/copy-probe.test.ts",
    rule: "A copy the platform no longer lets send is let go once the host has challenged it to send the host a new request and the challenge did not arrive though the copy answered, whatever the host had counted and whether or not the app reports the failures: while its stored request keeps fetching and ignoring the errors, the host notices the copy's silence, records an outbound-refused row tagged SubrequestLimitReached saying it had counted fewer requests than the quiet allowance, lets the copy go saying a challenge it had the copy send never arrived, and starts a new copy with the AfterSubrequests reason on which the stored request runs again.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. Local workerd charges no subrequest, so the test stands in for the platform inside the copy: past a few dozen requests of one copy, its fetches and its calls to the app host throw the platform's refusal in the copy before they are sent, so the receiving entrypoint never runs, as on Cloudflare. TLS sockets and the Cache API, which Cloudflare charges but the host never sees, are not reproduced; the test's refusal comes from requests sent past the stand-in's allowance.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-kept-when-only-its-text-says-refused": {
    file: "packages/apps-host/test/copy-probe.test.ts",
    rule: "An app that throws the platform's Too many subrequests text itself does not get its copy replaced: the host challenges the copy to send it a new request, records that the challenge arrived, records no outbound-refused or let-go row, and the app's next call runs on the same copy.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-let-go-leaves-events-for-the-next-copy": {
    file: "packages/apps-host/test/copy-subrequests.test.ts",
    rule: "Letting a copy go for its outbound requests does not wait on the event store: the host hands over none of the copy's outbox while it lets the copy go within its drain time, says in the let-go row how many events stay in the app's outbox, and the next copy hands them over after it starts, so none is lost and none is handed over by the copy being let go.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. Which copy handed an event to the event store shows only in when the store received it.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-unlink-out-of-requests-is-delivered-again": {
    file: "packages/apps-host/test/unlink-out-of-requests.test.ts",
    rule: "An unlink event whose hook result carries the SubrequestBudget reason is not a terminal failure: the event stays pending with its attempt counted and no delivery in progress, the link stays unlinking, the event comes due again through the event store's due list only after the first production retry wait, and a later ok result with its own claim delivers it and removes the link. An unlink whose member's credential was withheld keeps that note through such a retry and still ends failed with it.",
    whyNoSurface:
      "Only the app host gives the SubrequestBudget reason, on Executor Cloud, after a copy has made thousands of outbound requests; the test drives the event store's start and result answers directly against a real database.",
    imports: ["../testing/unlink-out-of-requests.ts"],
  },
  "apps-copy-inconclusive-probe-keeps-copy": {
    file: "packages/apps-host/test/copy-probe-answers.test.ts",
    rule: "A challenge the copy does not answer within the probe time, and that does not arrive, is recorded as an inconclusive outbound-probe row, even when the copy can no longer send; the copy is neither replaced nor marked refused, and the app's next call runs on it.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-short-calls-swallowing-refusals-replaced": {
    file: "packages/apps-host/test/copy-probe-streams.test.ts",
    rule: "A copy the platform refuses, whose short calls swallow the refused fetches and whose stored work is idle, is challenged once a call ends with no request of the copy having reached the host for the probe interval, found refused because the challenge cannot leave it, and replaced; the next call runs on a new copy that can send.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. Local workerd charges no subrequest, so the test stands in for the platform inside the copy: past a few dozen requests of one copy, its fetches and its calls to the app host throw the platform's refusal in the copy before they are sent, so the receiving entrypoint never runs, as on Cloudflare. TLS sockets and the Cache API, which Cloudflare charges but the host never sees, are not reproduced; the test's refusal comes from requests sent past the stand-in's allowance.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-late-wake-dropped": {
    file: "packages/apps-host/test/copy-wakes.test.ts",
    rule: "A wake a copy asked for that the app host is still handling when the copy is replaced for its outbound requests is dropped, so it does not set the app's alarm and no copy starts at that time.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. The test pauses the host's handling of the wake so that the replacement happens inside it; the alarm shows only as a wake row in the host's records.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-budget-cut-off-is-retryable-stop": {
    file: "packages/apps-host/test/copy-probe-streams.test.ts",
    rule: "A call cut off because its copy was replaced for its outbound requests ends with the SubrequestBudget platform stop, marked retryable, both when the app had not sent its headers (a 503) and when its body was streaming (the stop in the body's cut frame), and the call's row says the copy had made most of the outbound requests the platform allows one copy.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-gateway-budget-stop-not-resent": {
    file: "packages/apps-host/test/budget-stop-not-resent.test.ts",
    rule: "A read-only tool call whose app copy is let go for its outbound requests after the app sent its headers is sent into the app once: the body's cut carries the SubrequestBudget stop, the gateway reports that retryable stop rather than treating the answer the cut never finished as lost, and so does not send the call again.",
    whyNoSurface:
      "Only the app host on Executor Cloud cuts a call for its copy's outbound requests, after thousands of them; the test runs the real gateway and control plane over an app's real MCP server, with the app host's fetch cutting the body after the headers as the host does when it lets the copy go.",
    imports: [
      "../src/contracts/host-api.ts",
      "../src/node/control-plane.ts",
      "../src/node/executor.ts",
      "../src/node/gateway.ts",
      "../src/node/host-client.ts",
      "../src/node/storage.ts",
      "effect/ai",
    ],
  },
  "apps-copy-probe-needs-an-arrived-request": {
    file: "packages/apps-host/test/copy-probe-answers.test.ts",
    rule: "Only a new request of the copy carrying the host's challenge counts as the copy being able to send: a copy whose code answers the challenge without sending it, after the platform stopped letting it send, is recorded refused and replaced, and records no successful probe.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. The test makes the copy's probe answer without sending, through a host test switch, as app code that replaced what the probe calls could.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-unlink-in-refused-copy-runs-again": {
    file: "packages/apps-host/test/copy-hooks.test.ts",
    rule: "An unlink hook that fails because the platform refuses its copy's requests, before the host's count says so, is reported with the retryable SubrequestBudget reason once the challenge the host has the copy send right after the failure does not arrive; the host records the copy refused, lets it go, and the hook runs again in full on the new copy.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. Local workerd charges no subrequest, so the test stands in for the platform inside the copy: past a few dozen requests of one copy, its fetches and its calls to the app host throw the platform's refusal in the copy before they are sent. Only the event store's calls show whether a failed unlink would be run again.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-late-wake-from-any-stop-dropped": {
    file: "packages/apps-host/test/copy-wakes.test.ts",
    rule: "A wake a copy asked for that the app host is still handling when the copy is stopped for any reason, here let go for being idle with the same build and the same Worker Loader id, is dropped, so no copy is started at that time.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. The test pauses the host's handling of the wake so that the idle stop happens inside it, with test-only idle times of a second; the alarm shows only as a copy starting in the host's records.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-unlink-out-of-requests-bounded": {
    file: "packages/apps-host/test/unlink-out-of-requests.test.ts",
    rule: "An unlink whose hook keeps coming back SubrequestBudget is retried on the production schedule only while another try, with its 30 s bound, still fits in the time an unlink may live: each retry comes due through the event store's due list only once its wait has passed, and the delivery after the last that fits ends the unlink failed, saying how many times it ran and that it gave up, and removes the link, before the reaper would expire it.",
    whyNoSurface:
      "Only the app host gives the SubrequestBudget reason, on Executor Cloud, after a copy has made thousands of outbound requests; the test drives the event store's start and result answers directly against a real database.",
    imports: ["../testing/unlink-out-of-requests.ts"],
  },
  "publishing-listing-icon-from-a-build-of-its-code": {
    file: "packages/app-management/test/listing-icon.test.ts",
    rule: "A listing keeps the icon its app's build of the published commit declared; when that commit was never deployed, it keeps the icon of a recent build whose code is the same apart from the listing's own words (the root README.md and package.json's name, description and executor.title), as after the Publish dialog's Rename and continue. Publishing builds nothing and evaluates no published source, and a commit whose code differs from every build serves no icon rather than another build's.",
    whyNoSurface:
      "A listing's icon shows only as the image /api/registry/icon serves and the preview card draws from it; a journey would need a Cloud app whose real build declares an inline icon, an undeployed package.json commit and a byte comparison of that image. The test runs the SDK's real icon resolution that ATProto publishing calls, over real app storage in a real database, with a stand-in build that declares the icon its app's icon.ts names and counts its builds.",
    imports: ["../testing/listing-icon.ts"],
  },
  "apps-copy-hard-deadline-from-crossing": {
    file: "packages/apps-host/test/copy-hooks.test.ts",
    rule: "A copy that passes its hard allowance, or that the platform is confirmed to refuse, is let go within its drain time of that moment even while a deploy, a settings restart or a removal holds the app and waits on a hook or open calls: its hook and calls are cut off with the retryable SubrequestBudget reason, the let-go row says the app was held, and the hook runs again on the new copy.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. Only the host's records and the event store's calls show when the copy went and why.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-inconclusive-unlink-not-run-again": {
    file: "packages/apps-host/test/copy-hooks-inconclusive.test.ts",
    rule: "An unlink hook that fails is run again for its copy's outbound requests only when its copy was cut off by the host's allowance or the platform's refusal of the copy is confirmed; a probe that cannot tell, as when the copy does not answer it, leaves the failure the hook's own, reported HookFailed and saying the refusal could not be confirmed, so a hook that may have reached its provider is not run again.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. The test makes the copy leave the probe unanswered through a host test switch; only the event store's calls show whether a failed unlink would be run again.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-hook-probe-respects-cooldown": {
    file: "packages/apps-host/test/copy-hooks-inconclusive.test.ts",
    rule: "A failed hook probes its copy only through the host's one probe path, at most one probe at a time and one per probe interval: within the interval of the copy's last probe, a failed unlink does not probe again and, its copy not confirmed refused, is reported HookFailed and not run again.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. The probe shows only as rows in the host's records.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-late-wake-after-replacement-keeps-wake": {
    file: "packages/apps-host/test/copy-wakes-kept.test.ts",
    rule: "A wake a copy asks for carries no mark of the copy, so one a replaced copy of the same build sent may reach the host after the copy that replaced it told its own; a wake that moves the app's wake later or clears it leaves a recheck at the wake it replaced, where the host reads the running copy's own next wake, so the running copy's deferred work still runs at its time.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. The test makes the replaced copy's far wake reach the host late through a host test switch, as a call between processes can; only the copy's deferred work reaching a receiver at its time shows the wake was kept.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-wake-told-during-alarm-kept": {
    file: "packages/apps-host/test/copy-wakes-kept.test.ts",
    rule: "The host's alarm writes the app's next wake from the copy's status only when no wake the copy told the host arrived after the alarm asked for that status, so a newer wake is never overwritten by an older answer.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. The test pauses the alarm after it reads the copy and makes the copy's wake arrive during the pause, through host test switches; the alarm shows only as a copy starting in the host's records.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-silent-open-call-probed": {
    file: "packages/apps-host/test/copy-probe-streams.test.ts",
    rule: "While a call is held open with nothing due, the host's alarm still looks at the copy: once no request of the copy has reached the host for the probe interval, it challenges the copy, and a copy the platform refuses is found refused and replaced, cutting the call off with the retryable SubrequestBudget stop.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests. Local workerd charges no subrequest, so the test stands in for the platform inside the copy: past a few dozen requests of one copy, its fetches and its calls to the app host throw the platform's refusal in the copy before they are sent.",
    imports: ["../testing/copy-host.ts"],
  },
  "apps-copy-silent-open-call-probes-bounded": {
    file: "packages/apps-host/test/copy-probe-streams.test.ts",
    rule: "A copy that stays silent while a call is held open is probed without disturbing the call, and each probe that finds it still sending doubles the silence the host waits for before the next, so a long quiet stream costs a bounded number of the copy's requests.",
    whyNoSurface:
      "Cloudflare refuses a copy's outbound requests only on Executor Cloud, after thousands of them over the copy's life; local and self-hosted workerd count nothing, so no surface reaches the limit. The test runs the real app host with test-only allowances of a few dozen requests.",
    imports: ["../testing/copy-host.ts"],
  },
  "openapi-json-text-ascii-and-same-value": {
    file: "packages/apps/test/document-text.test.ts",
    rule: "A document collected from its decoded chunks, however its bytes were split, is JSON exactly when its own text starts with `{` after whitespace; a JSON document whose non-ASCII characters are few enough that escaping them shrinks its text below two bytes per character is collected as ASCII text that parses to exactly the value its own text parses to, and any other document is collected unchanged.",
    whyNoSurface:
      "A surface sees only the tools compiled from the parsed document, which are the same whether its text was held at one byte per character or two; the difference is the app's memory while it lists its tools, which no surface measures.",
    imports: ["../src/implementation/document-text.ts"],
  },
  "openapi-json-text-invalid-stays-invalid": {
    file: "packages/apps/test/document-text.test.ts",
    rule: "A JSON document whose text has a non-ASCII character right after an escaping backslash is rejected, so escaping never turns invalid JSON into JSON that parses.",
    whyNoSurface:
      "A surface sees an invalid document fail to load either way; only the collected text shows whether escaping turned it into JSON that parses to something the document does not say.",
    imports: ["../src/implementation/document-text.ts"],
  },
  "api-key-hash-matches-better-auth": {
    file: "apps/hosted/server/test/api-key-hash.test.ts",
    rule: "Executor hashes any API key, empty, non-ASCII or thousands of characters long, to exactly the string Better Auth's api-key plugin stores for it: the unpadded base64url SHA-256 of the key's UTF-8 bytes.",
    whyNoSurface:
      "Bearer checks and Executor's own minted keys look up rows that Better Auth's plugin wrote by this hash. A key made in the dashboard and used once proves one hash agrees; a key whose hash differs is refused as unknown, which a surface cannot tell from a revoked key, and no test can enumerate the keys people paste.",
    imports: ["../src/implementation/api-key-tokens.ts", "@better-auth/api-key"],
  },
  "activity-list-names-only-set-filters": {
    file: "apps/hosted/server/test/tool-call-log-matching.test.ts",
    rule: "An Activity list read's SQL names only the filters, search, cursor and own-calls restriction its request sets, each compared with a bound value: an unset one adds no predicate, no `is null` guard and no value, and the SQL text depends only on which are set, never on the values.",
    whyNoSurface:
      "The list returns the same rows whichever SQL selects them; what differs is the plan Postgres caches for a statement shared by every filter combination, which shows only as timeouts on an organization with millions of calls, a size no test can build.",
    imports: ["../src/implementation/tool-call-log-matching.ts"],
  },
  "package-bundles-content-addressed": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A package bundle packed from the same files in any order has the same bytes, CID and sha256 integrity, and changing any single byte of a bundle makes it fail verification against its CID and integrity.",
    whyNoSurface:
      "Packing and hashing are pure functions of the files; the registry's HTTP answers show one bundle's hash, not that every ordering of every file set gives the same one or that every possible byte flip is caught.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-identity-pinned-by-did": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A package's publisher is its DID, not its handle: renaming the organization keeps the DID, a resolve pinned to a DID fails with identity-changed naming both DIDs when the handle now points elsewhere, and a resolve pinned to a DID and integrity still returns that exact release from that DID.",
    whyNoSurface:
      "Moving a handle to another organization needs an organization's slug to be taken over by another organization, which no product surface allows on purpose; the rule is about what the resolver does when that happens.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-versions-immutable": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "Once published, a package version keeps its bytes: publishing the same version with different files is refused with version-exists, the same files return the same record, a package's visibility cannot change by publishing, a package is published only from the app it was first published from, and a handle the publisher does not hold is refused.",
    whyNoSurface:
      "Every outcome is a refusal or the same record, which a surface shows only for the inputs a test happens to send; the rule must hold for every version and body.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-labels-signal-not-delete": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "Labels never delete: a yanked version is never chosen for a range or latest and an exact request for it pinned by DID alone or integrity alone is refused as yanked, a request pinned by both DID and integrity still returns it with its labels, a negated label stops applying, and the newest label of each kind wins.",
    whyNoSurface:
      "Label order is decided by record keys written within one clock instant in tests; the rule is over the resolver's choice for every sequence of labels, not one HTTP exchange.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "federated-packages-verified-end-to-end": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A package on another registry or ATProto PDS resolves only when its handle names the DID and the DID document names the handle back, every record's CID and Ed25519 signature verify with the DID document's keys, and the bundle's bytes hash to the CID and integrity the version names, and the resolved bundle URL is the publisher's own PDS getBlob, which serves those bytes; a tampered blob, record or alias is refused, and a package view lists a version only once its record verifies.",
    whyNoSurface:
      "A hostile external PDS cannot be stood up behind a deployed Cloud from a test, and Cloud fetches only public HTTPS origins; the federated reader is exercised against in-process PDS stand-ins injected as its HTTP client.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "hosted-packages-federate-over-xrpc": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "One Executor registry resolves another Executor registry's hosted packages using only that registry's public HTTP routes: the host's /.well-known/atproto-did for the handle, /publishers/:id/did.json for the DID document, and com.atproto.repo.getRecord, listRecords and com.atproto.sync.getBlob for records and the bundle, with the same CID and integrity the publishing registry returned, and a bundle URL on the publishing registry that serves the bundle's bytes. Every version a registry publishes, up to the longest SemVer, resolves through /api/registry/resolve, also behind a >= range.",
    whyNoSurface:
      "Two separate Clouds are not started for one test; the rule is that the routes one registry serves are enough for another to verify its packages, shown by serving one registry's routes as the other's HTTP client.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "private-packages-never-public": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A private package's records, versions, bundle and repository collections are never returned to an anonymous reader or another organization by resolve, package views, bundle reads, owned listings or XRPC reads, and are returned to the organization that published it, with a bundle URL on the organization's authenticated bundle route.",
    whyNoSurface:
      "Proving absence across every read path at once needs the reads the public routes do not expose (owned listings and organization views) alongside them in one store.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "custom-domain-handles-verified-live": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "A custom domain names an organization's packages only while the domain serves the organization's DID at /.well-known/atproto-did: claiming it lists it first in the DID document's alsoKnownAs, publishing under it re-checks the domain live, and once the domain stops serving the DID its names stop resolving and publishing under it is refused with handle-mismatch, while a resolve pinned to the DID and integrity still returns the release. Removing the domain drops it from alsoKnownAs and from publishing; its names then fail with handle-mismatch even while the domain still serves the DID, and a resolve pinned to the DID and integrity still returns the release.",
    whyNoSurface:
      "A test cannot serve HTTPS on a public domain that a deployed Cloud fetches, and Cloud fetches only public HTTPS origins; the registry is exercised against a stand-in for each domain's /.well-known/atproto-did injected as its HTTP client.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "custom-domain-claim-requires-served-did": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "An organization claims a custom domain only when the domain serves that organization's DID at /.well-known/atproto-did: a missing file, an HTML page or another DID, such as a Bluesky did:plc, is refused with handle-mismatch naming the expected DID and any DID the domain serves; Executor's own handles, private or reserved names, domains too long to scope a package name and non-domains are refused with invalid-handle; and a domain never claimed cannot be published under even while it serves the DID.",
    whyNoSurface:
      "Each refusal depends on what a public domain serves, which a test cannot control behind a deployed Cloud; the registry is exercised against a stand-in for each domain's /.well-known/atproto-did injected as its HTTP client.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "custom-domain-moves-with-served-did": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "When a domain one organization claimed starts serving another organization's DID, names under it fail with handle-mismatch until the new organization claims it; the claim moves the domain, removing it from the first organization's DID document and publishing, and the first organization's releases stay under its own DID, refused with identity-changed for a DID pin and returned for a DID and integrity pin.",
    whyNoSurface:
      "Moving a domain needs a public domain to change the DID it serves between two organizations' claims, which a test cannot arrange behind a deployed Cloud; the registry is exercised against a stand-in for the domain's /.well-known/atproto-did injected as its HTTP client.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "removed-organization-packages-unreachable": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "Once an organization is removed, which takes its Executor handle, none of its packages resolve by its Executor handle, its custom domain or a DID and integrity pin, its handles resolve to nothing, its DID document, XRPC records, repository description and bundles are not found, and purging the organization deletes its publisher identity, so the same owner later gets a new DID.",
    whyNoSurface:
      "Removing an organization on Cloud hides it at once but purges its stored data in a durable background workflow whose finishing no request observes; the rule covers both the hidden reads and what the purge leaves, which only the registry's store shows.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "package-fetches-check-every-redirect": {
    file: "packages/app-atproto/test/package-registry.test.ts",
    rule: "The registry follows a redirect from a domain proof, DID document or PDS read only when the target passes the same egress policy as the first URL, so a redirect to plain HTTP, a private or loopback address, or a .local or .internal name is refused with network without being fetched; permitted redirects, relative or to another public host, are followed for at most five hops.",
    whyNoSurface:
      "Cloud fetches only public HTTPS origins, and a test cannot make a public domain answer with a redirect to a private address behind a deployed Cloud; the registry is exercised against a stand-in HTTP client that answers with those redirects.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/bundle.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/implementation/keys.ts",
      "../src/implementation/records.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "apps-runtime-reports-only-work-writes": {
    file: "packages/apps-host/test/runtime-host-requests.test.ts",
    rule: "A statement that writes Effect Cluster's messages or replies (INSERT, UPDATE, DELETE or REPLACE, alone or after WITH, in any case or quoting) counts as background work; one that writes only sharding's runners or locks, either store's migration history, the migrator's table or the run records counts as neither work nor page data; one that writes any other table, an author's table named cluster_ something included, counts as page data; a statement that does not write counts as nothing.",
    whyNoSurface:
      "Sharding rewrites its runner and lock rows on its own schedule inside the app's Durable Object; a surface sees the app answer the same either way, and only the count of setWake and page-change requests the app makes to its host, which no surface reports, tells them apart.",
    imports: ["../../apps-next/src/internal/sql-writes.ts"],
  },
  "apps-runtime-host-wakes-by-next-work": {
    file: "packages/apps-host/test/runtime-host-requests.test.ts",
    rule: "However the app's next wake moves, its setWake sends overlap, fail or land after the host's clock has passed them, and the host keeps or ignores the next wake it reads in settle(), wake() and cleanup() answers, once the app has reported since its next wake last moved and every send has been answered, the host will call into the app no later than that next wake (or now, when it is already due); and while the bound the app holds is the wake it last told the host alone, the app sends no setWake for a wake at or after it unless busy work has just settled.",
    whyNoSurface:
      "Which host paths keep an answer's next wake and when sends and answers interleave are decided inside the app host's Durable Object; a journey sees a missed wake only as background work starting late, once, on a timing it cannot arrange.",
    imports: ["../../apps-next/src/internal/host-wake.ts"],
  },
  "apps-runtime-telemetry-waits-for-answers": {
    file: "packages/apps-host/test/runtime-host-requests.test.ts",
    rule: "The app runtime sends its buffered telemetry to the host itself only once a buffer is half full or something has been dropped, then sends everything buffered in one export and keeps nothing; below that it sends nothing and everything recorded stays buffered, whole and in order, for the next settle(), wake() or cleanup() answer.",
    whyNoSurface:
      "Whether a batch reached the host in an answer or in its own export looks the same in the telemetry a surface shows; only the count of requests the app makes to its host, which no surface reports, tells them apart.",
    imports: ["../../apps-next/src/internal/telemetry.ts"],
  },
  "cloud-public-listing-routes-resolve-and-canonicalize": {
    file: "apps/hosted/cloud/test/public-listing.test.ts",
    rule: "Public listing page URLs under /explore or legacy /apps (canonical, trailing-slash, short bare-scope, @-prefixed, percent-encoded, mixed-case or custom-domain) and card URLs (without trailing slash) resolve through shared revision-1 lookup candidates (expanding bare scopes under executor.community first and falling back to bare, without altering dotted custom domains), reject double-@, embedded-slash and /explore/detail/index.html paths, plan 308 redirects on GET and HEAD for every non-canonical or legacy /apps page path to canonical /explore preserving query parameters while never redirecting the canonical /explore path, point missing or unavailable /explore fallback URLs at the requested path rather than /explore/detail, and deduplicate GET card prewarms with bounded TTL expiry while never prewarming on HEAD.",
    whyNoSurface:
      "The Marketing and AppCards Workers rewrite link-preview metadata and redirects at Cloudflare's edge outside the hosted server; exercising every URL shape, request plan and registry lookup directly proves routing, canonicalization and warm deduplication without standing up Cloudflare's Workers runtime.",
    imports: ["../src/implementation/public-listing.ts", "@executor-js/sdk/core"],
  },
  "explore-catalog-templates-listed-once": {
    file: "packages/app-atproto/test/explore-catalog.test.ts",
    rule: "When a catalog feed is configured, the registry's explore answer lists every distinct catalog entry once, as @executor.executor.community/<id> with the feed's title, description, light icon at the feed's origin, README route and source, after every published app; a published app named as the template or as the package the catalog declares for it replaces the template both in the list and in a lookup by the template's name, and an unreachable feed is read once and lists only the published apps.",
    whyNoSurface:
      "Cloud reads the catalog feed only from its deployed catalog origin, and the journeys hand the lab's catalog stand-in only to a Local instance, so no hosted surface under test lists templates; serving the registry's routes over a stand-in feed proves the merge, the replacement and the offline answer directly.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/explore-catalog.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "explore-catalog-readme-from-source": {
    file: "packages/app-atproto/test/explore-catalog.test.ts",
    rule: "The catalog README route answers a listed entry with the top-level README.md (in any letter case) from the entry's published source as cacheable text/markdown, an empty body when the source has none, 404 without reading anything for an entry the catalog does not list or no entry, and an uncached 502 when the source cannot be read.",
    whyNoSurface:
      "Cloud reads catalog sources only from its deployed catalog origin, which the journeys' Cloud is not pointed at; serving the route over a stand-in feed proves which file it extracts and how it answers each case.",
    imports: [
      "../src/contracts/lexicons.ts",
      "../src/contracts/registry.ts",
      "../src/implementation/explore-catalog.ts",
      "../src/implementation/memory-repository.ts",
      "../src/implementation/registry.ts",
      "../src/http.ts",
      "@executor-js/sdk/core",
      "effect/http",
    ],
  },
  "explore-ranking-flagship-community-then-templates": {
    file: "apps/marketing/test/explore-listing.test.ts",
    rule: "Without a search, Explore orders listings by tier whatever order they arrive in: Executor's own apps with screenshots, then its other apps (each newest first), then featured community apps, then popular catalog templates in their curated order, then unfeatured community apps, then the remaining catalog templates by title; the first four tiers are the featured part.",
    whyNoSurface:
      "Explore's order is computed in the visitor's browser from the registry's list; the journeys' Cloud lists no catalog templates and only a few published apps, so no surface shows the order across every tier.",
    imports: ["../src/contracts/explore-listing.ts"],
  },
  "explore-search-boosts-exact-names": {
    file: "apps/marketing/test/explore-listing.test.ts",
    rule: "A search, trimmed and case-insensitive, keeps listings whose title, name or description contain it and orders exact title or package-label matches first, then title or label prefix matches, then the rest, each by tier.",
    whyNoSurface:
      "The search runs in the visitor's browser over the registry's list; the journeys' Cloud lists no catalog templates, so no surface has an exact match competing with prefix and description matches across tiers.",
    imports: ["../src/contracts/explore-listing.ts"],
  },
  "explore-install-prompt-names-the-source": {
    file: "apps/marketing/test/explore-listing.test.ts",
    rule: "The install prompt for a catalog template names its title, apps.install with its catalog entry and its catalog source, and no registry version; for a published app it names the package, version and canonical Explore page.",
    whyNoSurface:
      "The prompt is copied to the visitor's clipboard, which the browser driver does not read, and the journeys' Cloud lists no catalog templates.",
    imports: ["../src/contracts/explore-listing.ts"],
  },
  "cloud-public-listing-catalog-templates-render": {
    file: "apps/hosted/cloud/test/public-listing.test.ts",
    rule: "A catalog template listed under @executor.executor.community resolves from its canonical, short, @-prefixed and trailing-slash page URLs, redirects the non-canonical ones to its canonical /explore page, plans head metadata naming its title, executor as publisher, its canonical page and its og.png card versioned by its CID, round-trips through the page's listing bootstrap, and its card draws its icon inline from an HTTPS URL on its catalog source's origin while reading no icon from the registry's blob route or any other URL.",
    whyNoSurface:
      "The Marketing and AppCards Workers plan listing pages and cards at Cloudflare's edge outside the hosted server, and the journeys' Cloud lists no catalog templates; planning pages and cards over a stand-in registry reader proves templates render like published apps.",
    imports: ["../src/implementation/public-listing.ts", "@executor-js/sdk/core", "effect/http"],
  },
} as const satisfies Readonly<Record<string, Invariant>>;

export type InvariantId = keyof typeof invariants;
