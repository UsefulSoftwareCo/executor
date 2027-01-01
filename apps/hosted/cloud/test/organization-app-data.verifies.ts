import type { TestFile } from "@executor-js/test-policy";

export default {
  id: "cloud-organization-app-data",
  kind: "invariant",
  tests: {
    "every-app-is-erased-and-shared-data-stays": {
      title:
        "erasing an organization with more than 100 apps erases the data of every one of them, also when calls fail or one app takes long, and leaves what another organization's app uses",
      invariant: "organization-erase-covers-every-app",
    },
    "one-app-that-cannot-be-erased-stops-no-other": {
      title:
        "an app whose database is still running keeps its data and fails the run, while every other app is erased, and the next run erases it too",
      invariant: "one-stuck-app-stops-no-other",
    },
    "an-app-whose-host-is-stuck-stays-whole": {
      title:
        "an app whose host can't remove it yet keeps its database and all its files, public ones included, and the next run erases them",
      invariant: "app-stays-whole-until-its-host-lets-go",
    },
    "only-in-the-chosen-organizations": {
      title:
        "app data is only erased where the setting says so and only once the organization's removal has started, and nothing is erased while erasing is paused",
      invariant: "app-data-is-erased-only-where-chosen",
    },
    "a-pause-stops-a-run-under-way": {
      title:
        "a pause that comes while a run is under way stops it before its next step, and the next run goes on where it stopped",
      invariant: "a-pause-stops-a-run-under-way",
    },
    "half-a-list-erases-nothing": {
      title:
        "when not every app could be listed and erasing app data is then switched off, no app is removed and nothing of it is erased",
      invariant: "app-data-is-erased-only-from-a-whole-list",
    },
    "a-host-is-told-what-to-keep": {
      title:
        "an app host is told to keep what an app of a deleted organization had, waits when it can't or when erasing is paused, and removes any other app as before",
      invariant: "app-host-is-told-what-to-keep",
    },
    "an-older-host-deletes-nothing-that-is-kept": {
      title:
        "when a host of an earlier version asks to delete the files of an app whose data is kept, they are set aside instead, not while erasing is paused, and any other app's are deleted as before",
      invariant: "kept-app-files-are-never-deleted-by-a-host",
    },
    "erased-data-can-be-given-back": {
      title:
        "an operator gets the database and files of an erased app back while the copies stay, and an app that nothing is kept of stays as it is",
      invariant: "erased-app-data-can-be-given-back",
    },
    "a-hosts-files-are-set-aside-and-come-back": {
      title:
        "more than 1,000 files of an app are set aside in turns, also when the storage fails now and then, and come back under their own names without touching another app's",
      invariant: "erased-host-data-can-be-given-back",
    },
  },
} as const satisfies TestFile;
