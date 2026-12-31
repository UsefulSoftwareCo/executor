// external: workerd ships no types. A bundle holds the path itself, Node.js the module around it.
declare module "workerd" {
  const workerd: string | { readonly default: string };
  export default workerd;
}
