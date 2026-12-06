// Binary files in web/assets/, bundled by the wrangler "Data" rule (an ArrayBuffer each).
declare module "*.webp" {
  const data: ArrayBuffer;
  export default data;
}
declare module "*.png" {
  const data: ArrayBuffer;
  export default data;
}
declare module "*.woff2" {
  const data: ArrayBuffer;
  export default data;
}
