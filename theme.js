// Applies the saved (or system) theme before the page paints. Loaded in <head> so there is no flash.
document.documentElement.dataset.theme = localStorage.getItem("snipreel:theme") ||
  (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
