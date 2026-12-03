// Lets TypeScript import .html files as plain text (wrangler.jsonc "rules" bundles them that way).
declare module "*.html" {
  const content: string;
  export default content;
}
