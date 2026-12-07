export const isLanBrowser =
  typeof document !== "undefined" &&
  document.documentElement.hasAttribute("data-lan-browser");
