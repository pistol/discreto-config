// The bridge to the Discreto iPhone app (ios/). In the app, the page tells it
// which tab is open and what the badges say, so the app can show its own tab
// bar, and the app asks the page to open a tab or start a chat. Only those
// facts cross: never a key, a token, mail or chat text. In a browser this does nothing.

const handler = () => globalThis.webkit?.messageHandlers?.discretoShell;

export const inApp = Boolean(handler());

export function tellApp(message) {
  try { handler()?.postMessage(message); } catch { /* not in the app */ }
}

// The badge on each tab, as the page shows it: "" for none, "•" for a dot, else the text.
export function badgeOf(node) {
  if (!node || node.hidden) return "";
  return node.classList.contains("dot") ? "•" : node.textContent;
}
