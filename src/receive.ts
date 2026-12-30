import { BREP_KEY, receivePart } from "./brep";
import { createBrowserPartCache } from "./part-cache";

const source = "https://brep.fietsnest.com";
const parentTab = window.opener as Window | null;
const status = document.querySelector("p")!;
const listener = new AbortController();
const timeout = setTimeout(() => {
  listener.abort();
  status.textContent = "BrepDesk did not send a model. Return to the model and try again.";
}, 120000);

if (!parentTab || window !== window.top) {
  clearTimeout(timeout);
  status.textContent = "Open this page from BrepDesk.";
  if (!parentTab && crossOriginIsolated && navigator.serviceWorker?.controller) {
    status.textContent = "Updating Booth. When the update finishes, return to BrepDesk and try again.";
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      status.textContent = "Booth updated. Close this tab and open the model again from BrepDesk.";
    }, { once: true });
    navigator.serviceWorker.getRegistration().then(registration => registration?.update()).catch(() => {
      status.textContent = "Could not update Booth. Refresh Booth and try again from BrepDesk.";
    });
  }
} else {
  window.addEventListener("message", async event => {
    if (event.origin !== source || event.source !== parentTab || event.data?.type !== "brepdesk/1") return;
    listener.abort();
    clearTimeout(timeout);
    window.opener = null;
    status.textContent = "Opening the model…";
    try {
      const transfer = await receivePart(event.data, createBrowserPartCache());
      sessionStorage.setItem(BREP_KEY, transfer);
      location.replace("/#brepdesk");
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : "Could not receive the model. Check browser storage and try again.";
    }
  }, { signal: listener.signal });
  parentTab.postMessage("brepdesk/1/ready", source);
}
