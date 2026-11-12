/**
 * What both pages (the frame and the gallery) load first: the bundled fonts and the one stylesheet. Fonts come from
 * the app itself (brief §7.1): Vite emits each woff2 as a file served from app://cairn/, which `font-src 'self'` allows.
 */
import "@fontsource-variable/geist/wght.css";
import "@fontsource-variable/geist-mono/wght.css";
import "@fontsource-variable/vazirmatn/wght.css";
import "./styles/app.css";

/**
 * Counts content-security-policy violations on <html data-csp-violations="n">, so the end-to-end tests can prove
 * nothing in the design needed an inline style or a remote font (the CSP stays `style-src 'self'`).
 */
let violations = 0;
document.documentElement.dataset["cspViolations"] = "0";
document.addEventListener("securitypolicyviolation", (event) => {
  violations++;
  document.documentElement.dataset["cspViolations"] = String(violations);
  console.warn(`CSP violation: ${event.violatedDirective} ${event.blockedURI || "(inline)"}`);
});
