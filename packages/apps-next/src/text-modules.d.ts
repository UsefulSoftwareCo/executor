/** The build bundles `.md` files as text, so an app can serve its skills with `McpServer.skill`. */
declare module "*.md" {
  const text: string;
  export default text;
}
