module.exports = function (api) {
  api.cache(true);
  return {
    presets: [["babel-preset-expo", { unstable_transformImportMeta: true }]],
    // external: Metro runs the flow pass over workspace TypeScript, which refuses `declare` fields unless allowed to strip them.
    plugins: [["@babel/plugin-transform-flow-strip-types", { allowDeclareFields: true }]],
  };
};
