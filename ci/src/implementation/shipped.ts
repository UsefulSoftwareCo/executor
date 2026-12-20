import { matchesPatterns } from "./inputs.ts";
import type { Recipe } from "./recipe.ts";
import { cliRecipes, launcherRecipe } from "./recipes/cli.ts";
import { desktopRecipes } from "./recipes/desktop.ts";
import {
  appsFrameworkRecipe,
  appsVendorSetsRecipe,
  desktopShellRecipe,
  localWebRecipe,
  runtimeJsRecipe,
  viewerRecipe,
} from "./recipes/js.ts";
import { launcherStubRecipe } from "./recipes/stub.ts";
import { collectorSources } from "./recipes/collector.ts";
import { selfhostRecipes } from "./recipes/selfhost.ts";

const sourceSets = (recipes: ReadonlyArray<Recipe>) =>
  [...recipes.map((recipe) => recipe.sources), collectorSources].filter((set) => set.length > 0);

const local = sourceSets([
  appsFrameworkRecipe,
  appsVendorSetsRecipe,
  viewerRecipe,
  localWebRecipe,
  runtimeJsRecipe,
  desktopShellRecipe,
  launcherStubRecipe,
  ...cliRecipes,
  launcherRecipe,
  ...desktopRecipes,
]);
const image = sourceSets([appsVendorSetsRecipe, ...selfhostRecipes]);

const pipeline = (file: string) => file.startsWith("ci/");

export const shipsLocally = (file: string) =>
  !pipeline(file) && local.some((set) => matchesPatterns(set, file));

export const shipsInImage = (file: string) =>
  !pipeline(file) && image.some((set) => matchesPatterns(set, file));
