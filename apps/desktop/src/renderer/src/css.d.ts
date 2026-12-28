/** Stylesheets and font CSS are imported for their side effect; Vite bundles them into one file. */
declare module "*.css";

declare module "*.svg" {
  const url: string;
  export default url;
}
