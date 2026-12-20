// external: the Workers bundler uploads `.bin` imports as bytes and `.wasm` imports as compiled modules, since a Worker cannot compile WebAssembly itself.
declare module "*.bin" {
  const data: ArrayBuffer;
  export default data;
}

declare module "*.wasm" {
  const module: WebAssembly.Module;
  export default module;
}
