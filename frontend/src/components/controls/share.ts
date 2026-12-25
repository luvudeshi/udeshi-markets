import { toast } from "@/components/ui/toast";
import { useTerminal } from "@/lib/stream/store";

/** Gives the visitor the address of the market and symbol on screen: through the system's own
 * sheet where a finger is used and there is one, else on the clipboard. */
export async function share(): Promise<void> {
  const url = window.location.href;
  const { status } = useTerminal.getState();
  if (window.matchMedia("(pointer: coarse)").matches && navigator.share !== undefined) {
    try {
      await navigator.share({ title: "Udeshi Markets", text: status?.name ?? undefined, url });
      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return; // Put away.
    }
  }
  const audience = status?.controlled
    ? "Whoever opens it watches this market live. Only the visitor who opened it can change it."
    : "Whoever opens it joins you in this market, live.";
  try {
    await navigator.clipboard.writeText(url);
    toast({ title: "Link copied", tone: "success", detail: audience });
  } catch {
    // No permission, or not a secure page: the address can still be copied by hand.
    toast({ title: "Copy this link", tone: "info", detail: [url, audience] });
  }
}
